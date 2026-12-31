import { effectiveModified } from './reader-locale';
import { readerCategories, tagPath } from './taxonomy';
import { tagAliases } from './tag-aliases';
import { buildCanonicalArticlePath } from './article-paths';
import type { ArticleMetadata, SiteSettings } from './types';

export function escapeXml(value: string): string {
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function sitemapEntries(articles: readonly ArticleMetadata[], settings: SiteSettings, pages: readonly ArticleMetadata[] = []) {
  const entries: { path: string; priority: number; lastmod?: string }[] = [];
  const addList = (base: string, count: number, priority: number) => {
    entries.push({ path: base || '/', priority });
    const pages = Math.ceil(count / settings.pagination.postsPerPage);
    for (let page = 2; page <= pages; page++) {
      entries.push({ path: `${base}/page/${page}`, priority: 0.5 });
    }
  };
  addList('', articles.length, 1);
  for (const path of ['/category', '/tags', '/archives', '/about', '/friends']) {
    entries.push({ path, priority: 0.7 });
  }
  const tagCounts = new Map<string, number>();
  const categoryCounts = new Map<string, number>();
  for (const { categoryId, tags } of articles) {
    if (categoryId) categoryCounts.set(categoryId, (categoryCounts.get(categoryId) ?? 0) + 1);
    for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  }
  for (const { id } of readerCategories(settings.categories, categoryCounts.keys())) {
    addList('/category/' + encodeURIComponent(id), categoryCounts.get(id) ?? 0, 0.6);
  }
  const aliases = tagAliases(tagCounts.keys());
  for (const [tag, count] of tagCounts) addList(tagPath(tag, aliases), count, 0.6);
  for (const article of articles) {
    entries.push({
      path: buildCanonicalArticlePath(article.slug),
      priority: settings.sitemap?.priority ?? 0.7,
      lastmod: new Date(effectiveModified(article)).toISOString(),
    });
  }
  for (const page of pages) {
    entries.push({ path:'/pages/' + encodeURIComponent(page.slug), priority:0.7,
      lastmod:new Date(effectiveModified(page)).toISOString() });
  }
  return entries;
}
