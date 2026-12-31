import { playerKind, playerMarkdown } from '@/lib/media-embed';
import { errorText, type Client } from '../api';

export type UploadProgress = { name: string; current: number; total: number };
export type MediaFormat = { id: string; label: string; mime: string; extensions: string[]; group?: string };
export type MediaRules = {
  revision: string;
  formats: string[];
  maxBytes: number;
  availableFormats: MediaFormat[];
  blockedExtensions: string[];
  limitBytes: number;
};
export const mediaRulesPath = '/api/admin/preferences/media';

export const sizeUnits = { MB: 1_000_000, KB: 1_000 };
export function uploadSize(bytes: number) {
  const unit = bytes >= sizeUnits.MB ? 'MB' : 'KB';
  return bytes / sizeUnits[unit] + ' ' + unit;
}

export function normalizeExtension(text: string) {
  return text.trim().toLowerCase().replace(/^\*?\./, '');
}
export function isCustomExtension(ext: string, blockedExtensions: readonly string[]) {
  return /^[a-z0-9]{1,16}$/.test(ext) && !blockedExtensions.includes(ext);
}

export function extension(name: string) {
  const pos = name.lastIndexOf('.');
  return pos < 0 ? '' : name.slice(pos + 1).toLowerCase();
}

export function uploadOptions(rules: MediaRules, imagesOnly = false) {
  const images = new Set(rules.availableFormats.filter(format => format.mime.startsWith('image/'))
    .flatMap(format => format.extensions));
  const allowed = rules.formats.flatMap(id => {
    const preset = rules.availableFormats.find(option => option.id === id);
    if (preset) return !imagesOnly || preset.mime.startsWith('image/') ? [preset] : [];
    if (imagesOnly || !isCustomExtension(id, rules.blockedExtensions)) return [];
    return [{ id, label: '.' + id, mime: '', extensions: [id] }];
  });
  const extensions = new Set(allowed.flatMap(option => option.extensions));
  const labels = allowed.map(format => format.label).join('、');
  const summary = allowed.length > 6 ? allowed.slice(0, 5).map(format => format.label).join('、') + ' 等 ' + allowed.length + ' 种格式' : labels;
  const hint = allowed.length ? summary + ' · 单个文件最大 ' + uploadSize(rules.maxBytes) : '请先在首选项中启用图片格式';
  return {
    accept: [...new Set(allowed.flatMap(format => [
      ...(format.mime.startsWith('image/') ? [format.mime] : []), ...format.extensions.map(ext => '.' + ext),
    ]))].join(','),
    hint,
    imagesOnly: allowed.every(format => format.mime.startsWith('image/')),
    isImage: (path: string) => images.has(extension(path)),
    validate(file: File) {
      if (!extensions.has(extension(file.name))) throw new Error(allowed.length ? '仅允许上传 ' + summary : hint);
      if (!file.size) throw new Error('文件为空');
      if (file.size > rules.maxBytes) throw new Error('文件超过 ' + uploadSize(rules.maxBytes));
    },
  };
}

// Library entries are filesystem paths. Encode each segment once so literal
// percent signs, fragments and non-ASCII whitespace survive in public URLs.
export function mediaPath(raw: string) {
  return raw.split('/').map(encodeURIComponent).join('/')
    .replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

// Only the configured public address belongs in copied links. Preserve a
// deployment subdirectory and existing escapes while protecting Markdown delimiters.
export function mediaCopyBase(siteUrl?: string): string | undefined {
  const raw = siteUrl?.trim();
  if (!raw || !/^https?:\/\/[^/\\\s]/i.test(raw) || /[?#\\\x00-\x1f\x7f]/.test(raw)) return;
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password || /[()&"<>]/.test(parsed.host)) return;
    const prefix = parsed.pathname.replace(/\/+$/, '')
      .replace(/[!'()*&]|%(?![0-9a-f]{2})/gi, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return parsed.origin + prefix;
  } catch { return undefined; }
}

// Preview elements use absolute, URL-encoded sources. The authenticated API
// expects the actual storage path as a single query parameter.
export function privatePreviewRequest(api: Pick<Client, 'mediaLink' | 'url'>, src: string, bases: string[]) {
  const base = bases.find(root => src.startsWith(root + '/'));
  if (!base) return;
  const relative = src.slice(base.length).split(/[?#]/, 1)[0];
  if (api.mediaLink(relative) !== api.url(relative)) return;
  try { return '/api/admin/media?path=' + encodeURIComponent(decodeURIComponent(relative)); }
  catch { return; }
}

// Read attributes on the sanitized preview, never plain text or code examples.
// A hint should not expose a signed query or turn a URL into a public reference.
export function unsupportedMediaPath(raw: string, bases: string[]) {
  let path = raw.trim().split(/[?#]/, 1)[0];
  const base = bases.find(root => path.startsWith(root + '/'));
  if (base) path = path.slice(base.length);
  if (!path || /^(?:\/\/|[a-z][a-z\d+.-]*:)/i.test(path)) return;
  const player = playerKind(path);
  try { path = decodeURIComponent(path); } catch { return path.slice(0, 120); }
  const image = /\.(png|svg|jpe?g|gif|avif|webp|ico|bmp|tiff?|heic|heif|jxl)$/i.test(path);
  if (!image && !player && !/\.(pdf|zip|txt|docx|xlsx|pptx|epub|csv)$/i.test(path)) return;
  const absolute = path.replace(/^\.\.\//, '/');
  if (!absolute.startsWith('/') || /\/(?:\.|\/)/.test(absolute) ||
      /^\/(?:posts?|pages?|tags|category|account|archives|about|friends|search|api|admin|share|_next|_qs-images)\//i.test(absolute) ||
      (!image && !/^\/(?:uploads|files)\//.test(absolute))) return Array.from(path).slice(0, 120).join('');
}

function attachmentLabel(url: string, name?: string) {
  return (name || '下载 ' + extension(url).toUpperCase() + ' 文件').replace(/[\r\n]+/g, ' ');
}

export function mediaMarkdown(url: string, image: boolean, name?: string, base = '') {
  const safeLabel = image ? '' : attachmentLabel(url, name).replace(/[\\[\]<>*_!~`]/g, '\\$&');
  const path = base + mediaPath(url);
  return (image ? '!' : '') + '[' + safeLabel + '](' + path + ')';
}

export function editorMediaMarkdown(url: string, image: boolean, name?: string) {
  const path = mediaPath(url);
  const kind = !image && playerKind(path);
  if (kind) return playerMarkdown(path, kind, name || url.split('/').at(-1));
  return mediaMarkdown(url, image, name);
}

export type MediaCopyFormat = 'path' | 'md' | 'html';

export function mediaCopyText(format: MediaCopyFormat, url: string, image: boolean, name: string, base = ''): string {
  if (format === 'md') return mediaMarkdown(url, image, name, base);
  const path = base + mediaPath(url);
  if (format === 'path') return path;
  if (image) return `<img src="${path}" alt="">`;
  const label = attachmentLabel(url, name).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<a href="${path}">${label}</a>`;
}

export async function uploadFile(api: Pick<Client, 'send'>, file: File, options: ReturnType<typeof uploadOptions>) {
  options.validate(file);
  const response = await api.send('/api/admin/uploads?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
  const { url } = await response.json();
  return url as string;
}

// The API stores one file per request. Keep the queue bounded to one request,
// and count confirmed uploads separately from the file currently in flight.
export async function uploadFiles(api: Pick<Client, 'send'>, files: File[], options: ReturnType<typeof uploadOptions>,
  progress: (state: UploadProgress) => void) {
  const uploaded = new Set<string>();
  const errors: string[] = [];
  for (const [index, file] of files.entries()) {
    try {
      progress({ name: file.name, current: index + 1, total: files.length });
      uploaded.add(await uploadFile(api, file, options));
    } catch (error) {
      errors.push(file.name + '（' + errorText(error) + '）');
    }
  }
  return { uploaded, errors };
}
