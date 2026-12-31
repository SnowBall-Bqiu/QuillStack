"use client";

import { useEffect, useRef, useState, type ComponentType, type ComponentPropsWithoutRef, type FormEvent } from 'react';
import ThemeSwitcher from './ThemeSwitcher';
import { ChevronDown, Menu, Search, X } from 'lucide-react';

import type { NavigationItem, SiteSettings } from '@/lib/types';
import { seasonForMonth } from '@/lib/reader-appearance';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

import { Input } from '../ui/input';
import { useReaderTelemetry } from './Telemetry';
import { englishText, useReaderLanguage } from './ReaderLanguage';
import { buildCanonicalArticlePath } from '@/lib/article-paths';

export type SiteLinkProps = ComponentPropsWithoutRef<'a'> & { href: string };

type SiteHeaderProps = {
  settings: Pick<SiteSettings, 'navigation' | 'siteTitle' | 'theme' | 'branding'>;
  readerAccount?: boolean;
  pathname?: string;
  Link?: 'a' | ComponentType<SiteLinkProps>;
  onSearch?: (query: string) => void;
};

function withDiscoveryLinks(navigation: NavigationItem[], readerAccount: boolean) {
  const configured = new Set<string>();
  const ids = new Set<string>();
  function visit(items: NavigationItem[]) {
    for (const item of items) {
      ids.add(item.id);
      if (item.href) configured.add(item.href.split(/[?#]/)[0].replace(/\/$/, ''));
      if (item.items) visit(item.items);
    }
  }
  visit(navigation);
  function uniqueId(id: string) {
    while (ids.has(id)) id += '-';
    ids.add(id);
    return id;
  }
  const result = [...navigation];
  if (readerAccount && !configured.has('/account')) {
    result.push({ id: uniqueId('qs-account'), label: '读者账号', href: '/account' });
  }
  const items = [
    { id: 'qs-archives', label: '归档', href: '/archives' },
    { id: 'qs-tags', label: '标签', href: '/tags' },
    { id: 'qs-about', label: '关于', href: '/about' },
  ].filter(item => !configured.has(item.href));
  if (items.length) result.push({ id: uniqueId('qs-discover'), label: '浏览', items });
  return result;
}

export default function SiteHeader({
  settings, Link = 'a', onSearch, readerAccount = false,
  pathname = typeof window === 'undefined' ? '/' : window.location.pathname,
}: SiteHeaderProps) {
  useReaderTelemetry(pathname);
  const { config, enabled, english, set } = useReaderLanguage();
  const siteTitle = english && config?.en?.siteTitle?.trim() || settings.siteTitle;
  function translate(item:NavigationItem): NavigationItem {
    const label=config?.en?.navigation?.find(n=>n.id===item.id)?.label.trim();
    return {...item,label:label||englishText(item.label),items:item.items?.map(translate)};
  }
  function switchLanguage() {
    // A standalone page may share a slug with a translated post.
    const slug=/^\/posts?\//.test(pathname)
      ? document.querySelector<HTMLElement>('article[data-print-article]')?.id.slice('reader-body-'.length)
      : undefined;
    const pair=config?.posts?.find(p=>p.zh===slug || p.en===slug);
    const next=english?'zh-CN':'en';
    set(next);
    setMenuOpen(false);
    if (pair) {
      const target=english?pair.zh:pair.en;
      if(target!==slug) location.assign(buildCanonicalArticlePath(target));
    }
  }
  const [failedLogo, setFailedLogo] = useState('');
  const logo = settings.branding?.logoUrl === failedLogo ? undefined : settings.branding?.logoUrl;
  const links = withDiscoveryLinks(settings.navigation, readerAccount);
  const navigation = english ? links.map(translate) : links;
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [openMobileMenus, setOpenMobileMenus] = useState<string[]>([]);
  const [openDesktopMenuId, setOpenDesktopMenuId] = useState<string | null>(null);
  const [crowded, setCrowded] = useState(false);
  const viewport = useRef<HTMLElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const desktop = useRef<HTMLDivElement>(null);
  const brand = useRef<HTMLSpanElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const mobileList = useRef<HTMLDivElement>(null);
  // Search and tags keep the compact, solid bar even at the top.
  const hasHero = /^\/(?:$|pages?\/|posts?\/|(?:friends|category|archives|about)(?:\/|$))/.test(pathname);

  useEffect(() => {
    if (settings.theme.season !== 'auto') return;
    const refresh = () => {
      document.documentElement.dataset.qsSeason = seasonForMonth(new Date().getMonth() + 1);
    };
    refresh();
    // Tabs left open and back/forward-cache restores can span season changes.
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [settings.theme.season]);

  useEffect(() => {
    const handleScroll = () => {
      // A small dead zone keeps trackpad bounce from reversing the animation.
      const y = window.scrollY;
      setScrolled(current => y > (current ? 40 : 50));
      setOpenDesktopMenuId(null);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();

    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    const frame = viewport.current;
    const bar = row.current;
    const links = desktop.current;
    const title = brand.current;
    if (!frame || !bar || !links || !title || typeof ResizeObserver === 'undefined') return;
    // Choose one layout for both scroll states. Never measure the animated
    // container or the expanding search input while deciding which menu fits.
    const measure = () => {
      const style = getComputedStyle(bar);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      // max-w-4xl, minus the outer gutters, border and row padding.
      const available = Math.min(frame.clientWidth, 56 * rem) - 2 * rem - 2
        - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      // Search (5.5rem), theme (2.5rem), and gaps (1.5rem).
      const brandWidth = title.scrollWidth + (logo ? 2.25 * rem : 0);
      const compact = links.offsetWidth > 0 && links.offsetWidth + brandWidth + (enabled ? 12.75 : 9.5) * rem > available;
      setCrowded(compact);
      if (links.offsetWidth && !compact) setMenuOpen(false);
      else setOpenDesktopMenuId(null);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(links);
    observer.observe(title);
    measure();
    return () => observer.disconnect();
  }, [logo, enabled, english]);

  useEffect(() => {
    if (!menuOpen) return;
    if (mobileList.current) mobileList.current.scrollTop = 0;
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    };
    window.addEventListener('keydown', handleEscape);
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    return () => {
      window.removeEventListener('keydown', handleEscape);
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
    };
  }, [menuOpen]);

  useEffect(() => {
    setMenuOpen(false);
    setOpenMobileMenus([]);
    setOpenDesktopMenuId(null);
  }, [pathname]);

  const isScrolledOrMenuOpen = scrolled || menuOpen;
  const floating = isScrolledOrMenuOpen || !hasHero;
  // The friends banner fades into the page background instead of a dark overlay.
  const isTransparent = hasHero && !isScrolledOrMenuOpen && !/^\/friends\/?$/.test(pathname);
  const textColorClass = isTransparent ? 'text-white' : 'text-foreground';
  const desktopNavButtonClass = isTransparent
    ? `${textColorClass} hover:bg-white/10 hover:text-white`
    : 'text-foreground hover:bg-accent hover:text-accent-foreground';
  const desktopDropdownTriggerClass = cn(
    desktopNavButtonClass,
    'border border-transparent focus-visible:ring-0 focus-visible:ring-offset-0',
    isTransparent
      ? 'data-[state=open]:border-white/20 data-[state=open]:bg-white/12 data-[state=open]:shadow-sm focus-visible:border-white/20 focus-visible:bg-white/12 focus-visible:shadow-sm'
      : 'data-[state=open]:border-transparent data-[state=open]:bg-accent data-[state=open]:shadow-sm focus-visible:border-transparent focus-visible:bg-accent focus-visible:shadow-sm'
  );

  const toggleMobileMenuSection = (id: string) => {
    setOpenMobileMenus((current) =>
      current.includes(id)
        ? current.filter((sectionId) => sectionId !== id)
        : [...current, id]
    );
  };

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    const query = String(new FormData(event.currentTarget).get('q') || '').trim();
    if (!query) {
      event.preventDefault();
      return;
    }
    setMenuOpen(false);
    if (onSearch) {
      event.preventDefault();
      onSearch(query);
      event.currentTarget.reset();
    }
  }

  const getLinkProps = (href: string) => {
    const isExternal = /^https?:\/\//i.test(href);

    return isExternal
      ? {
          href,
          target: '_blank',
          rel: 'noreferrer noopener',
        }
      : {
          href,
        };
  };

  const renderDesktopDropdownItems = (items: NavigationItem[]) =>
    items.map((item) => {
      if (item.items?.length) {
        return (
          <DropdownMenuSub key={item.id}>
            <DropdownMenuSubTrigger>{item.label}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {item.href ? (
                <>
                  <DropdownMenuItem asChild>
                    <a {...getLinkProps(item.href)} onClick={() => setOpenDesktopMenuId(null)}>
                      {item.label}
                    </a>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              {renderDesktopDropdownItems(item.items)}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      }

      if (!item.href) {
        return null;
      }

      return (
        <DropdownMenuItem key={item.id} asChild>
          <a {...getLinkProps(item.href)} onClick={() => setOpenDesktopMenuId(null)}>
            {item.label}
          </a>
        </DropdownMenuItem>
      );
    });

  const renderDesktopNavigationItem = (item: NavigationItem) => {
    if (!item.items?.length) {
      if (!item.href) {
        return null;
      }

      return (
        <Button key={item.id} variant="ghost" asChild className={desktopNavButtonClass}>
          <Link href={item.href}>{item.label}</Link>
        </Button>
      );
    }

    return (
      <DropdownMenu
        key={item.id}
        modal={false}
        open={openDesktopMenuId === item.id}
        onOpenChange={(open) => setOpenDesktopMenuId(open ? item.id : null)}
      >
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className={desktopDropdownTriggerClass}>
            {item.label}
            <ChevronDown className="ml-1 h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="center"
          sideOffset={10}
          className="min-w-48 rounded-xl border-white/15 bg-background/95 p-1.5 shadow-xl backdrop-blur-md"
        >
          {item.href ? (
            <>
              <DropdownMenuItem asChild>
                <a {...getLinkProps(item.href)} onClick={() => setOpenDesktopMenuId(null)}>
                  {item.label}
                </a>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          {renderDesktopDropdownItems(item.items)}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  function nativeLinks(items: NavigationItem[]): React.ReactNode {
    return items.map(item => (
      <li key={item.id}>
        {item.href ? (
          <a {...getLinkProps(item.href)} className="block py-2 underline">{item.label}</a>
        ) : <span className="block py-2 font-medium">{item.label}</span>}
        {!!item.items?.length && <ul className="border-l pl-3">{nativeLinks(item.items)}</ul>}
      </li>
    ));
  }

  const renderMobileNavigationItems = (items: NavigationItem[], level = 0) =>
    items.map((item) => {
      const hasChildren = Boolean(item.items?.length);
      const isOpen = openMobileMenus.includes(item.id);
      const paddingLeft = `${level * 0.75}rem`;

      if (!hasChildren) {
        if (!item.href) {
          return null;
        }

        return (
          <Button
            key={item.id}
            variant="ghost"
            asChild
            className="h-auto min-h-12 w-full justify-start whitespace-normal py-2 text-lg [overflow-wrap:anywhere]"
            style={{ paddingLeft }}
          >
            <Link href={item.href} onClick={() => setMenuOpen(false)}>
              {item.label}
            </Link>
          </Button>
        );
      }

      return (
        <div key={item.id} className="space-y-2">
          {item.href ? (
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                asChild
                className="h-auto min-h-12 min-w-0 flex-1 justify-start whitespace-normal py-2 text-lg [overflow-wrap:anywhere]"
                style={{ paddingLeft }}
              >
                <Link href={item.href} onClick={() => setMenuOpen(false)}>
                  {item.label}
                </Link>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-expanded={isOpen}
                aria-label={item.label}
                onClick={() => toggleMobileMenuSection(item.id)}
              >
                <ChevronDown
                  className={cn('h-4 w-4 transition-transform', isOpen ? 'rotate-180' : 'rotate-0')}
                />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              className="h-auto min-h-12 w-full justify-between whitespace-normal py-2 text-left text-lg [overflow-wrap:anywhere]"
              style={{ paddingLeft }}
              aria-expanded={isOpen}
              aria-label={item.label}
              onClick={() => toggleMobileMenuSection(item.id)}
            >
              <span>{item.label}</span>
              <ChevronDown
                className={cn('h-4 w-4 transition-transform', isOpen ? 'rotate-180' : 'rotate-0')}
              />
            </Button>
          )}

          <div aria-hidden={!isOpen} className={cn(
            'overflow-hidden transition-all duration-300 ease-in-out motion-reduce:transition-none',
            isOpen ? 'max-h-96 opacity-100' : 'invisible max-h-0 opacity-0'
          )}>
            <div className="ml-4 max-h-96 space-y-2 overflow-y-auto border-l border-border/60 pl-3">
              {renderMobileNavigationItems(item.items ?? [], level + 1)}
            </div>
          </div>
        </div>
      );
    });

  return (
    <nav
      ref={viewport}
      data-reader-navigation=""
      aria-label={english?'Site navigation':'站点导航'}
      className={cn(
        'fixed inset-x-0 top-0 z-30 transition-transform duration-300 ease-out motion-reduce:transition-none',
        scrolled && hasHero ? 'translate-y-4' : 'translate-y-0'
      )}
    >
      <div
        className={cn(
          'mx-auto w-full px-4 transition-[max-width] duration-300 ease-out motion-reduce:transition-none',
          floating ? 'max-w-4xl' : 'max-w-full'
        )}
      >
        <div ref={panel} className="relative rounded-xl border border-transparent">
          <div aria-hidden="true" className={cn(
            'pointer-events-none absolute -inset-px rounded-xl border shadow-lg backdrop-blur-md',
            'transition-opacity duration-300 ease-out motion-reduce:transition-none',
            menuOpen ? 'bg-background/95' : 'bg-background/90',
            floating ? 'opacity-100' : 'opacity-0'
          )} />
          <div ref={row} data-navigation-row="" className="relative flex h-16 items-center justify-between overflow-hidden px-4 md:px-3 lg:px-6">
            <Link
              href="/"
              onClick={() => setMenuOpen(false)}
              className={cn('mr-3 flex min-w-0 items-center gap-2 truncate font-headline text-xl font-bold tracking-tight transition-colors duration-300 motion-reduce:transition-none',
                !crowded && 'md:shrink-0', textColorClass)}
              suppressHydrationWarning
            >
              {logo && <img alt="" src={logo} width={28} height={28} onError={() => setFailedLogo(logo)}
                className="size-7 shrink-0 rounded-md object-contain" />}
              <span ref={brand} className="block truncate">{siteTitle}</span>
            </Link>

            <div ref={desktop} data-navigation-links="" className={cn(
              'ml-auto hidden w-max shrink-0 items-center space-x-0.5 md:flex lg:space-x-1',
              'md:max-lg:[&>*]:px-1.5 md:max-lg:[&>button]:gap-0',
              navigation.length > 5 && 'lg:[&>*]:px-2',
              crowded && 'invisible absolute pointer-events-none'
            )}>
              {navigation.map(renderDesktopNavigationItem)}
            </div>
            {!crowded && (
              <form role="search" action="/search" method="get" onSubmit={submitSearch}
                className="relative ml-2 hidden w-32 min-w-[5.5rem] transition-[width] focus-within:w-48 motion-reduce:transition-none md:block">
                <Search
                  className={cn(
                    'pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2',
                    isTransparent ? 'text-gray-300' : 'text-muted-foreground'
                  )}
                />
                <Input
                  placeholder={english?'Search…':'搜索...'}
                  name="q"
                  aria-label={english?'Search posts':'搜索文章'}
                  maxLength={200}
                  className={cn(
                    'h-9 w-full rounded-full border-0 pl-9 text-sm transition-colors',
                    isTransparent
                      ? 'bg-white/20 text-white placeholder:text-gray-300'
                      : 'bg-background text-foreground placeholder:text-muted-foreground focus:bg-background'
                  )}
                />
              </form>
            )}

            <div className={cn('ml-auto flex shrink-0 items-center', !crowded && 'md:ml-1')}>
              {enabled && <Button type="button" variant="ghost" className={cn(desktopNavButtonClass,'px-2')}
                onClick={switchLanguage} aria-label={english?'切换到中文':'Switch to English'}>{english?'中文':'EN'}</Button>}
              <noscript>
                <div className={cn('flex items-center gap-3 text-sm', textColorClass)}>
                  <a href="/archives" className="py-3 underline">{english ? 'Archives' : '归档'}</a>
                  <details className="relative">
                    <summary className="cursor-pointer py-3">{english ? 'Menu' : '菜单'}</summary>
                    <ul className="absolute right-0 top-full max-h-[calc(100dvh-6rem)] w-[min(20rem,calc(100vw-4rem))] overflow-auto rounded-lg border bg-background p-3 text-foreground shadow-lg [overflow-wrap:anywhere]">
                      {nativeLinks(navigation)}
                    </ul>
                  </details>
                </div>
              </noscript>
              <ThemeSwitcher className={desktopNavButtonClass} />
              <Button
                ref={menuButton}
                onClick={() => {
                  if (!menuOpen) setOpenMobileMenus([]);
                  setMenuOpen(current => !current);
                }}
                aria-expanded={menuOpen}
                aria-controls="mobile-site-navigation"
                variant="ghost"
                size="icon"
                className={cn(!crowded && 'md:hidden', textColorClass, isTransparent ? 'hover:bg-white/20' : 'hover:bg-accent')}
              >
                <Menu
                  className={cn(
                    'h-5 w-5 transition-transform duration-300 motion-reduce:transition-none',
                    menuOpen ? 'rotate-90 scale-0' : 'rotate-0 scale-100'
                  )}
                />
                <X
                  className={cn(
                    'absolute h-5 w-5 transition-transform duration-300 motion-reduce:transition-none',
                    menuOpen ? 'rotate-0 scale-100' : '-rotate-90 scale-0'
                  )}
                />
                <span className="sr-only">{english?'Toggle navigation':'切换导航菜单'}</span>
              </Button>
            </div>
          </div>

          <div id="mobile-site-navigation" aria-hidden={!menuOpen} className={cn(
            'relative overflow-hidden transition-[max-height,opacity,transform,visibility] duration-300 ease-out motion-reduce:transition-none',
            !crowded && 'md:hidden',
            menuOpen ? 'max-h-[32rem] opacity-100' : 'invisible max-h-0 opacity-0 motion-safe:-translate-y-2'
          )}>
            <div ref={mobileList} className="max-h-[min(32rem,calc(100dvh-6rem))] overflow-y-auto overscroll-contain p-4 pt-0">
              <div className="flex flex-col space-y-2">{renderMobileNavigationItems(navigation)}</div>
              <form role="search" action="/search" method="get" onSubmit={submitSearch} className="mt-3 flex items-center gap-2">
                <Input type="search" name="q" maxLength={200} aria-label={english?'Search posts':'搜索文章'} placeholder={english?'Title, text or tags':'标题、正文或标签'} />
                <Button type="submit">{english?'Search':'搜索'}</Button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </nav>
  );
}
