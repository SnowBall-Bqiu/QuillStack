'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from '@/components/ui/button';
import type { ReaderServices } from '@/lib/types';
import {
  observeReader,
  pageGroup,
  privacyBlocked,
  readerMetrics,
  serviceConsent,
  setAnalyticsEnabled,
  suspendAnalytics,
  trackPage,
} from '@/lib/reader-metrics';
import { observeUmami, stopUmami, suspendUmami } from '@/lib/umami-tracker';
import { useReaderLanguage } from './ReaderLanguage';

type Choice = 'allow' | 'deny';
type Status = Choice | 'loading' | 'ask' | 'blocked';
type Permission = ReturnType<typeof serviceConsent> & {
  local: boolean;
  status: Status;
  restores: number;
  permitted: () => boolean;
  choose: (value: Choice) => void;
};
const Context = createContext<Permission | null>(null);

function disableTracking(ga?: string) {
  stopUmami();
  if (ga) suspendAnalytics(ga);
}

export function TelemetryProvider({
  config,
  children,
}: {
  config?: ReaderServices;
  children: ReactNode;
}) {
  const service = useMemo(
    () =>
      serviceConsent(config, typeof window === 'undefined' ? undefined : window.location.hostname),
    [config],
  );
  const { key, ga } = service;
  const [saved, setSaved] = useState<{ key: string; status: Status }>();
  const [restores, restored] = useState(0);
  const temporary = useRef<{ key: string; value: Choice }>();
  const local = config?.monitor === 'local';
  const status = saved?.key === key ? saved.status : 'loading';

  // A script load or report timer can run before another tab's storage event.
  // Check the current choice at send time, including the storage-denied fallback.
  const readChoice = useCallback((): Choice | 'ask' => {
    if (temporary.current?.key === key) return temporary.current.value;
    try {
      const value = localStorage.getItem(key);
      if (value === 'allow' || value === 'deny') return value;
    } catch {
      /* ask for this tab only */
    }
    return 'ask';
  }, [key]);
  const permitted = useCallback(() => readChoice() === 'allow', [readChoice]);

  useEffect(() => {
    if (!key) {
      setSaved(undefined);
      return;
    }
    function update() {
      const status = privacyBlocked() ? 'blocked' : readChoice();
      if (status !== 'allow') disableTracking(ga);
      setSaved({ key, status });
    }
    const sync = (event: StorageEvent) => {
      if (event.key && event.key !== key) return;
      temporary.current = undefined;
      update();
    };
    const pause = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      suspendUmami();
      if (ga) suspendAnalytics(ga);
    };
    const resume = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // A frozen tab can miss a storage notification or privacy setting change.
      // Recheck before allowing either tracker to record this history visit.
      pause(event);
      update();
      restored((n) => n + 1);
    };
    update();
    window.addEventListener('storage', sync);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', resume);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', resume);
    };
  }, [key, ga, readChoice]);

  function choose(value: Choice) {
    if (!key || status === 'blocked') return;
    if (value === 'allow' && privacyBlocked()) {
      disableTracking(ga);
      setSaved({ key, status: 'blocked' });
      return;
    }
    if (value === 'deny') disableTracking(ga);
    try {
      localStorage.setItem(key, value);
      temporary.current = undefined;
    } catch {
      temporary.current = { key, value };
    }
    setSaved({ key, status: value });
  }
  // Script referrerPolicy covers the script request only. A same-origin
  // tracker also needs a document policy for its own fetch, otherwise the
  // browser can attach the full search query to the Referer header.
  const tracker = service.umami;
  const privateReferrer =
    status === 'allow' &&
    tracker &&
    new URL(tracker.host || tracker.script, window.location.origin).origin ===
      window.location.origin;
  return (
    <Context.Provider value={{ ...service, status, restores, permitted, local, choose }}>
      {privateReferrer && <meta name="referrer" content="no-referrer" />}
      {children}
      {key && status === 'ask' && (
        <aside className="border-t bg-background text-foreground print:hidden">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-5 py-5 text-sm">
            <PrivacyOptions prompt />
          </div>
        </aside>
      )}
    </Context.Provider>
  );
}

export function useReaderTelemetry(pathname: string) {
  const { ga, umami, report, local, status, restores, permitted } = useContext(Context) || {};
  const allowed = status === 'allow';
  useEffect(() => {
    if (!ga || !allowed) return;
    const url = new URL(window.location.href);
    if (pageGroup(pathname) && permitted?.()) trackPage(ga, url);
    else suspendAnalytics(ga);
    return () => setAnalyticsEnabled(ga, false);
  }, [ga, allowed, pathname, restores, permitted]);
  useEffect(() => {
    if (!allowed || !umami) return;
    const subscribe = () => observeUmami(umami, pathname, permitted);
    let remove = subscribe();
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'umami.disabled') {
        remove?.();
        remove = subscribe();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
      remove?.();
    };
  }, [umami, allowed, pathname, restores, permitted]);
  useEffect(() => {
    if (!local && !(allowed && report)) return;
    const page = pageGroup(pathname);
    if (page) return observeReader(page, allowed ? report : undefined, permitted);
  }, [local, allowed, report, pathname, permitted]);
}

export function PrivacyOptions({ prompt = false }: { prompt?: boolean }) {
  const policy = useContext(Context);
  const { english } = useReaderLanguage();
  const label = (zh: string, en: string) => (english ? en : zh);
  if (!policy) return null;
  const { ga, umami, report, key, choose, status, local } = policy;
  const summary = (
    <>
      {ga &&
        label(
          'Google Analytics 使用 Cookie 统计公开页面访问。',
          'Google Analytics uses cookies to measure public page views.',
        )}
      {umami && (
        <>
          {' '}
          {umami.events
            ? label(
                'Umami 统计公开页面访问、来源站点及复制、分享、导出和播放操作，不含复制内容。',
                'Umami measures public page views, referring sites, copies, shares, exports and media plays without copied content.',
              )
            : label(
                'Umami 统计公开页面访问和来源站点，不含查询参数和锚点。',
                'Umami measures public page views and referring sites without query strings or fragments.',
              )}{' '}
        </>
      )}
      {report &&
        label(
          '本站收集页面类型、加载时间和错误类别，不含错误原文。',
          'This site collects page types, timing and error categories without error messages.',
        )}
    </>
  );
  if (prompt)
    return (
      <>
        <p className="max-w-prose flex-1 basis-56">
          {summary}{' '}
          {label('可随时在阅读设置中更改。', 'Change your choice in reading settings at any time.')}
        </p>
        <Button variant="outline" onClick={() => choose('deny')}>
          {label('拒绝', 'Decline')}
        </Button>
        <Button onClick={() => choose('allow')}>{label('同意统计', 'Allow analytics')}</Button>
      </>
    );
  return (
    <>
      {key && (
        <div>
          <label>
            {label('允许访问统计', 'Allow analytics')}
            <input
              type="checkbox"
              checked={status === 'allow'}
              disabled={status === 'loading' || status === 'blocked'}
              onChange={(event) => choose(event.target.checked ? 'allow' : 'deny')}
            />
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            {status === 'blocked'
              ? label('已遵循浏览器的隐私设置。', 'Disabled by browser privacy settings.')
              : summary}
          </p>
        </div>
      )}
      {(local || (report && status === 'allow')) && <RecentMetrics />}
    </>
  );
}

function RecentMetrics() {
  const [items, setItems] = useState(readerMetrics);
  const { english } = useReaderLanguage();
  useEffect(() => {
    const change = () => setItems(readerMetrics());
    window.addEventListener('qs-metrics', change);
    return () => window.removeEventListener('qs-metrics', change);
  }, []);
  return (
    <details>
      <summary className="cursor-pointer">
        {english ? 'Page diagnostics' : '本页性能与错误'}
      </summary>
      <ul className="mt-2 max-h-40 overflow-auto font-mono text-xs">
        {items
          .slice(-12)
          .reverse()
          .map((item, i) => (
            <li key={i}>
              {item.page} · {item.name} {item.value}
            </li>
          ))}
      </ul>
      {!items.length && <p>{english ? 'No samples yet.' : '暂无记录。'}</p>}
    </details>
  );
}
