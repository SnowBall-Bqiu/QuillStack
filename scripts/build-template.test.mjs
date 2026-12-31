import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import { parse, stringify } from 'yaml';
import { buildTemplate } from './build-template.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('static template contains a self-contained build and no site or CMS data', async (t) => {
  const files = unzipSync(await buildTemplate());
  const names = Object.keys(files);
  assert.deepEqual(names, [...names].sort(), 'template order must be independent of the filesystem');
  for (const name of names) {
    assert.doesNotMatch(name, /(^|\/)(?:\.env[^/]*|\.agents|\.git|\.next|node_modules|cms-web|services|content|public|out|dist|_qs)(\/|$)/);
    assert.doesNotMatch(name, /\.test\.|\.pem$|\.key$|\.log$|\.db$|\.bak$/);
    assert.ok(!path.isAbsolute(name) && !name.split('/').includes('..'));
  }
  const pkg = JSON.parse(strFromU8(files['package.json']));
  const lock = JSON.parse(strFromU8(files['package-lock.json']));
  assert.equal(strFromU8(files.VERSION).trim(), pkg.version);
  assert.match(strFromU8(files.LICENSE), /GNU AFFERO GENERAL PUBLIC LICENSE/);
  assert.match(strFromU8(files['next-env.d.ts']), /reference types="next"/);
  assert.doesNotMatch(strFromU8(files['next-env.d.ts']), /reference path="\.\/\.next/);
  assert.deepEqual(pkg.dependencies, lock.packages[''].dependencies);
  assert.deepEqual(pkg.devDependencies, lock.packages[''].devDependencies);
  assert.equal(pkg.scripts.build, 'node scripts/build.mjs');
  assert.equal(pkg.scripts.start, 'node scripts/preview.mjs');
  assert.doesNotMatch(JSON.stringify(pkg.scripts), /cms|genkit|build-template/);
  assert.doesNotMatch(strFromU8(files['scripts/build.mjs']), /cms/i);
  for (const name of ['src/app/(site)/posts/[slug]/page.tsx', 'src/components/site/ArticleReader.tsx',
    'src/lib/publication.ts', 'src/lib/render-markdown.ts','src/lib/article-epub.ts',
    'src/lib/umami-config.ts', 'src/lib/umami-options.mjs', 'src/lib/umami-tracker.ts', 'scripts/generate-static.mjs',
    'src/lib/static-output.ts',
    'src/app/site-icon.ico','src/app/not-found.tsx', 'scripts/offline-og.ts', 'next.config.ts']) {
    assert.ok(files[name], name);
  }
  for (const cmd of Object.values(pkg.scripts)) {
    for (const match of cmd.matchAll(/scripts\/[\w.-]+/g)) assert.ok(files[match[0]], match[0]);
  }

  // Extract into a disposable directory. Borrow the local dependency installation
  // for this offline smoke test; never scaffold into the user's real content.
  const cwd = await mkdtemp(path.join(tmpdir(), 'qs-static-template-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [name, bytes] of Object.entries(files)) {
    const target = path.join(cwd, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  await mkdir(path.join(cwd, 'content'));
  await mkdir(path.join(cwd, 'public'));
  const index = path.join(cwd, 'content/sitedoc.yaml');
  await writeFile(index, '# 原有注释\narticles: []\n');
  const { preview: serve } = await import(pathToFileURL(path.join(cwd, 'scripts/preview.mjs')).href);
  assert.equal(typeof serve, 'function');
  const { verifyDeployment } = await import(pathToFileURL(path.join(cwd, 'scripts/verify-deployment.mjs')).href);
  assert.equal(typeof verifyDeployment, 'function');
  const avatar = { avatarUrl: '/sample.png', avatarHint: '示例' };
  await writeFile(path.join(cwd, 'content/settings.yaml'), stringify({
    siteTitle: '示例', siteDescription: '简介', navigation: [], categories: [],
    header: { ...avatar, title: '示例', bio: '', heroImageUrl: '/hero.png', heroImageHint: '' },
    author: { ...avatar, name: '作者' },
    footer: { text: '', brandName: '', brandDescription: '', madeIn: '', socialLinks: [], linkSections: [], legalLinks: [] },
    theme: { bodyFont: 'sans-serif', headlineFont: 'sans-serif' }, pagination: { postsPerPage: 10 },
    seo: { siteUrl: 'https://example.org/', fallbackOgImage: '/sample.png' },
  }));
  await writeFile(path.join(cwd, 'content/friends.yaml'), stringify({
    description: '', links: [], applyInfo: { title: '', description: '', email: 'sample@example.org' },
  }));
  const env = { ...process.env, NODE_PATH: path.join(root, 'node_modules') };
  const loader = ['--import', import.meta.resolve('tsx')];
  function run(script, ...args) {
    return spawnSync(process.execPath, [...loader, 'scripts/' + script, ...args], { cwd, env, encoding: 'utf8' });
  }
  const args = ['new-post.ts', '--title', '草稿与预览', '--slug', 'sample', '--id', '018'];
  await writeFile(index + '.publish-lock', 'held');
  const locked = run(...args);
  assert.notEqual(locked.status, 0);
  assert.match(locked.stderr, /索引已锁定/);
  assert.equal(await readFile(index, 'utf8'), '# 原有注释\narticles: []\n');
  assert.equal(await readFile(index + '.publish-lock', 'utf8'), 'held');
  await rm(index + '.publish-lock');
  const aliased = 'articles: &all []\ncustom: *all\n';
  await writeFile(index, aliased);
  const shared = run(...args);
  assert.notEqual(shared.status, 0);
  assert.match(shared.stderr, /无损更新/);
  assert.equal(await readFile(index, 'utf8'), aliased);
  assert.deepEqual((await readdir(path.dirname(index))).sort(), ['friends.yaml', 'settings.yaml', 'sitedoc.yaml']);
  await writeFile(index, '\uFEFF# 原有注释\r\narticles: []\r\n');
  const created = run(...args);
  assert.equal(created.status, 0, created.stderr);
  const original = await readFile(index, 'utf8');
  assert.ok(original.startsWith('\uFEFF# 原有注释\r\n'));
  const [article] = parse(original).articles;
  assert.equal(article.id, '018');
  assert.equal(article.draft, true);
  const body = path.join(cwd, article.contentPath);
  const publish = ['publication.ts', 'status', 'sample', 'published'];
  assert.notEqual(run(...publish).status, 0);
  assert.equal(await readFile(index, 'utf8'), original);
  await writeFile(body, '## 预览标题\n\n**保留正文**');
  assert.notEqual(run(...args).status, 0);
  assert.equal(await readFile(index, 'utf8'), original);
  const validation = run('validate-content-config.ts');
  assert.equal(validation.status, 0, validation.stderr);
  const search = run('generate-search.ts');
  assert.equal(search.status, 0, search.stderr);
  assert.equal(await readFile(path.join(cwd, 'public/search-index.json'), 'utf8'), '[]');

  const preview = run('preview-draft.ts', 'sample', '--stdout');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /<strong>保留正文<\/strong>/);
  assert.equal(await readFile(path.join(cwd, 'public/search-index.json'), 'utf8'), '[]');
  assert.equal(run(...publish, '--dry-run').status, 0);
  assert.equal(await readFile(index, 'utf8'), original);
  const published = run(...publish);
  assert.equal(published.status, 0, published.stderr);
  assert.equal(parse(await readFile(index, 'utf8')).articles[0].status, 'published');
  assert.equal(await readFile(body, 'utf8'), '## 预览标题\n\n**保留正文**');
});

test('legacy UTF-8 snapshots produce a public, portable project without overwriting input', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'qs-convert-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const convert = (...args) => spawnSync(process.execPath, [
    '--import', import.meta.resolve('tsx'), path.join(root, 'scripts/convert-source.ts'),
    '--from', 'json', '--input', 'source.json', '--output', ...args,
  ], { cwd, encoding: 'utf8' });
  const portrait = { avatarUrl: '/sample.png', avatarHint: '示例' };
  const publicServices = {
    umamiEnabled: false, umamiWebsiteId: '45fab172-9621-4c6b-9059-9464673a3af2',
    umamiHostUrl: '/metrics', umamiScriptUrl: '/metrics/u.js', umamiEvents: true,
  };
  const entry = {
    id: 'one', slug: 'one', title: '标题', excerpt: '', publishedAt: '2022-01-01T00:00:00Z',
    content: '## 章节\r\n\r\n![原插图](/images/test.png)\r\n', contentPath: '../../outside.md',
  };
  const input = '\uFEFF' + JSON.stringify({
    version: 1,
    settings: {
      siteTitle: '示例', siteDescription: '', navigation: [], categories: [],
      header: { ...portrait, title: '示例', bio: '', heroImageUrl: '/hero.png', heroImageHint: '' },
      author: { ...portrait, name: '作者' },
      footer: { text: '', brandName: '', brandDescription: '', madeIn: '', socialLinks: [], linkSections: [], legalLinks: [] },
      theme: { bodyFont: 'sans-serif', headlineFont: 'sans-serif' }, pagination: { postsPerPage: 10 },
      seo: { siteUrl: 'https://example.org/' },
      readerServices: { ...publicServices, token: 'private-value' },
    },
    friends: { description: '', links: [], applyInfo: { title: '', description: '', email: 'sample@example.org' } },
    articles: [entry, { ...entry, draft: true, id: 'draft', slug: 'draft', content: 'private-value' }],
    pages: [{ ...entry, content: '说明页', pageTemplate: 'docs' }],
    about: '关于本站',
  });
  const source = path.join(cwd, 'source.json');
  await writeFile(source, input);
  const exported = convert('site.zip');
  assert.equal(exported.status, 0, exported.stderr);
  const files = unzipSync(await readFile(path.join(cwd, 'site.zip')));
  const settings = parse(strFromU8(files['content/settings.yaml']));
  const doc = parse(strFromU8(files['content/sitedoc.yaml']));
  assert.deepEqual(settings.readerServices, publicServices);
  assert.equal(settings.seo.fallbackOgImage, '/hero.png');
  assert.equal(doc.articles.length, 1);
  assert.equal(doc.pages[0].pageTemplate, 'docs');
  assert.equal(strFromU8(files['content/doc/one.md']), entry.content);
  assert.equal(strFromU8(files['content/pages/one.md']), '说明页');
  assert.equal(strFromU8(files['content/about.md']), '关于本站');
  assert.doesNotMatch(JSON.stringify(doc), /outside|private-value/);
  assert.equal(files['content/doc/draft.md'], undefined);
  assert.notEqual(convert('source.json').status, 0);
  assert.equal(await readFile(source, 'utf8'), input);
  await writeFile(source, Buffer.from([0x22, 0xff, 0x22]));
  const damaged = convert('invalid.json');
  assert.notEqual(damaged.status, 0);
  assert.match(damaged.stderr, /UTF-8/);
  assert.ok(!(await readdir(cwd)).includes('invalid.json'));
});
