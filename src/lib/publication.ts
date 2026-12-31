import { isoDateTimeSchema, type ArticleMetadata } from './types';

// The build wrapper supplies one instant to Next workers and all companion scripts.
// ISR always reads the clock, including when Next loads a stale static build
// timestamp from a local environment file after the server has started.
export function publicationTime(
  value = process.env.QS_NEXT_MODE === 'isr' ? undefined : process.env.QS_BUILD_TIME,
): number {
  if (value === undefined) return Date.now();
  if (!isoDateTimeSchema.safeParse(value).success) {
    throw new Error('QS_BUILD_TIME 需要带时区的 ISO 8601 时间');
  }
  return Date.parse(value);
}

export function isPublished(article: ArticleMetadata, now = publicationTime()): boolean {
  return !article.draft && article.status !== 'draft' && Date.parse(article.publishedAt) <= now;
}

// Equal timestamps retain the author's YAML order. Pinning belongs to the list
// view only; changing that order here would change feeds, neighbours and OGs.
export function publishedArticles(articles: readonly ArticleMetadata[], now = publicationTime()) {
  return articles
    .filter((article) => isPublished(article, now))
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}
