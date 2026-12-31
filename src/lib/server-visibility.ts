import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { staticRouteValue } from './article-paths';
import { fileStamp } from './file-cache';
import { loadSiteDocument, loadSiteSettings } from './content-config';
import type { SiteDocument, SiteSettings } from './types';

type Publication = { at: number; owner: string };

export function routePublication(doc: SiteDocument, settings: Pick<SiteSettings, 'articleRoutes'>) {
  const map = new Map<string, Publication>();
  const { postId, postSlug, postsId } = settings.articleRoutes;
  for (const group of ['articles', 'pages'] as const) {
    for (const item of doc[group] ?? []) {
      if (item.draft || item.status === 'draft') continue;
      // An address can be reassigned while its previous ISR response is still
      // cached. Only changes to this item's identity should create a new key.
      const owner = createHash('sha256')
        .update(JSON.stringify([item.id, item.slug, item.contentPath, item.publishedAt]))
        .digest('hex').slice(0, 24);
      const publication = { at: Date.parse(item.publishedAt), owner };
      if (group === 'pages') {
        map.set('/pages/' + item.slug, publication);
        continue;
      }
      map.set('/posts/' + item.slug, publication);
      map.set('/og/article-' + item.slug + '.jpg', publication);
      map.set('/reader-assets/article-' + item.slug + '.jpg', publication);
      if (postsId) map.set('/posts/' + item.id, publication);
      if (postId) map.set('/post/' + item.id, publication);
      if (postSlug) map.set('/post/' + item.slug, publication);
    }
  }
  return map;
}

// Public IDs and slugs cannot begin with '~'. The middleware accepts only
// public routes and adds this prefix on the internal request to Next.
export function routeSegment(value: string) {
  const segment = staticRouteValue(value);
  return process.env.QS_NEXT_MODE === 'isr' ? segment.replace(/^~[a-f0-9]{24}~/, '') : segment;
}

let cached: { version: string; routes: Map<string, Publication> } | undefined;

// Check visibility *before* the page cache. A withdrawn post cannot be
// returned from a previously populated ISR entry while Next revalidates it.
export async function routeOwner(pathname: string) {
  let path: string;
  try {
    path = decodeURIComponent(pathname).replace(/\/$/, '');
  } catch {
    return false;
  }
  if (!/^\/(?:posts?|pages)\/|^\/(?:og|reader-assets)\/article-[^/]+\.jpg$/.test(path)) return;
  const versions = await Promise.all(
    ['content/settings.yaml', 'content/sitedoc.yaml'].map(async (name) =>
      fileStamp(await stat(name, { bigint: true })),
    ),
  );
  const version = versions.join('/');
  if (!cached || cached.version !== version) {
    const [doc, settings] = await Promise.all([loadSiteDocument(), loadSiteSettings()]);
    cached = { version, routes: routePublication(doc, settings) };
  }
  const route = cached.routes.get(path);
  return route && route.at <= Date.now() ? route.owner : false;
}
