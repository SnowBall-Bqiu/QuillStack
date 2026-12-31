import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SiteSettings } from './types';
import { readSearchPages, searchWithTypos } from './fuzzy-search';
import { isSearchIndex, needsFuzzySearch, searchPageUrl, searchMode, canFuzzySearch } from './reader';

const articles = [
  { title: 'QuillStack', slug: 'intro', publishedAt: '2026-01-01' },
  { title: '系列', excerpt: 'QuillStation', slug: 'guide', publishedAt: '2026-02-01' },
  {
    title: '教程',
    content: '🖋'.repeat(140) + '基本配置详解 QuillStack',
    slug: 'notes',
    publishedAt: '2026-03-01',
  },
];
test('Fuse matches misspellings across all visible fields and preserves exact and date ordering', () => {
  assert.equal(searchWithTypos(articles, ' QuillStak ', 'relevance')[0].slug, 'intro');
  assert.equal(searchWithTypos(articles, 'QUILLSTATON', 'relevance')[0].slug, 'guide');
  const [body] = searchWithTypos(articles, '基本配制详解', 'relevance');
  assert.match(body.snippet, /基本配置详解/);
  assert.ok(!body.snippet.includes('\ufffd'));
  assert.equal(searchWithTypos(articles, 'QuillStack', 'date')[0].slug, 'notes');
  assert.deepEqual(
    searchWithTypos(articles, 'QuillStack', 'relevance')
      .slice(0, 2)
      .map((a) => a.slug),
    ['intro', 'notes'],
  );
  assert.deepEqual(searchWithTypos(articles, ' ', 'relevance'), []);
});
test('short and very long terms stay exact and the match mode survives paging', () => {
  assert.equal(canFuzzySearch('🖋a'), false);
  assert.equal(canFuzzySearch('问答记录'), true);
  assert.equal(canFuzzySearch('x'.repeat(33)), false);
  assert.equal(searchMode('invalid'), 'auto');
  assert.equal(
    searchPageUrl('a b', 'date', 3, 'fuzzy'),
    '/search?q=a+b&sort=date&page=3&match=fuzzy',
  );
});

test('both readers skip optional fuzzy downloads for exact hits, invalid indexes can be retried', () => {
  assert.equal(needsFuzzySearch('QuillStack', 'auto', 3), false);
  assert.equal(needsFuzzySearch('QuillStack', 'exact', 0), false);
  assert.equal(needsFuzzySearch('QuillStak', 'auto', 0), true);
  assert.equal(needsFuzzySearch('QuillStack', 'fuzzy', 3), true);
  assert.equal(needsFuzzySearch('ab', 'fuzzy', 1), false);
  assert.ok(isSearchIndex([]));
  assert.ok(isSearchIndex(articles));
  for (const invalid of [[null], [{}], [{ ...articles[0], tags: [4] }], [{ ...articles[1], content: {} }]]) {
    assert.equal(isSearchIndex(invalid), false);
  }
});

test('CMS fuzzy search reads all pages and rejects truncated, repeated or inconsistent results', async () => {
  const batch = (page: number) => ({
    page,
    pageSize: 2,
    total: articles.length,
    items: articles.slice((page - 1) * 2, page * 2),
  });
  const requests: number[] = [];
  const posts = await readSearchPages(async page => {
    requests.push(page);
    return batch(page);
  });
  assert.deepEqual(requests, [1, 2]);
  assert.deepEqual(posts, articles);
  assert.deepEqual(await readSearchPages(async () => ({ ...batch(1), total: 0, items: [] })), []);
  for (const broken of [
    { ...batch(2), items: [] },
    { ...batch(2), page: 1 },
    { ...batch(2), total: 4 },
    { ...batch(2), pageSize: 0 },
    { ...batch(2), items: [articles[0]] },
  ]) {
    await assert.rejects(readSearchPages(async page => page === 1 ? batch(page) : broken), /index/i);
  }
});

test('a failed optional matcher keeps exact cards and their paging, with retry and exact-only links', async t => {
  // The CLI test transpiler uses the classic JSX runtime for these Next components.
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'React', prior);
    else Reflect.deleteProperty(globalThis, 'React');
  });
  const { default: SearchView } = await import('../components/site/SearchView');
  const html = renderToStaticMarkup(React.createElement(SearchView, {
    settings: { theme: {} } as SiteSettings,
    query: 'QuillStack',
    mode: 'fuzzy',
    approximate: true,
    approximateFailed: true,
    articles: articles.slice(0, 1),
    current: 1,
    pageSize: 1,
    total: 2,
    onRetry: () => {},
  }));
  assert.match(html, /data-article-slug="intro"/);
  assert.match(html, /重试近似匹配/);
  assert.match(html, /match=exact/);
  assert.match(html, /page=2&amp;match=fuzzy/);
  assert.doesNotMatch(html, /已包含近似匹配|暂时无法加载搜索索引/);
});
