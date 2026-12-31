import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Client, RequestError } from '../api';
import {
  capResources, instanceRoot, resolveProvider, sceneKeys, serviceReady, validateServices,
  type CaptchaSettings,
} from './rules';

function settings(): CaptchaSettings {
  return {
    provider: 'cap',
    cap: { endpoint: 'https://cap.example.org/', source: 'instance', siteKey: 'public', secretSet: true },
    turnstile: { siteKey: 'public', hostnames: ['example.org'], secretSet: true },
    geetest: { siteKey: 'public', secretSet: true },
    checks: {
      owner: 'cap', signup: 'inherit', login: 'inherit',
      guestComment: 'geetest', memberComment: 'off', like: 'off', friendRequest: 'inherit',
    },
  };
}

test('切换默认服务仅作用于继承项，恢复继承立即采用当前设置', () => {
  const config = settings();
  const current = () => sceneKeys.map(k => resolveProvider(config, k));
  assert.deepEqual(current(), ['cap', 'cap', 'cap', 'geetest', 'off', 'off', 'cap']);
  config.provider = 'turnstile';
  assert.deepEqual(current(), ['cap', 'turnstile', 'turnstile', 'geetest', 'off', 'off', 'turnstile']);
  config.checks.owner = 'inherit';
  config.checks.like = 'inherit';
  assert.equal(resolveProvider(config, 'owner'), 'turnstile');
  assert.equal(resolveProvider(config, 'like'), 'turnstile');
  config.provider = 'off';
  assert.deepEqual(current(), ['off', 'off', 'off', 'geetest', 'off', 'off', 'off']);
});

test('被引用的验证服务必须配齐参数，删除密钥时指出受影响的场景', () => {
  const config = settings();
  assert.equal(validateServices(config), '');
  config.cap.clearSecret = true;
  assert.match(validateServices(config), /全局默认.*站主登录.*读者注册.*读者登录/);
  config.provider = 'off';
  assert.match(validateServices(config), /站主登录/);
  config.checks.owner = 'inherit';
  assert.equal(validateServices(config), '');
  assert.equal(serviceReady('turnstile', { ...config.turnstile, hostnames: [] }), false);
  assert.equal(serviceReady('turnstile', { ...config.turnstile, secretSet: false, secret: ' ' }), false);
  assert.equal(serviceReady('geetest', { ...config.geetest, secretSet: false, secret: 'fixture' }), true);
});

test('Cap 在验证实例与 CDN 间切换仅影响组件资源来源', () => {
  const config = settings().cap;
  const local = capResources({ ...config, provider: 'cap' });
  assert.deepEqual(local, {
    api: 'https://cap.example.org/public/',
    script: 'https://cap.example.org/assets/widget.js',
    wasm: 'https://cap.example.org/assets/cap_wasm_bg.wasm',
    hash: 'https://cap.example.org/assets/hashwx.wasm',
  });
  const cdn = capResources({ ...config, provider: 'cap', source: 'cdn' });
  assert.equal(cdn.api, local.api);
  assert.match(cdn.script, /^https:\/\/cdn\.jsdelivr\.net\/npm\/cap-widget@\d+\.\d+\.\d+$/);
  assert.equal(cdn.wasm, undefined);
  assert.equal(cdn.hash, undefined);
  assert.equal(instanceRoot('http://localhost:8123/'), 'http://localhost:8123');
  assert.equal(instanceRoot('http://127.0.0.1:8123/service///'), 'http://127.0.0.1:8123/service');
  for (const invalid of ['http://example.org', 'https://example.org/#bad', 'https://example.org/?bad']) {
    assert.throws(() => instanceRoot(invalid));
  }
});

test('管理与互动请求携带当前用户身份，公开页面仍匿名请求', async t => {
  const client = new Client({ siteUrl: 'https://blog.example', apiBaseUrl: 'https://api.example' }, 'fixture');
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests.push(new Request(url, options));
    return Response.json({ ok: true });
  });
  await client.get('/api/public/settings');
  await client.get('/api/admin/community/settings');
  await client.community('view', { kind: 'article', id: 'post-id' });
  assert.deepEqual(requests.map(req => req.headers.get('Authorization')), [null, 'Bearer fixture', 'Bearer fixture']);
  assert.equal(requests[2].method, 'POST');
  assert.equal(requests[2].url, 'https://api.example/api/community/view');
  assert.deepEqual(await requests[2].json(), { kind: 'article', id: 'post-id' });
  assert.ok(requests.every(req => req.cache === 'no-store' && req.redirect === 'error'));
});

test('审核或验证失败时保留 API 状态和提示，交给调用方显示', async t => {
  const client = new Client({ siteUrl: 'https://blog.example', apiBaseUrl: 'https://api.example' });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: '请重新验证' }, { status: 403 }));
  await assert.rejects(client.community('comment', {}), (e: unknown) =>
    e instanceof RequestError && e.status === 403 && e.message === '请重新验证');
});
