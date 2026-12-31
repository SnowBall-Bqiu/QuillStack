import { useReaderCopy } from './reader-text';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Client, errorText, RequestError } from '../api';
import { useChallenge } from './challenge';
import { registrationHints, type AuthResult, type Identity } from './rules';
import { accountNameProblem, installationDatabase, readIdentity, restoreSession, sessionKey, storeSession, validSessionToken } from './session';

const passwordMin = 8;
const passwordMax = 128;
const passwordHint = `${passwordMin} 至 ${passwordMax} 个字符`;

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

export function AccountForm({ api, identity, database, mode, authenticated, pending }: {
  api: Client; identity: Identity; database?: string;
  mode: 'owner' | 'login' | 'signup';
  authenticated: (data: AuthResult) => Promise<void> | void;
  pending?: () => void;
}) {
  const t = useReaderCopy();
  const install = mode === 'owner' && !identity.installed;
  const signup = mode === 'signup';
  const create = install || signup;
  const needInvite = signup && identity.registration === 'invite';
  const action = install ? '创建站主账号' : signup
    ? (identity.registration === 'approval' ? t('提交注册申请') : t('注册读者账号'))
    : mode === 'owner' ? '进入后台' : t('登录');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const challenge = useChallenge(install ? undefined : identity.captcha[mode], mode);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge.ready || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (key: string) => String(data.get(key) || '');
    setError('');
    if (install && !value('setupToken').trim()) {
      setError('请输入部署时设置的安装令牌 CMS_ADMIN_TOKEN。');
      return;
    }
    const nameProblem = accountNameProblem(value('username'), value('displayName'));
    if (nameProblem) {
      setError(nameProblem);
      return;
    }
    // Match Rust's chars().count(), including characters outside the BMP.
    const length = Array.from(value('password')).length;
    if (length < passwordMin || length > passwordMax) {
      setError('密码须为 ' + passwordHint + '。');
      return;
    }
    if (create && value('password') !== value('confirmation')) {
      setError('两次输入的密码不一致。');
      return;
    }
    setBusy(true);
    try {
      const result = await api.community<AuthResult | { pending: true }>(
        install ? 'install' : signup ? 'register' : 'login', {
          username: value('username').trim(), password: value('password'),
          displayName: create ? value('displayName').trim() || undefined : undefined,
          role: create ? undefined : mode === 'owner' ? 'owner' : 'reader',
          setupToken: install ? value('setupToken').trim() : undefined,
          inviteCode: needInvite ? value('inviteCode').trim() : undefined,
          captcha: challenge.proof,
        });
      if (signup && result && typeof result === 'object' && 'pending' in result && result.pending) { pending?.(); return; }
      if (!result || typeof result !== 'object' || !('token' in result) || !validSessionToken(result.token) || !result.user) {
        throw new Error('登录响应缺少有效的会话信息。请刷新页面确认账号状态。');
      }
      if (result.user.role !== (mode === 'owner' ? 'owner' : 'reader')) {
        throw new Error('账号类型不匹配，请检查登录入口。');
      }
      await authenticated(result);
    } catch (e) {
      setError(install && e instanceof RequestError && e.status === 401
        ? '安装令牌无效或未配置。请检查 API 服务的 CMS_ADMIN_TOKEN。' : errorText(e));
      challenge.reset();
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = '';
    } finally { setBusy(false); }
  }
  return <form className="qs-account" onSubmit={submit} method="post">
    <fieldset disabled={busy}>
      {install && <>
        <p className="muted">{database && <>部署时已选择 <b>{database}</b> 数据库。</>}首次安装请使用部署时的 CMS_ADMIN_TOKEN 创建唯一站主。此后使用账号和密码登录。</p>
        <label>安装令牌<input type="password" name="setupToken" autoComplete="off" required /></label>
      </>}
      {signup && <p className="muted">{t(registrationHints[identity.registration])}{t("读者账号仅用于前台互动。")}</p>}
      <label>{t("用户名")}
        <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required minLength={3} />
        {create && <small>{t("3 至 48 个字符，可用汉字、字母、数字、点、下划线和短横线。")}</small>}
      </label>
      {create && <label>{t("显示名称（可选）")}<input name="displayName" autoComplete="nickname" placeholder={t("默认使用用户名")}/></label>}
      {needInvite && <label>{t("邀请码")}<input name="inviteCode" autoComplete="off" required /></label>}
      <label>{t("密码")}<input name="password" type="password" minLength={passwordMin} required
        autoComplete={create ? 'new-password' : 'current-password'}/>
        {create && <small>{t(passwordHint)}</small>}
      </label>
      {create && <label>{t("确认密码")}<input name="confirmation" type="password" autoComplete="new-password" minLength={passwordMin} required /></label>}
      {mode === 'owner' && !install && <p className="muted">仅限站主登录。共享设备上使用后请退出登录。</p>}
      {challenge.widget}
      {error && <p role="alert">{t(error)}</p>}
      <button type="submit" className="primary" disabled={busy || !challenge.ready}>{busy ? t('正在提交…') : action}</button>
    </fieldset>
  </form>;
}
