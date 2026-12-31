import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, runtime } from '../api';
import { sessionKey } from './session';

test('运行地址保留同源部署和独立域 API 的路径前缀，升级后按站点恢复原会话键', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://blog.example' } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'location', previous);
    else Reflect.deleteProperty(globalThis, 'location');
  });
  let response: Response;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, '/runtime-config.json');
    assert.equal(options.cache, 'no-store');
    return response;
  });
  for (const [raw, base] of [
    ['/', 'https://blog.example'], ['/gateway///', 'https://blog.example/gateway'],
    ['gateway/', 'https://blog.example/gateway'], ['./gateway', 'https://blog.example/gateway'],
    ['https://API.example:443/', 'https://api.example'],
    ['https://api.example:8443/deploy///', 'https://api.example:8443/deploy'],
  ]) {
    response = Response.json({ siteUrl: '/', apiBaseUrl: raw });
    const client = new Client(await runtime());
    assert.equal(client.config.siteUrl, 'https://blog.example');
    assert.equal(client.url('/api/community/me'), base + '/api/community/me');
    assert.equal(sessionKey(client, 'owner'), 'qs-owner:' + base);
    assert.equal(sessionKey(client, 'reader'), 'qs-reader:' + base);
  }
  for (const raw of ['https://api.example?', 'https://api.example/#', 'https://api.example/?q=1', 'https://',
    'https://user:bad@example.net', 'https:bad', 'ftp://files.example', '', '/a\\b', 'https://host:invalid']) {
    response = Response.json({ siteUrl: '/', apiBaseUrl: raw });
    await assert.rejects(runtime(), /runtime-config\.json.*apiBaseUrl/);
  }
  for (response of [new Response('<html>'), Response.json(null), Response.json([]), new Response('', { status: 404 })]) {
    await assert.rejects(runtime(), /runtime-config\.json/);
  }
});

test('错误路由返回 HTML 时给出可重试的配置提示，仍支持空的退出登录响应', async t => {
  const api = new Client({ siteUrl: 'https://blog.example', apiBaseUrl: 'https://api.example' });
  let response: Response;
  t.mock.method(globalThis, 'fetch', async () => response);
  for (const request of [
    () => api.get('/api/community/me'), () => api.save('settings', {}), () => api.community('login'),
  ]) {
    response = new Response('<html>wrong route</html>');
    await assert.rejects(request(), /apiBaseUrl/);
  }
  response = new Response(null, { status: 204 });
  assert.equal(await api.community('logout'), undefined);
});
