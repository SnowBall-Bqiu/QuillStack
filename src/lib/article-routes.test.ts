import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildArticleRouteSegments,
  EMPTY_ARTICLE_ROUTE_SEGMENT,
  ensureStaticArticleRouteSegments,
  getPostArticleRouteSegments,
  getPostsArticleRouteSegments,
} from './article-routes';
import { loadSiteDocument, loadSiteSettings } from './content-config';

test('generates route segments according to the configured aliases', async () => {
  const [siteDoc, settings, postsSegments, postSegments] = await Promise.all([
    loadSiteDocument(),
    loadSiteSettings(),
    getPostsArticleRouteSegments(),
    getPostArticleRouteSegments(),
  ]);

  assert.deepEqual(
    postsSegments,
    buildArticleRouteSegments(siteDoc.articles, {
      includeSlugs: true,
      includeIds: settings.articleRoutes.postsId,
    })
  );
  assert.deepEqual(
    postSegments,
    buildArticleRouteSegments(siteDoc.articles, {
      includeSlugs: settings.articleRoutes.postSlug,
      includeIds: settings.articleRoutes.postId,
    })
  );
  assert.deepEqual(settings.articleRoutes, {
    postsId: false,
    postSlug: false,
    postId: false,
  });
  assert.deepEqual(
    ensureStaticArticleRouteSegments(postSegments),
    [EMPTY_ARTICLE_ROUTE_SEGMENT]
  );
});

test('supports every alias switch independently', () => {
  const articles = [
    { id: '1', slug: 'first' },
    { id: '2', slug: 'second' },
  ];

  assert.deepEqual(
    buildArticleRouteSegments(articles, { includeSlugs: true, includeIds: false }),
    ['first', 'second']
  );
  assert.deepEqual(
    buildArticleRouteSegments(articles, { includeSlugs: false, includeIds: true }),
    ['1', '2']
  );
  assert.deepEqual(
    buildArticleRouteSegments(articles, { includeSlugs: false, includeIds: false }),
    []
  );
  assert.deepEqual(ensureStaticArticleRouteSegments([]), [EMPTY_ARTICLE_ROUTE_SEGMENT]);
});

test('deduplicates an ID that matches its own slug', () => {
  assert.deepEqual(
    buildArticleRouteSegments([{ id: 'same', slug: 'same' }]),
    ['same']
  );
});

test('rejects identifiers that would point to different articles', () => {
  assert.throws(
    () => buildArticleRouteSegments([
      { id: '1', slug: 'first' },
      { id: '2', slug: '1' },
    ]),
    /文章路由标识冲突/
  );
});

test('rejects duplicate slugs across different articles', () => {
  assert.throws(
    () => buildArticleRouteSegments([
      { id: '1', slug: 'same' },
      { id: '2', slug: 'same' },
    ]),
    /文章路由标识冲突/
  );
});

test('rejects duplicate IDs across different articles', () => {
  assert.throws(
    () => buildArticleRouteSegments([
      { id: 'same', slug: 'first' },
      { id: 'same', slug: 'second' },
    ]),
    /文章路由标识冲突/
  );
});

test('rejects case-insensitive route collisions', () => {
  assert.throws(
    () => buildArticleRouteSegments([
      { id: '1', slug: 'First' },
      { id: '2', slug: 'first' },
    ]),
    /文章路由标识冲突/
  );

  assert.throws(
    () => buildArticleRouteSegments([{ id: 'SAME', slug: 'same' }]),
    /文章路由标识冲突/
  );
});
