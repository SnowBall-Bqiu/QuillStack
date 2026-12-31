import { InvalidApiResponse, RequestError, type Client } from '../api';
import { registrations, sceneKeys, type Identity, type User } from './rules';

// Keep the existing reader key. Never share a login across roles or API deployments.
export function sessionKey(service: Client, role: User['role']) {
  return 'qs-' + role + ':' + service.config.apiBaseUrl;
}

export function restoreSession(key: string) {
  try {
    const token = sessionStorage.getItem(key);
    return validSessionToken(token) ? token : '';
  }
  catch { return ''; }
}

// Ignore damaged browser entries that cannot be sent as Bearer credentials.
// The API decides whether a well-formed older session is still valid.
export function validSessionToken(token: unknown): token is string {
  return typeof token === 'string' && /^[!-~]+$/.test(token);
}

// HTML maxlength counts UTF-16 units and can truncate an existing account
// name containing supplementary characters before it reaches the API.
export function accountNameProblem(username: string, displayName: string) {
  const length = Array.from(username.trim()).length;
  if (length < 3 || length > 48) return '用户名须为 3 到 48 个字符，仅支持字母、汉字、数字、下划线、点和短横线';
  if (Array.from(displayName.trim()).length > 48) return '昵称最多 48 个字符';
  return '';
}

export function storeSession(key: string, token: string) {
  try {
    if (token) sessionStorage.setItem(key, token);
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export async function readIdentity(api: Client, signal: AbortSignal): Promise<Identity> {
  const me = await api.get<Identity & { registrationEnabled?: boolean }>('/api/community/me', signal);
  if (typeof me?.installed !== 'boolean' || (me.user && !['owner', 'reader'].includes(me.user.role))) {
    throw new Error('账号接口没有返回有效的安装状态或登录身份。请检查 CMS API 版本后重试。');
  }
  // Older API versions only exposed registrationEnabled and did not have
  // separate challenge settings for every scene. Server-side checks still apply.
  const registration = Object.hasOwn(registrations, me.registration)
    ? me.registration : me.registrationEnabled === true ? 'open' : 'closed';
  const captcha = Object.fromEntries(sceneKeys.map(scene =>
    [scene, me.captcha?.[scene] ?? { provider: 'off' }])) as Identity['captcha'];
  return { ...me, registration, captcha, user: me.user ?? null, friendRequests: me.friendRequests === true };
}

type Setup = { database?: string; initialized?: boolean; setupTokenConfigured?: boolean };

export async function readInstallation(api: Client, signal: AbortSignal): Promise<Setup | undefined> {
  try {
    return await api.get<Setup>('/api/public/installation', signal);
  } catch (error) {
    // This informational endpoint was added after the owner installation API.
    // Some static hosts serve the application shell for unknown routes.
    if (error instanceof InvalidApiResponse ||
        (error instanceof RequestError && (error.status === 404 || error.status === 405))) return;
    throw error;
  }
}

export async function installationDatabase(api: Client, signal: AbortSignal): Promise<string | undefined> {
  const setup = await readInstallation(api, signal);
  if (setup?.setupTokenConfigured === false) {
    throw new Error('首次安装需要在 API 服务中配置 CMS_ADMIN_TOKEN。配置并重启 API 后，请重新连接。');
  }
  if (setup?.initialized === false && typeof setup.database === 'string') return setup.database;
}
