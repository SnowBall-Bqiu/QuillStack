import test from 'node:test';
import assert from 'node:assert/strict';
import {
  metricSample,
  observeReader,
  pageGroup,
  publicVisit,
  serviceConsent,
  suspendAnalytics,
  trackPage,
} from './reader-metrics';

test('reader reporting is opt-in and consent is scoped to the exact destination', () => {
  assert.equal(serviceConsent().key, '');
  assert.equal(serviceConsent({ monitor: 'local', reportPath: '/api/metrics' }).key, '');
  for (const path of [
    'https://other.org',
    '//other.org',
    '/test/../api',
    '/bad\\path',
    '/post?x=1',
    '/x#hash',
    '/',
  ]) {
    assert.equal(serviceConsent({ monitor: 'report', reportPath: path }).report, undefined);
  }
  const cfg = { monitor: 'report' as const, reportPath: '/api/metrics' };
  assert.equal(serviceConsent(cfg).report, cfg.reportPath);
  assert.notEqual(
    serviceConsent(cfg).key,
    serviceConsent({ ...cfg, analyticsId: 'G-ABCD1234' }).key,
  );
  assert.equal(serviceConsent({ analyticsId: 'G-1234&x=1' }).ga, undefined);
  assert.equal(
    serviceConsent({
      monitor: 'report',
      analyticsId: ['G-1234'],
      reportPath: ['/api/metrics'],
    } as unknown as Parameters<typeof serviceConsent>[0]).key,
    '',
  );
});

test('analytics skips private routes, search parameters and fragments', () => {
  const at = (path: string) => new URL(path, 'https://reader.example.org/');
  for (const path of [
    '/account',
    '/private',
    '/admin/anything',
    '/search?q=123',
    '/posts/a?giscus=secret',
    '/#access_token=secret',
    'https://user:pass@reader.example.org/posts/example',
    '/search/private',
    '/posts/one/more',
    '/pages/test%2Faccount',
    '/archives/confirm',
    '/tags/a/page/not-a-page',
  ]) {
    assert.equal(publicVisit(at(path)), undefined);
  }
  assert.deepEqual(publicVisit(at('/posts/a')), {
    page_title: 'posts',
    page_referrer: '',
    page_location: at('/posts/a').href,
  });
});

test('the public route list keeps category, tag, legacy article and paged routes', () => {
  for (const path of [
    '/category',
    '/category/dev/page/2/',
    '/tags/%E4%B8%AD%E6%96%87',
    '/tags/C%23/page/3',
    '/post/42',
    '/posts/example/',
    '/search/page/2',
    '/page/11',
    '/friends/',
    '/about',
  ])
    assert.equal(pageGroup(path), path.split('/')[1], path);
});

test('GA4 records each restored public visit once without reloading or bypassing privacy signals', (t) => {
  const scripts: HTMLScriptElement[] = [];
  const layer: IArguments[] = [];
  const scope = { dataLayer: layer };
  const doc = {
    createElement: () => ({}),
    head: { appendChild: (script: HTMLScriptElement) => scripts.push(script) },
  };
  for (const [key, value] of Object.entries({ window: scope, navigator: {}, document: doc })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const id = 'G-EXAMPLE';
  const disabled = () => Reflect.get(scope, 'ga-disable-' + id);
  const views = () => layer.filter((item) => item[0] === 'event' && item[1] === 'page_view');
  const url = new URL('https://reader.example/posts/example');
  trackPage(id, url);
  trackPage(id, url);
  assert.equal(views().length, 1);
  suspendAnalytics(id);
  assert.equal(disabled(), true);
  trackPage(id, url);
  assert.equal(disabled(), false);
  assert.equal(views().length, 2);
  assert.equal(scripts.length, 1);
  trackPage(id, new URL('/account#private', url));
  assert.equal(disabled(), true);
  Reflect.set(navigator, 'globalPrivacyControl', true);
  trackPage(id, url);
  assert.equal(views().length, 2);
  assert.equal(disabled(), true);
  assert.doesNotMatch(JSON.stringify(layer), /account|private/);
});

test('diagnostics only carry a bounded sample and a fixed page group', () => {
  assert.equal(pageGroup('/account/login'), undefined);
  assert.equal(pageGroup('/pages/private-name'), 'pages');
  assert.deepEqual(metricSample('posts', 'load_ms', 101.7), {
    name: 'load_ms',
    value: 102,
    page: 'posts',
  });
  assert.equal(metricSample('/posts/anything', 'error', 1), undefined);
  assert.equal(metricSample('home', 'ttfb_ms', NaN), undefined);
  assert.equal(metricSample('home', 'load_ms', 100_000_000)?.value, 3_600_000);
});

test('a pending diagnostic report is discarded if consent changed before flush', (t) => {
  const scope = new EventTarget();
  const globals = {
    window: scope,
    document: new EventTarget(),
    navigator: {},
    PerformanceObserver: undefined,
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const post = t.mock.method(globalThis, 'fetch', async () => new Response());
  let allowed = true;
  const stop = observeReader('posts', '/api/metrics', () => allowed);
  try {
    scope.dispatchEvent(new Event('qs-render-error'));
    allowed = false;
    scope.dispatchEvent(new Event('pagehide'));
    allowed = true;
    scope.dispatchEvent(new Event('pagehide'));
    assert.equal(post.mock.callCount(), 0);
    scope.dispatchEvent(new Event('qs-render-error'));
    scope.dispatchEvent(new Event('pagehide'));
    assert.equal(post.mock.callCount(), 1);
  } finally {
    stop();
  }
});
