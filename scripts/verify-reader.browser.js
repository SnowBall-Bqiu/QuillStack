async (start) => {
  // Use playwright-cli run-code --filename against a local production preview.
  // Run in fresh contexts. No reader cookies, remote assets or writes are needed.
  const url = new URL(start.url() === 'about:blank' ? 'http://127.0.0.1:9002' : start.url());
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Open the local static preview first.');
  }
  const browser = start.context().browser();
  const results = { engine: browser.browserType().name(), direct: 0, interactive: 0 };
  const paths = ['/', '/archives', '/category', '/search?q=QuillStak'];
  for (const javaScriptEnabled of [false, true]) {
    const context = await browser.newContext({ javaScriptEnabled, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const errors = [];
      let delay = 0;
      page.on('pageerror', (error) => errors.push(error.message));
      await context.route('**/*', async (route) => {
        const request = route.request();
        const resource = new URL(request.url());
        if (resource.origin !== url.origin || request.method() !== 'GET') return route.abort();
        if (resource.pathname.includes('/error-')) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        return route.continue();
      });
      if (javaScriptEnabled) {
        await page.addInitScript(() => {
          const observer = new MutationObserver(() => {
            const main = document.getElementById('reader-main');
            if (!main) return;
            window.originalMain = main;
            observer.disconnect();
          });
          observer.observe(document, { childList: true, subtree: true });
        });
      }
      for (const ms of javaScriptEnabled ? [250, 400, 0, 130] : [0]) {
        delay = ms;
        await page.setViewportSize({ width: ms > 150 ? 1440 : 360, height: 820 });
        for (const path of paths) {
          const response = await page.goto(url.origin + path, { waitUntil: 'load' });
          if (!response.ok()) throw new Error(path + ' returned ' + response.status());
          await page.locator('#reader-main').waitFor({ state: 'visible', timeout: 8000 });
          if (!javaScriptEnabled) {
            const inactive = page.locator(
              '[data-requires-script]:visible, .qs-collection:visible, .qs-metrics-placeholder:visible, ' +
                '[data-reader-navigation] button:visible, #qs-comments > button:visible',
            );
            if (await inactive.count()) throw new Error(path + ' shows inactive controls');
            await page.locator('[data-reader-navigation] a[href="/archives"]:visible').first()
              .waitFor({ state: 'visible', timeout: 4000 });
            if (path.startsWith('/search')) {
              await page.locator('main a[href="/archives"]').first().waitFor({ state: 'visible' });
            }
            if (path === '/') {
              const first = page.locator('[data-article-slug] h2 a').first();
              if (await first.count()) {
                const href = await first.getAttribute('href');
                if (!href?.startsWith('/posts/')) throw new Error('Missing canonical post URL');
                paths.push(href);
              }
            }
            if (path.startsWith('/posts/')) {
              await page.locator('main .reader-prose').waitFor({ state: 'visible', timeout: 5000 });
            }
            results.direct++;
            continue;
          }
          await page.waitForFunction(() => !!document.documentElement.dataset.qsReading, null, {
            timeout: 8000,
          });
          const kept = await page.evaluate(
            () => !!window.originalMain && window.originalMain === document.getElementById('reader-main'),
          );
          if (!kept || errors.length) {
            throw new Error(path + ' lost its initial content or raised an error. ' + errors.join(' '));
          }
          results.interactive++;
        }
      }
      if (javaScriptEnabled && paths.at(-1).startsWith('/posts/')) {
        const article = page.locator('article[data-print-article]');
        const id = await article.getAttribute('id');
        if (!id) throw new Error('The reader has no article identity');
        await page.evaluate(() => new Promise((resolve) => {
          window.addEventListener('hashchange', () => resolve(true), { once: true });
          location.hash = 'qs-fragment-test';
        }));
        const previous = page.url();
        await page.locator('a[href="/"]:visible').first().click({ timeout: 6000 });
        await page.waitForURL(url.origin + '/');
        await article.waitFor({ state: 'detached' });
        await page.goBack();
        await page.waitForURL(previous);
        await article.waitFor({ state: 'visible', timeout: 8000 });
        if ((await article.getAttribute('id')) !== id || errors.length) {
          throw new Error('Back did not restore the article. ' + errors.join(' '));
        }
        results.fragmentRestored = true;
      }
    } finally {
      await context.close();
    }
  }
  return results;
}
