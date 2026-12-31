import { articleLocale, effectiveModified, readerIdentity } from '@/lib/reader-locale';
import React from 'react';
import { JsonLd } from './JsonLd';
import type { Article, SiteSettings } from '@/lib/types';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import { getSiteUrl, buildUrl } from '@/lib/seo';
import { isFooterImage } from '@/lib/footer';

interface ArticleSchemaProps {
  article: Article;
  settings: SiteSettings;
}

/**
 * 文章结构化数据组件 (Article Schema)
 * 为搜索引擎提供文章的详细信息，支持富媒体搜索结果
 */
export function ArticleSchema({ article, settings }: ArticleSchemaProps) {
  const identity = readerIdentity(settings, articleLocale(settings.i18n, article.slug));
  const siteUrl = getSiteUrl(settings);
  const articleUrl = buildUrl(siteUrl, buildCanonicalArticlePath(article.slug));
  const imageUrl = new URL(article.imageUrl || settings.seo?.fallbackOgImage || '/og/default.jpg', siteUrl).href;
  const logo = settings.footer.logoIcon ?? '';

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: article.title,
    description: article.excerpt,
    image: {
      '@type': 'ImageObject',
      url: imageUrl,
      ...(article.imageUrl && article.imageWidth && article.imageHeight
        ? { width: article.imageWidth, height: article.imageHeight } : {}),
    },
    datePublished: article.publishedAt,
    dateModified: effectiveModified(article),
    inLanguage: identity.language,
    author: {
      '@type': 'Person',
      name: identity.author,
      image: {
        '@type': 'ImageObject',
        url: new URL(settings.author.avatarUrl, siteUrl).href,
      },
    },
    publisher: {
      '@type': 'Organization',
      name: identity.title,
      logo: {
        '@type': 'ImageObject',
        url: new URL(isFooterImage(logo) ? logo.trim() : settings.author.avatarUrl, siteUrl).href,
      },
    },
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': articleUrl,
    },
    url: articleUrl,
    ...(article.category && {
      articleSection: article.category.name,
    }),
    keywords: [...new Set([...article.tags, ...(settings.seo?.keywords ?? [])])].join(', '),
  };

  return <JsonLd data={schema} />;
}

export default ArticleSchema;
