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
import { createServer } from 'node:http';
import { preview } from './preview.mjs';

test('Playwright CLI checks are standalone function expressions', async () => {
  for (const name of ['reader', 'community', 'umami']) {
    const file = 'verify-' + name + '.browser.js';
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.match(source, /^async\s*\(/);
    assert.doesNotThrow(() => new Script('(' + source + '\n)', { filename: file }));
  }
});

async function fixture(t, cms, api, prepare) {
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
  const server=preview({cms,root,api});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return (path, options)=>fetch('http://127.0.0.1:'+server.address().port+path, options);
}

test('static previews resolve exported documents and preserve 404 status',async t=>{
  const get=await fixture(t,false);
  assert.equal(await (await get('/posts/示例')).text(),'article');
  assert.equal(await (await get('/posts/示例/')).text(),'article');
  assert.equal((await get('/posts/missing')).status,404);
  assert.equal((await get('/runtime-config.json')).status,404);
  assert.match((await get('/rss.xml')).headers.get('content-type'), /xml/);
});
test('an aborted static download closes the file while the preview keeps serving requests', async t => {
  const get = await fixture(t, false, undefined, root => writeFile(join(root, 'large.js'), Buffer.alloc(1024 * 1024)));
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
  const get = await fixture(t, false, undefined, async root => {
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
  const get = await fixture(t, false, undefined, async (root, dir) => {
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
test('CMS previews route page requests separately from missing assets and API calls', async t=>{
  const calls = [];
  const upstream = createServer((req, res) => {
    const path = decodeURI(req.url);
    calls.push(path);
    if (path === '/files/clip.webm' && req.headers.range === 'bytes=2-') {
      res.writeHead(206, {'content-type':'video/webm','accept-ranges':'bytes','content-range':'bytes 2-4/5'});
      res.end('234');
      return;
    }
    if (path==='/files/2026/cv.pdf') {
      res.writeHead(200, {'content-type':'application/pdf','content-disposition':'attachment'});
      res.end('pdf');
      return;
    }
    const exists = ['/api/public/document/posts/新文章', '/api/public/document/post/next.js',
      '/api/public/document/pages/guide','/api/public/document','/api/public/document/category/tech/page/2',
      '/api/public/document/search?q=e&sort=date&page=2'].includes(path);
    res.writeHead(exists ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(exists ? '<title>Rust article</title><p>Article body</p>' : '<h1>Missing document</h1>');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const api = 'http://127.0.0.1:' + upstream.address().port;
  const get=await fixture(t,true,api);
  for (const path of ['/posts/新文章', '/post/next.js', '/pages/guide']) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<p>Article body<\/p>/);
  }
  for (const path of ['/posts/missing', '/missing-plugin-page']) {
    const response = await get(path);
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.match(await response.text(), /Missing document/);
  }
  const head = await get('/posts/missing', { method: 'HEAD' });
  assert.equal(head.status, 404);
  assert.equal(await head.text(), '');
  for(const path of ['/','/category/tech/page/2','/search?q=e&sort=date&page=2']) {
    const doc=await get(path);
    assert.equal(doc.status,200);
    assert.match(await doc.text(),/Rust article/);
  }
  for(const path of ['/tags/missing','/page/999','/category/missing']) {
    assert.equal((await get(path)).status,404);
  }
  const clip = await get('/files/clip.webm', {headers:{range:'bytes=2-'}});
  assert.equal(clip.status, 206);
  assert.equal(clip.headers.get('content-range'), 'bytes 2-4/5');
  assert.equal(await clip.text(), '234');
  const download=await get('/files/2026/cv.pdf');
  assert.equal(download.headers.get('content-disposition'),'attachment');
  assert.equal(await download.text(),'pdf');
  assert.equal(await (await get('/admin/articles')).text(),'admin');
  assert.equal(await (await get('/admin?page=settings&tab=footer')).text(),'admin');
  assert.equal(await (await get('/admin/?page=articles&tab=draft&view=cards')).text(),'admin');
  assert.equal((await get('/admin/missing.js')).status,404);
  assert.equal((await (await get('/runtime-config.json')).json()).apiBaseUrl, api);
  for(const path of ['/api/public/articles','/assets/a.js','/uploads/missing','/images/x','/share/42','/unknown.css'])
    assert.equal((await get(path)).status,404);
  assert.ok(calls.includes('/uploads/missing') && calls.includes('/images/x'));
  assert.ok(!calls.some(p=>p.includes('document/assets/') || p.includes('document/api/')));
});

test('reader redirects preserve escaped segments and parameters without rewriting assets', async t => {
  for (const cms of [true, false]) {
    const get = await fixture(t, cms);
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
  }
});

test('preview playback supports HEAD, bounded ranges, suffix and invalid ranges', async t => {
  const get=await fixture(t,false);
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

test('only same-origin JSON diagnostics can use the narrow preview proxy', async t=>{
  const received=[];
  const upstream=createServer(async(req,res)=>{
    let body='';
    for await (const chunk of req) body+=chunk;
    received.push({url:req.url,method:req.method,headers:req.headers,body});
    res.writeHead(204).end();
  });
  upstream.listen(0,'127.0.0.1');
  await once(upstream,'listening');
  t.after(()=>new Promise(resolve=>upstream.close(resolve)));
  const api='http://127.0.0.1:'+upstream.address().port;
  const cms=await fixture(t,true,api);
  const files=await fixture(t,false,api);
  const body='[{"page":"home","name":"ttfb_ms","value":20}]';
  const request={method:'POST',headers:{'content-type':'application/json',cookie:'test=private',authorization:'Bearer test'},body};
  for (const path of ['/api/metrics?x=1','/api/admin/metrics','/api/other']) {
    assert.equal((await cms(path,request)).status,405);
  }
  assert.equal((await files('/api/metrics',request)).status,405);
  assert.equal((await cms('/api/metrics',{...request,body:'x'.repeat(2049)})).status,413);
  assert.equal((await cms('/api/metrics',{...request,headers:{'content-type':'text/plain'}})).status,400);
  assert.equal((await cms('/api/metrics',request)).status,204);
  assert.equal(received.length,1);
  assert.equal(received[0].url,'/api/metrics');
  assert.equal(received[0].method,'POST');
  assert.equal(received[0].headers.cookie,undefined);
  assert.equal(received[0].headers.authorization,undefined);
  assert.equal(received[0].body,body);
});
