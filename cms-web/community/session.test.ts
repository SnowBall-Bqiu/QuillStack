import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Client, RequestError } from '../api';
import { accountNameProblem, installationDatabase, readIdentity, restoreSession, sessionKey, storeSession, validSessionToken } from './session';

const config = { siteUrl: 'https://blog.example', apiBaseUrl: 'https://api.example' };

test('用户名和昵称按服务端的 Unicode 字符数校验，合法扩展汉字不会被截断', () => {
  assert.equal(accountNameProblem('  ' + '𠮷'.repeat(48) + ' ', '🌱'.repeat(48)), '');
  assert.match(accountNameProblem('𠮷'.repeat(49), ''), /用户名/);
  assert.match(accountNameProblem('𠮷𠮷', ''), /用户名/);
  assert.match(accountNameProblem('owner', '🌱'.repeat(49)), /昵称/);
});

test('同标签页刷新后可恢复会话，站主、读者和不同 API 独立退出', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  });

  const client = new Client(config);
  const other = new Client({ ...config, apiBaseUrl: 'https://api.example/other' });
  const owner = sessionKey(client, 'owner');
  const reader = sessionKey(client, 'reader');
  assert.equal(reader, 'qs-reader:' + config.apiBaseUrl);
  assert.equal(restoreSession(owner), '');
  assert.ok(storeSession(owner, 'sample-owner'));
  assert.ok(storeSession(reader, 'sample-reader'));
  assert.equal(restoreSession(sessionKey(new Client(config), 'owner')), 'sample-owner');
  assert.equal(restoreSession(sessionKey(other, 'owner')), '');
  assert.equal(restoreSession(sessionKey(other, 'reader')), '');
  assert.ok(storeSession(owner, ''));
  assert.ok(!data.has(owner));
  assert.equal(restoreSession(reader), 'sample-reader');
  for (const damaged of ['bad\r\nheader', '   ', '中文', 'emoji😀']) {
    data.set(owner, damaged);
    assert.equal(restoreSession(owner), '');
    assert.equal(restoreSession(reader), 'sample-reader');
  }
  assert.equal(validSessionToken('older.token-1_2+/='), true);
  assert.equal(validSessionToken(null), false);
});

test('浏览器限制标签页存储时可以继续加载和登录', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() { throw new Error('Storage disabled'); },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  });
  const key = sessionKey(new Client(config), 'owner');
  assert.equal(restoreSession(key), '');
  assert.equal(storeSession(key, 'sample'), false);
  assert.equal(storeSession(key, ''), false);
});

test('旧版身份响应兼容注册开关和缺失的验证场景，现有验证配置优先', async t => {
  const api = new Client(config);
  const signal = new AbortController().signal;
  let payload: unknown = { installed: true, registrationEnabled: true, user: null };
  t.mock.method(globalThis, 'fetch', async () => Response.json(payload));
  const previous = await readIdentity(api, signal);
  assert.equal(previous.registration, 'open');
  assert.equal(previous.captcha.owner.provider, 'off');
  assert.equal(previous.captcha.friendRequest.provider, 'off');
  assert.equal(previous.friendRequests, false);
  const login = { provider: 'turnstile', siteKey: 'public' };
  payload = { installed: true, registration: 'invite', registrationEnabled: false, captcha: { login } };
  const current = await readIdentity(api, signal);
  assert.equal(current.registration, 'invite');
  assert.deepEqual(current.captcha.login, login);
  assert.equal(current.user, null);
  payload = { installed: false };
  assert.equal((await readIdentity(api, signal)).registration, 'closed');
  for (payload of [null, {}, { installed: 'false' }, { installed: true, user: { role: 'other' } }]) {
    await assert.rejects(readIdentity(api, signal), /安装状态/);
  }
});

test('首次安装兼容旧接口，仅在服务明确未配置令牌时要求重启后重试', async t => {
  const api = new Client(config);
  const signal = new AbortController().signal;
  let response: Response;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'https://api.example/api/public/installation');
    return response;
  });
  for (const status of [404, 405]) {
    response = new Response('not found', { status });
    assert.equal(await installationDatabase(api, signal), undefined);
  }
  response = new Response('<html>static fallback</html>');
  assert.equal(await installationDatabase(api, signal), undefined);
  response = Response.json({ initialized: false, database: 'SQLite' });
  assert.equal(await installationDatabase(api, signal), 'SQLite');
  for (const initialized of [true, false]) {
    response = Response.json({ initialized, database: 'MySQL', setupTokenConfigured: false });
    await assert.rejects(installationDatabase(api, signal), /CMS_ADMIN_TOKEN/);
    response = Response.json({ initialized, database: 'MySQL', setupTokenConfigured: true });
    assert.equal(await installationDatabase(api, signal), initialized ? undefined : 'MySQL');
  }
  response = Response.json({ error: '暂时不可用' }, { status: 503 });
  await assert.rejects(installationDatabase(api, signal), error => error instanceof RequestError && error.status === 503);
});
