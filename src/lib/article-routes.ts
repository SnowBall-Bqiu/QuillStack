import type { Article } from './types';
import { loadSiteDocument, loadSiteSettings } from './content-config';
import { normalizeArticleRouteSegment } from './article-paths';
import { publishedArticles } from './publication';

type ArticleRouteIdentity = Pick<Article, 'id' | 'slug'>;
type ArticleRouteSegmentOptions = {
  includeIds?: boolean;
  includeSlugs?: boolean;
};

export const EMPTY_ARTICLE_ROUTE_SEGMENT = '__quillstack_empty_article_route__';

export function ensureStaticArticleRouteSegments(segments: string[]): string[] {
  return segments.length > 0 ? segments : [EMPTY_ARTICLE_ROUTE_SEGMENT];
}

export function buildArticleRouteSegments(
  articles: ArticleRouteIdentity[],
  {
    includeIds = true,
    includeSlugs = true,
  }: ArticleRouteSegmentOptions = {}
): string[] {
  const segmentOwners = new Map<string, { articleIndex: number; segment: string }>();

  articles.forEach((article, articleIndex) => {
    const segments = [
      ...(includeSlugs ? [article.slug] : []),
      ...(includeIds ? [article.id] : []),
    ];

    for (const segment of segments) {
      const routeKey = normalizeArticleRouteSegment(segment);
      const existingOwner = segmentOwners.get(routeKey);

      if (
        existingOwner &&
        (existingOwner.articleIndex !== articleIndex || existingOwner.segment !== segment)
      ) {
        throw new Error(
          `文章路由标识冲突："${segment}" 与 "${existingOwner.segment}" 在静态路由中无法区分`
        );
      }

      segmentOwners.set(routeKey, { articleIndex, segment });
    }
  });

  return Array.from(segmentOwners.values(), ({ segment }) => segment);
}

export async function getPostsArticleRouteSegments(): Promise<string[]> {
  const [siteDoc, settings] = await Promise.all([loadSiteDocument(), loadSiteSettings()]);

  return buildArticleRouteSegments(publishedArticles(siteDoc.articles), {
    includeSlugs: true,
    includeIds: settings.articleRoutes.postsId,
  });
}

export async function getPostArticleRouteSegments(): Promise<string[]> {
  const [siteDoc, settings] = await Promise.all([loadSiteDocument(), loadSiteSettings()]);

  return buildArticleRouteSegments(publishedArticles(siteDoc.articles), {
    includeSlugs: settings.articleRoutes.postSlug,
    includeIds: settings.articleRoutes.postId,
  });
}
