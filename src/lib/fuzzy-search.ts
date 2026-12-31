import Fuse from 'fuse.js';
import { canFuzzySearch, isSearchIndex, searchArticles, type ReaderArticle } from './reader';

const fold = (text?: string) => text?.normalize('NFC').toLowerCase() ?? '';

type SearchPage<T> = { page: number; pageSize: number; total: number; items: T[] };

// A paged index must be complete. If a publication changes the page boundaries
// during the download, let the caller keep its server-side exact matches.
export async function readSearchPages<T extends ReaderArticle>(
  load: (page: number) => Promise<SearchPage<T>>,
) {
  const posts = new Map<string, T>();
  let expected: number | undefined;
  let size: number | undefined;
  for (let page = 1; ; page++) {
    const batch = await load(page);
    expected ??= batch.total;
    size ??= batch.pageSize;
    if (
      batch.page !== page ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      !Number.isSafeInteger(expected) ||
      expected < 0 ||
      batch.total !== expected ||
      batch.pageSize !== size ||
      !isSearchIndex(batch.items) ||
      batch.items.length !== Math.min(size, expected - posts.size)
    )
      throw new Error('Incomplete search index');
    for (const item of batch.items) {
      if (posts.has(item.slug)) throw new Error('Search index changed');
      posts.set(item.slug, item);
    }
    if (posts.size === expected) return Array.from(posts.values());
  }
}

// Keep the original substring ranking, including its slug and tag weights.
// Load this module only on the search page, when approximate matches are needed.
export function searchWithTypos<T extends ReaderArticle>(
  articles: T[],
  query: string,
  sort: 'date' | 'relevance',
) {
  const term = fold(query.trim());
  const exact = searchArticles(articles, term, 'relevance');
  const seen = new Set(exact.map((hit) => hit.article.slug));
  const remaining = articles.filter((post) => !seen.has(post.slug));
  if (remaining.length && canFuzzySearch(term)) {
    const fuse = new Fuse(remaining, {
      keys: [
        { name: 'title', weight: 0.26 },
        { name: 'slug', weight: 0.19 },
        { name: 'tags', weight: 0.17 },
        { name: 'excerpt', weight: 0.22 },
        { name: 'content', weight: 0.16 },
      ],
      getFn(post, path) {
        const key = (Array.isArray(path) ? path[0] : path) as keyof ReaderArticle;
        const value = post[key];
        if (Array.isArray(value)) return value.map(fold);
        return typeof value === 'string' ? fold(value) : '';
      },
      threshold: 0.34,
      ignoreLocation: true,
      includeMatches: true,
      ignoreFieldNorm: true,
    });
    for (const { item: article, matches } of fuse.search(term)) {
      const body = matches?.find((m) => m.key === 'content');
      let snippet = article.excerpt ?? '';
      if (body && article.content && !matches?.some((m) => m.key === 'excerpt')) {
        const content = article.content.normalize('NFC');
        // Fuse returns UTF-16 offsets. Slice the excerpt in code points.
        const offset = body.indices.reduce(
          (best, pair) => (pair[1] - pair[0] > best[1] - best[0] ? pair : best),
          [0, -1],
        )[0];
        const start = Math.max(0, Array.from(fold(content).slice(0, offset)).length - 72);
        const chars = Array.from(content);
        const end = start + 144 + term.length;
        snippet =
          (start ? '…' : '') + chars.slice(start, end).join('') + (end < chars.length ? '…' : '');
      }
      exact.push({ article, snippet, score: 0 });
    }
  }
  if (sort === 'date')
    exact.sort((a, b) => Date.parse(b.article.publishedAt) - Date.parse(a.article.publishedAt));
  return exact.map(({ article, snippet }) => ({ ...article, snippet }));
}
