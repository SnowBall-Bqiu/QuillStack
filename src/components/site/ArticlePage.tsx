import { categoryLabel, articleLocale, effectiveModified, readerIdentity } from '@/lib/reader-locale';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { staticReaderMarkdown } from '@/lib/static-markdown';
import GitHubComments from './GitHubComments';
import { StaticMetrics } from './Activity';
import ArticleReader from './ArticleReader';
import { getReadingLinks } from '@/lib/reader';
import { ArticleBreadcrumb } from '@/components/site/PixelBreadcrumb';
import {
  ArticleSchema,
  BreadcrumbSchema,
  createArticleBreadcrumb,
  createCategoryBreadcrumb,
  createCategoryDetailBreadcrumb,
  createHomeBreadcrumb,
} from '@/components/seo';
import { getRoutedArticle, getArticles, getSiteSettings } from '@/lib/data';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import { buildUrl, getArticleOgImage, getSiteUrl, pageAlternates, truncateDescription } from '@/lib/seo';

export async function generateArticleMetadata(idOrSlug: string, prefix: 'post'|'posts' = 'posts'): Promise<Metadata> {
  const article = await getRoutedArticle(idOrSlug, prefix);
  const settings = await getSiteSettings();

  if (!article) {
    return {
      title: '文章未找到',
    };
  }

  const identity = readerIdentity(settings, articleLocale(settings.i18n, article.slug));
  const siteUrl = getSiteUrl(settings);
  const allArticles = await getArticles();
  const articleIndex = allArticles.findIndex((item) => item.slug === article.slug);
  const ogImage = getArticleOgImage(article, settings, articleIndex);
  const canonicalPath = buildCanonicalArticlePath(article.slug);
  const keywords = [
    ...(settings.seo?.keywords || []),
    ...(article.category ? [categoryLabel(settings.i18n, article.category.id, article.category.name, identity.language)] : []),
    ...article.tags,
    ...(identity.language === 'en' ? ['Blog', 'Article'] : ['博客', '文章']),
  ];

  return {
    title: { absolute: article.title + ' | ' + identity.title },
    description: truncateDescription(article.excerpt),
    keywords,
    authors: [{ name: identity.author }],
    alternates: pageAlternates(settings, canonicalPath),
    openGraph: {
      title: article.title,
      description: truncateDescription(article.excerpt),
      url: buildUrl(siteUrl, canonicalPath),
      type: 'article',
      locale: identity.language === 'en' ? 'en_US' : 'zh_CN',
      siteName: identity.title,
      publishedTime: article.publishedAt,
      modifiedTime: effectiveModified(article),
      authors: [identity.author],
      ...(article.category && {
        section: categoryLabel(settings.i18n, article.category.id, article.category.name, identity.language),
      }),
      images: [
        {
          url: ogImage.url,
          width: ogImage.width,
          height: ogImage.height,
          alt: ogImage.alt,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: article.title,
      description: truncateDescription(article.excerpt),
      images: [ogImage.url],
      creator: settings.seo?.twitterHandle,
    },
  };
}

export default async function ArticlePage({ idOrSlug, prefix = 'posts' }: { idOrSlug: string; prefix?: 'post'|'posts' }) {
  const article = await getRoutedArticle(idOrSlug, prefix);
  const settings = await getSiteSettings();

  if (!article) {
    notFound();
  }

  const links = getReadingLinks(article, await getArticles());
  const canonicalUrl = buildUrl(getSiteUrl(settings), buildCanonicalArticlePath(article.slug));
  const breadcrumbItems = [
    createHomeBreadcrumb(settings),
    ...(article.category ? [createCategoryBreadcrumb(settings)] : []),
    ...(article.category
      ? [createCategoryDetailBreadcrumb(article.category.id, categoryLabel(settings.i18n, article.category.id, article.category.name))]
      : []),
    createArticleBreadcrumb(article.slug, article.title),
  ];

  return (
    <>
      <ArticleSchema article={article} settings={settings} />
      <BreadcrumbSchema settings={settings} items={breadcrumbItems} />
      <ArticleBreadcrumb article={article} />
      <ArticleReader sanitize={staticReaderMarkdown} article={article} author={settings.author} identity={readerIdentity(settings, articleLocale(settings.i18n, article.slug))} canonicalUrl={canonicalUrl}
        metrics={settings.readerServices?.communityUrl && <StaticMetrics key={article.id} origin={settings.readerServices.communityUrl}
          kind="article" id={article.id} slug={article.slug}/>} {...links}>
        {settings.readerServices?.comments && settings.readerServices.comments !== 'off' &&
          <GitHubComments key={article.id} config={settings.readerServices} kind="article" id={article.id}/>}
      </ArticleReader>
    </>
  );
}
