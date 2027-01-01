import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { engines } from './browsers.mjs';
import { note, npm, withApi, work } from './core.mjs';

const origin = 'http://127.0.0.1:9100';
const admin = origin + '/admin/';
const post = origin + '/posts/browser-e2e';
const title = 'Browser publishing scenario';
const body = 'Only published content is visible';
const message = 'A reader is checking moderation';
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function submit(page, locator, method, path) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => {
      const url = new URL(r.url());
      return url.origin === origin && r.request().method() === method && path.test(url.pathname);
    }),
    locator.click(),
  ]);
  assert.ok(response.ok(), method + ' ' + path + ' returned ' + response.status());
  return response;
}

async function account(page, action, password, setupToken) {
  const form = page.locator('form.qs-account');
  if (setupToken) await form.locator('[name=setupToken]').fill(setupToken);
  await form.locator('[name=username]').fill(action === 'register' ? 'ReadCI' : 'OwnerCI');
  await form.locator('[name=password]').fill(password);
  if (action !== 'login') await form.locator('[name=confirmation]').fill(password);
  await submit(
    page,
    form.locator('button[type=submit]'),
    'POST',
    new RegExp('^/api/community/' + action + '$'),
  );
}

// Distinct session storage and cookies for all three actors. No API responses are mocked.
async function journey(browser, engine, token) {
  const errors = [];
  const contexts = [];
  async function actor(width) {
    const context = await browser.newContext({
      locale: 'zh-CN',
      reducedMotion: 'reduce',
      viewport: { width, height: 960 },
    });
    contexts.push(context);
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return url.origin === origin ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => errors.push(error.message));
    return page;
  }
  try {
    const owner = await actor(1440);
    const reader = await actor(390);
    const guest = await actor(1280);
    const password = randomUUID() + 'Ac9!';
    const write = button(owner, '写文章');
    const open = async () => {
      await owner.goto(admin);
      await owner
        .locator('article[data-article] button.summary')
        .filter({ hasText: title })
        .first()
        .click();
      await owner.locator('#editor-content').waitFor();
      assert.equal(await owner.locator('#editor-content').inputValue(), body);
    };

    await owner.goto(admin);
    await account(owner, 'install', password, token);
    await write.waitFor();
    await submit(owner, button(owner, '退出登录'), 'POST', /^\/api\/community\/logout$/);
    await account(owner, 'login', password);
    await write.waitFor();
    await owner.goto(admin + '?page=interaction&tab=settings');
    await owner.locator('[data-interaction-field="interaction-registration"]').click();
    await owner.getByRole('option', { name: '开放注册', exact: true }).click();
    await submit(owner, button(owner, '保存设置'), 'PUT', /^\/api\/admin\/community\/settings$/);
    await owner.locator('.ip-actions [role=status]').waitFor();
    await note(engine + ' installed the owner, signed out and in and opened reader registration');

    await owner.goto(admin);
    await write.click();
    await owner.locator('#editor-title').fill(title);
    await owner.getByPlaceholder('hello-quillstack').fill('browser-e2e');
    await owner.locator('#editor-content').fill(body);
    await submit(owner, button(owner, '保存草稿'), 'POST', /^\/api\/admin\/articles$/);
    await write.waitFor();
    assert.equal((await guest.goto(post)).status(), 404);
    assert.ok(!(await guest.locator('body').innerText()).includes(body));
    await open();
    await submit(owner, button(owner, '发布文章'), 'PUT', /^\/api\/admin\/articles\/[^/]+$/);
    await write.waitFor();
    assert.equal((await guest.goto(post)).status(), 200);
    await guest.locator('article[data-print-article]').getByText(body, { exact: true }).waitFor();
    // A social client receives only the copied browser URL and executes no JS.
    const page = await fetch(guest.url() + '?utm_source=chat', { redirect: 'manual' });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('<meta property="og:url" content="' + post + '"'));
    const image = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
    assert.ok(image?.startsWith(origin + '/share/images/articles/'));
    assert.ok(html.includes('<meta name="twitter:image" content="' + image + '"'));
    const response = await fetch(image, { redirect: 'manual' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.ok((await response.arrayBuffer()).byteLength > 1000);
    await note(engine + ' published the draft and verified the copied link and public JPEG');

    await reader.goto(origin + '/account');
    await button(reader, '注册读者账号').click();
    await account(reader, 'register', randomUUID() + 'Zb2!');
    await button(reader, '退出登录').waitFor();
    await reader.goto(post);
    const like = reader.locator('.qs-like button[aria-pressed]');
    await submit(reader, like, 'POST', /^\/api\/community\/like$/);
    await reader.locator('.qs-like button[aria-pressed=true]').waitFor();
    await reader.getByPlaceholder('分享你的想法…').fill(message);
    const comment = await submit(
      reader,
      button(reader, '提交评论'),
      'POST',
      /^\/api\/community\/comment$/,
    );
    assert.equal((await comment.json()).status, 'pending');
    await guest.reload();
    await guest.locator('.qs-like button[aria-pressed]').waitFor();
    assert.equal(await guest.getByText(message, { exact: true }).count(), 0);
    await owner.goto(admin + '?page=interaction&tab=comments');
    await owner.getByText(message, { exact: true }).waitFor();
    await submit(owner, button(owner, '批准'), 'PUT', /^\/api\/admin\/community\/comments\/[^/]+$/);
    await owner.getByText('评论已批准。', { exact: true }).waitFor();
    await guest.reload();
    await guest.getByText(message, { exact: true }).waitFor();
    await note(
      engine + ' registered a mobile reader, liked, commented, approved and checked visibility',
    );

    await open();
    owner.once('dialog', (dialog) => dialog.accept());
    await submit(owner, button(owner, '撤稿'), 'PUT', /^\/api\/admin\/articles\/[^/]+$/);
    await write.waitFor();
    assert.equal((await guest.reload()).status(), 404);
    assert.ok(!(await guest.locator('body').innerText()).includes(body));
    assert.equal((await fetch(image, { method: 'HEAD', redirect: 'manual' })).status, 404);
    assert.deepEqual(errors, []);
    await note(engine + ' withdrew the article and verified a fresh 404');
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
}

npm('build:cms');
npm('build:template');
await engines(async (browser, engine) => {
  const storage = await mkdtemp(join(work, engine + '-'));
  const token = randomUUID();
  await withApi({ storage, token, port: 9100, seed: true, site: origin }, () =>
    journey(browser, engine, token),
  );
});
