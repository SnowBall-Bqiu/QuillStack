import { isPortableArticleRouteSegment } from '@/lib/article-paths';
import { sections } from './jump-search';
import { cacheJumps } from './manage-jumps';
import type { PluginTarget } from './plugins';

export type TabKey = 'tab' | 'view' | 'metric' | 'mode' | 'storage';
export type AdminRoute = Partial<Record<TabKey, string>> & {
  section: number;
  jump?: { field: string };
  plugin?: PluginTarget;
  // undefined means the list, an empty ID means a new document.
  edit?: string;
};

function preferenceTab(route: AdminRoute) {
  const target = route.jump?.field ?? route.tab;
  if (target === 'newsletter') return 'newsletter';
  if (target === 'mail' || target === 'mailTest') return 'mail';
  if (route.jump) return cacheJumps.some(item => item.field === route.jump?.field) ? 'cache' : 'media';
  return route.tab === 'cache' ? 'cache' : 'media';
}

function normalizePreferences(route: AdminRoute) {
  if (sections[route.section].page !== 'preferences') return route;
  const tab = preferenceTab(route);
  const next = { ...route, tab };
  if (tab !== 'cache') delete next.storage;
  return next;
}

export function readAdminRoute(href: string): AdminRoute {
  const params = new URL(href).searchParams;
  const legacyCache = params.get('page') === 'cache';
  const section = Math.max(0, sections.findIndex(item => item.page === (legacyCache ? 'preferences' : params.get('page'))));
  const { page, fields } = sections[section];
  const route: AdminRoute = { section };
  const field = params.get('focus');
  if (field && fields?.some(item => item.field === field)) route.jump = { field };
  if (['settings', 'interaction', 'articles', 'pages', 'preferences'].includes(page)) route.tab = params.get('tab') || undefined;
  if (page === 'preferences') {
    const storage = legacyCache ? route.tab : params.get('storage');
    if (legacyCache) route.tab = 'cache';
    if (storage === 's3' || storage === 'local') route.storage = storage;
    return normalizePreferences(route);
  }
  if (page === 'articles') route.view = params.get('view') || undefined;
  if (page === 'interaction' && route.tab === 'stats') route.metric = params.get('metric') || undefined;
  if (page === 'articles' || page === 'pages') {
    const id = params.get('edit');
    if (id && isPortableArticleRouteSegment(id)) route.edit = id;
    else if (params.get('create') === '1') route.edit = '';
    if (route.edit !== undefined) route.mode = params.get('mode') || undefined;
  }
  if (page === 'plugins') {
    const id = params.get('plugin');
    const tool = params.get('tool');
    if (id && tool) route.plugin = { id, page: tool };
  }
  return route;
}

export function adminHref(href: string, route: AdminRoute) {
  const url = new URL(href);
  const params = {
    page: sections[route.section].page, tab: route.tab, view: route.view, metric: route.metric, storage: route.storage,
    edit: route.edit || undefined, create: route.edit === '' ? '1' : undefined, mode: route.mode,
    plugin: route.plugin?.id, tool: route.plugin?.page, focus: route.jump?.field,
  };
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  return url.href;
}

export function leavesEditor(from: AdminRoute, to: AdminRoute) {
  return from.section !== to.section || from.edit !== to.edit
    || (sections[from.section].page === 'preferences' && preferenceTab(from) !== preferenceTab(to))
    || from.plugin?.id !== to.plugin?.id || from.plugin?.page !== to.plugin?.page;
}

export function tabValue<Id extends string>(options: readonly { id: Id }[], requested?: string, fallback?: Id) {
  return options.find(item => item.id === requested)?.id ?? fallback ?? options[0].id;
}

type Browser = {
  location: Pick<Location, 'href'>;
  history: Pick<History, 'state' | 'go' | 'pushState' | 'replaceState'>;
};

// Use an index, not history.length. The latter does not tell us how far a
// Back/Forward menu selection moved, or which direction was cancelled.
export class AdminHistory {
  route: AdminRoute;
  private position: number;
  private restoring = false;
  private returningTo?: number;

  constructor(private browser: Browser) {
    this.route = readAdminRoute(browser.location.href);
    this.position = this.index() ?? 0;
  }

  private index(): number | undefined {
    const n = this.browser.history.state?.qsAdminIndex;
    return Number.isSafeInteger(n) ? n : undefined;
  }

  write(route: AdminRoute, replace = false) {
    if (this.restoring) return this.route;
    route = normalizePreferences(route);
    const { history, location } = this.browser;
    const href = adminHref(location.href, route);
    if (replace || href === location.href) {
      if (href !== location.href || this.index() !== this.position) {
        history.replaceState({ ...history.state, qsAdminIndex: this.position }, '', href);
      }
    } else {
      // The editor's own preview tabs are real history entries. Remember
      // which list opened it so its explicit return does not push a duplicate.
      const detail = route.edit !== undefined || !!route.plugin;
      const parent = detail && route.section === this.route.section
        ? this.route.edit === undefined && !this.route.plugin ? this.position : history.state?.qsAdminParent
        : undefined;
      history.pushState({ ...history.state, qsAdminIndex: ++this.position, qsAdminParent: parent }, '', href);
    }
    this.route = route;
    return route;
  }

  select(key: TabKey, id: string, replace = false) {
    // Multiple groups may initialize in one React commit. Always patch the
    // latest route rather than the snapshot captured during render.
    if (this.route[key] === id) return this.route;
    const next = { ...this.route, [key]: id };
    if (!replace) next.jump = undefined;
    if (key === 'tab' && id !== 'stats') next.metric = undefined;
    return this.write(next, replace);
  }

  closeDetail() {
    const { history } = this.browser;
    const parent = history.state?.qsAdminParent;
    if (Number.isSafeInteger(parent) && parent >= 0 && parent < this.position) {
      // The editor has already saved or confirmed that changes can be lost.
      this.returningTo = parent;
      history.go(parent - this.position);
      return this.route;
    }
    return this.write({ ...this.route, edit: undefined, mode: undefined, plugin: undefined }, true);
  }

  pop(allowLeave: () => boolean) {
    const { history, location } = this.browser;
    const next = readAdminRoute(location.href);
    const index = this.index();
    if (this.restoring) {
      this.restoring = false;
      return this.route;
    }
    const confirmed = index !== undefined && this.returningTo === index && next.section === this.route.section
      && next.edit === undefined && !next.plugin;
    this.returningTo = undefined;
    if (!confirmed && leavesEditor(this.route, next) && !allowLeave()) {
      if (index !== undefined && index !== this.position) {
        this.restoring = true;
        history.go(this.position - index);
      } else {
        this.write(this.route, true);
      }
      return this.route;
    }
    this.position = index ?? this.position + 1;
    return this.write(next, true);
  }
}
