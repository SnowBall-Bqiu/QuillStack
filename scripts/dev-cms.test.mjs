import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backendReady } from '../tools/cms-dev/backend.mjs';

test('Vite 在 Rust 重新编译时合并等待，恢复后重新检查下一批请求', async () => {
  let attempts = 0;
  const wait = backendReady('127.0.0.1', 8787, new AbortController().signal, async (host, port) => {
    assert.equal(host, '127.0.0.1');
    assert.equal(port, 8787);
    if (++attempts === 1) throw Object.assign(new Error(), { code: 'ECONNREFUSED' });
  });
  const article = wait();
  assert.equal(article, wait());
  assert.equal(await article, true);
  assert.equal(attempts, 2);
  assert.equal(await wait(), true);
  assert.equal(attempts, 3);
});

test('停止开发服务器时取消尚在等待编译的请求，其他错误不循环重试', async () => {
  const stop = new AbortController();
  const wait = backendReady('127.0.0.1', 8787, stop.signal, async () => {
    throw Object.assign(new Error(), { code: 'ECONNREFUSED' });
  });
  const pending = wait();
  stop.abort();
  assert.equal(await pending, false);
  const failed = backendReady('127.0.0.1', 8787, new AbortController().signal, async () => {
    throw Object.assign(new Error(), { code: 'EACCES' });
  });
  assert.equal(await failed(), false);
});
