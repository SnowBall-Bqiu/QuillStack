import type { ArticleLink } from './reader';
import { isPortableArticleRouteSegment } from './article-paths';

export type Counts = { views: number; likes: number; comments: number };
export type Activity = {
  popular: (ArticleLink & Counts)[];
  recent: (ArticleLink & { id: string; author: string; body: string; createdAt: string })[];
};
export function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

// An optional static snapshot uses the same wire format as the public feed.
// Intersect with the current publication set, even when the snapshot is older.
export function publicActivity(source: unknown, articles?: readonly ArticleLink[]): Activity {
  const visible = articles && new Map(articles.map((a) => [a.slug, a.title]));
  const result: Activity = { popular: [], recent: [] };
  if (!source || typeof source !== 'object') return result;
  const data = source as Record<string, unknown>;
  for (const key of ['popular', 'recent'] as const) {
    if (!Array.isArray(data[key])) continue;
    for (const entry of data[key]) {
      if (!entry || typeof entry.slug !== 'string' || !isPortableArticleRouteSegment(entry.slug))
        continue;
      const slug = entry.slug;
      const title = visible ? visible.get(slug) : entry.title;
      if (
        typeof title !== 'string' ||
        !title ||
        entry.draft ||
        (entry.status !== undefined && entry.status !== 'approved')
      )
        continue;
      if (key === 'popular') {
        const views = count(entry.views),
          likes = count(entry.likes),
          comments = count(entry.comments);
        if (views || likes || comments)
          result.popular.push({ slug, title, views, likes, comments });
      } else if (
        typeof entry.body === 'string' &&
        typeof entry.author === 'string' &&
        typeof entry.id === 'string' &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(entry.id) &&
        typeof entry.createdAt === 'string' &&
        Number.isFinite(Date.parse(entry.createdAt))
      ) {
        result.recent.push({
          slug,
          title,
          id: entry.id,
          body: Array.from(entry.body).slice(0, 96).join(''),
          author: Array.from(entry.author).slice(0, 60).join(''),
          createdAt: entry.createdAt,
        });
      }
    }
  }
  const score = (a: Counts) => a.views + a.likes * 3 + a.comments * 2;
  result.popular = result.popular.sort((a, b) => score(b) - score(a)).slice(0, 5);
  result.recent = result.recent
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 5);
  return result;
}
