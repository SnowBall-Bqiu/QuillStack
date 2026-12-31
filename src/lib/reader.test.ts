import assert from 'node:assert/strict';
import test from 'node:test';
import { archiveGroups, getReadingLinks, homeOrder, recentUpdates, searchArticles, searchPageUrl, tagCounts, type ReaderArticle } from './reader';
import { renderMarkdown } from './render-markdown';

test('search pagination preserves the query and sort on a directly loadable route', () => {
  assert.equal(searchPageUrl('e', 'date', 2), '/search?q=e&sort=date&page=2');
  assert.equal(searchPageUrl('C++ & Rust', 'relevance', 1), '/search?q=C%2B%2B+%26+Rust&sort=relevance');
});

const category = { id: 'dev', name: '开发' };
const posts: ReaderArticle[] = [
  { title: '新文章', slug: 'new', publishedAt: '2026-01-01T00:30:00+08:00', category },
  { title: '教程', slug: 'tutorial', publishedAt: '2025-12-01T00:00:00Z', tags: ['主题', '主题'], category },
  { title: '复习笔记', slug: 'notes', publishedAt: '2025-12-01T00:00:00Z', category },
  { title: '早期记录', slug: 'older', publishedAt: '2024-10-03T12:00:00Z', updatedAt: '2026-03-02T00:00:00Z', pinned: true, tags: ['主题'] },
];

test('home pinning and recent updates do not reorder the archive or reading links', () => {
  assert.deepEqual(homeOrder(posts).map(a => a.slug), ['older', 'new', 'tutorial', 'notes']);
  assert.deepEqual(recentUpdates(posts), [posts[3]]);
  assert.deepEqual([...archiveGroups(posts).keys()], ['2026', '2025', '2024']);
  assert.equal(archiveGroups(posts).get('2025')?.get('12')?.length, 2);
  assert.equal(getReadingLinks(posts[0], posts).next, undefined);
  assert.equal(getReadingLinks(posts[3], posts).previous, undefined);
  const links = getReadingLinks(posts[1], posts);
  assert.equal(links.previous?.slug, 'notes');
  assert.equal(links.next?.slug, 'new');
});

test('related posts prefer shared tags then categories and skip duplicates', () => {
  const links = getReadingLinks(posts[1], [...posts, posts[3]]);
  assert.deepEqual(links.related.map(a => a.slug), ['older', 'new', 'notes']);
  assert.deepEqual(tagCounts(posts), [['主题', 2]]);
  assert.deepEqual(getReadingLinks(posts[0], [posts[0], posts[3]]).related, []);
});

test('search ranks Chinese titles and body matches separately; date mode restores order', () => {
  const indexed = [{ ...posts[0], content: '目录和教程' }, posts[1]];
  assert.deepEqual(searchArticles(indexed, ' 教程 ', 'relevance').map(a => a.article.slug), ['tutorial', 'new']);
  const byDate = searchArticles(indexed, '教程', 'date');
  assert.equal(byDate[0].snippet, '目录和教程');
  assert.equal(searchArticles(indexed, 'TUTORIAL', 'relevance').length, 1);
  assert.deepEqual(searchArticles(indexed, ' ', 'relevance'), []);
});

test('heading ids match rendered headings, including duplicate labels and explicit suffixes', () => {
  const { headings, html } = renderMarkdown('## 环境要求\n\n## 环境要求-2\n\n### 环境要求\n\n### 二、Docker部署');
  assert.deepEqual(headings.map(h => h.id), ['环境要求', '环境要求-2', '环境要求-3', '二docker部署']);
  for (const heading of headings) assert.ok(html.includes('id="' + heading.id + '"'));
  assert.deepEqual(renderMarkdown('普通段落').headings, []);
});

test('syntax highlighting keeps source text and whitespace; unknown languages are escaped', () => {
  const fence = '```';
  for (const [language, content] of [
    ['bash', '  echo hello\n    echo world'],
    ['yaml', '  key: true'],
    ['json', '  { "ok": true }'],
    ['', '    <hello>'],
    ['undefined-example', '  <hello>'],
  ]) {
    const { html } = renderMarkdown([fence + language, content, fence].join('\n'));
    const raw = html.match(/<code class="hljs">([\s\S]*?)<\/code>/)?.[1];
    assert.ok(raw);
    assert.equal(raw.replace(/<\/?span[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#x27;/g, "'"), content);
    if (language && language !== 'undefined-example') assert.match(raw, /class="hljs-/);
  }
});

test('static local pictures preserve the original, remote images remain lazy', () => {
  const { html } = renderMarkdown('![本地](/local.jpg)\n\n![远程](https://example.com/a.jpg)', {
    '/local.jpg': { srcSet: '/local.webp 480w', width: 500, height: 400 },
  });
  assert.match(html, /<source type="image\/webp"[^>]+srcset="\/local.webp 480w"/);
  assert.match(html, /<img [^>]+src="\/local.jpg"/);
  assert.match(html, /<img loading="lazy"[^>]+src="https:\/\/example.com\/a.jpg"/);
});

test('admonitions and embedded video still render alongside normal markdown', () => {
  const { html } = renderMarkdown('# 第一节\n\n> [!TIP]\n> 说明文字\n\n@[bilibili](https://www.bilibili.com/video/BVABC123)');
  assert.match(html, /id="第一节"/);
  assert.match(html, /data-admonition-type="tip"/);
  assert.match(html, /player\.bilibili\.com\/player\.html\?bvid=BVABC123/);
});
