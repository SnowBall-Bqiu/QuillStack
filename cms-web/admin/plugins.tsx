import { useUnsavedChanges } from './unsaved';
import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Puzzle, RotateCw, Upload } from 'lucide-react';
import type { SiteSettings } from '@/lib/types';
import { Client, errorText } from '../api';
import { AdminSelect } from './admin-select';
import './plugins.css';

export type PluginTarget = { id: string; page: string };
type Field = { title: string } & (
  { type: 'string'; default: string; maxLength: number } |
  { type: 'integer'; default: number; minimum: number; maximum: number } |
  { type: 'boolean'; default: boolean }
);
type Contribution = {
  id: string; point: string; view?: 'frame' | 'action' | 'settings'; label?: string; page?: string;
  title?: string; content?: string; alt?: string; on?: string; path?: string; frequency?: string;
  asset?: string; effect?: string; placement?: string; handler?: string;
  bindings?: Record<string, string>;
};
type Manifest = {
  id: string; name: string; publisher: string; version: string; apiVersion: string; dataVersion: number;
  source?: string; changelog?: string; permissions: string[]; contributes: Contribution[];
  requires: Record<string, string>; settingsSchema: Record<string, Field>; assets: string[];
  entry: { browser?: string; server?: string };
  limits: { memoryMiB: number; cpuMillisPerSecond: number; timeoutMs: number; concurrency: number; queue: number; storageKiB: number };
  failurePolicy: { pauseAfter: number };
};
type Config = Record<string, string | boolean | number>;
type Plugin = {
  editVersion: string;
  manifest: Manifest; sha256: string; installed: boolean; installedAt: string; enabled: boolean; paused: boolean;
  priority: number; granted: string[]; config: Config; rollbackVersion?: string;
  failures: number; lastError: string; lastDurationMs: number; peakMemoryKiB: number;
  queued: number; storageBytes: number; storage: Record<string, unknown>; frameUrl?: string;
  history: { at: string; event: string; ok: boolean; durationMs: number; startupMs?:number; executionMs?:number; memoryKiB?: number; error?: string }[];
};
type Registry = { safeMode: boolean; items: Plugin[] };
type Inspection = { manifest: Manifest; sha256: string; upgrade: boolean; addedPermissions: string[] };
type AdminProps = {
  api: Client; page?: PluginTarget; onOpen: (target: PluginTarget) => void;
  onBack: () => void; onSettings?: (settings: SiteSettings) => void;
};

const capabilities: Record<string, string> = {
  'ui.public': '在读者端展示界面', 'ui.admin': '在后台添加工具或菜单',
  'config.read': '读取本插件的设置', 'config.write': '写入本插件的设置',
  'storage.read': '读取本插件的储存数据', 'storage.write': '写入本插件的储存数据',
  'events.published': '接收发布通知', 'events.withdrawn': '接收撤稿通知',
  'draft.read': '读取站主指定的草稿内容', 'content.write': '经站主确认后创建文章草稿',
  'site.manage': '经站主确认后更新站点简介', 'network.request': '请求站主允许的 HTTPS 地址',
};
const points: Record<string, string> = {
  'admin.menu': '后台菜单', 'admin.page': '后台工具页', 'site.page': '独立页面',
  'site.dialog': '弹窗', 'site.overlay': '挂件', 'site.effect': '页面特效', 'site.frame': '嵌入组件',
  'post.after': '文章末尾', 'post.published': '发布事件', 'post.withdrawn': '撤稿事件',
};
const positions: Record<string, string> = { home: '首页', post: '文章', page: '独立页' };
const corners: Record<string, string> = {
  'top-left': '左上角', 'top-right': '右上角', 'bottom-left': '左下角', 'bottom-right': '右下角',
};
type Package = { sha256: string; file: File };

function adminPages(plugin: Plugin) {
  return plugin.manifest.contributes.filter(c => c.point === 'admin.page');
}
function allowed(p: Plugin) {
  return p.installed && p.enabled && !p.paused && p.granted.includes('ui.admin');
}
function canConfigure(p: Plugin) {
  return p.installed && p.granted.includes('config.read') && p.granted.includes('config.write');
}
function refresh() { window.dispatchEvent(new Event('qs:plugins-changed')); }
function usePlugins(api: Client) {
  const [registry, set] = useState<Registry>();
  const [error, setError] = useState('');
  useEffect(() => {
    let request: AbortController;
    function read() {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      api.get<Registry>('/api/admin/plugins', signal).then(result => {
        if (!signal.aborted) { set(result); setError(''); }
      }).catch(e => {
        if (!signal.aborted) { set(undefined); setError(errorText(e)); }
      });
    }
    read();
    window.addEventListener('qs:plugins-changed', read);
    window.addEventListener('focus', read);
    return () => {
      request.abort();
      window.removeEventListener('qs:plugins-changed', read);
      window.removeEventListener('focus', read);
    };
  }, [api]);
  return { registry, error };
}

export function PluginMenu({ api, page, onOpen }: {
  api: Client; page?: PluginTarget; onOpen: (target: PluginTarget) => void;
}) {
  const { registry } = usePlugins(api);
  if (!registry || registry.safeMode) return null;
  const menus = registry.items.filter(allowed).flatMap(p => p.manifest.contributes
    .filter(item => item.point === 'admin.menu' && adminPages(p).some(c => c.id === item.page))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(item => <button type="button" key={p.manifest.id + '/' + item.id}
      title={item.label + ' · ' + p.manifest.name} aria-label={item.label}
      aria-current={page?.id === p.manifest.id && page.page === item.page ? 'page' : undefined}
      onClick={() => onOpen({ id: p.manifest.id, page: item.page! })}>
      <Puzzle size={16}/><span>{item.label}</span>
    </button>));
  return menus.length ? <div className="qs-plugin-links"><small>插件工具</small>{menus}</div> : null;
}

function ManifestInfo({ manifest: m, sha256 }: Pick<Plugin, 'manifest' | 'sha256'>) {
  const limits = m.limits;
  return <div className="pg-info">
    <div className="pg-grid">
      <div><small>发布者</small>{m.publisher}</div>
      <div><small>来源声明</small>{m.source || '未提供'}</div>
      <div><small>宿主 API / 数据版本</small>{m.apiVersion} / {m.dataVersion}</div>
      <div><small>资源与入口</small>{m.assets.length} 个资源
        {m.entry.browser && ' · 浏览器 ' + m.entry.browser}{m.entry.server && ' · 服务端 ' + m.entry.server}</div>
    </div>
    {m.changelog && <div><small>版本变更</small><p className="whitespace-pre-wrap">{m.changelog}</p></div>}
    {Object.keys(m.requires).length > 0 && <div><small>依赖</small>
      {Object.entries(m.requires).map(([id, version]) => <p key={id}>{id} ≥ {version}（同一主版本）</p>)}</div>}
    <div>
      <small>声明的资源上限</small>
      <p>内存 {limits.memoryMiB} MiB · CPU {limits.cpuMillisPerSecond} 毫秒/秒 · 超时 {limits.timeoutMs} 毫秒</p>
      <p>并发 {limits.concurrency} · 队列 {limits.queue} · 存储 {limits.storageKiB} KiB · 连续失败 {m.failurePolicy.pauseAfter} 次暂停</p>
    </div>
    <div><small>包摘要</small><code>{sha256}</code></div>
    <div>
      <b>扩展位置与内容</b>
      {m.contributes.map(c => <div className="pg-extension" key={c.id}>
        <span className="status">{points[c.point] || c.point}</span>
        {c.on && <span>{positions[c.on] || c.on}</span>}
        <strong>{c.title || c.label || c.alt || c.handler || c.effect || c.id}</strong>
        <small>{[c.path, c.asset, c.placement, c.frequency, c.view, c.page].filter(Boolean).join(' · ')}</small>
        {c.content && <p className="whitespace-pre-wrap">{c.content}</p>}
      </div>)}
    </div>
    <details><summary>查看完整清单</summary><pre>{JSON.stringify(m, null, 2)}</pre></details>
  </div>;
}

// Only read a declared image from the exact package already accepted by the CMS.
// No code or HTML from a disabled plugin is executed during preview.
function OverlayPreview({ source, item, alt, placement, installedAsset }: {
  source?: File; item: Contribution; alt: string; placement: string; installedAsset?: string;
}) {
  const [src, set] = useState('');
  const [error, fail] = useState(false);
  const asset = item.asset;
  useEffect(() => {
    let active = true;
    let local = '';
    set('');
    fail(false);
    if (!source || !asset) return;
    async function read(file: File, name: string) {
      const extension = name.split('.').pop()?.toLowerCase();
      if (!extension || !['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(extension)) throw new Error();
      const { unzipSync } = await import('fflate');
      const images = unzipSync(new Uint8Array(await file.arrayBuffer()), {
        filter: entry => entry.name === name && entry.originalSize <= 2 * 1024 * 1024,
      });
      if (!active) return;
      if (!images[name]) throw new Error();
      const type = 'image/' + (extension === 'jpg' ? 'jpeg' : extension);
      local = URL.createObjectURL(new Blob([new Uint8Array(images[name])], { type }));
      set(local);
    }
    read(source, asset).catch(() => { if (active) fail(true); });
    return () => { active = false; if (local) URL.revokeObjectURL(local); };
  }, [source, asset]);
  const image = src || installedAsset;
  return <div className="pg-overlay" data-corner={placement}>
    {image && !error ? <img src={image} alt={alt} onError={() => fail(true)}/> : <span>{alt}</span>}
    <small>{corners[placement]}{error || (!source && !image) ? ' · 图片不可用，仅标示位置' : ''}</small>
  </div>;
}

function DisplayPreview({ manifest, values, source, activeApi }: {
  manifest: Manifest; values?: Config; source?: File; activeApi?: Client;
}) {
  const [show, toggle] = useState(false);
  const [selected, choose] = useState('');
  const items = manifest.contributes.filter(c =>
    ['site.dialog', 'site.page', 'post.after', 'site.overlay'].includes(c.point));
  if (!items.length) return null;
  const item = items.find(c => c.id === selected) || items[0];
  function resolve(key: 'title' | 'content' | 'placement' | 'alt') {
    const binding = item.bindings?.[key];
    return binding ? String(values?.[binding] ?? manifest.settingsSchema[binding]?.default ?? '') : item[key] || '';
  }
  return <details className="pg-display" onToggle={event => toggle(event.currentTarget.open)}>
    <summary>展示预览</summary>
    {show && <div className="pg-info">
      {items.length > 1 && <label>扩展位置<AdminSelect aria-label="扩展位置" value={item.id} onValueChange={choose}
        options={items.map(c => ({value:c.id,label:points[c.point]+' · '+c.id}))}/></label>}
      {item.point === 'site.overlay' ? <OverlayPreview key={item.id} item={item} source={source}
        placement={resolve('placement')} alt={resolve('alt')}
        installedAsset={activeApi?.url('/api/public/plugins/' + encodeURIComponent(manifest.id) +
          '/asset/' + encodeURIComponent(item.id) + '?v=' + encodeURIComponent(manifest.version))}/>
        : <section className="pg-sample">
          <div><h2>{resolve('title')}</h2><p className="whitespace-pre-wrap">{resolve('content')}</p></div>
        </section>}
      <small>仅预览声明的文字或挂件位置，不运行插件脚本。</small>
    </div>}
  </details>;
}

function Install({ api, items, remember }: { api: Client; items: Plugin[]; remember: (bundle: Package) => void }) {
  const [inspection, set] = useState<Inspection & { file: File }>();
  const [grants, grant] = useState<string[]>([]);
  const [message, notify] = useState('');
  const [error, setError] = useState('');
  const [busy, wait] = useState(false);
  async function inspect(file: File) {
    set(undefined);
    grant([]);
    setError('');
    notify('');
    wait(true);
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('插件包不能超过 2 MiB。');
      const response = await api.send('/api/admin/plugins/inspect', { method: 'POST', body: file });
      set({ ...await response.json(), file });
    } catch (e) { setError(errorText(e)); }
    finally { wait(false); }
  }
  async function install() {
    if (!inspection || busy || !inspection.manifest.permissions.every(key => grants.includes(key))) return;
    const params = new URLSearchParams({ sha256: inspection.sha256, grants: grants.join(',') });
    wait(true);
    setError('');
    try {
      const response = await api.send('/api/admin/plugins/install?' + params, { method: 'POST', body: inspection.file });
      const result = await response.json();
      remember({ sha256: inspection.sha256, file: inspection.file });
      notify(inspection.manifest.name + (inspection.upgrade ? '已升级' : '已安装') + (result.enabled ? '，已启用。' : '，当前已停用。'));
      set(undefined);
      grant([]);
      refresh();
    } catch (e) { setError(errorText(e)); }
    finally { wait(false); }
  }
  const m = inspection?.manifest;
  const current = items.find(p => p.manifest.id === m?.id);
  return <section className="sheet pg-box">
    <div className="pg-between">
      <div><h2>安装或升级插件</h2><small>上传 ZIP 包或 JSON 清单，最大 2 MiB。预检后逐项授权。</small></div>
      <label className="upload outline"><Upload size={15}/>{busy ? '处理中…' : '选择插件包'}
        <input type="file" disabled={busy} accept=".json,.zip" onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void inspect(file);
        }}/>
      </label>
    </div>
    {message && <p role="status">{message}</p>}
    {inspection && m && <div className="pg-info">
      <h2>预检通过 · {m.name}</h2>
      <div>{m.id} · {inspection.upgrade && current && current.manifest.version + ' → '}{m.version} · {inspection.file.name}</div>
      <p className="muted">请核实来源和发布者。预检仅检查包结构、兼容性和可加载性。</p>
      <ManifestInfo manifest={m} sha256={inspection.sha256}/>
      <DisplayPreview manifest={m} source={inspection.file}/>
      <fieldset disabled={busy}>
        <legend>权限确认</legend>
        {m.permissions.map(key => <label className="pg-check" key={key}>
          <input type="checkbox" checked={grants.includes(key)} onChange={e => grant(e.target.checked ?
            [...grants, key] : grants.filter(item => item !== key))}/>
          <span>{capabilities[key] || key} <code>{key}</code></span>
          {inspection.upgrade && inspection.addedPermissions.includes(key) && <span className="status scheduled">新增权限</span>}
        </label>)}
      </fieldset>
      <p>{current?.enabled ? '升级后将立即替换正在运行的版本。' :
        current && !current.installed ? '将恢复此插件保留的设置与数据，安装后需手动启用。' : '安装后需手动启用。'}</p>
      <div className="pg-tools">
        <button type="button" disabled={busy || !m.permissions.every(key => grants.includes(key))}
          className="primary" onClick={install}>{inspection.upgrade ? '确认升级' : '确认安装'}</button>
        <button type="button" className="outline" disabled={busy} onClick={() => { set(undefined); setError(''); }}>取消</button>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

type Operation = 'enable' | 'disable' | 'uninstall' | 'purge' | 'rollback' | 'priority' | 'config';
function useControl(api: Client, plugin: Plugin) {
  const [busy, wait] = useState(false);
  const [error, setError] = useState('');
  const [message, notify] = useState('');
  async function change(action: Operation, data: object = {}) {
    if (busy) return;
    const prompts: Partial<Record<Operation, string>> = {
      uninstall: '卸载插件并保留设置和私有数据？重新安装同一插件可继续使用。',
      purge: '永久移除此插件及其全部设置、私有数据与旧版本？此操作无法撤销。',
      rollback: '恢复旧版本并替换当前插件设置和私有数据？恢复后插件将保持停用。',
    };
    if (prompts[action] && !confirm(plugin.manifest.name + ' · ' + prompts[action])) return;
    wait(true);
    setError('');
    notify('');
    try {
      await api.save('plugins/' + encodeURIComponent(plugin.manifest.id), { action, editVersion: plugin.editVersion, ...data });
      notify({
        config: '插件设置已保存', priority: '优先级已更新', enable: '插件已启用', disable: '插件已停用',
        uninstall: '插件已卸载，数据已保留', purge: '插件数据已删除', rollback: '已恢复旧版，请重新启用插件',
      }[action]);
      refresh();
      return true;
    } catch (e) { setError(errorText(e)); }
    finally { wait(false); }
  }
  const feedback = error ? <p role="alert">{error}</p> : message && <p role="status">{message}</p>;
  return { busy, change, feedback };
}

function Configuration({ api, plugin, source }: { api: Client; plugin: Plugin; source?: File }) {
  const { busy, change, feedback } = useControl(api, plugin);
  const [draft, setDraft] = useState<{values: Config; version: string}>();
  const values = draft?.values ?? plugin.config;
  const set = (values: Config) => setDraft({ values, version: draft?.version ?? plugin.editVersion });
  const [invalid, warn] = useState('');
  const fields = Object.entries(plugin.manifest.settingsSchema);
  useUnsavedChanges(!!draft && fields.some(([key,spec]) =>
    String(values[key] ?? spec.default) !== String(plugin.config[key] ?? spec.default)));
  function save(e: FormEvent) {
    e.preventDefault();
    const config: Config = {};
    for (const [key, spec] of fields) {
      const value = values[key] ?? spec.default;
      if (spec.type === 'integer') {
        if (value === '' || !Number.isSafeInteger(Number(value)) || Number(value) < spec.minimum || Number(value) > spec.maximum) {
          warn(spec.title + ' 请输入允许范围内的整数。');
          return;
        }
        config[key] = Number(value);
      } else config[key] = value;
    }
    warn('');
    void change('config', { config, editVersion: draft?.version ?? plugin.editVersion })
      .then(saved => { if (saved) setDraft(undefined); });
  }
  if (!canConfigure(plugin)) return <p role="alert">插件未获得设置读写权限。</p>;
  if (!fields.length) return <p className="muted">该插件没有可调整的选项。</p>;
  return <form className="pg-info" onSubmit={save}>
    <fieldset className="pg-info" disabled={busy}>
      {fields.map(([key, field]) => {
        const value = values[key] ?? field.default;
        return field.type === 'boolean' ? <label key={key} className="pg-check">
          <input type="checkbox" checked={!!value} onChange={e => set({ ...values, [key]: e.target.checked })}/>{field.title}
        </label> : <label key={key}>{field.title}
          {field.type === 'integer' ? <input type="number" required step={1} min={field.minimum} max={field.maximum}
            value={String(value)} onChange={e => set({ ...values, [key]: e.target.value })}/>
            : plugin.manifest.contributes.some(c => c.bindings?.placement === key) ?
              <AdminSelect aria-label={field.title} value={String(value)} onValueChange={next => set({ ...values, [key]: next })}
                options={Object.entries(corners).map(([value, label]) => ({value,label}))}/> : <textarea rows={2} maxLength={field.maxLength} value={String(value)}
              onChange={e => set({ ...values, [key]: e.target.value })}/>}
          <small>{field.type === 'integer' ? field.minimum + ' 至 ' + field.maximum : '最多 ' + field.maxLength + ' 个字符'}</small>
        </label>;
      })}
      <DisplayPreview manifest={plugin.manifest} source={source} values={values}
        activeApi={plugin.enabled ? api : undefined}/>
      <div className="pg-tools">
        <button className="primary" type="submit">保存插件设置</button>
        <button className="outline" type="button" onClick={() => set({})}>恢复默认值</button>
      </div>
    </fieldset>
    {invalid && <p role="alert">{invalid}</p>}
    {feedback}
  </form>;
}

function AdminFrame({ api, plugin, title }: { api: Client; plugin: Plugin; title: string }) {
  const [doc, set] = useState('');
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const [frame, attach] = useState<HTMLIFrameElement | null>(null);
  const path = plugin.frameUrl;
  const expected = '/api/admin/plugins/' + encodeURIComponent(plugin.manifest.id) + '/frame';
  useEffect(() => {
    if (!path || path.split('?')[0] !== expected) { setError('插件页面暂不可用。'); return; }
    const controller = new AbortController();
    const { signal } = controller;
    set('');
    setError('');
    api.send(path, { signal }).then(response => response.text()).then(html => {
      if (!signal.aborted) set(html);
    }).catch(e => { if (!signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [api, path, expected, attempt]);

  useEffect(() => {
    if (!frame) return;
    // Opaque sandbox origin. Only the theme is sent, with no data channel back to the admin.
    const sync = () => frame.contentWindow?.postMessage({
      type: 'qs.theme', theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    }, '*');
    frame.addEventListener('load', sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    sync();
    return () => { frame.removeEventListener('load', sync); observer.disconnect(); };
  }, [frame]);
  if (error) return <div className="pg-tools"><p role="alert">{error}</p>
    <button className="outline" onClick={() => retry(n => n + 1)}>重试</button></div>;
  return doc ? <iframe ref={attach} className="pg-frame" sandbox="allow-scripts"
    srcDoc={doc} title={title} referrerPolicy="no-referrer"/> : <p role="status">正在加载插件…</p>;
}

type Proposal = { kind: 'draft'; title: string; content: string } | { kind: 'description'; description: string };
type Action = { page: string; input: string; draftId?: string; getUrl?: string };
type ActionResult = { currentDescription?: string; message: string; proposal?: Proposal; approval?: string };
type Pending = { currentDescription?: string; proposal: Proposal; approval: string; request: Action };

function Tool({ api, plugin, pageId, onSettings }: Pick<AdminProps, 'api' | 'onSettings'> & { plugin: Plugin; pageId: string }) {
  const [busy, wait] = useState(false);
  const [pending, review] = useState<Pending>();
  const [error, setError] = useState('');
  const [message, notify] = useState('');
  async function run(request: Action, approve?: Pending) {
    if (busy) return;
    const change = approve?.proposal;
    if (change && !confirm(change.kind === 'draft' ? '确认按上方内容新增文章草稿？' : '确认用上方内容替换站点简介？')) return;
    setError('');
    notify('');
    review(undefined);
    wait(true);
    try {
      const result = await api.save<ActionResult>('plugins/' + encodeURIComponent(plugin.manifest.id) + '/action',
        { ...request, approval: approve?.approval }, 'POST');
      if (result.proposal) {
        if (!result.approval || !['draft', 'description'].includes(result.proposal.kind)) throw new Error('无法确认此更改。');
        review({ request, currentDescription: result.currentDescription, proposal: result.proposal, approval: result.approval });
        if (change) setError('站点设置或插件提议已变化，本次未写入，请重新核对后批准。');
      } else if (change?.kind === 'description' && onSettings) {
        await api.get<SiteSettings>('/api/admin/settings').then(onSettings).catch(() =>
          setError('已提交站点简介变更，刷新后台数据失败，请重新载入。'));
      }
      notify(result.message || (result.proposal ? '' : '操作已完成。'));
    } catch (e) { setError(errorText(e)); }
    finally { wait(false); refresh(); }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const input = String(data.get('input') || '');
    if (new TextEncoder().encode(input).length > 8192) { setError('输入不能超过 8 KiB。'); return; }
    const draftId = String(data.get('draftId') || '').trim() || undefined;
    const getUrl = String(data.get('getUrl') || '').trim() || undefined;
    if ((draftId || getUrl) && !confirm('确认授权插件读取本次指定的草稿或外部请求结果？')) return;
    void run({ page: pageId, input, draftId, getUrl });
  }
  return <>
    <form onSubmit={submit}>
      <fieldset className="pg-info" disabled={busy || !!pending}>
        <label>传给插件的文本（可选）<textarea name="input" rows={4} maxLength={8192} placeholder="请勿输入密码或密钥。"/></label>
        {plugin.granted.includes('draft.read') && <label>允许读取的文章草稿 ID（可选）
          <input name="draftId" autoComplete="off"/><small>本次操作会将此草稿的标题和正文提供给插件。</small>
        </label>}
        {plugin.granted.includes('network.request') && <label>发起 GET 请求的 HTTPS 地址（可选）
          <input name="getUrl" type="url" autoComplete="off"/>
          <small>仅可请求 CMS_PLUGIN_GET_URLS 中的完整地址，响应内容会提供给插件。</small>
        </label>}
        <div><button type="submit" className="primary">{busy ? '正在执行…' : '运行工具'}</button></div>
      </fieldset>
    </form>
    {message && <p className="whitespace-pre-wrap" role="status">执行结果 · {message}</p>}
    {error && <p role="alert">{error}</p>}
    {pending && <section className="pg-proposal">
      <h2>{pending.proposal.kind === 'draft' ? '请确认新增草稿' : '请确认替换站点简介'}</h2>
      <p>请核对下方全部内容。确认后将重新运行工具，只有变更一致才会应用。</p>
      {pending.proposal.kind === 'draft' ? <>
        <strong>{pending.proposal.title}</strong><pre>{pending.proposal.content}</pre>
      </> : <><strong>当前简介</strong><pre>{pending.currentDescription || '（空）'}</pre><strong>建议简介</strong><pre>{pending.proposal.description}</pre></>}
      <div className="pg-tools">
        <button className="primary" type="button" disabled={busy} onClick={() => run(pending.request, pending)}>确认应用</button>
        <button className="outline" type="button" onClick={() => { review(undefined); notify('已取消更改。'); }}>取消</button>
      </div>
    </section>}
  </>;
}

function PluginCard({ api, plugin: p, safe, open, source }: {
  api: Client; plugin: Plugin; safe: boolean; open: (page: PluginTarget) => void;
  source?: File;
}) {
  const { busy, feedback, change } = useControl(api, p);
  const [order, setOrder] = useState<{value: string; version: string}>();
  const priority = order?.value ?? String(p.priority);
  useUnsavedChanges(priority !== String(p.priority));
  const [confirmation, set] = useState('');
  const m = p.manifest;
  const active = !safe && allowed(p);
  const pages = adminPages(p);
  const status = !p.installed ? '已卸载 · 保留数据' : p.paused ? '故障暂停' :
    !p.enabled ? '已停用' : safe ? '恢复模式 · 未运行' : '已启用';
  return <section className="sheet pg-box">
    <div className="pg-between">
      <div>
        <div className="pg-tools">
          <h2>{m.name}</h2>
          <span className={'status ' + (p.paused ? 'scheduled' : p.enabled && !safe ? 'published' : '')}>{status}</span>
        </div>
        <small>{m.id} · {m.version} · {m.publisher}</small>
      </div>
      <div className="pg-tools">
        {p.installed && <button type="button" className={p.enabled ? 'outline' : 'primary'}
          disabled={busy || (safe && !p.enabled)} onClick={() => change(p.enabled ? 'disable' : 'enable')}>
          {p.enabled ? '停用' : p.paused ? '重新启用' : '启用'}
        </button>}
      </div>
    </div>
    {p.lastError && <p role="alert">{p.lastError}</p>}
    {feedback}
    {active && pages.length > 0 && <div className="pg-tools">
      {pages.map(page => <button type="button" className="outline" key={page.id}
        onClick={() => open({ id: m.id, page: page.id })}>{page.title}</button>)}
    </div>}
    {canConfigure(p) && Object.keys(m.settingsSchema).length > 0 ?
      <details><summary>插件设置</summary><Configuration api={api} plugin={p} source={source}/></details> :
      p.installed && <DisplayPreview manifest={m} values={p.config} source={source} activeApi={p.enabled && !safe ? api : undefined}/>}
    <details>
      <summary>清单和权限</summary>
      <div className="pg-info">
        <div><small>已授权权限</small>
          {p.granted.length ? p.granted.map(k => <p key={k}>{capabilities[k]} <code>{k}</code></p>) : '无'}
        </div>
        <ManifestInfo manifest={m} sha256={p.sha256}/>
      </div>
    </details>
    <details>
      <summary>运行记录与资源</summary>
      <div className="pg-info">
        <div className="pg-grid">
          <div>队列 {p.queued} / {m.limits.queue} · 连续失败 {p.failures} 次</div>
          <div>存储 {p.storageBytes.toLocaleString()} 字节 / {m.limits.storageKiB} KiB</div>
          <div>最近耗时 {p.lastDurationMs} 毫秒</div>
          <div>内存峰值 {p.peakMemoryKiB.toLocaleString()} KiB</div>
        </div>
        {p.history.length ? <ul>{p.history.map((log, index) => <li key={index} className="pg-extension">
          <time dateTime={log.at}>{new Date(log.at).toLocaleString()}</time>
          <span>{log.event === 'admin.apply' ? '写入已批准的变更' : log.event} · {log.ok ? '成功' : '失败'} · {log.durationMs} 毫秒</span>
          {log.startupMs !== undefined && <span>启动 {log.startupMs} 毫秒，执行 {log.executionMs} 毫秒</span>}
          {log.memoryKiB !== undefined && <span>{log.memoryKiB} KiB</span>}
          {log.error && <p>{log.error}</p>}
        </li>)}</ul> : <p className="muted">暂无执行记录</p>}
        {!!p.storageBytes && <details><summary>查看本插件的私有数据</summary><pre>{JSON.stringify(p.storage, null, 2)}</pre></details>}
      </div>
    </details>
    <details>
      <summary>优先级、恢复与卸载</summary>
      <div className="pg-info">
        {p.installed && <form className="pg-tools" onSubmit={e => {
          e.preventDefault();
          void change('priority', { priority: Number(priority), editVersion: order?.version ?? p.editVersion })
            .then(saved => { if (saved) setOrder(undefined); });
        }}>
          <label>优先级（数值越大越靠前）
            <input type="number" value={priority} disabled={busy} onChange={e => setOrder({ value: e.target.value, version: order?.version ?? p.editVersion })} required min={-999} max={999} step={1}/>
          </label>
          <button type="submit" className="outline" disabled={busy || String(p.priority) === priority}>更新优先级</button>
        </form>}
        {p.installed && p.rollbackVersion && <div>
          <button type="button" className="outline" disabled={busy} onClick={() => change('rollback')}>恢复至 {p.rollbackVersion}</button>
        </div>}
        {p.enabled ? <p className="muted">请先停用插件再卸载。</p> : p.installed ?
          <div><button type="button" className="outline" disabled={busy} onClick={() => change('uninstall')}>卸载并保留数据</button></div>
          : <div className="pg-tools">
            <label>输入完整 ID「{m.id}」永久移除数据
              <input autoComplete="off" value={confirmation} onChange={e => set(e.target.value)}/>
            </label>
            <button type="button" className="outline" disabled={busy || confirmation !== m.id}
              onClick={() => change('purge', { confirm: confirmation })}>永久删除数据</button>
          </div>}
      </div>
    </details>
  </section>;
}

export function PluginAdmin({ api, page: target, onOpen, onBack, onSettings }: AdminProps) {
  const { registry, error } = usePlugins(api);
  const [bundle, remember] = useState<Package>();
  const plugin = registry?.items.find(p => p.manifest.id === target?.id);
  const view = plugin && allowed(plugin) && !registry?.safeMode
    ? adminPages(plugin).find(c => c.id === target?.page) : undefined;
  return <div className="qs-plugins">
    <div className="title-row">
      {target ? <button type="button" className="back" onClick={onBack}><ArrowLeft size={18}/>插件管理</button> : <h1>插件管理</h1>}
      <button type="button" className="outline" onClick={refresh}><RotateCw size={16}/>刷新</button>
    </div>
    {error ? <p role="alert">{error}</p> : !registry ? <p role="status">正在加载插件…</p> : <>
      {registry.safeMode && <p role="status" className="pg-alert">恢复模式已启用。可查看记录、停用或恢复旧版。
        排查完成后，请关闭后端的 CMS_PLUGIN_SAFE_MODE 并重启。</p>}
      {target ? plugin && view ? <section className="sheet pg-box" key={plugin.sha256 + '/' + view.id}>
        <div><h1>{view.title}</h1><small>{plugin.manifest.name} · {plugin.manifest.id}</small></div>
        {view.view === 'settings' && <Configuration api={api} plugin={plugin}
          source={bundle?.sha256 === plugin.sha256 ? bundle?.file : undefined}/>}
        {view.view === 'action' && <Tool api={api} plugin={plugin} pageId={view.id} onSettings={onSettings}/>}
        {view.view === 'frame' && <AdminFrame api={api} plugin={plugin} title={view.title || plugin.manifest.name}/>}
      </section> : <p role="alert">该插件已停用或此页面不可用，请返回插件管理查看运行记录。</p>
      : <>
        {!registry.safeMode && <Install api={api} items={registry.items} remember={remember}/>}
        {registry.items.length ? registry.items.map(p => <PluginCard key={p.manifest.id + '/' + p.sha256}
          api={api} plugin={p} safe={registry.safeMode} source={bundle?.sha256 === p.sha256 ? bundle?.file : undefined}
          open={onOpen}/>)
          : <p className="sheet empty">尚未安装插件</p>}
      </>}
    </>}
  </div>;
}
