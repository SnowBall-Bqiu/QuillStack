'use client';

import { forwardRef, useEffect, useState, useTransition } from 'react';
import ReaderLoading from './ReaderLoading';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { SiteSettings } from '@/lib/types';
import SiteHeader, { type SiteLinkProps } from './SiteHeader';

const HeaderLink = forwardRef<HTMLAnchorElement, SiteLinkProps>(function HeaderLink(props, ref) {
  return <Link {...props} ref={ref} prefetch={false} />;
});

// A segment-level loading.tsx can leave the entire exported page inside a
// hidden streaming boundary until JS runs. Add feedback only for navigation
// from an already rendered page, without replacing the content being read.
function NavigationFeedback({ pathname, searching }: { pathname: string; searching: boolean }) {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    let show = 0;
    let timeout = 0;
    const stop = () => {
      window.clearTimeout(show);
      window.clearTimeout(timeout);
      setWaiting(false);
    };
    const begin = () => {
      stop();
      show = window.setTimeout(() => setWaiting(true), 200);
      timeout = window.setTimeout(stop, 12000);
    };
    const clicked = (event: MouseEvent) => {
      if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download') ||
          (link.target && link.target !== '_self') || link.origin !== location.origin ||
          link.pathname === location.pathname || !/^\/(?:$|posts?|pages?|archives|category|tags|about|friends|search)(?:\/|$)/.test(link.pathname)) return;
      begin();
    };
    stop();
    if (searching) begin();
    window.addEventListener('click', clicked, true);
    window.addEventListener('pageshow', stop);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(timeout);
      window.removeEventListener('click', clicked, true);
      window.removeEventListener('pageshow', stop);
    };
  }, [pathname, searching]);
  return waiting ? (
    <div className="pointer-events-none fixed inset-x-4 top-24 z-40 mx-auto max-w-sm rounded-lg border bg-background px-4 shadow-md print:hidden">
      <ReaderLoading compact />
    </div>
  ) : null;
}

export default function StaticSiteHeader({ settings }: { settings: SiteSettings }) {
  const router = useRouter();
  const pathname = usePathname();
  const [searching, startSearch] = useTransition();
  useEffect(() => {
    // Native fragment links can create an entry with no router state. Let
    // Next register that same URL before navigating away, or Back can change
    // the address while leaving the following page on screen.
    const rememberFragment = ({ oldURL, newURL }: HashChangeEvent) => {
      if (history.state !== null || newURL !== location.href ||
          oldURL.split('#')[0] !== newURL.split('#')[0]) return;
      history.replaceState(null, '', newURL);
    };
    window.addEventListener('hashchange', rememberFragment);
    return () => window.removeEventListener('hashchange', rememberFragment);
  }, []);
  return <>
    <SiteHeader settings={settings} pathname={pathname} Link={HeaderLink}
      onSearch={query => startSearch(() => router.push('/search?q=' + encodeURIComponent(query)))} />
    <NavigationFeedback pathname={pathname} searching={searching} />
  </>;
}
