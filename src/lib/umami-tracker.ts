import { pageGroup, privacyBlocked } from './reader-metrics';
import { matchesDomain, type UmamiOptions } from './umami-config';

const operations = new Set([
  'print-article',
  'download-epub',
  'copy-link',
  'share-article',
  'print-collection',
  'download-collection',
]);

export function umamiPage(url: URL) {
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
  const group = pageGroup(url.pathname);
  if (!group) return;
  // Never use document.title. It can contain the whole search query or a
  // title from the preceding route. A matching public article can override this label.
  return { url: url.pathname, title: group, hostname: url.hostname };
}

// Keep site-internal public paths and external referral origins. A full URL
// might contain credentials or a subscriber's private confirmation code.
export function umamiReferrer(source: string, origin: string) {
  if (!source) return '';
  try {
    const ref = new URL(source);
    if (!/^https?:$/.test(ref.protocol) || ref.username || ref.password) return '';
    if (ref.origin === origin) return umamiPage(ref)?.url ?? '';
    return ref.origin + '/';
  } catch {
    return '';
  }
}

export function readerAction(element: Element, media: boolean) {
  if (media) {
    if (!element.closest('#reader-main .reader-prose')) return;
    if (element.tagName === 'AUDIO') return 'play-audio';
    if (element.tagName === 'VIDEO') return 'play-video';
    return;
  }
  const button = element.closest('button');
  if (!button || button.disabled || !button.closest('#reader-main')) return;
  if (button.matches('.reader-prose .code-copy')) return 'copy-code';
  if (button.matches('.reader-prose .heading-copy')) return 'copy-heading';
  const name = button.dataset.qsAction;
  if (name && operations.has(name)) return name;
}

export function umamiExcluded() {
  try {
    return !!window.localStorage.getItem('umami.disabled');
  } catch {
    // Storage access is optional. The explicit choice in memory still applies.
    return false;
  }
}

type Page = NonNullable<ReturnType<typeof umamiPage>>;
type RecordItem = Page & { name?: string; referrer: string };
type Tracker = {
  track: (payload: Record<string, string>) => unknown;
  getSession?: () => { website?: string };
};
type TrackerWindow = Window & { umami?: Tracker };

type Channel = {
  key: string;
  options: UmamiOptions;
  script: HTMLScriptElement;
  tracker?: Tracker;
  queue: RecordItem[];
  last?: Page;
  listeners: number;
  suspended?: boolean;
  permitted?: () => boolean;
};

let channel: Channel | undefined;

function accept(target: Channel) {
  return (
    target === channel &&
    target.listeners > 0 &&
    !target.suspended &&
    !privacyBlocked() &&
    (!target.permitted || target.permitted()) &&
    matchesDomain(target.options, window.location.hostname) &&
    !umamiExcluded() &&
    !!pageGroup(window.location.pathname)
  );
}

// A cached document can outlive both the consent decision and its current
// page view. Keep the installed script idle until the owner rechecks consent.
export function suspendUmami() {
  if (channel) channel.suspended = true;
}

// Keep an unrelated installation intact. Configuration changes never reuse a
// tracker pointed at another site. The script has no automatic history hooks.
export function stopUmami() {
  const target = channel;
  if (!target) return;
  channel = undefined;
  target.queue.length = 0;
  target.script.remove();
  const scope = window as TrackerWindow;
  if (target.tracker && scope.umami === target.tracker) Reflect.deleteProperty(scope, 'umami');
}

function send(target: Channel, entry: RecordItem) {
  if (!accept(target)) return;
  if (!target.tracker) {
    if (target.queue.length === 32) target.queue.shift();
    target.queue.push(entry);
    return;
  }
  const { website, tag } = target.options;
  try {
    const result = target.tracker.track({
      website,
      ...entry,
      language: navigator.language,
      screen: window.screen.width + 'x' + window.screen.height,
      ...(tag && { tag }),
    });
    void Promise.resolve(result).catch(() => {});
  } catch {
    // Analytics must not interfere with navigation or a reader action.
  }
}

function drain(target: Channel) {
  if (target.tracker && target.queue.length && accept(target)) {
    for (const entry of target.queue.splice(0)) send(target, entry);
  }
}

function createChannel(options: UmamiOptions, key: string) {
  const scope = window as TrackerWindow;
  if (scope.umami || document.querySelector('script[data-website-id]')) return;
  const script = document.createElement('script');
  script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.src = new URL(options.script, window.location.origin).href;
  script.dataset.websiteId = options.website;
  // Explicit page views work with both the v2 and v3 tracker. This also
  // prevents auto events, title/query leakage, and duplicate SPA page views.
  script.dataset.autoTrack = 'false';
  script.dataset.autoPageview = 'false';
  script.dataset.doNotTrack = 'true';
  script.dataset.excludeSearch = 'true';
  script.dataset.excludeHash = 'true';
  script.dataset.fetchCredentials = 'omit';
  if (options.host) script.dataset.hostUrl = new URL(options.host, location.origin).href;
  if (options.domains) script.dataset.domains = options.domains;
  if (options.tag) script.dataset.tag = options.tag;
  const target: Channel = { key, options, script, queue: [], listeners: 0 };
  script.onerror = () => {
    if (target === channel) stopUmami();
  };
  script.onload = () => {
    const tracker = scope.umami;
    // Loading may finish after a denial, a settings change, or unmount.
    if (target !== channel) {
      if (!tracker || tracker === channel?.tracker) return;
      try {
        const website = tracker.getSession?.().website;
        if (website && website !== options.website) return;
        // A removed script can still execute after the replacement. Restore
        // its active tracker instead of deleting the new installation.
        if (channel?.tracker) Reflect.set(scope, 'umami', channel.tracker);
        else Reflect.deleteProperty(scope, 'umami');
      } catch {
        // An unrelated tracker may expose different session methods.
      }
      return;
    }
    if (!tracker || typeof tracker.track !== 'function') {
      stopUmami();
      return;
    }
    target.tracker = tracker;
    try {
      const website = tracker.getSession?.().website;
      if (
        (website && website !== options.website) ||
        privacyBlocked() ||
        umamiExcluded() ||
        (target.permitted && !target.permitted())
      ) {
        stopUmami();
        return;
      }
      drain(target);
    } catch {
      stopUmami();
    }
  };
  channel = target;
  document.head.appendChild(script);
  return target;
}

export function observeUmami(options: UmamiOptions, pathname: string, permitted?: () => boolean) {
  const key = JSON.stringify(options);
  const page = umamiPage(new URL(window.location.href));
  if (
    !page ||
    !pageGroup(pathname) ||
    !matchesDomain(options, page.hostname) ||
    privacyBlocked() ||
    (permitted && !permitted()) ||
    umamiExcluded()
  ) {
    stopUmami();
    return;
  }
  if (channel && channel.key !== key) stopUmami();
  const target = channel ?? createChannel(options, key);
  const article = document.querySelector<HTMLElement>('#reader-main article[data-print-article]');
  let segment = /^\/(?:posts?|pages)\/([^/]+)\/?$/.exec(page.url)?.[1];
  if (segment) {
    try {
      segment = decodeURIComponent(segment);
    } catch {
      segment = undefined;
    }
  }
  if (
    segment &&
    article &&
    (article.id === 'reader-body-' + segment || article.dataset.articleId === segment)
  ) {
    const title = article.querySelector('header h1')?.textContent?.trim();
    if (title) page.title = Array.from(title).slice(0, 200).join('');
  }
  if (!target) return;
  target.permitted = permitted;
  const restored = target.suspended;
  target.suspended = false;
  target.listeners++;
  drain(target);
  if (restored || target.last?.url !== page.url) {
    send(target, {
      ...page,
      referrer: restored
        ? ''
        : (target.last?.url ?? umamiReferrer(document.referrer, location.origin)),
    });
    target.last = page;
  }
  // A play request may stall or fail. Count its first playing event only,
  // since buffering or seeking can fire playing again without another play.
  const pending = new WeakSet<Element>();
  const events = ['click', 'play', 'playing', 'pause', 'error', 'emptied'] as const;
  const action = (event: Event) => {
    if (!event.isTrusted || !(event.target instanceof Element) || page.url !== location.pathname)
      return;
    const element = event.target;
    if (event.type === 'play') {
      if (readerAction(element, true)) pending.add(element);
      return;
    }
    if (event.type !== 'click' && (!pending.delete(element) || event.type !== 'playing')) return;
    const name = readerAction(element, event.type === 'playing');
    if (name) send(target, { ...page, name, referrer: '' });
  };
  if (options.events) {
    for (const type of events) document.addEventListener(type, action, true);
  }
  return () => {
    for (const type of events) document.removeEventListener(type, action, true);
    target.listeners--;
    // React replaces subscriptions synchronously on navigation and in Strict Mode.
    queueMicrotask(() => {
      if (channel === target && !target.listeners) stopUmami();
    });
  };
}
