import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Expand, FileText, ImageOff, RefreshCw, Shrink, X } from 'lucide-react';
import { RequestError, errorText, type Client } from '../api';
import { playerKind, type PlayerKind } from '@/lib/media-embed';
import { extension, mediaPath } from './media-upload';
import { fileSize } from './storage-fields';

export type Asset = { url: string; name?: string; size: number; public: boolean; storage: 'local' | 's3'; image?: boolean };

function mediaError(error: unknown) {
  if (error instanceof RequestError) {
    if (error.status === 404) return '存储中未找到原文件';
    if (error.status === 401 || error.status === 403) return '请重新登录站主账号';
  }
  if (error instanceof TypeError) return '无法连接媒体服务';
  return errorText(error);
}

// The API expects a raw storage path. Never fall back to the public URL, even
// for published images: the original and its CDN rendition need not match.
async function readMedia(api: Client, path: string, signal?: AbortSignal) {
  const res = await api.send('/api/admin/media?path=' + encodeURIComponent(path), { signal });
  const blob = await res.blob();
  if (!blob.size) throw new Error('原文件为空');
  if (/^(text\/html|application\/json)\b/i.test(blob.type)) throw new Error('服务未返回原文件');
  return blob;
}

export function useMediaPreview(api: Client, url?: string, kind: 'image' | PlayerKind = 'image') {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ src?: string; error?: string }>();
  useEffect(() => {
    setResult(undefined);
    if (!url) return;
    const ctrl = new AbortController();
    let src = '';
    let path = url;
    try { path = decodeURIComponent(url); } catch { /* Partly typed path. */ }
    readMedia(api, path, ctrl.signal).then(blob => {
      if (ctrl.signal.aborted) return;
      if (!blob.type.startsWith(kind + '/')) {
        setResult({ error: kind === 'image' ? '服务返回的内容不是图片' : '服务返回的媒体类型与文件名不一致' });
        return;
      }
      src = URL.createObjectURL(blob);
      setResult({ src });
    }).catch(err => { if (!ctrl.signal.aborted) setResult({ error: mediaError(err) }); });
    return () => { ctrl.abort(); if (src) URL.revokeObjectURL(src); };
  }, [api, url, attempt, kind]);
  // Retain the original for download if the browser cannot display its format.
  const failed = () => setResult(current => current?.src && current.src === result?.src
    ? { ...current, error: kind === 'image' ? '浏览器无法解码这张图片' : '浏览器无法播放，请下载原件' } : current);
  return [result?.error ? '' : result?.src, failed, {
    original: result?.src, error: result?.error, retry: () => retry(n => n + 1),
  }] as const;
}

export async function downloadMedia(api: Client, asset: Asset, name: string, original?: string) {
  try {
    const link = document.createElement('a');
    link.download = name;
    if (original) link.href = original;
    else {
      const file = await readMedia(api, asset.url);
      if (asset.image && !file.type.startsWith('image/')) throw new Error('服务返回的内容不是图片');
      link.href = URL.createObjectURL(file);
    }
    try { link.click(); } finally {
      // A click schedules the download. Let the browser open the resource first.
      if (!original) window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
  } catch (err) {
    throw new Error(mediaError(err));
  }
}

export function PreviewStatus({ error, retry, player }: { error?: string; retry: () => void; player?: PlayerKind }) {
  return <div className="media-placeholder">
    {error ? <><ImageOff size={21}/><span>{error}</span>
      <button type="button" className="outline" onClick={retry}><RefreshCw size={14}/>重试</button>
    </> : player === 'video' ? '正在读取视频…' : player === 'audio' ? '正在读取音频…' : '正在读取图片…'}
  </div>;
}

export function MediaDetails({ asset, name, image, preview, close, children }: {
  asset: Asset; name: string; image: boolean; preview: ReturnType<typeof useMediaPreview>; close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [src, failed, status] = preview;
  const player = !image && playerKind(mediaPath(asset.url));
  const [original, zoom] = useState(false);
  const [size, dimensions] = useState('');
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="manage-dialog media-details" aria-label={image ? '图片预览' : '文件详情'}
    onClose={event => { event.stopPropagation(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <header>
      <h2>{name}</h2>
      {image && src && <button type="button" className="outline" aria-pressed={original} onClick={() => zoom(!original)}>
        {original ? <><Shrink size={15}/>适应窗口</> : <><Expand size={15}/>原始尺寸</>}
      </button>}
      <button type="button" className="icon" aria-label="关闭预览" onClick={() => dialog.current?.close()}><X size={18}/></button>
    </header>
    {image && <div className="media-canvas" data-original={original || undefined} tabIndex={original ? 0 : undefined}>
      {src ? <img src={src} alt={name} draggable={false} onError={failed} onLoad={event => {
        const { naturalWidth, naturalHeight } = event.currentTarget;
        dimensions(naturalWidth + ' × ' + naturalHeight + ' px');
      }}/> : <PreviewStatus {...status}/>}
    </div>}
    {player && (src ? (player === 'video'
      ? <video aria-label={name} className="max-h-[45vh] w-full" src={src} controls playsInline preload="metadata" onError={failed}/>
      : <audio aria-label={name} className="w-full" src={src} controls preload="metadata" onError={failed}/>)
      : <PreviewStatus {...status} player={player}/>)}
    <div className="media-description">
      <div className="media-metadata">
        {!image && <FileText size={16}/>}
        <span>{extension(asset.url).toUpperCase()}</span>
        {src && size && <span>{size}</span>}
        <span>{fileSize(asset.size)}</span>
        <span>{asset.storage === 's3' ? 'S3 对象存储' : '本地存储'}</span>
        <span className={asset.public ? 'media-public' : 'muted'}>{asset.public ? '公开' : '未公开'}</span>
      </div>
      <small>{mediaPath(asset.url)}</small>
      {!asset.public && <small>仅站主可预览。文件被公开内容或站点配置引用后，读者才能访问。</small>}
      <div className="media-detail-actions">{children}</div>
    </div>
  </dialog>;
}
