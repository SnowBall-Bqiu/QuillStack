async (start) => {
  // Only use a local test build configured for Umami Cloud with a sample
  // website ID. Intercept the script, all analytics posts, and external assets.
  const root = new URL(start.url() === 'about:blank' ? 'http://127.0.0.1:9002' : start.url());
  const loopback = (url) =>
    url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!loopback(root)) throw new Error('Open the local preview first');
  const browser = start.context().browser();
  const results = { engine: browser.browserType().name(), cases: [] };
  const assert = (ok, message) => {
    if (!ok) throw new Error(message);
  };
  for (const scenario of ['decline', 'dnt', 'gpc', 'opt-out', 'allow', 'restore']) {
    const ctx = await browser.newContext({ reducedMotion: 'reduce' });
    try {
      const page = await ctx.newPage();
      const errors = [];
      let scripts = 0;
      page.on('pageerror', (error) => errors.push(error.message));
      await ctx.addInitScript((test) => {
        if (test === 'dnt') Object.defineProperty(navigator, 'doNotTrack', { value: '1' });
        if (test === 'gpc')
          Object.defineProperty(navigator, 'globalPrivacyControl', { value: true });
        if (test === 'opt-out') localStorage.setItem('umami.disabled', '1');
      }, scenario);
      await ctx.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.href === 'https://cloud.umami.is/script.js') {
          scripts++;
          return route.fulfill({
            contentType: 'text/javascript',
            body: 'window.umami = {track(value) {const list = JSON.parse(sessionStorage.getItem("views") || "[]");list.push(value);sessionStorage.setItem("views", JSON.stringify(list))}}',
          });
        }
        if (
          request.method() === 'GET' &&
          loopback(url) &&
          (url.origin === root.origin || url.pathname.startsWith('/api/public/'))
        )
          return route.continue();
        return route.abort();
      });
      const views = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('views') || '[]'));
      const allow = page.getByRole('button', { name: /^(同意统计|Allow analytics)$/ });
      const ready = () => page.waitForFunction(() => !!document.documentElement.dataset.qsReading);
      const navigation = { waitUntil: 'domcontentloaded', timeout: 25000 };
      await page.goto(root.origin + '/?filter=test-private#anchor', navigation);
      await ready();
      if (scenario === 'dnt' || scenario === 'gpc') {
        await page.waitForTimeout(200);
        assert(!(await allow.count()), 'Blocked tracking still asks for consent');
      } else {
        await allow.waitFor({ timeout: 6000 });
        assert(scripts === 0, 'Analytics loaded before consent');
        if (scenario === 'decline') {
          await page.getByRole('button', { name: /^(拒绝|Decline)$/ }).click();
        } else {
          await allow.click();
        }
        if (scenario === 'allow' || scenario === 'restore') {
          const count = (n) =>
            page
              .waitForFunction(
                (expected) =>
                  JSON.parse(sessionStorage.getItem('views') || '[]').length === expected,
                n,
                { timeout: 12000 },
              )
              .catch(async () => {
                throw new Error(
                  'Expected ' +
                    n +
                    ' Umami views, received ' +
                    (await views()).length +
                    ' after ' +
                    scripts +
                    ' script loads. ' +
                    errors.join(', '),
                );
              });
          await count(1);
          const script = page.locator('script[data-website-id]');
          assert((await script.count()) === 1, 'Expected one Umami loader');
          assert(
            (await script.getAttribute('data-auto-track')) === 'false',
            'Duplicate auto tracking',
          );
          if (scenario === 'restore') {
            // Browser automation may disable the actual back/forward cache.
            // Exercise its lifecycle independently of the engine's cache policy.
            const restore = (change) =>
              page.evaluate((choice) => {
                window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
                if (choice === 'exclude') localStorage.setItem('umami.disabled', '1');
                if (choice === 'include') localStorage.removeItem('umami.disabled');
                if (choice === 'deny') {
                  const key = Object.keys(localStorage).find((k) =>
                    k.startsWith('qs.permission.v2:'),
                  );
                  if (!key) throw new Error('Missing Umami consent');
                  localStorage.setItem(key, 'deny');
                }
                window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
              }, change);
            await restore('unchanged');
            await count(2);
            assert(scripts === 1, 'Restoring a cached page reloaded the script');
            await restore('exclude');
            await script.waitFor({ state: 'detached', timeout: 6000 });
            assert((await views()).length === 2, 'Local exclusion was ignored on restore');
            await restore('include');
            await count(3);
            await restore('deny');
            await script.waitFor({ state: 'detached', timeout: 6000 });
            assert((await views()).length === 3, 'Revoked consent was ignored on restore');
          } else {
            const link = page
              .locator('[data-reader-navigation] a[href="/archives"]:visible')
              .first();
            if (await link.count()) await link.click();
            else await page.goto(root.origin + '/archives', navigation);
            await ready();
            await count(2);
            const events = await views();
            assert(events[0].url === '/' && events[1].url === '/archives', 'Unexpected page paths');
            assert(
              !JSON.stringify(events).match(/test-private|#anchor/),
              'Private URL data in event',
            );
            await page
              .locator('button[data-theme-switch]:visible')
              .first()
              .click({ timeout: 6000 });
            await page
              .getByRole('menuitem', { name: /^(阅读设置|Reading settings)$/ })
              .click({ timeout: 6000 });
            await page.getByLabel(/允许访问统计|Allow analytics/).uncheck();
            await page.keyboard.press('Escape');
          }
          await page.reload(navigation);
          await ready();
        } else await page.reload(navigation);
      }
      await page.waitForTimeout(250);
      const count = (await views()).length;
      assert(!errors.length, errors.join(', '));
      const expected = scenario === 'allow' ? 2 : scenario === 'restore' ? 3 : 0;
      assert(count === expected && (expected > 0 || scripts === 0), scenario);
      results.cases.push({ scenario, scripts, count });
    } finally {
      await ctx.close();
    }
  }
  return results;
}
