import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { stringify } from 'yaml';

// Test a copy of the built server, with synthetic content and a private loopback
// port. Never create posts in the site, mutate its cache or load its .env.
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const parent = path.join(root, '_qs');
await mkdir(parent, { recursive: true });
assert.equal(await realpath(parent), parent);
await readFile(path.join(root, '.next-isr', 'BUILD_ID'));
const temp = await mkdtemp(path.join(parent, 'isr-check-'));
const file = (...parts) => path.join(temp, ...parts);
const listen = '127.0.0.1';
const server = createServer();
let child;
try {
  const cache = path.join(root, '.next-isr', 'cache');
  await cp(path.join(root, '.next-isr'), file('.next-isr'), {
    recursive: true,
    filter: async (name) => {
      if (name === cache) return false;
      if ((await lstat(name)).isSymbolicLink()) throw new Error('ISR check does not follow links');
      return true;
    },
  });
  for (const name of ['next.config.ts', 'package.json', 'tsconfig.json']) {
    await cp(path.join(root, name), file(name));
  }
  await mkdir(file('public'));
  await mkdir(file('content'));
  const icon = await readFile(path.join(root, 'src', 'app', 'site-icon.ico'));
  await mkdir(file('src', 'app'), { recursive: true });
  await writeFile(file('src', 'app', 'site-icon.ico'), icon);
  // Existing static exports must not shadow the current public feeds.
  for (const asset of ['rss.xml', 'sitemap.xml', 'search-index.json']) {
    await writeFile(file('public', asset), 'STALE_STATIC_EXPORT');
  }
  // Next can also load a stale build instant *after* our launcher cleared it.
  await writeFile(file('.env.production'), 'QS_BUILD_TIME=2020-01-01T00:00:00Z\n');
  await sharp({ create: { width: 900, height: 600, channels: 3, background: '#297595' } })
    .png()
    .toFile(file('public', 'fixture.png'));
  await mkdir(file('public', 'og'));
  await cp(file('public', 'fixture.png'), file('public', 'og', 'custom.png'));
  await writeFile(file('public', 'og', 'article-fixture-now.jpg'), 'STALE_STATIC_EXPORT');
  const write = (name, content) =>
    writeFile(file('content', name), typeof content === 'string' ? content : stringify(content));
  const post = {
    id: 'fixture-id',
    slug: 'fixture-now',
    title: 'Runtime fixture',
    contentPath: 'content/now.md',
    excerpt: 'Summary',
    publishedAt: '2022-01-01T00:00:00Z',
    imageUrl: '/fixture.png',
    categoryId: 'runtime',
    tags: ['SSR'],
  };
  const scheduled = {
    ...post,
    id: 'later',
    slug: 'fixture-later',
    contentPath: 'content/later.md',
    title: 'Scheduled fixture',
    publishedAt: '2099-01-01T00:00:00Z',
  };
  const page = {
    ...post,
    id: 'page',
    slug: 'fixture-page',
    pageTemplate: 'product',
    contentPath: 'content/page.md',
  };
  const save = () => write('sitedoc.yaml', { articles: [post, scheduled], pages: [page] });
  const settings = {
    siteTitle: 'Preview',
    siteDescription: 'Test',
    header: {
      title: 'Demo',
      bio: 'Text',
      heroImageUrl: '/fixture.png',
      heroImageHint: 'Cover',
      avatarUrl: '/fixture.png',
      avatarHint: 'Author',
    },
    author: { name: 'Demo', avatarUrl: '/fixture.png', avatarHint: 'Author' },
    navigation: [],
    categories: [{ id: 'runtime', name: 'Runtime', color: '#297595' }],
    pagination: { postsPerPage: 1 },
    theme: { bodyFont: 'system-ui', headlineFont: 'system-ui' },
    footer: {
      text: 'Test',
      brandName: 'Demo',
      brandDescription: 'Demo',
      madeIn: 'Test',
      socialLinks: [],
      linkSections: [],
      legalLinks: [],
    },
    seo: { siteUrl: 'https://EXAMPLE.ORG:443/', fallbackOgImage: '/fixture.png' },
    sitemap: { enabled: true },
    articleRoutes: { postId: true, postSlug: true },
  };
  await write('settings.yaml', settings);
  await write('now.md', '## First\n\nINITIAL_ARTICLE');
  await write('later.md', 'SCHEDULED_ARTICLE');
  await write('page.md', 'INDEPENDENT_PAGE');
  await save();
  server.listen(0, listen);
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    QS_NEXT_MODE: 'isr',
  };
  delete env.QS_BUILD_TIME;
  const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
  child = spawn(process.execPath, [next, 'start', '--hostname', listen, '--port', String(port)], {
    cwd: temp,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));

  async function get(route, status = 200, rsc = false) {
    const res = await fetch('http://' + listen + ':' + port + route, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: {
        accept: route.startsWith('/_next/image') ? 'image/webp' : '*/*',
        ...(rsc ? { RSC: '1' } : {}),
      },
    });
    assert.equal(res.status, status, route + ' returned ' + res.status);
    return res;
  }
  async function waitFor(read, limit = 30000) {
    const deadline = Date.now() + limit;
    do {
      if (child.exitCode !== null || child.signalCode)
        throw new Error('Next exited during ISR check');
      if (await read()) return;
      await delay(350);
    } while (Date.now() < deadline);
    throw new Error('ISR timed out');
  }
  const article = '/posts/' + post.slug;
  const later = '/posts/' + scheduled.slug;
  const detail = '/pages/' + page.slug;
  const card = '/og/article-' + post.slug + '.jpg';
  const cards = [card, '/reader-assets/article-' + post.slug + '.jpg'];
  const resized = cards.map((src) => '/_next/image?url=' + encodeURIComponent(src) + '&w=640&q=75');
  const legacy = '/post/' + post.id;
  const alias = '/post/' + post.slug;
  async function checkArticle(route, marker) {
    const html = await (await get(route)).text();
    assert.ok(html.includes(marker), route);
    assert.ok(html.includes('<link rel="canonical" href="https://example.org' + article + '"'), route);
    const rsc = await get(route + '?_rsc=test', 200, true);
    assert.match(rsc.headers.get('content-type') ?? '', /text\/x-component/);
    assert.ok((await rsc.text()).includes(marker), route + ' RSC');
  }
  const feeds = [
    '/rss.xml',
    '/sitemap.xml',
    '/search-index.json',
    '/reader-assets/search-index.json',
  ];
  await waitFor(async () => {
    const r = await get('/search-index.json').catch(() => null);
    return r && (await r.text()).includes(post.slug);
  });
  // A fresh ISR installation may never have run the static icon generator.
  assert.deepEqual(Buffer.from(await (await get('/favicon.ico')).arrayBuffer()), icon);
  for (const [oldPath, destination] of [
    ['/index.html?from=old', '/?from=old'],
    ['/search/page/2?q=a%20b&sort=date&page=7', '/search?q=a%20b&sort=date&page=2'],
  ]) {
    const res = await get(oldPath, 308);
    const location = res.headers.get('location');
    assert.ok(location, oldPath);
    const actual = new URL(location, res.url);
    const expected = new URL(destination, res.url);
    actual.searchParams.sort();
    expected.searchParams.sort();
    assert.equal(actual.href, expected.href);
  }
  for (const route of [article, alias, legacy]) await checkArticle(route, 'INITIAL_ARTICLE');
  assert.equal((await get(article)).headers.get('x-nextjs-cache'), 'HIT');
  assert.match(await (await get(detail)).text(), /INDEPENDENT_PAGE/);
  await get('/posts/' + post.id, 404);
  await get(later, 404);
  for (const route of ['/_next/image?url=%2Ffixture.png&w=640&q=75', ...resized]) {
    const image = await get(route);
    assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).width, 640);
  }
  const custom = await get('/og/custom.png');
  assert.deepEqual(Buffer.from(await custom.arrayBuffer()), await readFile(file('public', 'fixture.png')));
  const generated = await get(card);
  assert.equal((await sharp(Buffer.from(await generated.arrayBuffer())).metadata()).width, 1200);
  for (const route of feeds) {
    const data = await (await get(route)).text();
    assert.match(data, /fixture-now/);
    assert.doesNotMatch(data, /fixture-later/);
    if (route.endsWith('.xml')) assert.ok(data.includes('https://example.org' + article), route);
  }
  console.log('ISR cache hit, route flags, page, image and hidden scheduled content verified');
  await write('now.md', '## Second\n\nUPDATED_ARTICLE');
  scheduled.publishedAt = new Date(Date.now() + 30000).toISOString();
  await save();
  await get(later, 404);
  // The production page interval is 60 seconds. Confirm a scheduled article
  // becomes available without touching the manifest or rebuilding Next.
  await delay(61500);
  await waitFor(async () => (await (await get(article)).text()).includes('UPDATED_ARTICLE'));
  assert.match(await (await get(later)).text(), /SCHEDULED_ARTICLE/);
  for (const [base, invalid] of [
    ['', '02'],
    ['/category/runtime', '2e0'],
    ['/tags/SSR', '0x2'],
  ]) {
    // An already-started build can contain a cached list. As with the article
    // above, the first stale response starts its background regeneration.
    const route = base + '/page/2';
    await waitFor(async () => {
      const response = await get(route);
      const list = await response.text();
      if (response.headers.get('x-nextjs-cache') === 'STALE') return false;
      const slugs = Array.from(list.matchAll(/data-article-slug="([^"]+)"/g), (match) => match[1]);
      assert.deepEqual(slugs, ['fixture-now'], route);
      return true;
    });
    await get(base + '/page/' + invalid, 404);
  }
  post.draft = true;
  page.draft = true;
  await save();
  for (const route of [article, alias, legacy, detail, ...cards, ...resized]) {
    assert.doesNotMatch(await (await get(route, 404)).text(), /UPDATED_ARTICLE|INDEPENDENT_PAGE/);
  }
  for (const route of feeds) {
    const data = await (await get(route)).text();
    assert.match(data, /fixture-later/);
    assert.doesNotMatch(data, /fixture-now|UPDATED_ARTICLE/);
  }
  // Reusing a slug for a different ID must not revive cached HTML, RSC or cards.
  Object.assign(post, { id: 'another-post', title: 'Replacement', draft: false });
  Object.assign(page, { id: 'another-page', draft: false });
  await write('now.md', 'REPLACEMENT_ARTICLE');
  await write('page.md', 'REPLACEMENT_PAGE');
  await save();
  for (const route of [article, alias]) await checkArticle(route, 'REPLACEMENT_ARTICLE');
  await get(legacy, 404);
  assert.match(await (await get(detail)).text(), /REPLACEMENT_PAGE/);
  for (const route of resized) {
    const response = await get(route);
    assert.equal(response.headers.get('x-nextjs-cache'), 'MISS');
  }
  settings.seo.rss = { enabled: false };
  settings.sitemap.enabled = false;
  await write('settings.yaml', settings);
  for (const route of ['/rss.xml', '/sitemap.xml', '/reader-assets/rss.xml', '/reader-assets/sitemap.xml']) {
    const disabled = await get(route, 404);
    assert.equal(disabled.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await disabled.text(), /STALE_STATIC_EXPORT/);
  }
  console.log('ISR refresh, pagination, publication, withdrawal and address reuse verified');
} finally {
  if (server.listening) server.close();
  if (child && child.exitCode === null && !child.signalCode) {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
  if (path.dirname(temp) === parent && (await realpath(temp)) === temp) {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
}
