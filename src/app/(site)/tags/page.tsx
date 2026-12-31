import { defaultLocale, sectionTitle } from '@/lib/reader-locale';
import TagOverview from '@/components/site/TagOverview';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getArticles, getSiteSettings } from '@/lib/data';
import { BreadcrumbSchema, createHomeBreadcrumb } from '@/components/seo';
import { pageAlternates } from '@/lib/seo';
import { tagCounts } from '@/lib/reader';

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSiteSettings();
  return {
    title: sectionTitle(settings.i18n, '/tags')!,
    description: defaultLocale(settings.i18n) === 'en' ? 'Browse all tags and discover posts.' : '浏览所有文章标签，发现感兴趣的内容',
    alternates: pageAlternates(settings, '/tags'),
  };
}

export default async function TagsPage() {
  const articles = await getArticles();
  const settings = await getSiteSettings();

  const sortedTags = tagCounts(articles);
  return (
    <>
      <BreadcrumbSchema
        settings={settings}
        items={[createHomeBreadcrumb(settings), { name: sectionTitle(settings.i18n, '/tags')!, path: '/tags' }]}
      />
      <TagOverview settings={settings} sortedTags={sortedTags} articleCount={articles.length} linkComponent={Link} />
    </>
  );
}
