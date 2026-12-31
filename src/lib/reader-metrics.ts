import type { ReaderServices } from './types';
import { matchesDomain, umamiOptions } from './umami-config';

export const metricNames = [
  'ttfb_ms',
  'load_ms',
  'lcp_ms',
  'cls_milli',
  'interaction_ms',
  'error',
  'rejection',
  'resource_error',
] as const;
export type ReaderMetric = { name: (typeof metricNames)[number]; value: number; page: string };
const groups = new Set([
  'posts',
  'post',
  'pages',
  'archives',
  'friends',
  'about',
  'tags',
  'category',
  'search',
  'page',
]);

export function pageGroup(path: string) {
  if (path === '/') return 'home';
  // A 404 or an extension route can start with a public prefix. Do not forward
  // arbitrary suffixes, e.g. a search term embedded in an unsupported path.
  if (/[?#\\]|%(?:2f|5c)/i.test(path)) return;
  if (
    /^\/(?:archives|friends|about)\/?$/.test(path) ||
    /^\/(?:posts?|pages)\/[^/]+\/?$/.test(path) ||
    /^\/(?:tags|category)(?:\/[^/]+(?:\/page\/\d+)?)?\/?$/.test(path) ||
    /^\/search(?:\/page\/\d+)?\/?$/.test(path) ||
    /^\/page\/\d+\/?$/.test(path)
  )
    return path.split('/')[1];
}

export function privacyBlocked() {
  return (
    navigator.doNotTrack === '1' ||
    navigator.doNotTrack === 'yes' ||
    Reflect.get(navigator, 'globalPrivacyControl') === true ||
    Reflect.get(window, 'doNotTrack') === '1' ||
    Reflect.get(navigator, 'msDoNotTrack') === '1'
  );
}

export function serviceConsent(config?: ReaderServices, hostname?: string) {
  const requested = umamiOptions(config);
  const umami =
    requested && (!hostname || matchesDomain(requested, hostname)) ? requested : undefined;
  const id = config?.analyticsId;
  const ga = typeof id === 'string' && /^G-[A-Z0-9]{4,20}$/.test(id) ? id : undefined;
  const path = config?.reportPath;
  const report =
    config?.monitor === 'report' &&
    typeof path === 'string' &&
    path.length <= 180 &&
    /^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(path)
      ? path
      : undefined;
  return {
    ga,
    report,
    umami,
    key: umami
      ? 'qs.permission.v2:' + JSON.stringify([ga, report, umami])
      : ga || report
        ? 'qs.permission.v1:' + (ga || '') + ':' + (report || '')
        : '',
  };
}

export function publicVisit(url: URL) {
  const group = pageGroup(url.pathname);
  if (
    !group ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !/^https?:$/.test(url.protocol)
  )
    return;
  return { page_location: url.origin + url.pathname, page_title: group, page_referrer: '' };
}

export function metricSample(
  page: string,
  name: ReaderMetric['name'],
  value: number,
): ReaderMetric | undefined {
  if (page !== 'home' && !groups.has(page)) return;
  if (!Number.isFinite(value) || value < 0 || !metricNames.includes(name)) return;
  return { page, name, value: Math.min(3_600_000, Math.round(value)) };
}

type MetricsWindow = Window & {
  dataLayer?: IArguments[];
};

export function setAnalyticsEnabled(id: string, enabled: boolean) {
  Reflect.set(window, 'ga-disable-' + id, !enabled);
}

let loadedId = '';
let previous = '';

export function suspendAnalytics(id: string) {
  setAnalyticsEnabled(id, false);
  if (loadedId === id) previous = '';
}

export function trackPage(id: string, url: URL) {
  const visit = publicVisit(url);
  if (!/^G-[A-Z0-9]{4,20}$/.test(id)) return;
  if (!visit || privacyBlocked()) {
    suspendAnalytics(id);
    return;
  }
  setAnalyticsEnabled(id, true);
  if (id === loadedId && previous === visit.page_location) return;
  const global = window as MetricsWindow;
  const layer = (global.dataLayer ||= []);
  // Google's gtag queue expects an Arguments object, not an array of events.
  function gtag(..._args: unknown[]) {
    // eslint-disable-next-line prefer-rest-params
    layer.push(arguments);
  }
  if (loadedId !== id) {
    if (loadedId) setAnalyticsEnabled(loadedId, false);
    loadedId = id;
    gtag('consent', 'default', {
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    });
    gtag('js', new Date());
    gtag('config', id, {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      ...visit,
    });
    const script = document.createElement('script');
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + id;
    script.onerror = () => {
      if (loadedId === id) loadedId = previous = '';
      script.remove();
    };
    document.head.appendChild(script);
  }
  previous = visit.page_location;
  gtag('event', 'page_view', { send_to: id, ...visit });
}

const recent: ReaderMetric[] = [];
export const readerMetrics = () => recent.slice();

export function observeReader(page: string, report?: string, permitted?: () => boolean) {
  let posted = 0;
  const buffer = new Map<ReaderMetric['name'], ReaderMetric>();
  const flush = () => {
    if (!buffer.size || !report || posted >= 20) return;
    if (privacyBlocked() || (permitted && !permitted())) {
      buffer.clear();
      return;
    }
    const body = JSON.stringify(Array.from(buffer.values()));
    buffer.clear();
    posted++;
    void fetch(report, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      keepalive: true,
    }).catch(() => {});
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  function record(name: ReaderMetric['name'], value: number) {
    const sample = metricSample(page, name, value);
    if (!sample) return;
    recent.push(sample);
    if (recent.length > 64) recent.shift();
    window.dispatchEvent(new Event('qs-metrics'));
    if (report && posted < 20) {
      buffer.set(name, sample);
      if (!timer)
        timer = setTimeout(() => {
          timer = undefined;
          flush();
        }, 1000);
    }
  }
  const observers: PerformanceObserver[] = [];
  function observe(type: string, measure: (entry: PerformanceEntry) => void) {
    if (
      typeof PerformanceObserver === 'undefined' ||
      !PerformanceObserver.supportedEntryTypes?.includes(type)
    )
      return;
    const observer = new PerformanceObserver((list) => list.getEntries().forEach(measure));
    try {
      observer.observe({ type, buffered: true });
      observers.push(observer);
    } catch {
      observer.disconnect();
    }
  }
  observe('navigation', (entry) => {
    const nav = entry as PerformanceNavigationTiming;
    if (nav.responseStart) record('ttfb_ms', nav.responseStart - nav.startTime);
    if (nav.loadEventEnd) record('load_ms', nav.loadEventEnd - nav.startTime);
  });
  observe('largest-contentful-paint', (entry) => record('lcp_ms', entry.startTime));
  let last = 0,
    begin = 0,
    sum = 0,
    max = 0;
  observe('layout-shift', (entry) => {
    const shift = entry as PerformanceEntry & { hadRecentInput: boolean; value: number };
    if (shift.hadRecentInput) return;
    if (!sum || entry.startTime - last >= 1000 || entry.startTime - begin >= 5000) {
      begin = entry.startTime;
      sum = 0;
    }
    last = entry.startTime;
    sum += shift.value;
    if (sum > max) record('cls_milli', (max = sum) * 1000);
  });
  let longest = 0;
  observe('event', (entry) => {
    if (
      (entry as PerformanceEventTiming & { interactionId?: number }).interactionId &&
      entry.duration > longest
    ) {
      longest = entry.duration;
      record('interaction_ms', longest);
    }
  });
  const error = (event: Event) => record(event.target === window ? 'error' : 'resource_error', 1);
  const rejection = () => record('rejection', 1);
  const render = () => record('error', 1);
  const visibility = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  window.addEventListener('error', error, true);
  window.addEventListener('unhandledrejection', rejection);
  window.addEventListener('qs-render-error', render);
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', visibility);
  return () => {
    for (const observer of observers) observer.disconnect();
    window.removeEventListener('error', error, true);
    window.removeEventListener('unhandledrejection', rejection);
    window.removeEventListener('qs-render-error', render);
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', visibility);
    clearTimeout(timer);
    buffer.clear();
  };
}
