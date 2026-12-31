import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, RequestError } from '../api';
import { ownerSettings } from './installation';

test('确认空站才进入初始化，已安装站点或代理缺路由时保留重试入口', async t => {
  const api = new Client({ siteUrl: 'https://blog.example', apiBaseUrl: 'https://api.example/gateway' }, 'owner');
  const signal = new AbortController().signal;
  let settings: Response;
  let installation: Response;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    if (url === api.url('/api/admin/settings')) {
      assert.equal(headers.get('Authorization'), 'Bearer owner');
      return settings;
    }
    assert.equal(url, api.url('/api/public/installation'));
    assert.equal(headers.has('Authorization'), false);
    return installation;
  });
  settings = Response.json({ siteTitle: '原站点' });
  assert.equal((await ownerSettings(api, signal))?.siteTitle, '原站点');
  settings = Response.json(null);
  await assert.rejects(ownerSettings(api, signal), /有效的站点设置/);
  settings = Response.json({ error: '重新登录' }, { status: 401 });
  await assert.rejects(ownerSettings(api, signal), error => error instanceof RequestError && error.status === 401);

  const absent = () => Response.json({ error: '未找到内容' }, { status: 404 });
  const missingRoute = () => new Response('not found', { status: 404 });
  settings = absent();
  installation = Response.json({ initialized: false, setupTokenConfigured: false });
  assert.equal(await ownerSettings(api, signal), undefined);
  settings = absent();
  installation = missingRoute();
  assert.equal(await ownerSettings(api, signal), undefined);
  settings = absent();
  installation = Response.json({ initialized: true });
  await assert.rejects(ownerSettings(api, signal), /无法确认/);
  settings = missingRoute();
  installation = missingRoute();
  await assert.rejects(ownerSettings(api, signal), /无法确认/);
});
