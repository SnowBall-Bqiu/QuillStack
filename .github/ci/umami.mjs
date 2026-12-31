import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyDeployment } from '../../scripts/verify-deployment.mjs';
import { client, fixtureSettings, note, npm, withApi, withServer, work } from './core.mjs';
import { engines, runCheck, serve } from './browsers.mjs';

const stats = 'http://127.0.0.1:3300';
const api = 'http://127.0.0.1:8787';
const cms = 'http://127.0.0.1:9100';
const isr = 'http://127.0.0.1:9003';
const container = process.env.PG_CONTAINER;
assert.match(container, /^[a-f0-9]{12,64}$/);
// A fresh local Umami container and an empty database are created for each matrix entry.
const login = await client(stats)('/api/auth/login', {
  body: { username: 'admin', password: 'umami' },
});
assert.ok(login.token);
const site = await client(stats, login.token)('/api/websites', {
  body: { name: 'QuillStack CI', domain: 'localhost' },
});
assert.match(site.id, /^[0-9a-f-]{36}$/i);
const configure = (umamiTag) =>
  fixtureSettings({
    umamiWebsiteId: site.id,
    umamiTag,
    umamiEnabled: true,
    umamiEvents: true,
    umamiScriptUrl: stats + '/script.js',
    umamiHostUrl: stats,
    umamiDomains: '127.0.0.1',
  });
await configure('static');
npm('build');
npm('build:cms');
npm('build:template');
const [first] = JSON.parse(await readFile('out/search-index.json', 'utf8'));
assert.ok(first?.slug, 'A published article is required for the event check');
const article = '/posts/' + first.slug;
const expected = [];
async function track(browser, origin, tag) {
  const ctx = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const requests = [],
    failures = [];
  let loads = 0,
    acknowledged = 0;
  const wait = async (n) => {
    for (let i = 0; i < 100 && acknowledged < n; i++) await delay(100);
    assert.equal(acknowledged, n, tag + ' send acknowledgements, errors: ' + failures.join(', '));
  };
  try {
    await ctx.addInitScript(() =>
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } }),
    );
    page.on('pageerror', (e) => failures.push(e.message));
    page.on('response', (response) => {
      if (response.url() === stats + '/api/send' && response.request().method() === 'POST') {
        if (response.ok()) acknowledged++;
        else failures.push('HTTP ' + response.status());
      }
    });
    await ctx.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (![origin, api, stats].includes(url.origin)) return route.abort();
      if (url.origin === stats) {
        if (url.pathname === '/script.js' && request.method() === 'GET') loads++;
        if (request.method() === 'POST') {
          const headers = await request.allHeaders();
          const { payload } = request.postDataJSON();
          if (
            headers.cookie ||
            headers.referer?.includes('do-not-collect') ||
            request.postData().includes('do-not-collect')
          )
            failures.push('Private data was sent');
          if (payload.website !== site.id || payload.tag !== tag)
            failures.push('Unexpected website or tag');
          requests.push([tag, payload.name || 'pageview', payload.url]);
        }
      }
      return route.continue();
    });
    await page.goto(origin + article + '?source=do-not-collect#anchor');
    const allow = page.getByRole('button', { name: '同意统计', exact: true });
    await allow.waitFor();
    assert.equal(loads + requests.length, 0);
    await allow.click();
    await wait(1);
    assert.equal(loads, 1);
    await page.locator('button[data-qs-action="copy-link"]:visible').first().click();
    await wait(2);
    await page.evaluate(() => {
      location.hash = 'do-not-collect';
    });
    await delay(250);
    await page.goto(origin + '/archives');
    await wait(3);
    await page.waitForFunction(() => !!document.documentElement.dataset.qsReading);
    await page.locator('button[data-theme-switch]:visible').first().click();
    await page.getByRole('menuitem', { name: /^(阅读设置|Reading settings)$/ }).click();
    await page.getByLabel('允许访问统计').uncheck();
    await page.waitForFunction(
      () => !window.umami && !document.querySelector('script[data-website-id]'),
    );
    const prior = loads;
    await page.goto(origin + '/');
    await page.waitForFunction(() => !!document.documentElement.dataset.qsReading);
    await delay(400);
    assert.equal(loads, prior);
    const events = [
      [tag, 'pageview', article],
      [tag, 'copy-link', article],
      [tag, 'pageview', '/archives'],
    ];
    assert.deepEqual(requests, events);
    assert.deepEqual(failures, []);
    expected.push(...events.map((row) => row.join('|')));
  } finally {
    await ctx.close();
  }
}

async function exercise() {
  await serve(9002, {}, async (home) => {
    await serve(9100, { cms: true, api }, async (panel) => {
      for (const [target, url] of [
        ['static', home],
        ['cms', panel],
        ['isr', isr],
      ]) {
        const args = ['--target', target, '--url', url];
        if (target === 'cms') args.push('--api', api, '--site', cms);
        const message = await verifyDeployment(args);
        assert.match(message, /Umami/);
        await note(message);
      }
      await engines(async (browser, engine) => {
        await runCheck(browser, 'community', panel);
        for (const [tag, origin] of [
          ['static', home],
          ['cms', panel],
          ['isr', isr],
        ]) {
          console.log(engine, tag);
          await track(browser, origin, tag);
        }
      });
    });
  });
}

await configure('cms');
await withApi(
  { storage: work, port: 8787, site: cms, token: randomUUID(), seed: true },
  async () => {
    assert.equal((await client(api)('/api/public/settings')).readerServices.umamiTag, 'cms');
    await configure('isr');
    npm('build:isr');
    await withServer(
      process.execPath,
      ['scripts/isr.mjs', 'start', '--hostname', '127.0.0.1', '--port', '9003'],
      {},
      isr,
      exercise,
    );
  },
);

// Compare the entire isolated database, including any excess or duplicate events.
const sql =
  "SELECT tag,coalesce(nullif(event_name,''),'pageview'),url_path,coalesce(url_query,''),coalesce(referrer_query,'') FROM website_event";
const rows = execFileSync(
  'docker',
  [
    'exec',
    container,
    'psql',
    '-XAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'ci',
    '-d',
    'umami',
    '-c',
    sql,
  ],
  { encoding: 'utf8' },
)
  .trim()
  .split('\n');
assert.equal(expected.length, 27);
assert.deepEqual(rows.sort(), expected.map((value) => value + '||').sort());
await note(
  'PostgreSQL matched 18 page views and 9 copy events. No URL or referrer queries were stored.',
);
