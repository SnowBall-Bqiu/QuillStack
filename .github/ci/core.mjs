import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, mkdtemp, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(
  process.env.GITHUB_ACTIONS,
  'true',
  'These fixtures only run on disposable GitHub runners',
);
assert.equal(process.cwd(), process.env.GITHUB_WORKSPACE);
assert.ok(process.env.RUNNER_TEMP);
export const work = await mkdtemp(join(process.env.RUNNER_TEMP, 'qs-ci-'));
export const binary = resolve('services/cms/target/debug/quillstack-cms');
export const npm = (...args) => execFileSync('npm', ['run', ...args], { stdio: 'inherit' });

export async function note(text) {
  console.log(text);
  await appendFile(process.env.GITHUB_STEP_SUMMARY, '- ' + text + '\n');
}

export async function waitForHttp(url, child, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (child && (child.exitCode !== null || child.signalCode))
      throw Error('Server exited before readiness');
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2000) });
      await response.body?.cancel();
      if (response.status === 200) return;
    } catch {
      /* Still starting. */
    }
    await delay(400);
  }
  throw Error('Service never became ready at ' + url);
}

export async function withServer(command, args, options, url, fn) {
  const child = spawn(command, args, { stdio: 'inherit', ...options });
  const stopped = once(child, 'exit');
  try {
    await waitForHttp(url, child);
    return await fn();
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGINT');
    const timer = setTimeout(() => child.kill('SIGKILL'), 12000);
    try {
      await stopped;
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function withApi({ storage, port, site, token, database, seed }, fn) {
  const env = {
    ...process.env,
    DATABASE_URL: database ?? 'sqlite://site.sqlite?mode=rwc',
    CMS_BIND: '127.0.0.1:' + port,
    CMS_ADMIN_TOKEN: token,
    CMS_SITE_URL: site,
    CMS_WEB_DIR: resolve('dist/cms'),
    CMS_SEED_CONTENT: String(seed),
    CMS_MEDIA_DIR: join(storage, 'media'),
    CMS_CONTENT_DIR: resolve('content'),
    CMS_TEMPLATE_FILE: resolve('_qs/template.zip'),
  };
  return withServer(binary, [], { env, cwd: storage }, 'http://127.0.0.1:' + port + '/healthz', fn);
}

export function client(origin, token) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  return async (
    path,
    { body, method = body == null ? 'GET' : 'POST', status = 200, binary = false } = {},
  ) => {
    const bytes = Buffer.isBuffer(body);
    const headers = {};
    if (token) headers.authorization = 'Bearer ' + token;
    if (body != null)
      headers['content-type'] = bytes ? 'application/octet-stream' : 'application/json';
    const response = await fetch(origin + path, {
      method,
      headers,
      redirect: 'manual',
      body: bytes ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    const result = Buffer.from(await response.arrayBuffer());
    assert.equal(
      response.status,
      status,
      method + ' ' + path.split('?')[0] + ' returned HTTP ' + response.status,
    );
    if (binary) return result;
    return response.headers.get('content-type')?.includes('json') && result.length
      ? JSON.parse(result)
      : result.toString();
  };
}

export async function fixtureSettings(update) {
  const { parse, stringify } = await import('yaml');
  const { writeFile } = await import('node:fs/promises');
  const file = 'content/settings.yaml';
  const data = parse(await readFile(file, 'utf8'));
  data.readerServices = update;
  await writeFile(file, stringify(data, { lineWidth: 0 }));
}
