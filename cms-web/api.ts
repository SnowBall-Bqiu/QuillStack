import type { ArticleLink, ReaderArticle } from '@/lib/reader';

export type FeatureOverride = 'inherit' | 'on' | 'off';
export type InteractionRule = {
  access: 'inherit' | 'guest' | 'member';
  likes: FeatureOverride;
  comments: FeatureOverride;
  stats: FeatureOverride;
};

export type Post = ReaderArticle & {
  id: string;
  interaction?: InteractionRule;
  categoryId?: string;
  draft?: boolean;
  previous?: ArticleLink;
  next?: ArticleLink;
  related?: ArticleLink[];
  seriesLinks?: ArticleLink[];
  editVersion?: string;
  revision?: { changes: Partial<Post>; savedAt: string; outdated: boolean } | null;
};
export type Results = { items: Post[]; total: number; page: number; pageSize: number; relatedTags?: string[] };
export type Runtime = { siteUrl: string; apiBaseUrl: string };
export class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
export class InvalidApiResponse extends Error {}

function base(value: unknown, field: keyof Runtime) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const invalid = new Error('请检查 runtime-config.json 中的 ' + field + '，应填写 HTTP(S) 地址或站内路径。');
  // An empty query or fragment still absorbs every path appended to href.
  if (!raw || /[?#\\\s\x00-\x1f\x7f]/.test(raw) || /^https?:(?!\/\/[^/])|^\/\/\//i.test(raw)) throw invalid;
  let url: URL;
  try { url = new URL(raw, location.origin); } catch { throw invalid; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw invalid;
  return url.href.replace(/\/+$/, '');
}

export async function runtime(): Promise<Runtime> {
  const result = await fetch('/runtime-config.json', { cache: 'no-store' });
  if (!result.ok) throw new Error('缺少 runtime-config.json。请检查前端部署目录。');
  const value = await result.json().catch(() => null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('runtime-config.json 内容无效。请检查 JSON 格式和前端部署目录。');
  }
  return { siteUrl: base(value.siteUrl, 'siteUrl'), apiBaseUrl: base(value.apiBaseUrl, 'apiBaseUrl') };
}

async function apiData<T>(response: Response): Promise<T> {
  try { return await response.json(); }
  catch (error) {
    if (error instanceof SyntaxError) {
      throw new InvalidApiResponse('API 未返回有效的 JSON。请检查 runtime-config.json 中的 apiBaseUrl 和 API 转发规则。');
    }
    throw error;
  }
}

export class Client {
  constructor(readonly config: Runtime, private readonly token = '') {}
  url = (path: string) => this.config.apiBaseUrl + path;
  media = (url?: string) => {
    const local = url?.startsWith('../') ? url.slice(2) : url;
    return local?.startsWith('/') && !local.startsWith('//') ? this.url(local) : url;
  };
  mediaLink = (href: string) => {
    const path = href.trim().replace(/^\.\.\//,'/').split(/[?#]/, 1)[0];
    return /^\/(?:uploads|files|images)\//.test(path) ||
      (/^\/(?!\/|(?:posts?|pages|tags|category)\/).+\.(?:png|svg|jpe?g|gif|avif|webp|ico|bmp|tiff?|heic|heif|jxl)$/i.test(path))
      ? this.media(href.trim())! : href;
  };
  async send(path: string, options: RequestInit = {}) {
    const headers = new Headers(options.headers);
    if (this.token && (path.startsWith('/api/admin/') || path.startsWith('/api/community/'))) {
      headers.set('Authorization', 'Bearer ' + this.token);
    }
    const res = await fetch(this.url(path), { ...options, headers, redirect: 'error', cache: 'no-store' });
    if (!res.ok) {
      const error = await res.json().catch(() => null);
      throw new RequestError(error?.error || '请求失败（' + res.status + '）', res.status);
    }
    return res;
  }
  async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return apiData(await this.send(path, { signal }));
  }
  async community<T>(action: 'login' | 'install' | 'register' | 'logout' | 'comment' | 'like' | 'view' | 'friend-requests', data: object = {}): Promise<T> {
    const result = await this.send('/api/community/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    return result.status === 204 ? undefined as T : apiData(result);
  }
  async save<T>(path: string, data: unknown, method = 'PUT'): Promise<T> {
    return apiData(await this.send('/api/admin/' + path, {
      method, body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' },
    }));
  }
}

export function errorText(error: unknown) {
  return error instanceof TypeError ? '暂时无法连接服务，请检查 API 地址和网络后重试。'
    : error instanceof Error ? error.message : '操作未完成，请重试。';
}
