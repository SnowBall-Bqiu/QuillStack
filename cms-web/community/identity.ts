import { useCallback, useEffect, useMemo, useState } from 'react';
import { Client, errorText, RequestError } from '../api';
import type { AuthResult, Identity } from './rules';
import { installationDatabase, readIdentity, restoreSession, sessionKey, storeSession } from './session';

export function useIdentity(service: Client, owner = false) {
  const role = owner ? 'owner' : 'reader';
  const key = sessionKey(service, role);
  const [session, setSession] = useState(() => ({ key, token: restoreSession(key) }));
  const token = session.key === key ? session.token : '';
  const api = useMemo(() => token ? new Client(service.config, token) : service, [service, token]);
  const [identity, setIdentity] = useState<Identity>();
  const [database, setDatabase] = useState<string>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [version, update] = useState(0);
  const reload = useCallback(() => update(v => v + 1), []);

  const remember = useCallback((value: string, message = '') => {
    const saved = storeSession(key, value);
    setSession({ key, token: value });
    setIdentity(undefined);
    setError('');
    setNotice(!saved && value ? '浏览器限制了存储，登录仅在当前页面有效。' : message);
  }, [key]);
  const expire = useCallback(() => remember('', '登录已过期，请重新登录。'), [remember]);
  function authenticate(result: AuthResult) {
    if (result.user.role !== role) throw new Error('账号类型不匹配，请检查登录入口。');
    remember(result.token);
  }
  function logout() {
    remember('');
    void api.community('logout').catch(() => setNotice('已在本机退出，未能确认服务端会话注销。'));
  }

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setIdentity(undefined);
    setDatabase(undefined);
    setError('');
    async function read() {
      const me = await readIdentity(api, signal);
      if (signal.aborted) return;
      if (token && me.user?.role !== role) { expire(); return; }
      if (owner && !me.installed) {
        const database = await installationDatabase(api, signal);
        if (!signal.aborted) setDatabase(database);
      }
      if (!signal.aborted) setIdentity(me);
    }
    read().catch(e => {
      if (!signal.aborted) {
        if (token && e instanceof RequestError && e.status === 401) { expire(); return; }
        setError(errorText(e));
      }
    });
    return () => controller.abort();
  }, [api, owner, role, version, token, expire]);
  return { api, identity, database, error, reload, notice, authenticate, logout, expire };
}
