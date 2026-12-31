import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Flower2, Image as Picture, ImageOff, Images, Leaf, Palette, PanelsTopLeft, RotateCcw, Snowflake, Sun, X } from 'lucide-react';
import { isFooterImage } from '@/lib/footer';
import { readerPalette, seasonColors, seasonForMonth } from '@/lib/reader-appearance';
import type { Season, SeasonSettings, SiteBrandingSettings, ThemeSettings } from '@/lib/types';
import type { Client } from '../api';
import { Media, useMediaPreview } from './manage';
import { LayoutSettings } from './layout-settings';
import { AdminSelect } from './admin-select';
import './appearance-settings.css';

const calendar = {
  spring: { label: '春季', months: '3–5 月', Icon: Flower2 },
  summer: { label: '夏季', months: '6–8 月', Icon: Sun },
  autumn: { label: '秋季', months: '9–11 月', Icon: Leaf },
  winter: { label: '冬季', months: '12–2 月', Icon: Snowflake },
};
const seasons = Object.keys(calendar) as Season[];
const hex = /^#[0-9a-f]{6}$/i;
const defaultColor = readerPalette('').primary;

function ColorField({ label, field, value = '', fallback, set }: {
  label: string; field: string; value?: string; fallback: string; set: (value: string) => void;
}) {
  const id = useId();
  const invalid = !!value && !hex.test(value);
  return <div className="appearance-field">
    <label htmlFor={id}>{label}</label>
    <div className="appearance-controls">
      <input type="color" aria-label={'选择' + label} title={'选择' + label}
        value={value && !invalid ? value : fallback} onChange={e => set(e.target.value.toUpperCase())}/>
      <input id={id} data-jump={field} spellCheck={false} autoComplete="off" aria-invalid={invalid}
        placeholder={fallback} value={value} pattern="#[0-9A-Fa-f]{6}" title="请填写 # 和 6 位十六进制色值"
        onChange={e => set(e.target.value.trim())}/>
      <button type="button" className="icon" title={'恢复默认色 ' + fallback} aria-label={'重置' + label}
        disabled={!value} onClick={() => set('')}><RotateCcw size={15}/></button>
    </div>
    {invalid && <small>请输入六位色值，如 {fallback}</small>}
  </div>;
}

function ImagePreview({ api, url, label }: { api: Client; url: string; label: string }) {
  const [failed, setFailed] = useState(false);
  const local = url.startsWith('/') && url !== '/favicon.ico';
  const [privateSrc] = useMediaPreview(api, local ? url.split(/[?#]/, 1)[0] : undefined);
  const src = local ? privateSrc : url === '/favicon.ico'
    ? document.head.querySelector<HTMLLinkElement>('link[rel="icon"]')?.dataset.defaultIcon || url
    : url;
  if (failed || (url && src === '')) {
    return <span role="img" aria-label={label + '暂时无法预览'} title="暂时无法预览"><ImageOff size={16}/></span>;
  }
  return src ? <img alt={label + '预览'} src={src} referrerPolicy="no-referrer" onError={() => setFailed(true)}/>
    : <Picture aria-hidden size={16}/>;
}

type Picker = { label: string; set: (url: string) => void };
function ImageField({ api, active, label, field, value = '', fallback = '', placeholder, set, pick }: Picker & {
  api: Client; active: boolean; field: string; value?: string; fallback?: string; placeholder: string;
  pick: (target: Picker) => void;
}) {
  const id = useId();
  const invalid = !!value && (value.trim() !== value || !isFooterImage(value));
  const url = active && !invalid ? (value || fallback).trim() : '';
  const [preview, show] = useState('');
  useEffect(() => {
    if (!url || !isFooterImage(url)) return;
    // Avoid issuing a request for each character while a URL is being typed.
    const timer = window.setTimeout(() => show(url), 300);
    return () => window.clearTimeout(timer);
  }, [url]);
  return <div className="appearance-field">
    <label htmlFor={id}>{label}</label>
    <div className="appearance-controls">
      <div className="appearance-image">
        {url && preview === url ? <ImagePreview key={url} api={api} label={label} url={url}/> : <Picture aria-hidden size={16}/>}
      </div>
      <input id={id} data-jump={field} spellCheck={false} autoComplete="off" value={value} placeholder={placeholder}
        aria-invalid={invalid} ref={input => input?.setCustomValidity(invalid ? '请填写站内路径或完整的 HTTP(S) 图片地址。' : '')}
        onChange={e => set(e.target.value)} onBlur={() => { if (value.trim() !== value) set(value.trim()); }}/>
      <button type="button" className="outline" title="从媒体库选择" aria-label={'从媒体库选择' + label}
        onClick={() => pick({ label, set })}><Images size={16}/><span>媒体库</span></button>
      <button type="button" className="icon" title={'清空' + label} aria-label={'清空' + label}
        disabled={!value} onClick={() => set('')}><X size={16}/></button>
    </div>
    {invalid && <small>请填写以 / 开头的站内路径或完整的 HTTP(S) 地址。</small>}
  </div>;
}

function ImagePicker({ api, target, close }: { api: Client; target: Picker; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="footer-dialog" aria-labelledby="appearance-picker-title"
    onClose={close} onClick={e => { if (e.currentTarget === e.target) e.currentTarget.close(); }}
    onChange={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault(); }}>
    <header>
      <h2 id="appearance-picker-title">选择{target.label}</h2>
      <button type="button" className="icon" aria-label="关闭" onClick={() => dialog.current?.close()}><X size={18}/></button>
    </header>
    <div className="footer-picker">
      <Media api={api} imagesOnly pickLabel={'用作' + target.label} pick={url => {
        target.set(url);
        dialog.current?.close();
      }}/>
    </div>
  </dialog>;
}

export function AppearanceSettings({ api, active = true, branding = {}, theme, defaultHero, onBrandingChange, onThemeChange }: {
  api: Client; active?: boolean; branding?: SiteBrandingSettings; theme: ThemeSettings; defaultHero: string;
  onBrandingChange: (next: SiteBrandingSettings) => void; onThemeChange: (next: ThemeSettings) => void;
}) {
  const [target, pick] = useState<Picker>();
  const imageProps = { api, active, pick };
  const mode = theme.season ?? 'default';
  const current = mode === 'auto' ? seasonForMonth(new Date().getMonth() + 1) : mode;
  function brand(field: 'logoUrl' | 'faviconUrl', value: string) {
    const next = { ...branding, [field]: value };
    if (!value) delete next[field];
    onBrandingChange(next);
  }
  function season(key: Season, field: 'primaryColor' | 'heroImageUrl', value: string) {
    const settings: SeasonSettings = { ...theme.seasons?.[key], [field]: value };
    if (!value) delete settings[field];
    const overrides = { ...theme.seasons, [key]: settings };
    if (!Object.keys(settings).length) delete overrides[key];
    onThemeChange({ ...theme, seasons: overrides });
  }
  return <>
    <LayoutSettings theme={theme} onChange={onThemeChange}/>
    <section>
      <h2><PanelsTopLeft size={17}/>站点标识</h2>
      <div className="pair appearance-pair">
        <ImageField {...imageProps} field="logoUrl" label="导航 Logo" value={branding.logoUrl}
          placeholder="留空只显示站点名称" set={url => brand('logoUrl', url)}/>
        <ImageField {...imageProps} field="faviconUrl" label="站点图标" value={branding.faviconUrl}
          fallback="/favicon.ico" placeholder="/favicon.ico" set={url => brand('faviconUrl', url)}/>
      </div>
      <small>站点图标显示在浏览器标签页上，建议使用正方形图片。</small>
    </section>
    <section>
      <h2><Palette size={17}/>主题与季节</h2>
      <div className="pair appearance-pair">
        <ColorField label="默认强调色" field="primaryColor" value={theme.primaryColor} fallback={defaultColor}
          set={value => {
            const next: ThemeSettings = { ...theme, primaryColor: value };
            if (!value) delete next.primaryColor;
            onThemeChange(next);
          }}/>
        <label>主题模式
          <AdminSelect data-jump="season" aria-label="主题模式" value={mode}
            onValueChange={season => onThemeChange({ ...theme, season: season as ThemeSettings['season'] })}
            options={[{value:'default',label:'默认主题'}, {value:'auto',label:'按四季自动切换'},
              ...seasons.map(key => ({value:key,label:'固定为'+calendar[key].label}))]}/>
        </label>
      </div>
      <small>{mode === 'default' ? '使用默认强调色和首页封面，保留下方的四季设置。'
        : mode === 'auto' ? '根据读者设备的本地月份自动切换季节。' : '全年使用所选季节的配色和头图。'}</small>
      <div className="appearance-seasons">
        <div className="appearance-row appearance-labels" aria-hidden><span>季节</span><span>强调色</span><span>首页头图</span></div>
        {seasons.map(key => {
          const { Icon, label, months } = calendar[key];
          const entry = theme.seasons?.[key];
          return <div key={key} className="appearance-row" aria-current={current === key}>
            <h3><Icon size={16} aria-hidden/>{label}<small>{months}</small></h3>
            <ColorField field={key + 'Color'} label={label + '强调色'} value={entry?.primaryColor}
              fallback={seasonColors[key]} set={color => season(key, 'primaryColor', color)}/>
            <ImageField {...imageProps} field={key + 'Hero'} label={label + '头图'} value={entry?.heroImageUrl}
              fallback={current === key ? defaultHero : ''} placeholder="沿用首页封面" set={url => season(key, 'heroImageUrl', url)}/>
          </div>;
        })}
      </div>
      <small>清空季节强调色可恢复该季预设。头图留空时沿用「首页与作者」中的首页封面。</small>
    </section>
    {target && active && <ImagePicker api={api} target={target} close={() => pick(undefined)}/>}
  </>;
}
