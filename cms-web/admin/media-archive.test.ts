import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { Client } from '../api';
import { downloadArchive, ownerImage } from './media-archive';
import type { Asset } from './media-preview';

const api = new Client({ siteUrl: 'https://blog.example', apiBaseUrl: 'https://api.example' }, 'owner-test');
const file = (url: string, name?: string): Asset => ({ url, name, size: 4, public: false, storage: 'local' });

test('批量下载依次鉴权取回原件，使用安全的不重名文件，并在触发下载后释放地址', async t => {
  const assets = [
    file('/uploads/一 %23 & #.png', '../白球.PNG'),
    file('/uploads/二.png', '..\\白球.png'),
    file('/files/白球 (2).PNG'),
    file('/files/aux.txt'),
    file('/files/docs/note.txt', 'c:\\a\\note:1.txt'),
  ];
  const controller = new AbortController();
  const progress: number[][] = [];
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.signal, controller.signal);
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer owner-test');
    assert.equal(paths.length, progress.length);
    paths.push(url);
    return new Response(new Uint8Array([0, 128, 255, paths.length]));
  });
  let archive: Blob | undefined;
  let click = false, revoked = false;
  let cleanup: (() => void) | undefined;
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => { archive = blob; return 'blob:archive'; });
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { assert.equal(url, 'blob:archive'); revoked = true; });
  const anchor = { download: '', href: '', click: () => { click = true; } };
  for (const [key, value] of Object.entries({
    document: { createElement: () => anchor },
    window: { setTimeout: (fn: () => void) => { cleanup = fn; } },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  await downloadArchive(api, assets, (n, total) => progress.push([n, total]), controller.signal);
  assert.deepEqual(paths, assets.map(a => 'https://api.example/api/admin/media?path=' + encodeURIComponent(a.url)));
  assert.deepEqual(progress, assets.map((_, i) => [i + 1, assets.length]));
  assert.ok(click && archive);
  assert.equal(archive.type, 'application/zip');
  assert.equal(anchor.href, 'blob:archive');
  assert.match(anchor.download, /\.zip$/);
  const decoded = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  assert.deepEqual(Object.keys(decoded), ['白球.PNG', '白球 (2).png', '白球 (2) (2).PNG', '_aux.txt', 'note_1.txt']);
  Object.values(decoded).forEach((data, i) => assert.deepEqual([...data], [0, 128, 255, i + 1]));
  assert.equal(revoked, false);
  cleanup?.();
  assert.equal(revoked, true);
});

test('批量下载在发请求前拦截空选择、超限及取消', async t => {
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response());
  const ctrl = new AbortController();
  const download = (assets: Asset[]) => downloadArchive(api, assets, () => {}, ctrl.signal);
  await assert.rejects(download([]), /请选择/);
  await assert.rejects(download([{ ...file('/a'), size: 255_999_999 }, file('/b', '封面.jpg')]), /封面.jpg.*256 MB/);
  ctrl.abort();
  await assert.rejects(download([file('/a')]), { name: 'AbortError' });
  assert.equal(requests.mock.callCount(), 0);
});

test('文件缺失、大小不符或服务返回错误页时标明文件，不生成残缺 ZIP', async t => {
  const create = t.mock.method(URL, 'createObjectURL', () => '');
  const assets = [file('/a'), file('/b', '图片.png'), file('/c')];
  let response: Response;
  const requests = t.mock.method(globalThis, 'fetch', async (url: string) =>
    url.endsWith('%2Fa') ? new Response('abcd') : response);
  for (response of [
    Response.json({ error: '未找到内容' }, { status: 404 }), new Response('ab'), new Response('abcde'),
    new Response('abcd', { headers: { 'Content-Type': 'text/html' } }),
  ]) {
    const progress: number[] = [];
    await assert.rejects(downloadArchive(api, assets, n => progress.push(n), new AbortController().signal), /图片.png.*下载失败/);
    assert.deepEqual(progress, [1]);
  }
  assert.equal(requests.mock.callCount(), 8);
  assert.equal(create.mock.callCount(), 0);
});

test('取消正在读取的流时释放读取器，不请求下一个文件', async t => {
  const ctrl = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({
    pull() { ctrl.abort(); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response(body));
  await assert.rejects(downloadArchive(api, [file('/a'), file('/b')], () => {}, ctrl.signal), { name: 'AbortError' });
  assert.equal(requests.mock.callCount(), 1);
  assert.ok(cancelled && !body.locked);
});

test('合订本读取私有图时移除代理前缀，原图地址只解码一次，外部请求没有站主凭据', async t => {
  const prefixed = new Client({siteUrl:'https://blog.example', apiBaseUrl:'https://api.example/gateway'}, 'owner-test');
  const load = ownerImage(prefixed);
  const calls: Array<[string, string | null, RequestCredentials | undefined]> = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init: RequestInit) => {
    calls.push([String(url),new Headers(init.headers).get('Authorization'), init.credentials]);
    return new Response('ok');
  });
  const signal = new AbortController().signal;
  for(const src of [
    'https://api.example/gateway/images/%E5%9B%BE%20%2523.png?v=2',
    'https://blog.example/media/a.jpg',
    'https://api.example/gateway2/uploads/other.png',
    'https://cdn.example/uploads/foreign.png',
  ]) await load(src,signal);
  assert.deepEqual(calls,[
    ['https://api.example/gateway/api/admin/media?path='+encodeURIComponent('/images/图 %23.png'),'Bearer owner-test',undefined],
    ['https://api.example/gateway/api/admin/media?path='+encodeURIComponent('/media/a.jpg'),'Bearer owner-test',undefined],
    ['https://api.example/gateway2/uploads/other.png',null,'omit'],
    ['https://cdn.example/uploads/foreign.png',null,'omit'],
  ]);
});

test('站主合订本仅在媒体库没有原图时回退公开地址，保留鉴权异常', async t => {
  let status = 404;
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch', async (url: string | URL, init:RequestInit) => {
    calls.push(String(url));
    if (new Headers(init.headers).has('Authorization')) return new Response('',{status});
    assert.equal(init.credentials,'omit');
    return new Response('public');
  });
  const load=ownerImage(api);
  const src='https://blog.example/images/external.png';
  const signal=new AbortController().signal;
  assert.equal(await (await load(src,signal)).text(),'public');
  status=401;
  await assert.rejects(load(src,signal),/401/);
  assert.equal(calls.length,3);
  assert.equal(calls[1],src);
});
