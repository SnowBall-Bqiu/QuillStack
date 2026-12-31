import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { publicActivity } from './activity';

test('static feed rechecks current titles, publication, moderation and public keys', () => {
  const articles = [{ slug: 'public', title: 'Current' }];
  const item = {
    slug: 'public',
    title: 'Old',
    views: 2,
    likes: 1,
    author: 'Guest',
    createdAt: '2021-01-01',
    id: 'a',
    body: 'yes',
    secret: 'private',
  };
  const result = publicActivity(
    {
      popular: [item, { ...item, slug: 'withdrawn' }, { ...item, slug: '../untrusted' }],
      recent: [
        item,
        ...['pending', 'rejected', '', false, null].map((status) => ({ ...item, status })),
        { ...item, slug: 'draft' },
      ],
    },
    articles,
  );
  assert.deepEqual(result.popular, [{ ...articles[0], views: 2, likes: 1, comments: 0 }]);
  assert.equal(result.recent.length, 1);
  assert.ok(!JSON.stringify(result).includes('private'));
});

test('static interactions isolate consent and visitor state across content and service changes', async t => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'React', prior);
    else Reflect.deleteProperty(globalThis, 'React');
  });
  const { default: GitHubComments } = await import('../components/site/GitHubComments');
  const { StaticMetrics } = await import('../components/site/Activity');
  const config = {
    comments: 'giscus' as const, repository: 'org/repo', repoId: 'repo',
    category: 'News', categoryId: 'category',
  };
  const post = { kind: 'article' as const, id: 'one', slug: 'old' };
  const widget = GitHubComments({ ...post, config });
  for (const change of [
    { repository: 'org/other' }, { comments: 'utterances' as const }, { categoryId: 'other' },
  ]) {
    assert.notEqual(GitHubComments({ ...post, config: { ...config, ...change } }).key, widget.key);
  }
  const target = { ...post, origin: 'https://community.example' };
  const metrics = StaticMetrics(target)!;
  assert.equal(StaticMetrics({ ...target, slug: 'renamed' })!.key, metrics.key);
  assert.notEqual(StaticMetrics({ ...target, origin: 'https://other.example' })!.key, metrics.key);
  assert.notEqual(StaticMetrics({ ...target, id: 'two' })!.key, metrics.key);
  assert.equal(StaticMetrics({ ...target, origin: '//bad' }), null);
});
