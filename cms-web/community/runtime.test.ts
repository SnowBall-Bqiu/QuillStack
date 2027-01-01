import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, runtime } from '../api';
import { sessionKey } from './session';

test('读者和后台使用页面来源，不加载外部运行配置，并沿用同源会话键', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://blog.example' } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'location', previous);
    else Reflect.deleteProperty(globalThis, 'location');
  });
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({ apiBaseUrl: 'https://other.example' }));
  const client = new Client(runtime());
  assert.equal(requests.mock.callCount(), 0);
  assert.equal(client.url('/api/community/me'), 'https://blog.example/api/community/me');
  assert.equal(sessionKey(client, 'owner'), 'qs-owner:https://blog.example');
  assert.equal(sessionKey(client, 'reader'), 'qs-reader:https://blog.example');
});

test('错误路由返回 HTML 时给出可重试的配置提示，仍支持空的退出登录响应', async t => {
  const api = new Client({ siteUrl: 'https://blog.example' });
  let response: Response;
  t.mock.method(globalThis, 'fetch', async () => response);
  for (const request of [
    () => api.get('/api/community/me'), () => api.save('settings', {}), () => api.community('login'),
  ]) {
    response = new Response('<html>wrong route</html>');
    await assert.rejects(request(), /同一个 CMS 服务/);
  }
  response = new Response(null, { status: 204 });
  assert.equal(await api.community('logout'), undefined);
});
