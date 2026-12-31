import { articleLocale, effectiveModified, readerIdentity } from './reader-locale';
import type { ArticleMetadata, SiteSettings } from './types';
import { buildCanonicalArticlePath } from './article-paths';
import { publicationTime } from './publication';
import { escapeXml, type sitemapEntries } from './discovery';

type Article = ArticleMetadata;

function toRfc822Date(dateString: string): string {
  return new Date(dateString).toUTCString();
}

function buildPostUrl(siteUrl: string, slug: string): string {
  return `${siteUrl.replace(/\/$/, '')}${buildCanonicalArticlePath(slug)}`;
}

export function generateRssXml(
  siteUrl: string,
  settings: SiteSettings,
  articles: Article[],
): string {
  const identity = readerIdentity(settings);
  const rssTitle = settings.seo?.rss?.title || identity.title + ' RSS';
  const rssDescription = settings.seo?.rss?.description || identity.description;
  const lastBuildDate = articles.reduce(
    (last, article) => Math.max(last, Date.parse(effectiveModified(article))),
    articles.length ? -Infinity : publicationTime(),
  );

  const items = articles
    .map((article) => {
      const authorName =
        readerIdentity(settings, articleLocale(settings.i18n, article.slug)).author ||
        identity.title;
      const articleUrl = buildPostUrl(siteUrl, article.slug);

      return `
    <item>
      <title>${escapeXml(article.title)}</title>
      <link>${escapeXml(articleUrl)}</link>
      <guid>${escapeXml(articleUrl)}</guid>
      <description>${escapeXml(article.excerpt)}</description>
      <pubDate>${toRfc822Date(article.publishedAt)}</pubDate>
      <dc:creator>${escapeXml(authorName)}</dc:creator>
    </item>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <atom:link href="${escapeXml(siteUrl)}/rss.xml" rel="self" type="application/rss+xml"/>
    <title>${escapeXml(rssTitle)}</title>
    <link>${escapeXml(siteUrl)}</link>
    <description>${escapeXml(rssDescription)}</description>
    <language>${identity.language}</language>
    <generator>QuillStack</generator>
    <lastBuildDate>${new Date(lastBuildDate).toUTCString()}</lastBuildDate>${items}
  </channel>
</rss>`;
}

export function generateSitemapXml(
  siteUrl: string,
  settings: SiteSettings,
  entries: ReturnType<typeof sitemapEntries>,
) {
  const urls = entries.map((entry) => {
    const lastmod = entry.lastmod ? `\n    <lastmod>${entry.lastmod}</lastmod>` : '';
    return `  <url>
    <loc>${escapeXml(siteUrl + entry.path)}</loc>${lastmod}
    <changefreq>${entry.path === '/' ? 'daily' : settings.sitemap?.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>\n`;
}
