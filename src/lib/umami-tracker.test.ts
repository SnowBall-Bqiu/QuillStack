import test from 'node:test';
import assert from 'node:assert/strict';
import { observeUmami, stopUmami, suspendUmami, umamiExcluded } from './umami-tracker';
import { umamiOptions } from './umami-config';

const config = umamiOptions({
  umamiWebsiteId: '5bf0ee79-3015-47a9-bf83-13644f5c9bd6',
  umamiHostUrl: '/stats',
  umamiTag: 'news',
})!;

function browser(t: test.TestContext, article?: { id: string; title: string }) {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const location = new URL('https://reader.example/posts/example?session=private#fragment');
  const scripts: HTMLScriptElement[] = [];
  const sent: Record<string, string>[] = [];
  let excluded = false;
  const scope = {
    location,
    localStorage: { getItem: () => (excluded ? '1' : null) },
    screen: { width: 1234, height: 567 },
  };
  const listeners = new Map<string, (event: Event) => void>();
  class Media {
    constructor(readonly tagName: string) {}
    closest() { return true; }
  }
  const doc = {
    createElement: () => ({
      dataset: {},
      remove(this: HTMLScriptElement) {
        const index = scripts.indexOf(this);
        if (index >= 0) scripts.splice(index, 1);
      },
    }),
    querySelector: (selector: string) => {
      if (selector.startsWith('script')) return scripts[0] ?? null;
      if (!article) return null;
      return {
        id: article.id,
        dataset: {},
        querySelector: () => ({ textContent: article.title }),
      };
    },
    head: { appendChild: (s: HTMLScriptElement) => scripts.push(s) },
    addEventListener: (name: string, fn: (event: Event) => void) => listeners.set(name, fn),
    removeEventListener: (name: string, fn: (event: Event) => void) => {
      if (listeners.get(name) === fn) listeners.delete(name);
    },
  };
  for (const [name, value] of Object.entries({
    window: scope,
    Element: Media,
    location,
    document: doc,
    navigator: { language: 'zh-CN' },
  })) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => {
    stopUmami();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  return {
    scripts,
    media: (tag: string) => {
      const target = new Media(tag);
      return (type: string) => listeners.get(type)?.({ type, isTrusted: true, target } as unknown as Event);
    },
    location,
    sent,
    exclude: () => {
      excluded = true;
    },
    ready: (script = scripts[0], website = config.website) => {
      Reflect.set(scope, 'umami', {
        getSession: () => ({ website }),
        track: (p: Record<string, string>) => sent.push(p),
      });
      script.onload!.call(script, new Event('load'));
    },
  };
}

test('encoded public slugs match the current article without reusing stale titles', (t) => {
  const b = browser(t, { id: 'reader-body-中文', title: '中文文章' });
  for (const path of ['/posts/中文', '/posts/%ZZ', '/posts/other', '/tags/中文']) {
    b.location.pathname = path;
    observeUmami(config, b.location.pathname);
    if (!b.sent.length) b.ready();
  }
  assert.deepEqual(
    b.sent.map((entry) => entry.title),
    ['中文文章', 'posts', 'posts', 'tags'],
  );
});

test('a single manual Umami loader buffers navigation, ignores repeats and stops on unmount', async (t) => {
  const b = browser(t);
  const subscribe = () => observeUmami(config, b.location.pathname)!;
  subscribe()();
  const leave = subscribe();
  assert.equal(b.scripts.length, 1);
  assert.deepEqual(b.scripts[0].dataset, {
    websiteId: config.website,
    autoTrack: 'false',
    autoPageview: 'false',
    doNotTrack: 'true',
    excludeSearch: 'true',
    excludeHash: 'true',
    fetchCredentials: 'omit',
    hostUrl: 'https://reader.example/stats',
    tag: 'news',
  });
  assert.equal(b.scripts[0].referrerPolicy, 'no-referrer');
  leave();
  b.location.pathname = '/archives';
  const next = subscribe();
  await Promise.resolve();
  assert.equal(b.scripts.length, 1);
  assert.equal(b.sent.length, 0);
  b.ready();
  assert.deepEqual(
    b.sent.map((v) => [v.url, v.referrer]),
    [
      ['/posts/example', ''],
      ['/archives', '/posts/example'],
    ],
  );
  assert.equal(b.sent[0].tag, 'news');
  assert.doesNotMatch(JSON.stringify(b.sent), /session|private|fragment/);
  next();
  b.location.pathname = '/posts/example';
  subscribe()();
  await Promise.resolve();
  assert.equal(b.sent.length, 3);
  assert.equal(b.scripts.length, 0);
});

test('Umami only counts media that starts and does not count rebuffering or failed requests', (t) => {
  const b = browser(t);
  const leave = observeUmami({ ...config, events: true }, b.location.pathname)!;
  b.ready();
  const video = b.media('VIDEO');
  const audio = b.media('AUDIO');
  video('play');
  audio('play');
  video('error');
  video('playing');
  assert.equal(b.sent.length, 1);
  audio('playing');
  audio('playing');
  video('play');
  video('pause');
  video('playing');
  video('play');
  video('playing');
  video('playing');
  audio('pause');
  audio('play');
  audio('playing');
  leave();
  video('play');
  video('playing');
  assert.deepEqual(b.sent.map(item => item.name), [undefined, 'play-audio', 'play-video', 'play-audio']);
});

test('revocation while loading discards pending data and does not block a later opt-in', (t) => {
  const b = browser(t);
  const drop = observeUmami(config, '/posts/example')!;
  const old = b.scripts[0];
  stopUmami();
  drop();
  b.ready(old);
  assert.equal(b.sent.length, 0);
  const leave = observeUmami(config, '/posts/example')!;
  b.ready();
  assert.equal(b.sent.length, 1);
  leave();
  stopUmami();
  b.exclude();
  assert.equal(umamiExcluded(), true);
  assert.equal(observeUmami(config, '/'), undefined);
  assert.equal(b.scripts.length, 0);
});

test('the current choice overrides a queued view before the storage event arrives', (t) => {
  const b = browser(t);
  let allowed = true;
  const subscribe = () => observeUmami(config, b.location.pathname, () => allowed);
  const leave = subscribe()!;
  allowed = false;
  b.ready();
  assert.equal(b.sent.length, 0);
  assert.equal(b.scripts.length, 0);
  leave();
  assert.equal(subscribe(), undefined);
  allowed = true;
  const active = subscribe()!;
  b.ready();
  assert.equal(b.sent.length, 1);
  active();
});

test('a cached document cannot drain its queue before a fresh consent check', (t) => {
  const b = browser(t);
  const subscribe = () => observeUmami(config, b.location.pathname)!;
  const before = subscribe();
  suspendUmami();
  b.ready();
  assert.equal(b.sent.length, 0);
  before();
  const after = subscribe();
  assert.equal(b.scripts.length, 1);
  assert.deepEqual(
    b.sent.map((entry) => entry.url),
    ['/posts/example', '/posts/example'],
  );
  assert.equal(b.sent[1].referrer, '');
  after();
  const repeated = subscribe();
  assert.equal(b.sent.length, 2);
  suspendUmami();
  b.exclude();
  repeated();
  assert.equal(subscribe(), undefined);
  assert.equal(b.sent.length, 2);
  assert.equal(b.scripts.length, 0);
});

test('DNT and GPC changes while the script is loading cancel the pending page view', (t) => {
  const b = browser(t);
  const before = observeUmami(config, b.location.pathname)!;
  Reflect.set(navigator, 'globalPrivacyControl', true);
  b.ready();
  before();
  assert.equal(b.sent.length, 0);
  assert.equal(b.scripts.length, 0);
  Reflect.set(navigator, 'globalPrivacyControl', false);
  Reflect.set(navigator, 'doNotTrack', '1');
  assert.equal(observeUmami(config, b.location.pathname), undefined);
  assert.equal(b.scripts.length, 0);
});

test('a late script cannot erase the replacement tracker or an unrelated installation', (t) => {
  const b = browser(t);
  const leave = observeUmami(config, b.location.pathname)!;
  const old = b.scripts[0];
  leave();
  const replacement = { ...config, website: '8bf0ee79-3015-47a9-bf83-13644f5c9bd6' };
  const current = observeUmami(replacement, b.location.pathname)!;
  b.ready(b.scripts[0], replacement.website);
  const installed = Reflect.get(window, 'umami');
  b.ready(old);
  assert.equal(Reflect.get(window, 'umami'), installed);
  assert.deepEqual(
    b.sent.map((entry) => entry.website),
    [replacement.website],
  );
  current();
  stopUmami();
  const other = { getSession: () => ({ website: 'manual' }) };
  Reflect.set(window, 'umami', other);
  old.onload!.call(old, new Event('load'));
  assert.equal(Reflect.get(window, 'umami'), other);
});

test('Umami ignores account routes and existing trackers, and retries a failed script on navigation', (t) => {
  const b = browser(t);
  b.location.pathname = '/account';
  assert.equal(observeUmami(config, '/account'), undefined);
  b.location.pathname = '/about';
  assert.equal(observeUmami({ ...config, domains: 'prod.example' }, '/about'), undefined);
  const other = {
    track: () => {
      throw Error('external');
    },
  };
  Reflect.set(window, 'umami', other);
  assert.equal(observeUmami(config, '/about'), undefined);
  assert.equal(Reflect.get(window, 'umami'), other);
  Reflect.deleteProperty(window, 'umami');
  const first = observeUmami(config, '/about')!;
  const current = b.scripts[0];
  current.onerror!.call(current, new Event('error'));
  first();
  assert.equal(b.scripts.length, 0);
  const second = observeUmami(config, '/about')!;
  b.ready(b.scripts[0], 'a-different-website');
  second();
  assert.equal(b.sent.length, 0);
  assert.equal(b.scripts.length, 0);
  observeUmami(config, '/about')!;
  b.ready();
  assert.equal(b.sent.length, 1);
});
