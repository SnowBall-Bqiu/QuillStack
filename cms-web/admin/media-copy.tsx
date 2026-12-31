import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { AdminTabs } from './tabs';
import { mediaCopyBase, mediaCopyText, type MediaCopyFormat } from './media-upload';
import { mediaName } from './media-operations';
import type { Asset } from './media-preview';

const formats = [
  { id: 'md', label: 'Markdown', title: '复制 Markdown' },
  { id: 'html', label: 'HTML', title: '复制 HTML' },
  { id: 'path', label: '路径', title: '仅复制链接地址' },
] as const;
type Mode = 'relative' | 'absolute';
const formatKey = 'qs.mediaCopyFormat';
const modeKey = 'qs.mediaCopyMode';

function useChoice<T extends string>(key: string, choices: readonly T[]) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key);
      return choices.find(option => option === saved) ?? choices[0];
    } catch { return choices[0]; }
  });
  return [value, (next: T) => {
    setValue(next);
    try { localStorage.setItem(key, next); } catch { /* Remember for this session only. */ }
  }] as const;
}

type CopyOptions = {
  format: MediaCopyFormat;
  setFormat: (format: MediaCopyFormat) => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
  base?: string;
};
const CopyContext = createContext<CopyOptions | null>(null);

// The library and detail dialogs in the editor and settings share one preference.
// Never substitute the development host or the API origin for the site's address.
export function MediaCopyProvider({ siteUrl, children }: { siteUrl?: string; children: ReactNode }) {
  const [format, setFormat] = useChoice(formatKey, formats.map(f => f.id));
  const [mode, setMode] = useChoice<Mode>(modeKey, ['relative', 'absolute']);
  const base = mediaCopyBase(siteUrl);
  return <CopyContext.Provider value={{ format, setFormat, mode: base ? mode : 'relative', setMode, base }}>
    {children}
  </CopyContext.Provider>;
}

export function MediaCopyControls({ openSettings }: { openSettings: () => void }) {
  const { format, setFormat, mode, setMode, base } = useContext(CopyContext)!;
  return <>
    <div className="media-copy-format">
      <span className="muted">复制格式</span>
      <AdminTabs label="复制格式" options={formats} value={format} onChange={setFormat}/>
    </div>
    <div className="media-copy-format">
      <span className="muted">链接形式</span>
      <AdminTabs<Mode> label="链接形式" options={[
        { id: 'relative', label: '相对路径', title: '从站点根目录开始，例如 /uploads/photo.png' },
        { id: 'absolute', label: '完整 URL', title: base ?? '请先设置站点公开地址', disabled: !base },
      ]} value={mode} onChange={setMode}/>
    </div>
    {!base && <button type="button" className="media-storage-link media-url-help" onClick={openSettings}>
      设置站点公开地址后即可复制完整 URL
    </button>}
  </>;
}

type CopyTarget = { asset: Asset; image: boolean } | { items: Asset[]; isImage: (asset: Asset) => boolean };

export function CopyMedia(props: CopyTarget & { disabled?: boolean }) {
  const { format, mode, base } = useContext(CopyContext)!;
  const prefix = mode === 'absolute' ? base : '';
  const render = (asset: Asset, image: boolean) => mediaCopyText(format, asset.url, image, mediaName(asset), prefix);
  const multiple = 'items' in props;
  const text = multiple ? props.items.map(item => render(item, props.isImage(item))).join('\n') : render(props.asset, props.image);
  const label = format === 'path' ? (prefix ? '复制 URL' : '复制路径') : format === 'md' ? '复制 Markdown' : '复制 HTML';
  const { disabled } = props;
  const [status, set] = useState<'idle' | 'copied' | 'manual'>('idle');
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { set('idle'); }, [text]);
  useEffect(() => {
    if (status === 'manual') {
      field.current?.focus();
      field.current?.select();
    }
    if (status !== 'copied') return;
    const timer = setTimeout(() => set('idle'), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      set('copied');
    } catch {
      set('manual');
      field.current?.select();
    }
  }
  return <>
    <button type="button" className="outline" title={multiple ? label + '，每个文件一行' : text} disabled={disabled} onClick={() => void copy()}>
      {status === 'copied' ? <Check size={15}/> : <Copy size={15}/>}
      <span aria-live="polite">{status === 'copied' ? '已复制' : label}</span>
    </button>
    {status === 'manual' && <label className="media-manual">请手动{label}
      <textarea ref={field} readOnly rows={multiple ? 4 : 2} value={text} onFocus={event => event.target.select()}/>
    </label>}
  </>;
}
