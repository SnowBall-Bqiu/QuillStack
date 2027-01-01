import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyDeployment } from './verify-deployment.mjs';

const web = 'https://reader.example';
const site = 'https://public.example';
const id = 'aaaaaaaa-1234-5678-90ab-cccccccccccc';

// All responses are in memory. A link in a feed, page metadata or script
// must never cause an additional request outside the explicit endpoint set.
const card = (path, route) => '<head><link rel="canonical" href="' + site + path +
  '"><meta property="og:url" content="' + site + path + '"><meta property="og:image" content="' +
  site + route + '"><meta name="twitter:image" content="' + site + route + '"></head>';
const jpeg = () => new Response(Uint8Array.of(255, 216, 1, 2, 255, 217), { headers: { 'content-type': 'image/jpeg' } });

function fixture(target = 'cms') {
  const cms = target === 'cms';
  const settings = { siteTitle: 'PRIVATE_TITLE', seo: { siteUrl: site }, sitemap: { enabled: true },
    readerServices: { umamiEnabled: true, umamiWebsiteId: id, umamiScriptUrl: 'https://stats.example/script.js' } };
  const files = new Map([
    [web + '/rss.xml', '<rss version="2.0"><channel><link>' + site + '</link></channel></rss>'],
    [web + '/sitemap.xml', '<urlset><url><loc>' + site + '/</loc></url></urlset>'],
  ]);
  if (cms) {
    files.set(web + '/share/images/site', jpeg());
    files.set(web + '/healthz', { ok: true, initialized: true });
    files.set(web + '/api/public/readyz', { ok: true });
    files.set(web + '/api/public/settings', settings);
    files.set(web + '/api/public/archives', []);
    for (const entry of ['reader', 'admin']) {
      const path = '/assets/' + entry + '.js';
      files.set(web + (entry === 'reader' ? '/' : '/admin/'), '<html>' +
        (entry === 'reader' ? card('/', '/share/images/site') : '') + '<script type="module" src="' + path + '"></script></html>');
      files.set(web + path, new Response('export {}', { headers: { 'content-type': 'text/javascript' } }));
    }
  } else {
    files.set(web + '/', '<main id="reader-main"></main><script>self.__next_f.push(' +
      JSON.stringify([1, JSON.stringify(settings)]) + ')</script>');
    files.set(web + '/search-index.json', []);
  }
  const calls = [];
  async function request(url, options) {
    calls.push(url);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    assert.ok(options.signal instanceof AbortSignal);
    const value = files.get(url);
    if (value === undefined) return new Response('PRIVATE_RESPONSE', { status: 404 });
    if (value instanceof Response) return value;
    return typeof value === 'string' ? new Response(value) : Response.json(value);
  }
  const run = (extra = ['--site', site]) =>
    verifyDeployment(['--target', target, '--url', web + '/', ...extra], request);
  return { files, run, calls, settings };
}

test('静态、ISR 和一体化 CMS 可以发布零篇文章，不向站点链接或统计服务发请求', async () => {
  for (const target of ['static', 'isr', 'cms']) {
    const { run, calls, files } = fixture(target);
    const output = await run();
    assert.match(output, /0 篇.*Umami/);
    assert.ok(!output.includes(id) && !output.includes('PRIVATE'));
    assert.deepEqual(calls.sort(), [...files.keys()].sort());
  }
  assert.match(await fixture('cms').run([]), /验收通过/);
});

test('静态站尊重关闭的 RSS 和缺省站点地图，跨脚本片段不误判文章示例中的配置', async () => {
  const { files, run, calls } = fixture('static');
  const data = JSON.stringify({ siteTitle: 'Demo', pagination: { postsPerPage: 10 },
    seo: { rss: { enabled: false } }, excerpt: '{"umamiEnabled":true}' });
  const cut = data.indexOf('"enabled') + 3;
  files.set(web + '/', '<main id="reader-main"></main>' + [data.slice(0, cut), data.slice(cut)]
    .map(part => '<script>self.__next_f.push(' + JSON.stringify([1, part]) + ')</script>').join(''));
  assert.doesNotMatch(await run(), /Umami/);
  assert.ok(!calls.some(path => path.endsWith('.xml')));
});

test('未初始化、不就绪、通用 HTML 回退和缺失资源不能通过', async () => {
  for (const [path, value, error] of [
    [web + '/healthz', { ok: true, initialized: false }, /尚未初始化/],
    [web + '/api/public/readyz', new Response('PRIVATE_RESPONSE', { status: 503 }), /503/],
    [web + '/assets/admin.js', '<html>PRIVATE_RESPONSE</html>', /JavaScript/],
    [web + '/admin/', undefined, /404/],
    [web + '/healthz', 'a'.repeat(65537), /大小上限/],
    [web + '/api/public/archives', '<html>PRIVATE_RESPONSE</html>', /JSON/],
  ]) {
    const { files, run } = fixture();
    files.set(path, value);
    await assert.rejects(run(), e => error.test(e.message) && !e.message.includes('PRIVATE'));
  }
  const { files, run } = fixture('static');
  files.set(web + '/search-index.json', {});
  await assert.rejects(run(), /搜索索引/);
});

test('复制文章地址能获取同源分享图，验收不跟随页面中的外部网址或其他路径', async () => {
  const path = '/posts/%E5%88%86%E4%BA%AB';
  for (const [route, body, error] of [
    ['/share/images/articles/42', jpeg(), null],
    ['/share/images/articles/42', '<html>', /JPEG/],
    ['/share/images/articles/..', jpeg(), /路径/],
    ['/share/images/articles/%2E.', jpeg(), /路径/],
    ['/api/admin/settings', jpeg(), /路径/],
    ['https://other.example/PRIVATE', jpeg(), /地址/],
  ]) {
    const { files, run, calls } = fixture();
    files.set(web + '/api/public/archives', [{ title: '分享', slug: '分享' }]);
    files.set(web + path, card(path, route).replaceAll(site + 'https:', 'https:'));
    files.set(web + route, body);
    if (error) await assert.rejects(run(), error);
    else assert.match(await run(), /1 篇/);
    assert.ok(calls.every(url => url.startsWith(web + '/')));
    assert.ok(!calls.includes(web + '/api/admin/settings'));
  }
});

test('不接受单独的 API 地址，重定向和含凭据的参数不会泄露内容', async () => {
  const { files, run, calls } = fixture();
  await assert.rejects(run(['--api', 'https://other.example']), /用法/);
  files.set(web + '/healthz', Response.redirect('https://other.example/PRIVATE'));
  await assert.rejects(run(), /302/);
  assert.deepEqual(calls, [web + '/healthz']);
  const script = fileURLToPath(new URL('./verify-deployment.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '--target', 'static', '--url', 'https://user:PRIVATE@reader.example'],
    { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /未就绪/);
  assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE/);
});

test('仅显式指定公开地址时对照订阅和地图域名，禁用的 CMS 资源不请求', async () => {
  for (const file of ['rss.xml', 'sitemap.xml']) {
    const { run, files } = fixture('static');
    const path = web + '/' + file;
    files.set(path, files.get(path).replace(site, site + '.other'));
    await assert.rejects(run(), /--site/);
    assert.match(await run([]), /验收通过/);
  }
  const { run, settings, calls } = fixture();
  settings.seo.rss = { enabled: false };
  settings.sitemap.enabled = false;
  settings.readerServices.umamiWebsiteId = 'PRIVATE';
  await assert.rejects(run(), e => /Umami/.test(e.message) && !e.message.includes('PRIVATE'));
  assert.ok(!calls.some(path => path.endsWith('.xml')));
});

test('部署自检对齐阅读端的 Umami 开关、脚本、标签和显式线上域名限制', async () => {
  for (const target of ['static', 'isr', 'cms']) {
    for (const patch of [
      { umamiEnabled: 'true' }, { umamiEvents: 'false' }, { umamiScriptUrl: 'https://stats.example' },
      { umamiScriptUrl: '/proxy/%2e%2e/script.js' }, { umamiHostUrl: '/%2fother.example' },
      { umamiTag: 'private tag' }, { umamiDomains: 'https://public.example' }, { umamiDomains: 'other.example' },
    ]) {
      const { files, run, settings } = fixture(target);
      Object.assign(settings.readerServices, patch);
      if (target !== 'cms') {
        const payload = 'c:' + JSON.stringify(['$', '$L2', null, {
          config: settings.readerServices,
          settings: { ...settings, readerServices: '$c:props:config' },
        }]) + '\n';
        files.set(web + '/', '<main id="reader-main"></main><script>self.__next_f.push(' +
          JSON.stringify([1, payload]) + ')</script>');
      }
      await assert.rejects(run(), e => /Umami/.test(e.message) && !e.message.includes(id));
    }
  }
  for (const enabled of [true, false]) {
    const { run, settings } = fixture();
    Object.assign(settings.readerServices, { umamiEnabled: enabled,
      umamiDomains: enabled ? 'docs.example, PUBLIC.example' : 'other.example' });
    assert.equal((await run()).includes('Umami'), enabled);
  }
});

test('静态站即使关闭两种 XML 也会核对首页里的公开地址，正文示例不干扰配置', async () => {
  const { files, run, settings, calls } = fixture('static');
  settings.sitemap.enabled = false;
  settings.seo.rss = { enabled: false };
  const payload = JSON.stringify({ settings, excerpt: '{"siteUrl":"https://other.example","umamiWebsiteId":"bad"}' });
  files.set(web + '/', '<main id="reader-main"></main><script>self.__next_f.push(' +
    JSON.stringify([1, payload]) + ')</script>');
  await assert.rejects(run(['--site', 'https://other.example']), /--site/);
  assert.match(await run(), /Umami/);
  assert.ok(!calls.some(path => path.endsWith('.xml')));
});
