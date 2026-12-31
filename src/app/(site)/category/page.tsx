import { readerIdentity, sectionTitle } from '@/lib/reader-locale';
import CategoryOverview from '@/components/site/CategoryOverview';
import type { Metadata } from 'next';
import { getArticles, getSiteSettings } from '@/lib/data';
import Link from 'next/link';
import { BreadcrumbSchema, createHomeBreadcrumb, createCategoryBreadcrumb } from '@/components/seo';
import { getSiteUrl, buildUrl, pageAlternates } from '@/lib/seo';

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSiteSettings();
  const siteUrl = getSiteUrl(settings);
  const identity = readerIdentity(settings);
  const title = sectionTitle(settings.i18n, '/category')!;
  const description = identity.language === 'en'
    ? 'Explore ' + settings.categories.length + ' categories on ' + identity.title + '.'
    : `探索 ${settings.siteTitle} 的文章分类，包含 ${settings.categories.length} 个分类，涵盖技术、服务器、随笔等多个主题。`;

  return {
    title,
    description,
    keywords: [...(settings.seo?.keywords || []), ...(identity.language === 'en' ? ['Categories', 'Tags'] : ['分类', '目录', '标签'])],
    alternates: pageAlternates(settings, '/category'),
    openGraph: {
      title: title + ' | ' + identity.title,
      description,
      url: buildUrl(siteUrl, '/category'),
      type: 'website',
      images: [
        {
          url: `${siteUrl}/og/home.jpg`,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: title + ' | ' + identity.title,
      description,
      images: [`${siteUrl}/og/home.jpg`],
      creator: settings.seo?.twitterHandle,
    },
  };
}

export default async function CategoriesPage() {
  const settings = await getSiteSettings();
  const articles = await getArticles();
  const { categories } = settings;

  // 计算每个分类的文章数量
  const categoryCounts = categories.map(category => {
    const count = articles.filter(article => article.categoryId === category.id).length;
    return { ...category, count };
  });

  return (
    <>
      <BreadcrumbSchema
        settings={settings}
        items={[
          createHomeBreadcrumb(settings),
          createCategoryBreadcrumb(settings),
        ]}
      />
      <CategoryOverview settings={settings} categoryCounts={categoryCounts} articleCount={articles.length} linkComponent={Link} />
    </>
  );
}
