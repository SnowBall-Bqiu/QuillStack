import assert from 'node:assert/strict';
import test from 'node:test';
import { routePublication } from './server-visibility';
import { siteDocSchema } from './types';

test('runtime gates apply route flags, draft state and scheduling before a cache hit', () => {
  const post = {
    id: 'id',
    slug: '公开',
    publishedAt: '2024-01-01T00:00:00Z',
    title: 'demo',
    contentPath: 'content/a.md',
    excerpt: '',
  };
  const doc = siteDocSchema.parse({
    articles: [
      post,
      { ...post, id: 'd', slug: 'hidden', status: 'draft', contentPath: 'content/d.md' },
    ],
    pages: [
      {
        ...post,
        id: 'p',
        slug: 'later',
        publishedAt: '2999-01-01T00:00:00Z',
        contentPath: 'content/p.md',
      },
    ],
  });
  const settings = { articleRoutes: { postsId: false, postId: true, postSlug: false } };
  const routes = routePublication(doc, settings);
  assert.ok(routes.has('/post/id') && routes.has('/posts/公开'));
  assert.ok(!routes.has('/posts/id') && !routes.has('/post/公开'));
  assert.ok(routes.get('/pages/later')!.at > Date.now());
  assert.ok(!routes.has('/posts/hidden') && !routes.has('/og/article-hidden.jpg'));
  const owner = routes.get('/posts/公开')!.owner;
  assert.equal(routes.get('/post/id')!.owner, owner);
  assert.equal(routes.get('/og/article-公开.jpg')!.owner, owner);
  const replacement = structuredClone(doc);
  replacement.articles[0].title = 'Edited';
  assert.equal(routePublication(replacement, settings).get('/posts/公开')!.owner, owner);
  replacement.articles[0].id = 'another';
  assert.notEqual(routePublication(replacement, settings).get('/posts/公开')!.owner, owner);
});
