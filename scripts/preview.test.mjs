import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from './preview.mjs';

test('Playwright CLI checks are standalone function expressions', async () => {
  for (const name of ['reader', 'community', 'umami']) {
    const file = 'verify-' + name + '.browser.js';
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.match(source, /^async\s*\(/);
    assert.doesNotThrow(() => new Script('(' + source + '\n)', { filename: file }));
  }
});

async function fixture(t, prepare) {
  const dir = await mkdtemp(join(tmpdir(), 'qs-preview-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const root = join(dir, 'site');
  await mkdir(root);
  if (prepare) await prepare(root, dir);
  await mkdir(join(root,'admin'));
  await mkdir(join(root,'posts'));
  for (const [name, body] of Object.entries({
    'sample.MP4':'0123456789', 'index.html':'reader', 'admin/index.html':'admin', '404.html':'missing',
    'posts/示例.html':'article', 'rss.xml':'feed',
  })) await writeFile(join(root,name),body);
  const server=preview({root});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return (path, options)=>fetch('http://127.0.0.1:'+server.address().port+path, options);
}

test('static previews resolve exported documents and preserve 404 status',async t=>{
  const get=await fixture(t);
  assert.equal(await (await get('/posts/示例')).text(),'article');
  assert.equal(await (await get('/posts/示例/')).text(),'article');
  assert.equal((await get('/posts/missing')).status,404);
  assert.equal((await get('/runtime-config.json')).status,404);
  assert.match((await get('/rss.xml')).headers.get('content-type'), /xml/);
});
test('an aborted static download closes the file while the preview keeps serving requests', async t => {
  const get = await fixture(t, root => writeFile(join(root, 'large.js'), Buffer.alloc(1024 * 1024)));
  const original = fs.createReadStream;
  let stream;
  // Keep the transfer active until the client has received the headers.
  const hook = t.mock.method(fs, 'createReadStream', (file, options) => {
    if (!file.endsWith('large.js')) return original(file, options);
    stream = original(file, { highWaterMark: 128 });
    return stream;
  });
  syncBuiltinESMExports();
  try {
    const response = await get('/large.js');
    assert.equal(response.status, 200);
    await response.body.cancel();
    for (let i = 0; i < 80 && !stream.closed; i++) await delay(25);
    assert.ok(stream.closed, 'cancelled stream kept the output file open');
    assert.equal(await (await get('/')).text(), 'reader');
  } finally {
    stream?.destroy();
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('static reader slugs ending in .html or .txt remain distinct from Next navigation files', async t => {
  const get = await fixture(t, async root => {
    await mkdir(join(root, 'pages'));
    for (const [name, data] of [
      ['demo.html', 'Original'], ['demo.txt', 'Navigation'],
      ['demo.html.html', 'HTML slug'], ['demo.txt.html', 'TXT slug'],
    ]) await writeFile(join(root, 'pages', name), data);
  });
  for (const [slug, expected] of [['demo', 'Original'], ['demo.html', 'HTML slug'], ['demo.txt', 'TXT slug']]) {
    const page = await get('/pages/' + slug);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.equal(await page.text(), expected);
  }
  const payload = await get('/pages/demo.txt?_rsc=sample', {headers: {rsc: '1'}});
  assert.match(payload.headers.get('content-type'), /text\/plain/);
  assert.equal(await payload.text(), 'Navigation');
});
test('previews never serve files outside the selected directory through linked folders', async t => {
  const get = await fixture(t, async (root, dir) => {
    const outside = join(dir, 'other');
    await mkdir(outside);
    await writeFile(join(outside, 'private.html'), 'outside');
    try {
      await symlink(outside, join(root, 'linked'), 'junction');
    } catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      t.skip('The Windows sandbox disallows directory junctions');
    }
  });
  for (const path of ['/linked/private', '/linked/private.html']) {
    const response = await get(path);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'missing');
  }
});
test('reader redirects preserve escaped segments and parameters without rewriting assets', async t => {
  const get = await fixture(t);
  for (const [input, canonical] of [
    ['/index.html?from=old','/?from=old'],
    ['/posts/示例/?from=old','/posts/' + encodeURIComponent('示例') + '?from=old'],
    ['/friends/?page=bad','/friends?page=bad'],
    ['/search/page/2?q=e&sort=date','/search?q=e&sort=date&page=2'],
  ]) {
    const res = await get(input, {redirect:'manual'});
    assert.equal(res.status,308);
    assert.equal(res.headers.get('location'),canonical);
  }
  assert.notEqual((await get('/missing.png',{redirect:'manual'})).status,308);
});

test('preview playback supports HEAD, bounded ranges, suffix and invalid ranges', async t => {
  const get=await fixture(t);
  const head=await get('/sample.MP4',{method:'HEAD'});
  assert.equal(head.headers.get('content-type'),'video/mp4');
  assert.equal(head.headers.get('accept-ranges'),'bytes');
  assert.equal(head.headers.get('content-length'),'10');
  assert.equal(await head.text(),'');
  for (const [range, expected] of [['0-0','0'],['1-4','1234'],['-2','89'],['8-100','89'],['5-','56789']]) {
    const part=await get('/sample.MP4',{headers:{range:'bytes='+range}});
    assert.equal(part.status,206);
    assert.equal(part.headers.get('content-length'),String(expected.length));
    assert.equal(await part.text(), expected);
  }
  for (const range of ['bytes=10-','bytes=1-0','bytes=-0','bytes=','bytes=2-3,4-9']) {
    const part = await get('/sample.MP4', {headers:{range}});
    assert.equal(part.status,416);
    assert.equal(part.headers.get('content-range'),'bytes */10');
  }
});

test('独立静态预览不会接收或代理 API 请求', async t => {
  const get = await fixture(t);
  for (const path of ['/api/metrics', '/api/admin/metrics', '/api/community/view']) {
    assert.equal((await get(path, { method: 'POST', body: '[]' })).status, 405);
    assert.equal((await get(path)).status, 404);
  }
});
