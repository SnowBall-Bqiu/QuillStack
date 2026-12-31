import type { InteractionRule } from '../api';

export const registrations = {
  closed: '关闭注册', open: '开放注册', invite: '邀请注册', approval: '人工审核注册',
};
export const registrationHints = {
  closed: '暂停新申请，已有读者仍能登录。', open: '读者可自行注册，无须站主批准。',
  invite: '读者须填写有效邀请码。', approval: '读者须经站主批准后才能登录。',
};
export const access = { guest: '允许访客互动', member: '仅限登录读者' };
export const reviews = { first: '首次审核通过后免审', all: '全部审核', none: '全部免审' };
export const scenes = {
  owner: '站主登录', signup: '读者注册', login: '读者登录',
  guestComment: '访客评论', memberComment: '登录读者评论', like: '点赞',
  friendRequest: '读者友链申请',
};
export const providers = { cap: 'Cap', turnstile: 'Cloudflare Turnstile', geetest: '极验 v4' };
export const sources = { instance: '验证实例', cdn: 'CDN' };
export const inherit: InteractionRule = {
  access: 'inherit', likes: 'inherit', comments: 'inherit', stats: 'inherit',
};
export type Scene = keyof typeof scenes;
export type Provider = keyof typeof providers;
export type Service = Provider | 'off';
export type PublicChallenge = { provider: Service; siteKey?: string; endpoint?: string; source?: keyof typeof sources };
export type ServiceConfig = Omit<PublicChallenge, 'provider'> & {
  secretSet?: boolean; hasSecret?: boolean; secret?: string;
  hostnames?: string[]; clearSecret?: boolean;
};
export type CaptchaSettings = Record<Provider, ServiceConfig> & {
  provider: Service;
  checks: Record<Scene, Service | 'inherit'>;
};
export type Settings = {
  editVersion: string;
  registration: keyof typeof registrations;
  access: keyof typeof access;
  likes: boolean; comments: boolean; stats: boolean; friendRequests: boolean;
  friendAutoApprove: boolean; friendTrustedDomains: string[];
  review: keyof typeof reviews;
  captcha: CaptchaSettings;
};
export type User = { id: string; username: string; displayName: string; role: 'owner' | 'reader' };
export type Identity = {
  installed: boolean; user: User | null; friendRequests: boolean;
  registration: Settings['registration']; captcha: Record<Scene, PublicChallenge>;
};
export type AuthResult = { token: string; user: User };
export type Kind = 'article' | 'page';

export const sceneKeys = Object.keys(scenes) as Scene[];
export const providerKeys = Object.keys(providers) as Provider[];

export function resolveProvider(captcha: CaptchaSettings, scene: Scene): Service {
  const value = captcha.checks[scene];
  return value === 'inherit' ? captcha.provider : value;
}

export function instanceRoot(value: string) {
  const url = new URL(value.trim());
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) {
    throw new Error('Cap 实例请填写 HTTPS 地址，本地可使用 localhost 或 127.0.0.1。');
  }
  return url.href.replace(/\/+$/, '');
}

export function serviceReady(name: Provider, config: ServiceConfig) {
  if (config.clearSecret || !config.siteKey?.trim() || !(config.secretSet || config.hasSecret || config.secret?.trim())) return false;
  if (name === 'turnstile' && !config.hostnames?.some(host => host.trim())) return false;
  if (name === 'cap') {
    try { instanceRoot(config.endpoint || ''); } catch { return false; }
  }
  return true;
}

export function validateServices(captcha: CaptchaSettings) {
  for (const name of providerKeys) {
    const active: string[] = sceneKeys.filter(scene => resolveProvider(captcha, scene) === name).map(scene => scenes[scene]);
    if (captcha.provider === name) active.unshift('全局默认');
    if (active.length && !serviceReady(name, captcha[name])) {
      return '请先配置 ' + providers[name] + ' 或修改以下选项：' + active.join('、') + '。';
    }
  }
  return '';
}

export function capResources(config: PublicChallenge) {
  const root = instanceRoot(config.endpoint || '');
  if (!config.siteKey?.trim()) throw new Error('缺少 Cap 站点公钥。');
  const assets = root + '/assets/';
  const api = root + '/' + encodeURIComponent(config.siteKey) + '/';
  // The pinned distribution sets both WASM locations to its matching CDN assets.
  if (config.source === 'cdn') return { api, script: 'https://cdn.jsdelivr.net/npm/cap-widget@0.1.66' };
  return { api, script: assets + 'widget.js', wasm: assets + 'cap_wasm_bg.wasm', hash: assets + 'hashwx.wasm' };
}
