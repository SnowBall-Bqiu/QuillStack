import { createContext, useCallback, useContext, useLayoutEffect, useState } from 'react';
import { AdminHistory, tabValue, type AdminRoute, type TabKey } from './admin-history';

export function useAdminRouter(unsaved: boolean) {
  const [history] = useState(() => new AdminHistory(window));
  const [route, setRoute] = useState(history.route);
  const navigate = useCallback((next: AdminRoute, replace = false) => {
    setRoute(history.write(next, replace));
  }, [history]);
  const closeDetail = useCallback(() => setRoute(history.closeDetail()), [history]);
  const select = useCallback((key: TabKey, id: string, replace: boolean) => {
    setRoute(history.select(key, id, replace));
  }, [history]);
  const mayLeave = useCallback(() => !unsaved || confirm('离开当前页面会丢失未保存的更改，确认离开？'), [unsaved]);
  useLayoutEffect(() => {
    history.write(history.route, true);
    function backOrForward() {
      const current = history.route;
      const next = history.pop(mayLeave);
      if (current === next) return;
      setRoute(next);
      if (current.section !== next.section) window.scrollTo(0, 0);
    }
    window.addEventListener('popstate', backOrForward);
    return () => window.removeEventListener('popstate', backOrForward);
  }, [history, mayLeave]);
  return { route, navigate, select, mayLeave, closeDetail };
}

export const AdminRouting = createContext<ReturnType<typeof useAdminRouter> | null>(null);

export function useAdminTab<Id extends string>(
  options: readonly { id: Id }[], key: TabKey = 'tab', fallback?: Id,
) {
  const router = useContext(AdminRouting);
  if (!router) throw new Error('后台标签页必须在工作区内使用。');
  const { route, select } = router;
  const requested = route[key];
  const value = tabValue(options, requested, fallback);
  const set = useCallback((id: Id) => select(key, id, false), [key, select]);
  const replace = useCallback((id: Id) => select(key, id, true), [key, select]);
  // Canonicalize defaults (including the locally preferred article view)
  // before the next click so Back restores the original choice as well.
  useLayoutEffect(() => {
    if (requested !== value) replace(value);
  }, [requested, value, replace]);
  return [value, set, replace] as const;
}
