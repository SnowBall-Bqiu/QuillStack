import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { stringify } from 'yaml';

const buildTime = '2026-05-01T00:00:00Z';
const settings = {
  siteTitle: '文章 & 资料',
  siteDescription: '示例',
  header: {
    title: '示例', bio: '简介', avatarUrl: '/avatar.png', avatarHint: '作者',
    heroImageUrl: '/hero.png', heroImageHint: '封面',
  },
  author: { name: '作者', avatarUrl: '/missing-avatar.png', avatarHint: '作者' },
  footer: {
    text: '', brandName: '', brandDescription: '', madeIn: '',
    socialLinks: [], linkSections: [], legalLinks: [],
  },
  theme: { bodyFont: 'sans-serif', headlineFont: 'sans-serif' },
  categories: [{ id: 'tech', name: '技术', color: '#125588' }],
  navigation: [],
  pagination: { postsPerPage: 1 },
  sitemap: { enabled: true },
  seo: { siteUrl: 'https://example.org/', fallbackOgImage: '/fallback.jpg' },
};

function post(id, attributes = {}) {
  return {
    id, slug: 'post-' + id, title: '标题 ' + id, contentPath: 'content/doc/' + id + '.md',
    excerpt: '测试 ]]> & 摘要', publishedAt: buildTime, tags: ['中文'], categoryId: 'tech',
    ...attributes,
  };
}

test('static generators agree on public content and prune stale derivatives', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'qs-artifacts-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const file = (name) => path.join(cwd, name);
  const read = (name) => readFile(file('public/' + name), 'utf8');
  const writeYaml = (name, data) => writeFile(file('content/' + name + '.yaml'), stringify(data));
  function run(script, offline = false, publicOnly = false) {
    const result = spawnSync(process.execPath, [
      '--import', import.meta.resolve('tsx'), fileURLToPath(new URL(script, import.meta.url)),
    ], { cwd, encoding: 'utf8', env: {
      ...process.env, QS_BUILD_TIME: buildTime,
      QS_OFFLINE_OG: offline ? '1' : '0', QS_PUBLIC_ONLY: publicOnly ? '1' : '0',
    } });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    if (script === 'generate-search.ts') assert.doesNotMatch(result.stderr, /本地图片无法转换/);
    if (script === 'generate-og.tsx') {
      if (offline) {
        assert.match(result.stdout, /QS_OFFLINE_OG=1/);
        assert.doesNotMatch(result.stderr, /分享图资源不可用/);
      } else {
        assert.match(result.stderr, /分享图资源不可用/);
      }
    }
  }
  await mkdir(file('content/doc'), { recursive: true });
  await mkdir(file('public/og'), { recursive: true });
  await writeFile(file('public/og/article-post-draft.jpg'), 'old');
  await sharp({ create: { width: 660, height: 330, channels: 3, background: '#003355' } })
    .png().toFile(file('public/photo.png'));

  const articles = [
    post('draft', { draft: true, pinned: true, tags: ['private-tag'] }),
    post('future', { publishedAt: '2026-05-02T08:00:00+08:00', featured: true }),
    post('first', { imageUrl: '/photo.png', status: 'scheduled', extraField: 'private' }),
    post('second', { updatedAt: buildTime, publishedAt: '2026-04-30T00:00:00Z', pinned: true }),
  ];
  for (const article of articles) {
    await writeFile(file(article.contentPath), article.id + ' **文档** ![封面](/photo.png)');
  }
  await writeYaml('settings', settings);
  await writeYaml('sitedoc', { articles });
  for (const task of ['generate-rss.ts', 'generate-sitemap.ts', 'generate-search.ts', 'generate-og.tsx']) run(task, true);
  for (const name of ['rss.xml', 'sitemap.xml', 'search-index.json']) {
    assert.doesNotMatch(await read(name), /draft|future|private|contentPath/);
  }
  const rss = await read('rss.xml');
  assert.match(rss, /\]\]&gt; &amp; 摘要/);
  assert.match(rss, /Thu, 30 Apr 2026 00:00:00 GMT/);
  assert.ok(rss.indexOf('post-first') < rss.indexOf('post-second'));
  const sitemap = await read('sitemap.xml');
  for (const base of ['', '/category/tech', '/tags/' + encodeURIComponent('中文')]) {
    assert.ok(sitemap.includes('https://example.org' + base + '/page/2</loc>'));
  }
  assert.ok(!sitemap.includes('/page/1'));
  assert.match(sitemap, /<lastmod>2026-05-01T00:00:00.000Z<\/lastmod>/);
  const index = JSON.parse(await read('search-index.json'));
  assert.deepEqual(index.map(({ id }) => id), ['first', 'second']);
  assert.equal(index[0].content, 'first 文档');
  assert.match(index[0].imageSrcSet, /480w, .*660w/);
  const manifest = JSON.parse(await readFile(file('_qs/images.json'), 'utf8'));
  assert.equal(manifest.first.inline['/photo.png'].width, 660);
  const cards = (await readdir(file('public/og'))).filter((name) => name.startsWith('article-'));
  assert.deepEqual(cards.sort(), ['article-post-first.jpg', 'article-post-second.jpg']);
  const { width, height, format } = await sharp(file('public/og/' + cards[0])).metadata();
  assert.deepEqual([width, height, format], [1200, 630, 'jpeg']);

  await writeYaml('settings', {
    ...settings, seo: { ...settings.seo, rss: { enabled: false } }, sitemap: { enabled: false },
  });
  await writeYaml('sitedoc', { articles: articles.slice(0, 2) });
  // A development refresh or a build still awaiting verification cannot
  // withdraw the feeds from the previous, already deployed directory.
  for (const [task, name] of [['generate-rss.ts', 'rss.xml'], ['generate-sitemap.ts', 'sitemap.xml']]) {
    run(task, true, true);
    await assert.rejects(read(name), { code: 'ENOENT' });
    assert.equal(await readFile(file('out/' + name), 'utf8'), name === 'rss.xml' ? rss : sitemap);
  }
  for (const task of ['generate-rss.ts', 'generate-sitemap.ts', 'generate-search.ts', 'generate-og.tsx']) run(task);
  for (const root of ['public', 'out']) {
    for (const name of ['rss.xml', 'sitemap.xml']) {
      await assert.rejects(readFile(file(root + '/' + name)), { code: 'ENOENT' });
    }
  }
  assert.deepEqual(JSON.parse(await read('search-index.json')), []);
  assert.deepEqual(await readdir(file('public/_qs-images')), []);
  assert.ok(!(await readdir(file('public/og'))).some((name) => name.startsWith('article-')));
});
