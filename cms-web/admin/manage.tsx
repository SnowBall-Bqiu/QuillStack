import { categoryBadgeStyle } from '@/lib/reader-appearance';
import { useCallback, useContext, useEffect, useLayoutEffect, useState, useMemo, useRef } from 'react';
import { ArrowDown, ArrowUp, Check, CloudUpload, Download, FileText, Folder, ImagePlus, Images, LoaderCircle, Maximize2, Pencil, Plus, RefreshCw, Search, SquareCheck, Tags, Trash2, Upload, X } from 'lucide-react';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import type { Category, FriendLinkSettings, NavigationItem, SiteSettings } from '@/lib/types';
import { Client, errorText, type Post } from '../api';
import { sanitizer } from '../site';
import { state } from './library';
import { FriendManager } from './friends';
import { focusJumpTarget } from './jump-focus';
import { sections } from './jump-search';
import { AdminTabs } from './tabs';
import { AdminSelect } from './admin-select';
import { AdminRouting, useAdminTab } from './routing';
import { useUnsavedChanges } from './unsaved';
import { MediaStorage } from './media-storage';
import { playerKind } from '@/lib/media-embed';
import { downloadMedia, MediaDetails, PreviewStatus, useMediaPreview, type Asset } from './media-preview';
import { MediaChanges, type MediaChange } from './media-changes';
import { mediaName } from './media-operations';
import { downloadArchive } from './media-archive';
import { CopyMedia, MediaCopyControls } from './media-copy';
import { extension, mediaPath, mediaRulesPath, uploadFiles, uploadOptions, type MediaRules, type UploadProgress } from './media-upload';
import { fileSize, type StorageSettings } from './storage-fields';

function useJob(){
  const [busy,lock]=useState(false);
  const [error,fail]=useState('');
  const [message,show]=useState('');
  async function run(task:()=>Promise<string|void>){
    lock(true);fail('');show('');
    try {show(await task()||'');} catch(e){fail(errorText(e));} finally{lock(false);}
  }
  function notify(message: string) { fail(''); show(message); }
  return {busy,run,notify,feedback:error?<p role="alert">{error}</p>:message?<p role="status">{message}</p>:null};
}

export function useData<T>(api:Client,path:string,interval=0){
  const [data,set]=useState<T>();
  const [error,fail]=useState('');
  const [key,tick]=useState(0);
  useEffect(()=>{
    const ctrl=new AbortController();
    async function refresh(){
      try {const next=await api.get<T>(path,ctrl.signal); if(!ctrl.signal.aborted){set(next);fail('');}}
      catch(e){if(!ctrl.signal.aborted)fail(errorText(e));}
    }
    void refresh();
    const id=interval?setInterval(refresh,interval):undefined;
    return ()=>{ctrl.abort();clearInterval(id);};
  },[api,path,key,interval]);
  const reload=useCallback(()=>tick(n=>n+1),[]);
  return {data,set,reload,status:error?<p role="alert">{error} <button type="button" className="outline" onClick={reload}>重试</button></p>:
    data===undefined?<p role="status">正在读取…</p>:null};
}

export function useUploadOptions(api: Client) {
  const { data, status, reload } = useData<MediaRules>(api, mediaRulesPath);
  // Another admin tab may have changed the upload policy.
  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);
  const options = useMemo(() => data && uploadOptions(data), [data]);
  const images = useMemo(() => data && uploadOptions(data, true), [data]);
  return { options, images, status: data ? null : status };
}

export function Initialize({api,onSave}:{api:Client;onSave:(value:SiteSettings)=>void}){
  const job=useJob();
  return <form className="sheet settings" onSubmit={event=>{
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    void job.run(async()=>onSave(await api.save<SiteSettings>('initialize',{
      ...Object.fromEntries(form.entries()),
    },'POST')));
  }}>
    <h2>创建空白博客</h2>
    <div className="pair">
      <label>站点名称<input name="siteTitle" required/></label>
      <label>作者昵称<input name="author" required/></label>
    </div>
    <label>正式站点公开地址<input name="siteUrl" type="url" required defaultValue={api.config.siteUrl} placeholder="https://blog.example.org"/></label>
    <small>请填写域名根目录。此地址写入导出包，预览地址可由部署环境单独指定。</small>
    <label>站点简介<textarea name="description" rows={2}/></label>
    <label>友链申请联系邮箱（公开）<input name="email" type="email" required/></label>
    {job.feedback}
    <button disabled={job.busy} className="primary">创建站点</button>
  </form>;
}

const aboutViews = [{ id: 'edit', label: '编辑' }, { id: 'preview', label: '预览' }];

export function Pages({ api, edit }: { api: Client; edit: (value: Post) => void }) {
  const list = useData<Post[]>(api, '/api/admin/pages');
  const about = useData<{ content: string; editVersion: string }>(api, '/api/admin/about');
  const [opening, setOpening] = useState('');
  const [error, setError] = useState('');
  const [aboutView, setAboutView] = useAdminTab(aboutViews);
  const [draft, setDraft] = useState<string>();
  const detail = useRef<AbortController>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const clean = useMemo(() => sanitizer(api), [api]);
  const text = draft ?? about.data?.content ?? '';
  const dirty = !!about.data && text !== about.data.content;
  useUnsavedChanges(dirty);

  // The workspace owns the editor. Never open it from a section the user left.
  useLayoutEffect(() => () => {
    detail.current?.abort();
    detail.current = undefined;
  }, [api]);
  async function open(page?: Post) {
    if (detail.current || saving) return;
    if (dirty && !confirm('「关于本站」还有未保存的更改，确定放弃吗？')) return;
    if (!page) {
      edit({ id: '', title: '', slug: '', excerpt: '', draft: true, tags: [], publishedAt: new Date().toISOString(), content: '' });
      return;
    }
    const request = new AbortController();
    detail.current = request;
    setOpening(page.id);
    setError('');
    try {
      const result = await api.get<Post>('/api/admin/pages/' + encodeURIComponent(page.id), request.signal);
      if (!request.signal.aborted) edit(result);
    } catch (err) {
      if (!request.signal.aborted) setError(errorText(err));
    } finally {
      if (request === detail.current) {
        detail.current = undefined;
        if (!request.signal.aborted) setOpening('');
      }
    }
  }
  async function saveAbout() {
    setSaving(true);
    setSaveError('');
    try {
      const result = await api.save<{ content: string; editVersion: string }>('about', {
        content: text, editVersion: about.data?.editVersion,
      });
      about.set(result);
      setDraft(undefined);
      setSaved(true);
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return <div className="manage-pages">
    <div className="title-row">
      <h1>独立页面 {list.data && <span className="section-count">{list.data.length}</span>}</h1>
      <button className="primary" disabled={!!opening || saving} onClick={() => void open()}><Plus size={16}/>新建页面</button>
    </div>
    {list.status}
    {error && <p role="alert">{error}</p>}
    {list.data && <section className="sheet manage-panel" aria-label="页面列表" aria-busy={!!opening}>
      {list.data.length === 0 ? <div className="empty"><FileText size={28}/><b>还没有独立页面</b>
        <p>新建页面后，可在站点设置中把它加入导航。</p></div> :
        <ul>{list.data.map(page => {
          const status = state(page);
          return <li className="manage-item" key={page.id}>
            <div className="manage-label"><strong>{page.title}</strong><small>/pages/{page.slug}</small></div>
            <span className={'status ' + status}>{{ draft: '草稿', published: '已发布', scheduled: '定时发布' }[status]}</span>
            <button className="outline" aria-label={'编辑 ' + page.title} disabled={!!opening || saving}
              onClick={() => void open(page)}><Pencil size={14}/>{opening === page.id ? '读取中' : '编辑'}</button>
          </li>;
        })}</ul>}
    </section>}
    <section className="sheet manage-panel manage-about">
      <div className="manage-head">
        <h2>关于本站 <small>/about</small></h2>
        <AdminTabs label="关于本站视图" value={aboutView} onChange={setAboutView} options={aboutViews}/>
      </div>
      {about.status}
      {about.data && <>
        {aboutView === 'preview' ? <div className="manage-preview">
          {text.trim() ? <MarkdownRenderer content={text} sanitize={clean}/> : <p className="muted">尚未填写正文</p>}
        </div> : <textarea aria-label="关于本站正文" rows={8} value={text} placeholder="用 Markdown 写一段站点介绍…"
          readOnly={saving || !!opening} onChange={event => { setDraft(event.target.value); setSaveError(''); setSaved(false); }}/>}
        <div className="manage-actions">
          <div className="muted">{dirty ? '正文未保存' : saved ? <span role="status">正文已保存</span> : '对应静态站的 content/about.md'}</div>
          <button disabled={!dirty || saving || !!opening} className="outline" onClick={() => void saveAbout()}>{saving ? '正在保存…' : '保存正文'}</button>
        </div>
        {saveError && <p role="alert">{saveError}</p>}
      </>}
    </section>
  </div>;
}

export { useMediaPreview };

function MediaCard({ api, asset, image, recent, busy, remove, rename, selected, toggle, children }: {
  api: Client; asset: Asset; image: boolean; recent: boolean; busy: boolean;
  remove: () => void; rename: () => void;
  selected?: boolean; toggle: () => void; children?: React.ReactNode;
}) {
  const name = mediaName(asset);
  const selecting = selected !== undefined;
  const path = mediaPath(asset.url);
  const [details, open] = useState(false);
  const download = useJob();
  const card = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  // Native lazy loading only delays decoding a blob. Defer the authenticated
  // request itself until the card is near the viewport or opened by keyboard.
  useEffect(() => {
    if (!image || visible || !card.current) return;
    if (!window.IntersectionObserver) { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: '320px' });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [image, visible]);
  const player = playerKind(path);
  const preview = useMediaPreview(api, (image && (visible || details)) || (player && details) ? path : undefined, player);
  const [src, failed, status] = preview;
  const label = (image ? '预览 ' : '查看详情 ') + name;
  const actions = (expanded = false) => <>
    <CopyMedia asset={asset} image={image}/>
    <button type="button" className={expanded ? 'primary' : 'icon'} title="下载原件" aria-label={'下载 ' + name}
      disabled={busy || download.busy} onClick={() => void download.run(() => downloadMedia(api, asset, name, status.original))}>
      <Download size={16}/>{expanded && (download.busy ? '下载中…' : '下载原件')}
    </button>
  </>;
  return <>
    <figure className="sheet" ref={card} data-new={recent || undefined} data-selected={selected}>
      {selecting && <label className="media-checkbox">
        <input type="checkbox" checked={selected} aria-label={'选择 ' + name} disabled={busy} onChange={toggle}/>
      </label>}
      {image && !src ? <PreviewStatus {...status}/> :
        <button type="button" className="media-open" aria-label={selecting ? '选取 ' + name : label}
          disabled={selecting && busy} aria-pressed={selected} aria-haspopup={selecting ? undefined : 'dialog'}
          onClick={() => selecting ? toggle() : open(true)}>
          {image ? <img loading="lazy" src={src} alt="" draggable={false} onError={failed}/> :
            <span className="media-placeholder media-file"><FileText size={34}/>{extension(asset.url).toUpperCase()}</span>}
          {!selecting && <Maximize2 className="media-expand" size={15}/>}
        </button>}
      <figcaption>
        <div className="media-name-row">
          <button type="button" className="media-name" title={name} aria-haspopup="dialog" onClick={() => open(true)}><strong>{name}</strong></button>
          {!children && !selecting && <button type="button" className="icon media-rename" aria-label={'重命名 ' + name}
            title="重命名" disabled={busy} onClick={rename}><Pencil size={14}/></button>}
        </div>
        <small title={asset.url}>{asset.url.slice(0, asset.url.lastIndexOf('/') + 1)}</small>
        <div className="media-info"><span className={asset.public ? 'media-public' : undefined}>{asset.public ? '公开' : '未公开'}</span>
          <span>{asset.storage === 's3' ? 'S3' : '本地'}</span>
          <span>{fileSize(asset.size)}</span></div>
        {children || (selecting ? <button className="outline" type="button" onClick={() => open(true)}>
          <Maximize2 size={15}/>{image ? '预览图片' : '查看详情'}
        </button> : <div className="media-controls">
          {actions()}
          <button type="button" className="icon manage-delete" disabled={busy || download.busy} aria-label={'删除 ' + asset.url}
            title="删除文件" onClick={remove}><Trash2 size={16}/></button>
        </div>)}
        {!details && download.feedback}
      </figcaption>
    </figure>
    {details && <MediaDetails asset={asset} name={name} image={image} preview={preview} close={() => open(false)}>
      {!children && !selecting && <button type="button" className="outline" disabled={busy}
        onClick={() => { open(false); rename(); }}><Pencil size={15}/>重命名</button>}
      {actions(true)}
      {download.feedback}
    </MediaDetails>}
  </>;
}

export function Media({ api, pick, pickLabel = '插入正文', imagesOnly = false, onSettings }: {
  api: Client; pick?: (url: string, image: boolean) => void; pickLabel?: string; imagesOnly?: boolean;
  onSettings?: (settings: SiteSettings) => void;
}) {
  const media = useData<Asset[]>(api, '/api/admin/media/library');
  const uploads = useUploadOptions(api);
  const options = imagesOnly ? uploads.images : uploads.options;
  const canUpload = !!options?.accept;
  const uploadLabel = options?.imagesOnly ? '上传图片' : '上传文件';
  const router = useContext(AdminRouting);
  const job = useJob();
  const [limit, more] = useState(24);
  const [query, search] = useState('');
  const [progress, setProgress] = useState<UploadProgress>();
  const [recent, setRecent] = useState(new Set<string>());
  const [selection, select] = useState<Set<string>>();
  const [change, setChange] = useState<MediaChange>();
  const [packing, setPacking] = useState<number>();
  const download = useRef<AbortController>();
  useEffect(() => () => download.current?.abort(), []);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const area = useRef<HTMLElement>(null);
  const term = query.trim().toLowerCase();
  const library = useMemo(() => media.data?.filter(item => !imagesOnly || (item.image ?? options?.isImage(item.url))),
    [media.data, imagesOnly, options]);
  const entries = useMemo(() => library?.filter(item => item.url.toLowerCase().includes(term) || item.name?.toLowerCase().includes(term)
    || (term.includes('%') && mediaPath(item.url).toLowerCase().includes(term)))
    .sort((a, b) => Number(recent.has(b.url)) - Number(recent.has(a.url))), [library, term, recent]);
  const count = entries && <span className="section-count">{term ? entries.length + ' / ' : ''}{library?.length}</span>;
  const selected = useMemo(() => selection && entries ? entries.filter(item => selection.has(item.url)) : [],
    [selection, entries]);
  const allSelected = selected.length > 0 && selected.length === entries?.length;
  const disabled = !selected.length || job.busy;
  const isImage = (item: Asset) => item.image ?? options?.isImage(item.url) ?? false;

  function filter(value: string) {
    search(value);
    more(24);
    if (selection) select(new Set());
  }

  async function pack() {
    const ctrl = new AbortController();
    download.current = ctrl;
    setPacking(0);
    try {
      await downloadArchive(api, selected, setPacking, ctrl.signal);
      return '已打包 ' + selected.length + ' 个文件。';
    } catch (err) {
      if (ctrl.signal.aborted) return '已取消打包。';
      throw err;
    } finally {
      setPacking(undefined);
      download.current = undefined;
    }
  }

  function endDrag() {
    dragDepth.current = 0;
    setDragging(false);
  }
  useEffect(() => {
    if (!dragging) return;
    const events = ['drop', 'dragend', 'blur'];
    events.forEach(name => window.addEventListener(name, endDrag));
    return () => events.forEach(name => window.removeEventListener(name, endDrag));
  }, [dragging]);

  function startUpload(files: File[]) {
    if (job.busy || !files.length || !options?.accept) return;
    area.current?.querySelector('.title-row')?.scrollIntoView({ block: 'nearest' });
    void job.run(async () => {
      const { uploaded, errors } = await uploadFiles(api, files, options, setProgress);
      setProgress(undefined);
      if (uploaded.size) {
        setRecent(uploaded);
        filter('');
        media.reload();
      }
      const result = '已上传 ' + uploaded.size + ' 个文件';
      if (errors.length) throw new Error(result + '，' + errors.length + ' 个失败。' +
        errors.slice(0, 3).join('、') + (errors.length > 3 ? ' 等' : ''));
      return result + '。';
    });
  }
  return <section ref={area} className="manage-media" aria-label={pick ? '从媒体库选择' : '媒体库'}
    data-dragging={dragging || undefined}
    onDragEnter={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      // A child dragenter precedes its parent's dragleave when crossing a card.
      if (canUpload && !job.busy && ++dragDepth.current === 1) setDragging(true);
    }}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = job.busy || !canUpload ? 'none' : 'copy';
    }}
    onDragLeave={() => {
      if (dragDepth.current && --dragDepth.current === 0) endDrag();
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      endDrag();
      startUpload(Array.from(event.dataTransfer.files));
    }}>
    <div className="media-drop" aria-hidden="true">
      <div>
        <CloudUpload size={38} strokeWidth={1.7}/>
        <strong>松开即可{uploadLabel}</strong>
        <small>{options?.hint}</small>
      </div>
    </div>
    <div className="title-row">
      {pick ? <h2>从媒体库选择 {count}</h2> : <div className="media-title">
        <h1>媒体库 {count}</h1>
        {router && <button className="media-storage-link" type="button"
          onClick={() => router.navigate({ section: sections.findIndex(item => item.page === 'preferences'), jump: { field: 'mediaStorage' } })}>
          <Folder size={15}/>存储设置
        </button>}
        <MediaCopyControls openSettings={() => router?.navigate({
          section: sections.findIndex(item => item.page === 'settings'), jump: { field: 'siteUrl' },
        })}/>
      </div>}
      <label className="search">
        <Search size={16}/>
        <input type="search" aria-label="按文件名查找" placeholder="搜索文件名" value={query}
          disabled={job.busy} onChange={e => filter(e.target.value)}/>
      </label>
      {!pick && <button type="button" className="outline media-batch-toggle" aria-pressed={!!selection}
        disabled={job.busy || (!selection && !library?.length)}
        onClick={() => { select(selection ? undefined : new Set()); job.notify(''); }}>
        {selection ? <><X size={16}/>退出批量</> : <><SquareCheck size={16}/>批量管理</>}
      </button>}
      <label className={'upload ' + (pick ? 'outline' : 'primary')} aria-disabled={job.busy || !canUpload} title={options?.hint}>
        {options?.imagesOnly ? <ImagePlus size={16}/> : <Upload size={16}/>}{uploadLabel}
        <input type="file" accept={options?.accept} multiple disabled={job.busy || !canUpload}
          onChange={e => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            startUpload(files);
          }}/>
      </label>
    </div>
    {media.status}
    {uploads.status}
    {selection && entries && <div className="media-batch-bar sheet" role="group" aria-label="批量操作">
      <label><input type="checkbox" checked={allSelected} disabled={job.busy || !entries.length}
        ref={node => { if (node) node.indeterminate = !!selected.length && !allSelected; }}
        onChange={() => select(new Set(allSelected ? [] : entries.map(item => item.url)))}/>
        {term ? '全选搜索结果' : '全选'}
      </label>
      <span className="muted" aria-live="polite">已选 {selected.length} / {entries.length} · {fileSize(selected.reduce((n, item) => n + item.size, 0))}</span>
      {packing !== undefined ? <div className="tools">
        <span aria-live="polite">正在打包 {packing} / {selected.length}</span>
        <button className="outline" type="button" onClick={() => download.current?.abort()}>取消打包</button>
      </div> : <div className="media-batch-actions">
        <button type="button" className="outline" disabled={disabled} onClick={() => setChange({ action: 'rename', items: selected })}>
          <Pencil size={15}/>重命名
        </button>
        <CopyMedia disabled={disabled} items={selected} isImage={isImage}/>
        <button type="button" className="outline" disabled={disabled} title="下载 ZIP，原件合计最多 256 MB" onClick={() => void job.run(pack)}>
          <Download size={15}/>打包下载
        </button>
        <button type="button" className="outline manage-delete" disabled={disabled} onClick={() => setChange({ action: 'delete', items: selected })}>
          <Trash2 size={15}/>删除
        </button>
      </div>}
    </div>}
    {change && <MediaChanges api={api} change={change} close={() => setChange(undefined)}
      refresh={() => { if (selection) select(new Set()); media.reload(); }}
      renamed={({ items, settings }, count) => {
        const changes = new Map(items.map(({ path, url, name }) => [path, { url, name }]));
        media.set(list => list?.map(item => changes.has(item.url) ? { ...item, ...changes.get(item.url) } : item));
        setRecent(previous => new Set([...previous].map(url => changes.get(url)?.url ?? url)));
        if (settings) onSettings?.(settings);
        if (selection) select(new Set());
        job.notify('已重命名 ' + count + ' 个文件，站内引用已同步更新。');
      }}
      removed={({ deleted, failures }) => {
        media.set(list => list?.filter(item => !deleted.has(item.url)));
        if (selection) select(new Set(change.items.filter(item => !deleted.has(item.url)).map(item => item.url)));
        if (failures.length) media.reload();
        job.notify('已删除 ' + deleted.size + ' 个文件。');
      }}/>}
    {options && !canUpload && <p role="status">{options.hint}</p>}
    {progress ? <div role="status" className="media-progress">
      <LoaderCircle size={17} aria-hidden="true"/>
      <strong>正在上传 {progress.current} / {progress.total}</strong>
      <span title={progress.name}>{progress.name}</span>
      <div aria-hidden="true"/>
    </div> : job.feedback}
    {entries && (entries.length === 0 ? !progress && <div className="empty sheet">
      <Images size={28}/><b>{term ? '没有匹配的文件' : imagesOnly ? '暂无可用图片' : '媒体库还是空的'}</b>
      {term ? <button type="button" className="outline" onClick={() => filter('')}>清空搜索</button> :
        canUpload && <p>将文件拖到这里，或点击「{uploadLabel}」。支持批量上传。</p>}
    </div> : <div className="media-grid">
      {entries.slice(0, limit).map(item => {
        const image = isImage(item);
        const player = pick && !image && playerKind(mediaPath(item.url));
        return <MediaCard key={item.url} api={api} asset={item} image={image} recent={recent.has(item.url)} busy={job.busy}
          selected={selection?.has(item.url)} toggle={() => select(current => {
            if (!current) return current;
            const next = new Set(current);
            if (next.has(item.url)) next.delete(item.url); else next.add(item.url);
            return next;
          })}
          rename={() => setChange({ action: 'rename', items: [item] })}
          remove={() => setChange({ action: 'delete', items: [item] })}>
          {pick && <button type="button" className="outline" onClick={() => pick(imagesOnly ? mediaPath(item.url) : item.url, image)}>
            {image ? pickLabel : player === 'audio' ? '插入音频播放器' : player === 'video' ? '插入视频播放器' : '插入附件链接'}
          </button>}
        </MediaCard>;
      })}
    </div>)}
    {entries && entries.length > limit && <button type="button" className="outline" onClick={() => more(limit + 24)}>
      加载更多（剩余 {entries.length - limit} 项）
    </button>}
  </section>;
}

type Totals = { categories: Record<string, number>; tags: Record<string, number>; definitions: Category[]; editVersion: string };
type TaxonomyEditor = { kind: 'category'; category?: Category } | { kind: 'tag'; tag: string };
type TaxonomyChange = { kind: 'category' | 'tag'; from: string; to: string; categories?: Category[] };

function TaxonomyDialog({ editor, categories, tags, save, close }: {
  editor: TaxonomyEditor; categories: Category[]; tags: Totals['tags'];
  save: (change: TaxonomyChange) => Promise<void>; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const category = editor.kind === 'category' ? editor.category : undefined;
  const [color, setColor] = useState(category?.color ?? '#e37828');
  const [name, setName] = useState(editor.kind === 'tag' ? editor.tag : category?.name ?? '');
  const [id, setId] = useState(category?.id ?? '');
  const job = useJob();
  const merging = editor.kind === 'tag' && name.trim() !== editor.tag && Object.hasOwn(tags, name.trim());
  const title = editor.kind === 'tag' ? '重命名标签' : category ? '编辑分类' : '添加分类';
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function commit() {
    const label = name.trim();
    if (!label) throw new Error('名称不能为空。');
    if (editor.kind === 'tag') {
      await save({ kind: 'tag', from: editor.tag, to: label });
    } else {
      const value = { ...category, id: id.trim(), name: label, color: color.trim() };
      if (!value.id) throw new Error('请填写分类标识。');
      if (!CSS.supports('color', value.color)) throw new Error('请填写有效的颜色，例如 #91b8ff。');
      const next = category ? categories.map(item => item.id === category.id ? value : item) : [...categories, value];
      await save({ kind: 'category', from: category?.id ?? '', to: value.id, categories: next });
    }
    close();
  }

  return <dialog className="manage-dialog" ref={dialog} aria-labelledby="taxonomy-editor-title"
    onCancel={e => { e.preventDefault(); if (!job.busy) close(); }}>
    <form onSubmit={e => { e.preventDefault(); if (!job.busy) void job.run(commit); }}>
      <h2 id="taxonomy-editor-title">{title}</h2>
      <fieldset disabled={job.busy}>
        <label>{editor.kind === 'tag' ? '标签名' : '分类名'}<input required value={name} onChange={e => setName(e.target.value)}/></label>
        {editor.kind === 'category' && <>
          <label>标识<input required value={id} placeholder="design" onChange={e => setId(e.target.value)}/></label>
          <div className="manage-color">
            <label>色标<input required value={color} onChange={e => setColor(e.target.value)}/></label>
            <input type="color" aria-label="选择分类颜色" value={/^#[a-f\d]{6}$/i.test(color) ? color : '#e37828'}
              onChange={e => setColor(e.target.value)}/>
          </div>
          <p className="muted">读者端预览 <span style={{border:'1px solid transparent',borderRadius:16,padding:'2px 10px',...categoryBadgeStyle(color)}}>{name.trim() || '分类名'}</span></p>
          {category && id.trim() !== category.id && <p className="muted">修改标识会同步更新所属文章以及导航和页脚中的分类链接。</p>}
        </>}
        {merging && <p className="manage-warning" role="status">「{name.trim()}」已存在，保存后将合并两个标签。</p>}
        {job.feedback}
      </fieldset>
      <div className="tools">
        <button type="button" disabled={job.busy} className="outline" onClick={close}>取消</button>
        <button className="primary" disabled={job.busy || (editor.kind === 'tag' && name.trim() === editor.tag)}>
          {job.busy ? '正在保存…' : merging ? '确认合并' : '保存'}
        </button>
      </div>
    </form>
  </dialog>;
}

export function Taxonomy({ api, onSave }: { api: Client; onSave: (s: SiteSettings) => void }) {
  const totals = useData<Totals>(api, '/api/admin/taxonomy');
  const [editor, setEditor] = useState<TaxonomyEditor>();
  const [query, search] = useState('');
  const [notice, notify] = useState('');
  const job = useJob();
  const groups = totals.data?.definitions ?? [];
  const counts = totals.data?.categories;
  const tags = totals.data?.tags || {};
  const term = query.trim().toLowerCase();
  const ordered = useMemo(() => Object.entries(totals.data?.tags ?? {}).sort(([a, x], [b, y]) =>
    y - x || a.localeCompare(b, 'zh-CN')), [totals.data]);
  const matches = ordered.filter(([tag]) => tag.toLowerCase().includes(term));
  const unknown = Object.keys(counts ?? {}).filter(id => !groups.some(c => c.id === id));

  async function save(change: TaxonomyChange) {
    notify('');
    const saved = await api.save<{ settings: SiteSettings; changed: number; totals: Totals }>('taxonomy', {
      ...change, editVersion: totals.data?.editVersion,
    });
    onSave(saved.settings);
    totals.set(saved.totals);
    notify(saved.changed ? '已保存，同步修改了 ' + saved.changed + ' 篇文章。' : '已保存。');
  }
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => notify(''), 3200);
    return () => clearTimeout(id);
  }, [notice]);

  return <div className="manage-taxonomy">
    <div className="title-row">
      <h1>分类与标签</h1>
      <button className="primary" disabled={job.busy || !totals.data} onClick={() => setEditor({ kind: 'category' })}>
        <Plus size={16}/>添加分类
      </button>
    </div>
    {totals.status}
    {job.feedback}
    {notice && <div className="notice" role="status"><Check size={16}/>{notice}</div>}
    <div className="taxonomy-grid">
      <section className="sheet manage-panel">
        <div className="manage-head"><h2>分类 <span className="section-count">{groups.length}</span></h2>
          <small>包含草稿和定时文章</small>
        </div>
        {!groups.length && !unknown.length && <div className="empty"><Folder size={26}/><b>还没有分类</b>
          <p>添加分类后，可在文章编辑器中选用。</p></div>}
        <ul>{groups.map(group => <li className="manage-item" key={group.id}>
          <i className="category-swatch" title={group.color} style={{ backgroundColor: group.color }}/>
          <div className="manage-label"><strong>{group.name}</strong><small>{group.id}</small></div>
          <span className="manage-count">{counts ? (typeof counts[group.id] === 'number' ? counts[group.id] : 0) + ' 篇' : '—'}</span>
          <button className="icon" disabled={job.busy} aria-label={'编辑分类 ' + group.name} title="编辑分类"
            onClick={() => setEditor({ kind: 'category', category: group })}><Pencil size={15}/></button>
          <button className="icon manage-delete" disabled={job.busy} aria-label={'删除分类 ' + group.name} title="删除分类" onClick={() => {
            if (confirm('删除分类「' + group.name + '」？相关文章会变为未分类，导航和页脚中的对应链接会指向全部分类。')) {
              void job.run(() => save({ kind: 'category', from: group.id, to: '', categories: groups.filter(c => c !== group) }));
            }
          }}><Trash2 size={15}/></button>
        </li>)}</ul>
        {unknown.map(id => <form className="manage-item manage-migrate" key={id} onSubmit={e => {
          e.preventDefault();
          const target = String(new FormData(e.currentTarget).get('target'));
          void job.run(() => save({ kind: 'category', from: id, to: target }));
        }}>
          <div className="manage-label"><strong>{id}</strong><small>未定义 · {counts?.[id]} 篇</small></div>
          <AdminSelect aria-label={id + ' 的目标分类'} name="target" disabled={job.busy}
            options={[{value:'',label:'未分类'},...groups.map(c => ({value:c.id,label:c.name}))]}/>
          <button className="outline" disabled={job.busy}>迁移</button>
        </form>)}
      </section>
      <section className="sheet manage-panel">
        <div className="manage-head"><h2>标签 {totals.data && <span className="section-count">
          {term ? matches.length + ' / ' : ''}{ordered.length}</span>}</h2>
          {ordered.length > 0 && <label className="search"><Search size={15}/><input type="search" aria-label="搜索标签"
            placeholder="搜索标签" value={query} onChange={e => search(e.target.value)}/></label>}
        </div>
        {totals.data && (!matches.length ? <div className="empty"><Tags size={26}/>
          <b>{ordered.length ? '没有匹配的标签' : '还没有标签'}</b>
          {ordered.length ? <button className="outline" onClick={() => search('')}>清空搜索</button> :
            <p>在文章编辑器中添加标签，保存后会显示在这里。</p>}
        </div> : <ul>{matches.map(([tag, count]) => <li className="manage-item" key={tag}>
          <span className="manage-label">{tag}</span><span className="manage-count">{count} 篇</span>
          <button className="icon" disabled={job.busy} aria-label={'重命名 ' + tag} title="重命名"
            onClick={() => setEditor({ kind: 'tag', tag })}><Pencil size={15}/></button>
          <button className="icon manage-delete" disabled={job.busy} aria-label={'删除标签 ' + tag} title="删除标签" onClick={() => {
            if (confirm('从所有文章移除标签「' + tag + '」？')) void job.run(() => save({ kind: 'tag', from: tag, to: '' }));
          }}><Trash2 size={15}/></button>
        </li>)}</ul>)}
      </section>
    </div>
    {editor && <TaxonomyDialog editor={editor} categories={groups} tags={tags} save={save} close={() => setEditor(undefined)}/>}
  </div>;
}

export function Sequence<T>({index,items,set,name='',removePrompt}:{
  index:number;items:T[];set:(items:T[])=>void;name?:string;removePrompt?:string;
}){
  function move(offset:number){
    const copy=[...items];copy.splice(index,1);copy.splice(index+offset,0,items[index]);set(copy);
  }
  return <div className="tools">
    <button type="button" className="icon" title="上移" aria-label={'上移'+name} disabled={!index} onClick={()=>move(-1)}><ArrowUp size={16}/></button>
    <button type="button" className="icon" title="下移" aria-label={'下移'+name} disabled={index===items.length-1} onClick={()=>move(1)}><ArrowDown size={16}/></button>
    <button type="button" className="icon" title="移除" aria-label={'移除'+name} onClick={()=>{
      if(!removePrompt || confirm(removePrompt)) set(items.filter((_,i)=>i!==index));
    }}><Trash2 size={16}/></button>
  </div>;
}
export function Navigation({items,set,child=false}:{items:NavigationItem[];set:(items:NavigationItem[])=>void;child?:boolean}){
  function update(index:number,patch:Partial<NavigationItem>){
    set(items.map((nav,i)=>i===index?{...nav,...patch}:nav));
  }
  return <div className="nav-config">
    {items.map((nav,i)=><div key={nav.id}>
      <div className="management-line">
        <input aria-label="链接名称" required value={nav.label} placeholder="名称" onChange={e=>update(i,{label:e.target.value})}/>
        <input aria-label="链接地址" required={!nav.items?.length} value={nav.href||''} placeholder="/pages/hello" onChange={e=>update(i,{href:e.target.value||undefined})}/>
        <Sequence index={i} items={items} set={set}/>
      </div>
      <details><summary>子菜单（{nav.items?.length||0}）</summary>
        <Navigation child items={nav.items||[]} set={items=>update(i,{items:items.length?items:undefined})}/>
      </details>
    </div>)}
    <button className="outline" type="button" onClick={()=>set([...items,{id:'link-'+Date.now(),label:'',href:''}])}><Plus size={15}/>添加{child?'子菜单':'导航'}</button>
  </div>;
}
export function Friends({api,jump}:{api:Client;jump?:{field:string}}){
  const source=useData<FriendLinkSettings>(api,'/api/admin/friends');
  return source.data
    ? <FriendManager api={api} value={source.data} onSaved={source.set} jump={jump}/>
    : source.status;
}

type Health = {
  database: string; mode: 'off' | 'memory' | 'redis'; enabled: boolean; redisConfigured: boolean;
  ttl: number; used: number; capacity: number; maxItem: number;
};

export function Cache({ api, jump }: { api: Client; jump?: { field: string } }) {
  const [data, setData] = useState<Health>();
  const [error, setError] = useState('');
  const [checked, setChecked] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [reading, setReading] = useState(true);
  const job = useJob();
  const toggle = useRef<HTMLButtonElement>(null);
  const storage = useData<StorageSettings>(api, '/api/admin/media/storage');
  const handled = useRef<typeof jump>();
  const canFocus = !!data && !reading && !job.busy;
  useEffect(() => {
    if (!jump || handled.current === jump || reading) return;
    const target = canFocus && ['enabled', 'cacheStorage'].includes(jump.field) ? toggle.current : null;
    if (!target) return;
    handled.current = jump;
    focusJumpTarget(target);
  }, [jump, canFocus, reading]);

  // Only one poll at a time. An earlier read cannot undo the result of a toggle.
  useEffect(() => {
    if (job.busy) return;
    const controller = new AbortController();
    let timer: number;
    async function update() {
      try {
        const status = await api.get<Health>('/api/admin/cache', controller.signal);
        if (controller.signal.aborted) return;
        setData(status);
        setChecked(new Date().toLocaleTimeString('zh-CN'));
        setError('');
      } catch (err) {
        if (!controller.signal.aborted) setError(errorText(err));
      } finally {
        if (!controller.signal.aborted) {
          setReading(false);
          timer = window.setTimeout(update, 15000);
        }
      }
    }
    void update();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, refresh, job.busy]);

  const refreshButton = <button className="outline" disabled={job.busy || reading} onClick={() => { setReading(true); setRefresh(n => n + 1); }}>
    <RefreshCw size={15}/>{reading ? '读取中…' : '刷新缓存状态'}
  </button>;
  return <div className="manage-cache">
    {error && <p role="alert">{error}</p>}
    {!data && refreshButton}
    {data && <section className="sheet manage-panel">
      <div className="manage-head">
        <h2>应用缓存 <span className={'status' + (data.enabled ? ' published' : '')}>
          {{ off: '已关闭', memory: '本机内存', redis: 'Redis' }[data.mode]}</span></h2>
        <button ref={toggle} disabled={job.busy || reading} className={data.enabled ? 'outline' : 'primary'} onClick={() => void job.run(async () => {
          const status = await api.save<Health>('cache', { enabled: !data.enabled });
          setData(status);
          return status.enabled ? '缓存已开启。' : '缓存已关闭。';
        })}>{job.busy ? '正在保存…' : data.enabled ? '关闭缓存' : '开启缓存'}</button>
      </div>
      {job.feedback}
      <p className="muted">{data.mode === 'redis' ? '文章、图片和站点设置优先使用 Redis 缓存。' :
        data.mode === 'off' ? '开启后可缓存文章、图片和站点设置。' :
        data.redisConfigured ? 'Redis 暂未连接，已切换到本机内存。' : '尚未配置 Redis，当前使用本机内存。'}</p>
      <div className="cache-meter">
        <div><strong>本机缓存用量</strong><span>{fileSize(data.used)} / {fileSize(data.capacity)}</span></div>
        {data.capacity > 0 && <meter min={0} max={data.capacity} value={data.used} aria-label="本机缓存用量"
          aria-valuetext={fileSize(data.used) + '，上限 ' + fileSize(data.capacity)}/>}
      </div>
      <dl>
        <div><dt>数据库</dt><dd>{data.database}</dd></div>
        <div><dt>Redis 地址</dt><dd>{data.redisConfigured ? '已配置' : '未配置'}</dd></div>
        <div><dt>缓存有效期</dt><dd>{data.ttl} 秒</dd></div>
        <div><dt>单项上限</dt><dd>{fileSize(data.maxItem)}</dd></div>
      </dl>
      <div className="manage-actions"><small>每 15 秒刷新 · 上次读取 {checked}</small>{refreshButton}</div>
    </section>}
    {storage.status}
    {storage.data && <MediaStorage api={api} settings={storage.data} onSaved={storage.set} jump={jump}/>}
  </div>;
}
