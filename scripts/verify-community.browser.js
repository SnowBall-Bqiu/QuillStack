async (start) => {
  // Test the deployed CMS reader locally. All identity, newsletter and friend
  // actions are fixtures. Never send a mutating request to a running site.
  const base = new URL(start.url());
  const local = (u) =>
    u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (!local(base)) throw new Error('Open the local CMS preview first');
  const browser = start.context().browser();
  const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const result = { engine: browser.browserType().name(), checks: [], posts: [] };
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const check = (condition, name) => {
    if (!condition) throw Error(name);
    result.checks.push(name);
  };
  const gate = () => {
    let release;
    const ready = new Promise((resolve) => {
      release = resolve;
    });
    return { ready, release };
  };
  const identity = gate(),
    cancel = gate(),
    sent = gate();
  let scenario, me, gets;
  await context.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    const reply = (json, status = 200) =>
      route.fulfill({
        status,
        json,
        headers: {
          'access-control-allow-origin': base.origin,
          'access-control-allow-headers': 'content-type, authorization',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
        },
      });
    if (!local(u)) return route.abort();
    if (req.method() === 'OPTIONS') return reply({});
    if (u.pathname === '/api/community/me') {
      me++;
      if (scenario === 'friends' && me === 1) return reply({ error: 'try again' }, 503);
      if (scenario === 'late') await identity.ready;
      return reply({
        user: { role: 'reader', id: 'sample', username: 'reader', displayName: 'Mock account' },
        installed: true,
        friendRequests: true,
        registration: 'open',
        captcha: {},
      });
    }
    if (u.pathname.startsWith('/api/community/newsletter')) {
      if (req.method() === 'GET') {
        gets++;
        if (['confirm', 'cancel'].includes(scenario) && gets === 1)
          return reply({ error: 'try again' }, 503);
        return reply({
          enabled: scenario !== 'paused',
          active: scenario === 'paused',
          pending: false,
          expired: scenario === 'expired',
        });
      }
      const { action } = req.postDataJSON();
      result.posts.push(action);
      if (scenario === 'late') {
        sent.release();
        await cancel.ready;
      }
      return reply({ enabled: true, active: action !== 'unsubscribe', pending: false });
    }
    if (
      req.method() === 'GET' &&
      (u.origin === base.origin || u.pathname.startsWith('/api/public/'))
    )
      return route.continue();
    return route.abort();
  });
  const go = async (name, path) => {
    scenario = name;
    me = gets = 0;
    await page.goto(base.origin + path, { waitUntil: 'domcontentloaded', timeout: 25000 });
  };
  const button = (name) => page.getByRole('button', { name, exact: true }).first();
  const message = (value) => page.getByText(value, { exact: true }).first();
  const clean = () => page.url() === base.origin + '/account';
  try {
    await go('confirm', '/account#confirm=example');
    await button('重试').waitFor();
    check(
      !(await button('确认订阅文章更新').isVisible()) && !result.posts.length,
      'confirmation waits for status',
    );
    await button('重试').click();
    await button('确认订阅文章更新').click();
    await message('已确认订阅。').waitFor();
    check(
      gets === 2 && clean() && (await button('取消订阅').isVisible()),
      'confirmation retry and clean URL',
    );
    // Change the fragment without reloading the account document.
    await go('cancel', '/account#unsubscribe=example');
    await button('确认退订').click();
    await button('重试').waitFor();
    check(
      (await message('已取消订阅。').isVisible()) && clean(),
      'cancellation survives status failure',
    );
    await button('重试').click();
    await button('发送确认邮件').waitFor();
    check(
      gets === 2 && result.posts.join(',') === 'confirm,unsubscribe',
      'no repeated cancellation',
    );
    await go('expired', '/account#confirm=example');
    await message('原确认链接已过期，请重新发送确认邮件。').waitFor();
    check(!(await button('确认订阅文章更新').isVisible()), 'expired link');
    await go('paused', '/account');
    await message('站主已暂停发送邮件。').waitFor();
    check(await button('取消订阅').isVisible(), 'cancellation remains available while paused');
    await go('friends', '/friends');
    await button('重新连接').click();
    await button('在线申请友链').waitFor();
    check(me === 2, 'friend reconnect');
    await go('late', '/account#unsubscribe=example');
    await button('确认退订').click();
    await Promise.race([sent.ready, page.waitForTimeout(2500)]);
    check(
      result.posts.at(-1) === 'unsubscribe' && result.posts.length === 3,
      'token does not depend on login',
    );
    identity.release();
    await message('Mock account').waitFor();
    cancel.release();
    await message('已取消订阅。').waitFor();
    check(clean() && result.posts.length === 3, 'cancellation survives identity refresh');
    if (errors.length) throw Error(errors.join(', '));
    return result;
  } finally {
    identity.release();
    cancel.release();
    await context.close();
  }
}
