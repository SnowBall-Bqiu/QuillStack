import { RequestError, errorText, type Client } from '../api';
import type { Asset } from './media-preview';

export function mediaName(item: Asset) {
  return item.name || item.url.split('/').pop() || item.url;
}

export function nameParts(item: Asset) {
  const name = mediaName(item);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? { stem: name.slice(0, dot), suffix: name.slice(dot) } : { stem: name, suffix: '' };
}

export function planRename(assets: readonly Asset[], value: string, start: number) {
  const bulk = assets.length > 1;
  let stem = value.trim();
  if (!bulk && assets.length) {
    const { stem: old, suffix } = nameParts(assets[0]);
    // The suffix is locked. Also accept a full filename pasted into the stem.
    if (suffix && stem !== old && stem.toLowerCase().endsWith(suffix.toLowerCase())) {
      stem = stem.slice(0, -suffix.length).trim();
    }
  }
  const width = Math.max(2, String(start + assets.length - 1).length);
  const items = assets.map((asset, index) => {
    const number = bulk ? '-' + String(start + index).padStart(width, '0') : '';
    const name = stem + number + nameParts(asset).suffix;
    const url = asset.url.slice(0, asset.url.lastIndexOf('/') + 1) + name;
    return { path: asset.url, previousName: mediaName(asset), name, url };
  });
  let error = '';
  const utf8 = new TextEncoder();
  if (!stem) error = bulk ? '请输入名称前缀。' : '请输入文件名。';
  else if (/^[.]|[<>:"/\\|?*\p{Cc}\p{Cs}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(stem))
    error = '文件名不能以点开头，也不能包含路径分隔符、控制字符或特殊符号。';
  else if (bulk && (!Number.isSafeInteger(start) || start < 1 || start > 999999))
    error = '起始编号应为 1 至 999999 的整数。';
  else if (items.some(item => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(item.name)))
    error = '文件名包含系统保留名称，请换一个名称。';
  else if (items.some(item => utf8.encode(item.name).length > 255))
    error = '文件名含扩展名最多 255 字节，一个汉字通常占 3 字节。';
  const changed = items.filter(row => row.path !== row.url || row.previousName !== row.name).length;
  return { items, error, changed };
}

function deleteMedia(api: Client, item: Asset, signal: AbortSignal) {
  const params = new URLSearchParams({ path: item.url, expectedName: mediaName(item) });
  return api.send('/api/admin/media/library?' + params, { method: 'DELETE', signal });
}

// Keep each delete behind the same server-side reference checks as a single delete.
// Stop on a transport or session failure. Never retry an uncertain deletion silently.
export async function deleteSelected(api: Client, assets: readonly Asset[], progress: (done: number) => void, signal: AbortSignal) {
  const deleted = new Set<string>();
  const failures: { item: Asset; reason: string }[] = [];
  for (const [index, item] of assets.entries()) {
    if (signal.aborted) break;
    try {
      await deleteMedia(api, item, signal);
      deleted.add(item.url);
    } catch (err) {
      if (signal.aborted) break;
      const known = err instanceof RequestError;
      failures.push({ item, reason: known ? errorText(err) : '无法确认删除结果，请刷新核对。' });
      if (!known || ![400, 404, 409].includes(err.status)) break;
    }
    progress(index + 1);
  }
  return { deleted, failures, remaining: assets.length - deleted.size - failures.length };
}
