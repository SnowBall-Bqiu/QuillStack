import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ArticleMetadata, FriendLinkSettings, SiteDocument, SiteSettings } from './types';
import { loadFriendLinks, loadSiteDocument, loadSiteSettings } from './content-config';
import { resolveArticleContentPath } from './article-content';
import { fileStamp, readSource, mapBounded } from './file-cache';
import { publishedArticles } from './publication';
import { imageManifestPath, readImageManifest, type ArticleImages } from './image-variants';

/** A revision covers metadata, settings and image mappings. Body reads remain
 * live unless the provider explicitly declares a frozen build snapshot. */
export interface ContentSource {
  settings(): Promise<SiteSettings>;
  document(): Promise<SiteDocument>;
  friends(): Promise<FriendLinkSettings>;
  body(item: ArticleMetadata): Promise<string>;
  about?(): Promise<string | undefined>;
  images?(): Promise<Record<string, ArticleImages>>;
  revision?(): Promise<string>;
  // An export also depends on the bodies, About page and friend list.
  exportRevision?(now: number): Promise<string>;
  frozen?(): boolean;
}

async function localRevision() {
  const names = ['content/sitedoc.yaml', 'content/settings.yaml'];
  if (process.env.QS_NEXT_MODE !== 'isr') names.push(imageManifestPath());
  return versionOf(names);
}

async function versionOf(names: string[]) {
  const stamps = await mapBounded(names, 16, async (file) => {
    try {
      return fileStamp(await stat(file, { bigint: true }));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      throw error;
    }
  });
  return JSON.stringify([process.cwd(), ...stamps]);
}

export const localContentSource: ContentSource = {
  settings: loadSiteSettings,
  document: loadSiteDocument,
  friends: loadFriendLinks,
  images: readImageManifest,
  revision: localRevision,
  async exportRevision(now) {
    const doc = await loadSiteDocument();
    const entries = publishedArticles([...doc.articles, ...(doc.pages ?? [])], now);
    return versionOf([
      'content/sitedoc.yaml',
      'content/settings.yaml',
      'content/friends.yaml',
      'content/about.md',
      ...entries.map((item) => resolveArticleContentPath(item.contentPath)),
    ]);
  },
  frozen: () =>
    process.env.QS_NEXT_MODE !== 'isr' &&
    process.env.NODE_ENV === 'production' &&
    !!process.env.QS_BUILD_TIME,
  async body(article) {
    try {
      return await readSource(resolveArticleContentPath(article.contentPath));
    } catch (error) {
      throw new Error('文章 ' + article.id + ' 正文读取失败：' + article.contentPath, {
        cause: error,
      });
    }
  },
  async about() {
    try {
      return await readFile(path.resolve('content', 'about.md'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  },
};

export function articleLookup<T extends { id: string; slug: string }>(articles: readonly T[]) {
  const index = new Map<string, T>();
  for (const article of articles) {
    index.set(article.id, article);
    index.set(article.slug, article);
  }
  return (key: string) => index.get(key);
}
