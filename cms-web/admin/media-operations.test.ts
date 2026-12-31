import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Client } from '../api';
import { deleteSelected, planRename } from './media-operations';
import { mediaMarkdown, mediaPath } from './media-upload';
import type { Asset } from './media-preview';

const api = new Client({ siteUrl: 'https://blog.example', apiBaseUrl: 'https://api.example' }, 'owner-test');
const file = (url: string, name?: string): Asset => ({ url, name, size: 100, public: true, storage: 'local' });

test('单个重命名用新文件名替换 URL 末段，粘贴完整文件名不会重复扩展名', () => {
  const asset = file('/uploads/6b7c24.jpg', '旧图.JPEG');
  const plan = planRename([asset], '  旅行.封面.jpeg  ', 1);
  assert.equal(plan.error, '');
  assert.equal(plan.changed, 1);
  assert.deepEqual(plan.items, [{ path: asset.url, previousName: '旧图.JPEG', name: '旅行.封面.JPEG', url: '/uploads/旅行.封面.JPEG' }]);
  assert.equal(asset.name, '旧图.JPEG');
  for (const bad of ['', '.jpeg', '../file', 'a\\b', 'a?b', '反向\u202e', 'nul', 'CoM1.backup', '图'.repeat(84), '孤立\ud800']) {
    assert.ok(planRename([asset], bad, 1).error);
  }
  assert.equal(planRename([asset], '图'.repeat(83) + '1', 1).error, '');
});

test('沿用已有显示名也能更改旧的随机 URL，复制和插入时按段编码一次', () => {
  const name = "new #(%23)!'.png";
  const plan = planRename([file('/files/2026/X.png', name)], name, 1);
  assert.equal(plan.changed, 1);
  const url = plan.items[0].url;
  assert.equal(url, '/files/2026/' + name);
  assert.equal(mediaPath(url), '/files/2026/new%20%23%28%2523%29%21%27.png');
  assert.equal(mediaMarkdown(url, true), '![](' + mediaPath(url) + ')');
  assert.equal(planRename([file(url, name)], name, 1).changed, 0);
});

test('批量重命名按列表顺序编号，保留各自的目录和扩展名', () => {
  const assets = [file('/files/旧图 %23 #.PNG'), file('/uploads/abc.pdf', '报告.pdf')];
  const plan = planRename(assets, '春游', 7);
  assert.equal(plan.error, '');
  assert.deepEqual(plan.items, [
    { path: assets[0].url, previousName: '旧图 %23 #.PNG', name: '春游-07.PNG', url: '/files/春游-07.PNG' },
    { path: assets[1].url, previousName: '报告.pdf', name: '春游-08.pdf', url: '/uploads/春游-08.pdf' },
  ]);
  for (const start of [0, 0.5, NaN, 1000000]) assert.ok(planRename(assets, '春游', start).error);
});

test('批量删除逐项传递原名称和原路径，遇到引用冲突保留文件并继续', async t => {
  const assets = [file('/uploads/a.png', '春游 & 夕阳.png'), file('/files/文档 %23 #.pdf')];
  const progress: number[] = [];
  const requests = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const params = new URL(url).searchParams;
    const item = assets[progress.length];
    assert.equal(init.method, 'DELETE');
    assert.equal(params.get('path'), item.url);
    assert.equal(params.get('expectedName'), item.name ?? '文档 %23 #.pdf');
    return item.name ? Response.json({ error: '文章正在引用' }, { status: 409 }) : new Response(null, { status: 204 });
  });
  const result = await deleteSelected(api, assets, n => progress.push(n), new AbortController().signal);
  assert.equal(requests.mock.callCount(), 2);
  assert.deepEqual(progress, [1, 2]);
  assert.deepEqual(result.failures, [{ item: assets[0], reason: '文章正在引用' }]);
  assert.deepEqual([...result.deleted], [assets[1].url]);
  assert.equal(result.remaining, 0);
});

test('网络中断立即停止批量删除，不重试或误报成功', async t => {
  const requests = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline'); });
  const result = await deleteSelected(api, [file('/a.png'), file('/b.png')], () => {}, new AbortController().signal);
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(result.deleted.size, 0);
  assert.match(result.failures[0].reason, /无法确认/);
  assert.equal(result.remaining, 1);
});
