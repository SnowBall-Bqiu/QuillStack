import assert from 'node:assert/strict';
import test from 'node:test';
import { publishedArticles, publicationTime } from './publication';
import { articleMetadataSchema, siteDocSchema, type ArticleMetadata } from './types';
import { getReadingLinks } from './reader';
import { summarizeArticle } from './data';
import { staticRouteValue } from './article-paths';
import { sitemapEntries } from './discovery';
import type { SiteSettings } from './types';

const instant = '2026-05-03T04:00:00Z';
const now = publicationTime(instant);

test('Unicode pages and tags keep their canonical paths through static export',()=>{
  const posts=[article('one',{slug:'更新日志',tags:['静态 导出']})];
  const pages=[article('one',{slug:'作品集'}),article('two',{slug:'隐藏页面',draft:true})];
  const settings={pagination:{postsPerPage:10},categories:[]} as unknown as SiteSettings;
  const entries=sitemapEntries(posts,settings,publishedArticles(pages,now)).map(item=>item.path);
  for(const path of ['/posts/更新日志','/tags/静态 导出','/pages/作品集']){
    assert.equal(entries.filter(p=>staticRouteValue(p)===path).length,1);
  }
  assert.ok(!entries.some(p=>staticRouteValue(p).includes('隐藏页面')));
  assert.equal(staticRouteValue('100%'),'100%');
});

function article(id: string, fields: Partial<ArticleMetadata> = {}): ArticleMetadata {
  return articleMetadataSchema.parse({
    id,
    slug: `article-${id}`,
    title: `文章 ${id}`,
    excerpt: '摘要',
    contentPath: `content/doc/${id}.md`,
    publishedAt: instant,
    ...fields,
  });
}

test('a single inclusive publication boundary works across offsets and flags', () => {
  const batch = [
    article('old', { publishedAt: '2026-05-02T12:00:00+08:00', pinned: true }),
    article('one', { status: 'scheduled', publishedAt: '2026-05-03T12:00:00+08:00' }),
    article('two'),
    article('three', { status: 'draft', featured: true }),
    article('four', { status: 'published', draft: true, pinned: true }),
    article('five', { status: 'published', publishedAt: '2026-05-03T04:00:00.001Z' }),
  ];
  const ids = (time: number) => publishedArticles(batch, time).map(({ id }) => id);
  assert.deepEqual(ids(now - 1), ['old']);
  assert.deepEqual(ids(now), ['one', 'two', 'old']);
  assert.deepEqual(ids(now + 1), ['five', 'one', 'two', 'old']);
  assert.equal(batch[0].id, 'old');
  assert.throws(() => publicationTime('2026-05-03T04:00:00'), /QS_BUILD_TIME/);
});

test('an inherited static timestamp cannot freeze publication on a running ISR server', () => {
  const { QS_NEXT_MODE: mode, QS_BUILD_TIME: time } = process.env;
  try {
    process.env.QS_BUILD_TIME = '2020-01-01T00:00:00Z';
    process.env.QS_NEXT_MODE = 'static';
    assert.equal(publicationTime(), Date.parse(process.env.QS_BUILD_TIME));
    process.env.QS_NEXT_MODE = 'isr';
    const start = Date.now();
    assert.ok(publicationTime() >= start);
    assert.equal(publicationTime(instant), now);
  } finally {
    if (mode === undefined) delete process.env.QS_NEXT_MODE;
    else process.env.QS_NEXT_MODE = mode;
    if (time === undefined) delete process.env.QS_BUILD_TIME;
    else process.env.QS_BUILD_TIME = time;
  }
});

test('public summaries never include source paths, private extensions or raw bodies', () => {
  const source = article('one', {
    pinned: true, featured: true, draft: false, status: 'published',
    tags: ['AI', 'AI'], notes: 'private', content: 'private',
  });
  assert.equal(source.notes, 'private');
  const summary = summarizeArticle(source, 'body');
  for (const key of ['contentPath', 'content', 'draft', 'status', 'notes']) {
    assert.equal(key in summary, false);
  }
  assert.equal(summary.pinned, true);
  assert.equal(summary.featured, true);
  assert.deepEqual(summary.tags, ['AI']);
});

test('invalid editorial flags and unsafe tag paths are rejected', () => {
  for (const field of ['pinned', 'featured', 'draft', 'status']) {
    assert.throws(() => article('one', { [field]: 'not-a-valid-value' }));
  }
  assert.throws(() => article('one', { tags: ['a/b'] }));
});

test('series navigation uses only public articles and the same ordering as the CMS', () => {
  const batch = [
    article('late', { series: '手记', publishedAt: '2020-01-01T00:00:00Z' }),
    article('second', { series: '手记', seriesOrder: 2, publishedAt: '2021-01-01T00:00:00Z' }),
    article('later', { series: '手记', publishedAt: '2021-01-01T00:00:00Z' }),
    article('first', { series: ' 手记 ', seriesOrder: 1 }),
    article('secret', { series: '手记', draft: true }),
    article('future', { series: '手记', publishedAt: '2999-01-01T00:00:00Z' }),
    article('other', { series: '其他' }),
  ];
  const posts = publishedArticles(batch, now).map(item => summarizeArticle(item, '正文'));
  const first = posts.find(item => item.slug === 'article-first')!;
  assert.deepEqual(getReadingLinks(first, posts).seriesLinks,
    ['first','second','late','later'].map(id => ({ title:'文章 ' + id, slug:'article-' + id })));
  assert.equal(getReadingLinks(article('plain'), posts).seriesLinks, undefined);
  for (const seriesOrder of [0, -1, 1.5, 1_000_001]) {
    assert.throws(() => article('invalid', { series:'手记', seriesOrder }));
  }
  assert.throws(() => siteDocSchema.parse({ articles:[article('invalid', { seriesOrder:1 })] }));
});
