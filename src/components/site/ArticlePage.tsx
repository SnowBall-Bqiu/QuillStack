import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { format } from 'date-fns';
import { Calendar, Clock, Tag, User } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { Badge } from '@/components/ui/badge';
import PixelBreadcrumb, { breadcrumbPresets } from '@/components/site/PixelBreadcrumb';
import {
  ArticleSchema,
  BreadcrumbSchema,
  createArticleBreadcrumb,
  createCategoryBreadcrumb,
  createCategoryDetailBreadcrumb,
  createHomeBreadcrumb,
} from '@/components/seo';
import { TableOfContents } from '@/components/site/TableOfContents';
import ArticleImageLightbox from '@/components/site/ArticleImageLightbox';
import { getArticle, getArticles, getSiteSettings } from '@/lib/data';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import { buildUrl, getArticleOgImage, getSiteUrl, truncateDescription } from '@/lib/seo';
import { extractHeadings } from '@/lib/toc';

export async function generateArticleMetadata(idOrSlug: string): Promise<Metadata> {
  const article = await getArticle(idOrSlug);
  const settings = await getSiteSettings();

  if (!article) {
    return {
      title: '文章未找到',
    };
  }

  const siteUrl = getSiteUrl(settings);
  const allArticles = await getArticles();
  const articleIndex = allArticles.findIndex((item) => item.slug === article.slug);
  const ogImage = getArticleOgImage(article, settings, articleIndex);
  const canonicalPath = buildCanonicalArticlePath(article.slug);
  const keywords = [
    ...(settings.seo?.keywords || []),
    ...(article.category ? [article.category.name] : []),
    '博客',
    '文章',
  ];

  return {
    title: article.title,
    description: truncateDescription(article.excerpt),
    keywords,
    authors: [{ name: settings.author.name }],
    alternates: {
      canonical: buildUrl(siteUrl, canonicalPath),
    },
    openGraph: {
      title: article.title,
      description: truncateDescription(article.excerpt),
      url: buildUrl(siteUrl, canonicalPath),
      type: 'article',
      publishedTime: article.publishedAt,
      modifiedTime: article.updatedAt || article.publishedAt,
      authors: [settings.author.name],
      ...(article.category && {
        section: article.category.name,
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

export default async function ArticlePage({ idOrSlug }: { idOrSlug: string }) {
  const article = await getArticle(idOrSlug);
  const settings = await getSiteSettings();

  if (!article) {
    notFound();
  }

  const categoryColor = article.category?.color || 'gray';
  const breadcrumbItems = [
    createHomeBreadcrumb(settings),
    ...(article.category ? [createCategoryBreadcrumb()] : []),
    ...(article.category
      ? [createCategoryDetailBreadcrumb(article.category.id, article.category.name)]
      : []),
    createArticleBreadcrumb(article.slug, article.title),
  ];
  const headings = extractHeadings(article.content || '');

  return (
    <>
      <ArticleSchema article={article} settings={settings} />
      <BreadcrumbSchema settings={settings} items={breadcrumbItems} />
      <div className="container mx-auto px-5 pt-8">
        <PixelBreadcrumb
          items={[
            breadcrumbPresets.home,
            ...(article.category
              ? [{ ...breadcrumbPresets.category, label: '分类', href: '/category' }]
              : []),
            ...(article.category
              ? [{ label: article.category.name, href: `/category/${article.category.id}` }]
              : []),
            { label: article.title },
          ]}
        />
      </div>
      <div className="container mx-auto px-4 pt-4 md:pt-8">
        <div className="mx-auto flex max-w-6xl gap-8">
          <div className="min-w-0 flex-1">
            <div className="overflow-hidden rounded-xl border bg-card shadow-lg">
              <div className="p-6 md:p-10">
                <div className="mb-6 flex flex-wrap items-center justify-between gap-4 text-muted-foreground">
                  <div className="flex items-center space-x-4 text-sm">
                    <Image
                      src={settings.author.avatarUrl}
                      alt={settings.author.avatarHint}
                      width={40}
                      height={40}
                      className="rounded-full"
                    />
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <div className="flex items-center space-x-2">
                        <User className="h-4 w-4" />
                        <span>{settings.author.name}</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Calendar className="h-4 w-4" />
                        <time dateTime={article.publishedAt}>
                          {format(new Date(article.publishedAt), 'yyyy年MM月dd日')}
                        </time>
                      </div>
                      {article.readingTime > 0 && (
                        <div className="flex items-center space-x-2">
                          <Clock className="h-4 w-4" />
                          <span>{article.readingTime} 分钟阅读</span>
                        </div>
                      )}
                    </div>
                  </div>
                  {article.category && (
                    <Link href={`/category/${article.category.id}`}>
                      <Badge
                        style={{
                          // @ts-ignore CSS variables are assigned dynamically from category config.
                          '--badge-bg-color': categoryColor,
                          '--badge-text-color': 'white',
                        }}
                        className="mb-4 rounded-full border-transparent bg-[var(--badge-bg-color)] px-3 py-1 text-sm font-normal text-[var(--badge-text-color)]"
                      >
                        <span className="mr-2 h-2 w-2 rounded-full bg-white" />
                        {article.category.name}
                      </Badge>
                    </Link>
                  )}
                </div>

                <article className="prose max-w-none dark:prose-invert">
                  <ArticleImageLightbox>
                    <MarkdownRenderer content={article.content || ''} />
                  </ArticleImageLightbox>
                </article>
              </div>
            </div>
          </div>

          <aside className="hidden w-64 flex-shrink-0 lg:block">
            <div className="sticky top-24 space-y-4">
              {headings.length > 0 && (
                <TableOfContents items={headings} className="rounded-lg border bg-card p-4" />
              )}
              {article.tags.length > 0 && (
                <div className="rounded-lg border bg-card p-4">
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
                    <Tag className="h-4 w-4" />
                    标签
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {article.tags.map((tag) => (
                      <Link key={tag} href={`/tags/${encodeURIComponent(tag)}`}>
                        <Badge
                          variant="secondary"
                          className="cursor-pointer text-xs transition-colors hover:bg-secondary/80"
                        >
                          {tag}
                        </Badge>
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    </>
  );
}
