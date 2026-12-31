import type { LoadImage } from '@/lib/article-epub';
import { errorText, RequestError, type Client } from '../api';
import type { Asset } from './media-preview';

const maxBytes = 256_000_000;

// A preview URL may contain a reverse-proxy prefix. Only the path below the
// configured API or site root belongs in the owner's media lookup. Never
// attach owner credentials to the original URL, including on fallback.
export function ownerImage(api: Client): LoadImage {
  const roots = [api.config.apiBaseUrl, api.config.siteUrl]
    .map(value => new URL(value.replace(/\/+$/, '') + '/'))
    .sort((a, b) => b.pathname.length - a.pathname.length);
  return async (src, signal) => {
    const url = new URL(src);
    const root = roots.find(r => url.origin === r.origin && url.pathname.startsWith(r.pathname));
    if (root) {
      const relative = url.pathname.slice(root.pathname.length - 1);
      if (api.mediaLink(relative) === api.url(relative)) {
        const path = decodeURIComponent(relative);
        try {
          return await api.send('/api/admin/media?path=' + encodeURIComponent(path), { signal });
        } catch (error) {
          // An absolute site image may be hosted outside the CMS media library.
          if (!(error instanceof RequestError) || error.status !== 404) throw error;
        }
      }
    }
    return fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal });
  };
}

// Use a flat archive, including for imported media from nested directories.
// Reserve space for both the extension and a possible collision suffix.
function archiveName(asset: Asset, used: Map<string, number>) {
  const raw = asset.name?.split(/[/\\]/).pop() || asset.url.split(/[/\\]/).pop() || '';
  let name = raw.normalize('NFC').replace(/[\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '') || '文件';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = '_' + name;
  const ext = name.match(/\.[a-z0-9]{1,16}$/i)?.[0] || '';
  const stem = name.slice(0, name.length - ext.length);
  const bytes = new TextEncoder().encode(stem);
  const base = bytes.length > 226 ? new TextDecoder().decode(bytes.subarray(0, 226)).replace(/\ufffd$/, '') : stem;
  const key = (base + ext).toLowerCase();
  let count = used.get(key) ?? 0;
  let result: string;
  do {
    count++;
    result = base + (count > 1 ? ' (' + count + ')' : '') + ext;
  } while (used.has(result.toLowerCase()));
  used.set(result.toLowerCase(), 1);
  used.set(key, count);
  return result;
}

export async function downloadArchive(api: Client, assets: readonly Asset[],
  onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (!assets.length) throw new Error('请选择要下载的文件');
  if (assets.length > 65_535) throw new Error('文件数量超过 ZIP 上限，请分批下载');
  const used = new Map<string, number>();
  let total = 0;
  const files = assets.map(asset => {
    const name = archiveName(asset, used);
    if (!Number.isSafeInteger(asset.size) || asset.size <= 0) throw new Error('「' + name + '」文件大小无效');
    total += asset.size;
    if (total > maxBytes) throw new Error('加入「' + name + '」后超过 256 MB，请分批下载');
    return { asset, name };
  });

  const { Zip, ZipPassThrough } = await import('fflate');
  const chunks: Blob[] = [];
  // Pass through the original bytes. Blob parts keep large objects out of a
  // second contiguous JS allocation when finalizing the archive.
  const zip = new Zip((error, bytes) => {
    if (error) throw new Error('ZIP 打包失败');
    if (bytes.length) chunks.push(new Blob([new Uint8Array(bytes)]));
  });
  let done = 0;
  try {
    for (const { asset, name } of files) {
      signal.throwIfAborted();
      try {
        const response = await api.send('/api/admin/media?path=' + encodeURIComponent(asset.url), { signal });
        if (!response.body || !response.ok) throw new Error('未能读取原件');
        const reader = response.body.getReader();
        const stop = () => { void reader.cancel().catch(() => {}); };
        signal.addEventListener('abort', stop, { once: true });
        try {
          signal.throwIfAborted();
          const mime = response.headers.get('content-type') || '';
          if (/^(text\/html|application\/json)\b/i.test(mime) || (asset.image && !mime.startsWith('image/')))
            throw new Error('服务未返回原件');
          const entry = new ZipPassThrough(name);
          zip.add(entry);
          for (;;) {
            const chunk = await reader.read();
            signal.throwIfAborted();
            if (chunk.done) break;
            if (entry.size + chunk.value.length > asset.size) throw new Error('文件大小已变化，请刷新后重试');
            entry.push(chunk.value);
          }
          if (entry.size !== asset.size) throw new Error('文件不完整，请刷新后重试');
          entry.push(new Uint8Array(), true);
        } catch (err) {
          stop();
          throw err;
        } finally {
          signal.removeEventListener('abort', stop);
          reader.releaseLock();
        }
      } catch (err) {
        signal.throwIfAborted();
        throw new Error('「' + name + '」下载失败（' + errorText(err) + '）');
      }
      onProgress(++done, files.length);
    }
    signal.throwIfAborted();
    zip.end();
  } finally {
    zip.terminate();
  }

  const link = document.createElement('a');
  link.download = 'quillstack-media.zip';
  link.href = URL.createObjectURL(new Blob(chunks, { type: 'application/zip' }));
  try { link.click(); } finally {
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}
