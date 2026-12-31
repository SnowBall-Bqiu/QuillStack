import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertCircle, ArrowLeft, Bold, Braces, CalendarClock, Check, ChevronDown, Eye, FileText,
  Film, Music, Heading2, History, ImagePlus, Images, Lightbulb, Link2, List, LoaderCircle, MessagesSquare,
  PencilLine, Quote, Save, Send, Trash2, Video, X,
} from 'lucide-react';
import { formatTags, parseTags } from './tag-input';
import { discardAction, readRevision, type EditorRevision } from './editor-revision';
import { localTime, openImmediate, publicationDate, rememberDate } from './publication-date';
import { AdminSelect } from './admin-select';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import type { SiteSettings } from '@/lib/types';
import { isPortableArticleRouteSegment } from '@/lib/article-paths';
import { calculateReadingTime } from '@/lib/utils';
import { Client, errorText, RequestError, type Post } from '../api';
import { sanitizer } from '../site';
import { state } from './library';
import { InteractionFields } from '../community/fields';
import { useUnsavedChanges } from './unsaved';
import { Media, useUploadOptions } from './manage';
import { mediaCopyBase, editorMediaMarkdown, privatePreviewRequest, unsupportedMediaPath, uploadFile } from './media-upload';
import { AdminTabs } from './tabs';
import { useEditorScrollSync } from './editor-scroll';
import { useAdminTab } from './routing';
import './editor.css';

const Preview = memo(MarkdownRenderer);
const editorViews = [
  { id: 'edit', label: '编辑', controls: 'editor-write', content: <><PencilLine size={15} aria-hidden/>编辑</> },
  { id: 'preview', label: '预览', controls: 'editor-preview', content: <><Eye size={16} aria-hidden/>预览</> },
];
const pendingLabels = {
  upload: '正在上传文件', save: '正在保存草稿', revision: '正在保存修订',
  publish: '正在提交', withdraw: '正在撤稿', remove: '正在删除', discard: '正在丢弃修订',
};
type RequiredField = 'title' | 'slug' | 'date';

function measure(markdown: string) {
  let count = 0;
  for (const char of markdown) if (/\S/u.test(char)) count++;
  return { count: count.toLocaleString('zh-CN'), minutes: count ? calculateReadingTime(markdown) : 0 };
}

function Problem({ field, message }: {field: RequiredField; message?: string}) {
  if (!message) return null;
  return <span id={'editor-problem-'+field} className="editor-problem">
    <AlertCircle aria-hidden size={14}/>{message}
  </span>;
}

const tools = [
  [Heading2,'二级标题','\n## ',''], [Bold,'加粗','**','**'], [List,'列表','\n- ',''],
  [Quote,'引用','\n> ',''], [Braces,'代码块','\n```\n','\n```\n'], [Link2,'链接','[','](https://)'],
  [Lightbulb,'提示块','\n> [!TIP]\n> ','\n'],[Video,'B 站视频','\n@[bilibili](',')\n'],
  [Music,'插入音频','\n@[audio](',')\n'], [Film,'插入视频','\n@[video](',')\n'],
] as const;
export function Editor({api, settings, initial: opened, close, page=false}: {
  api: Client; settings: SiteSettings; initial: Post; close: (message?: string) => void;
  page?: boolean;
}) {
  const [initial, setInitial] = useState(opened);
  const uploads = useUploadOptions(api);
  const kind = page?'page':'article';
  const label = page?'页面':'文章';
  const endpoint=kind+'s'+(initial.id?'/'+encodeURIComponent(initial.id):'');
  const revisions='drafts/'+kind+'/'+encodeURIComponent(initial.id);
  const revision = initial.revision;
  const [post, set] = useState(opened);
  const [loadedRevision, setLoadedRevision] = useState<EditorRevision>();
  const usingRevision = !!loadedRevision;
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<Post>();
  const [checking, setChecking] = useState(false);
  const [mode, setMode, replaceMode] = useAdminTab(editorViews, 'mode');
  const preview = mode === 'preview';
  const [picker,togglePicker]=useState(false);
  const [error, setError] = useState('');
  const [mediaHint, setMediaHint] = useState<string>();
  const [pending, setPending] = useState<keyof typeof pendingLabels>();
  const busy = !!pending;
  const canSubmit = !busy && (!initial.id || !!initial.editVersion) && !conflict;
  const [touched, check] = useState<Partial<Record<RequiredField,boolean>>>({});
  const [tags, updateTags] = useState(formatTags(initial.tags));
  const [date, setDate] = useState(localTime(initial.publishedAt));
  const [immediate, setImmediate] = useState(() => openImmediate(initial, page, api.config.apiBaseUrl));
  const [initialImmediate, setInitialImmediate] = useState(immediate);
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<[number, number] | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const slugInput = useRef<HTMLInputElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const pickerBody = useRef<HTMLDivElement>(null);
  const previewBody = useRef<HTMLDivElement>(null);
  const sanitize = useMemo(() => sanitizer(api), [api]);
  const markdown = useDeferredValue(post.content || '');
  const scrollSync = useEditorScrollSync(input, previewBody, markdown);
  const metrics = useMemo(() => measure(markdown), [markdown]);
  const publicationState = state(initial);
  const live = !!initial.id && publicationState === 'published';
  const planned = !!initial.id && publicationState === 'scheduled';
  const validDate = /^\d{4}-/.test(date) && Number.isFinite(Date.parse(date));
  const scheduled = validDate && !immediate && Date.parse(publicationDate(post, date, immediate, false)) > Date.now();
  const dirty = usingRevision || post !== initial || immediate !== initialImmediate ||
    tags !== formatTags(initial.tags) || date !== localTime(initial.publishedAt);
  const patch = (data: Partial<Post>) => set(current => ({...current,...data}));
  const issues = {
    title: post.title.trim() ? '' : '请填写标题。',
    slug: isPortableArticleRouteSegment(post.slug) ? '' : '请填写有效的地址，可使用中文、字母、数字和短横线。',
    date: validDate ? '' : '请填写有效的发布时间。',
  };
  function validation(field: RequiredField) {
    const invalid = touched[field] && !!issues[field];
    return {
      'aria-required': true,
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid ? 'editor-problem-' + field : undefined,
      onBlur: () => check(old => ({...old, [field]: true})),
    };
  }
  useEffect(() => {
    if (picker) pickerBody.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  }, [picker]);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);
  function closePicker() {
    togglePicker(false);
    pickerTrigger.current?.focus();
  }
  function handleSaveError(error: unknown) {
    if (initial.id && error instanceof RequestError && (error.status === 412 || error.status === 404)) {
      setConflict(true);
      setLatest(undefined);
    }
    setError(errorText(error));
    setPending(undefined);
  }
  async function checkLatest() {
    setChecking(true);
    setError('');
    try {
      setLatest(await api.get<Post>('/api/admin/'+endpoint));
    } catch (error) {
      setError(errorText(error));
    } finally {
      setChecking(false);
    }
  }
  function loadLatest() {
    if (!latest || !confirm('用服务器版本替换当前编辑内容？请先保留需要合并的内容。')) return;
    setInitial(latest);
    set(latest);
    setDate(localTime(latest.publishedAt));
    const releaseNow = openImmediate(latest, page, api.config.apiBaseUrl);
    setImmediate(releaseNow);
    setInitialImmediate(releaseNow);
    updateTags(formatTags(latest.tags));
    setLoadedRevision(undefined);
    setLatest(undefined);
    setConflict(false);
    setError('');
  }
  function downloadMarkdown() {
    const url = URL.createObjectURL(new Blob([post.content || ''], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = '未提交的正文.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const versionQuery = () => '?' + new URLSearchParams({editVersion:initial.editVersion || ''});
  async function discard(){
    const action = discardAction(loadedRevision, {post, date, tags, immediate});
    const message = {
      serverOnly: '删除尚未发布的修订草稿？',
      restoreOriginal: '删除修订草稿并将编辑器恢复为服务器上的原文？',
      keepEdits: '仅删除服务器上的修订草稿？编辑器将保留已载入的修订和你的后续修改，更新时会一起发布。',
    }[action];
    if(!canSubmit || !confirm(message))return;
    setPending('discard');setError('');
    try {
      const response = await api.send('/api/admin/'+revisions+versionQuery(),{method:'DELETE'});
      const {editVersion} = await response.json() as {editVersion:string};
      const next = {...initial,editVersion,revision:null};
      setInitial(next);
      if (action === 'restoreOriginal') {
        set(next);
        setDate(localTime(next.publishedAt));
        setImmediate(initialImmediate);
        updateTags(formatTags(next.tags));
      } else {
        set(post === initial ? next : {...post, editVersion, revision:null});
      }
      setLoadedRevision(undefined);
    }
    catch(e){handleSaveError(e);}
    finally {setPending(undefined);}
  }
  function resume(){
    if(!revision || (dirty && !confirm('使用修订草稿替换编辑器当前内容？')))return;
    if (revision.outdated && !confirm('这份修订基于旧版本。请先查看正文差异，再确认载入。')) return;
    try {
      const loaded = readRevision(initial);
      set(loaded.post);
      setDate(loaded.date);
      setImmediate(false);
      updateTags(loaded.tags);
      setLoadedRevision(loaded);
      setError('');
    } catch (error) { setError(errorText(error)); }
  }
  async function remove(){
    if(!canSubmit || !confirm('永久删除「'+initial.title+'」与关联互动？此操作无法撤销。'))return;
    setPending('remove');setError('');
    try{
      await api.send('/api/admin/'+endpoint+versionQuery(),{method:'DELETE'});
      if (!page) rememberDate(initial, true, api.config.apiBaseUrl);
      close(label+'已删除');
    }
    catch(e){handleSaveError(e);}
  }
  useEffect(() => {
    // Uploads referenced only by drafts are private. Resolve just those preview
    // resources with an authenticated request, never with a token in their URL.
    const ctrl = new AbortController();
    const urls: string[] = [];
    const bases = [api.config.apiBaseUrl, mediaCopyBase(settings.seo?.siteUrl)]
      .filter((base): base is string => !!base).sort((a, b) => b.length - a.length);
    let hint = unsupportedMediaPath(post.imageUrl || '', bases);
    const nodes = previewBody.current?.querySelectorAll('img, a[href], source, video, audio');
    for (const node of Array.from(nodes || [])) {
      if (hint) break;
      if (node.closest('code, pre')) continue;
      const candidates = (node.getAttribute('srcset') || '').split(/,\s+/).map(s => s.trim().split(/\s+/, 1)[0]);
      for (const url of [node.getAttribute('href'), node.getAttribute('src'), node.getAttribute('poster'), ...candidates]) {
        if (url && (hint = unsupportedMediaPath(url, bases))) break;
      }
    }
    setMediaHint(hint);
    const cleanups: (()=>void)[] = [];
    for (const image of Array.from(previewBody.current?.querySelectorAll<HTMLImageElement | HTMLMediaElement>('img, audio[src], video[src]') || [])) {
      const kind = image instanceof HTMLImageElement ? 'image' : image.tagName.toLowerCase();
      const request = privatePreviewRequest(api, image.src, bases);
      if (!request) continue;
      let requestedPlayback=false;
      if (image instanceof HTMLMediaElement) {
        const requested = () => {requestedPlayback=true;};
        image.addEventListener('play',requested);
        cleanups.push(()=>image.removeEventListener('play',requested));
      }
      const load = async () => {
        try {
          const res = await api.send(request,{signal:ctrl.signal});
          const blob = await res.blob();
          if (ctrl.signal.aborted || !blob.type.startsWith(kind + '/')) return;
          const url=URL.createObjectURL(blob);
          urls.push(url);
          const original = image.src;
          image.src=url;
          cleanups.push(() => { if (image.src===url && image.isConnected) image.src=original; });
          if (image instanceof HTMLMediaElement) {
            image.load();
            if (requestedPlayback) void image.play().catch(() => { /* Manual play remains available. */ });
          }
        } catch { /* Retain fallback text when the file is absent. */ }
      };
      if (image instanceof HTMLImageElement ? image.complete && !image.naturalWidth : image.error) void load();
      else {
        image.addEventListener('error',load,{once:true});
        cleanups.push(()=>image.removeEventListener('error',load));
      }
    }
    return () => {
      ctrl.abort();
      cleanups.forEach(clean=>clean());
      urls.forEach(url=>URL.revokeObjectURL(url));
    };
  },[api,markdown,post.imageUrl,settings.seo?.siteUrl]);
  useEffect(() => {
    window.scrollTo(0,0);
  },[]);
  useUnsavedChanges(dirty);
  // Restore the caret in the same commit as the controlled textarea change.
  // Waiting for the next frame can lose an immediate paste after a toolbar click.
  useLayoutEffect(() => {
    const field = input.current;
    const selection = pendingSelection.current;
    if (!selection || !field || busy) return;
    pendingSelection.current = null;
    field.focus();
    field.setSelectionRange(...selection);
  }, [post.content, busy]);
  function insert(before: string, after: string) {
    const field = input.current;
    if (!field) return;
    const [start,end] = [field.selectionStart, field.selectionEnd];
    const text = field.value;
    pendingSelection.current = [start + before.length, end + before.length];
    patch({ content:text.slice(0,start) + before + text.slice(start,end) + after + text.slice(end) });
  }
  async function upload(file: File, cover: boolean) {
    const options = cover ? uploads.images : uploads.options;
    if (!options?.accept) return;
    setPending('upload'); setError('');
    try {
      const url = await uploadFile(api, file, options);
      if (cover) patch({imageUrl:url});
      else insert(editorMediaMarkdown(url, options.isImage(url), file.name),'');
    } catch(e) {setError(errorText(e));} finally { setPending(undefined); }
  }
  function filePicker(cover: boolean) {
    const options = cover ? uploads.images : uploads.options;
    const name = cover ? '上传封面' : options?.imagesOnly ? '插入图片' : '插入图片或附件';
    return <label className={cover ? 'upload outline' : 'upload'} title={options ? name + ' · ' + options.hint : name}>
      <ImagePlus size={17} aria-hidden/>{cover && name}
      <input type="file" aria-label={name} accept={options?.accept} disabled={busy || !options?.accept}
        onChange={e => {const file=e.target.files?.[0]; if (file) upload(file,cover); e.target.value='';}} />
    </label>;
  }
  async function save(draft: boolean, withdraw=false) {
    if (!canSubmit) return;
    setError('');
    if (planned && state(initial) !== 'scheduled') {
      setError('原定发布时间已到，请核对当前发布状态后重新操作。');
      return;
    }
    const keepSchedule = planned && draft && !withdraw;
    if (keepSchedule && !scheduled) {
      setError('快捷保存需要未来的定时时间。要立即公开请点击发布，要转为草稿请取消定时。');
      return;
    }
    if (planned && withdraw && !confirm('确认取消定时并转为草稿？到期后将不再自动发布。')) return;
    if (keepSchedule) draft = false;
    const revisionOnly=live&&draft&&!withdraw;
    if (issues.title || issues.slug || issues.date) {
      check({title:true,slug:true,date:true});
      const target = issues.title ? titleInput : issues.slug ? slugInput : dateInput;
      requestAnimationFrame(() => target.current?.focus());
      return;
    }
    if (!page && post.series?.trim() && post.seriesOrder != null &&
        (!Number.isInteger(post.seriesOrder) || post.seriesOrder < 1 || post.seriesOrder > 1_000_000)) {
      setError('系列顺序需为 1 至 1000000 的整数，也可留空按发布时间排列。');
      return;
    }
    if (!revisionOnly && live && (withdraw || scheduled) && !confirm('这会撤下当前公开版本。确认继续？')) return;
    if (revision && !confirm('尚有一份修订草稿，继续保存会替换它。确认继续？')) return;
    if (!revisionOnly && initial.id && initial.slug !== post.slug && !confirm('修改地址会影响已有链接。确认继续？')) return;
    setPending(withdraw ? 'withdraw' : revisionOnly ? 'revision' : draft ? 'save' : 'publish');
    try {
      const {slug, title, excerpt, content, categoryId, pinned, featured, imageUrl} = post;
      const publishedAt = publicationDate(post, date, immediate, draft);
      const saved = await api.save<Post>(revisionOnly ? revisions : endpoint, {
        editVersion:initial.editVersion,
        slug, title:title.trim(), excerpt:excerpt||'', content:content||'', categoryId:categoryId||'',
        pinned,featured,imageUrl:imageUrl||'', publishedAt, draft,interaction:post.interaction,
        pageTemplate:post.pageTemplate,
        ...(!draft && scheduled && {status:'scheduled'}),
        ...(revision && !revisionOnly && {discardRevision:true}),
        ...(!page && {series:post.series?.trim() || '',seriesOrder:post.series?.trim() ? post.seriesOrder ?? null : null}),
        tags:parseTags(tags),
      },initial.id ? 'PUT' : 'POST');
      if (!page && !revisionOnly) rememberDate(saved, immediate, api.config.apiBaseUrl);
      close(revisionOnly ? '修订草稿已保存，原文仍公开' : draft ? '已保存为草稿' : scheduled ? '已安排定时发布' : label+'已发布');
    } catch (err) {handleSaveError(err);}
  }

  function shortcuts(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (event.key !== 'Escape' && !(event.metaKey || event.ctrlKey)) return;
    if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
    if (event.key === 'Escape' && picker) {
      event.preventDefault();
      closePicker();
      return;
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      if (!event.repeat && !busy && !picker) void save(true);
    } else if (event.target === input.current && (key === 'b' || key === 'k')) {
      event.preventDefault();
      if (!event.repeat && !busy) {
        if (key === 'b') insert('**','**');
        else insert('[','](https://)');
      }
    }
  }

  const modifier = typeof navigator !== 'undefined' && /Mac|iPad|iPhone/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const saveLabel = planned ? '保存定时' : live ? '保存修订' : '保存草稿';
  const publishLabel = scheduled ? '定时发布' : (live ? '更新' : '发布') + label;
  const publication = { published: '已发布', draft: '草稿', scheduled: '已定时' }[publicationState];
  const unsaved = dirty || !initial.id;
  const appearance = [post.excerpt?.trim() && '有摘要', post.imageUrl && '有封面',
    !page && post.pinned && '置顶', !page && post.featured && '精选'].filter(Boolean).join(' · ');
  const custom = Object.values(post.interaction || {}).filter(value => value && value !== 'inherit').length;
  const errors = (Object.keys(issues) as RequiredField[]).filter(key => touched[key] && issues[key]).length;

  return <div className="editor" onKeyDown={shortcuts}>
    <header className="title-row editor-heading">
      <div className="editor-name">
        <button type="button" className="icon editor-back" aria-label={'返回'+label+'列表'} title={'返回'+label+'列表'}
          disabled={busy} onClick={() => {if(!dirty || confirm('放弃未保存的更改？')) close();}}>
          <ArrowLeft size={18} aria-hidden/>
        </button>
        <h1 id="editor-heading">{initial.id?'编辑':'新建'}{label}</h1>
        <span role="status" className="editor-saving" data-unsaved={unsaved}>
          {pending ? <><LoaderCircle className="editor-spinner" size={14} aria-hidden/>{pendingLabels[pending]}</> :
            errors ? <><AlertCircle size={14} aria-hidden/>{errors} 项待填写</> :
            unsaved ? <><i aria-hidden/>未保存</> : <><Check size={15} aria-hidden/>{publication}</>}
        </span>
      </div>
      <div className="tools editor-actions">
        <button type="button" className="outline" disabled={!canSubmit} onClick={() => save(true)}
          aria-keyshortcuts="Control+S Meta+S" title={saveLabel+' ('+modifier+'+S)'}>
          <Save size={16} aria-hidden/>{saveLabel}
        </button>
        <button type="button" className="primary" disabled={!canSubmit} onClick={() => save(false)}
          title={scheduled ? '按本地时间 '+date.replace('T',' ')+' 发布' : publishLabel}>
          {scheduled ? <CalendarClock size={16} aria-hidden/> : <Send size={16} aria-hidden/>}{publishLabel}
        </button>
      </div>
    </header>

    {uploads.status}
    {mediaHint && <p role="status" className="editor-alert">
      <AlertCircle size={17} aria-hidden/><span>本地媒体路径「{mediaHint}」可能无法访问。建议将图片放在 /images/ 下，附件放在 /uploads/ 或 /files/ 下，并使用以 / 开头的路径。</span>
    </p>}
    {error && <div role="alert" tabIndex={-1} ref={alert} className="editor-alert">
      <AlertCircle size={17} aria-hidden/><span>{error}</span>
      <button type="button" className="icon" aria-label="关闭错误提示" onClick={() => setError('')}><X size={16}/></button>
    </div>}

    {initial.id && !initial.editVersion && <p role="alert">服务端没有返回编辑版本。更新 CMS API 后可重新打开编辑器。</p>}
    {conflict && <section className="sheet revision" aria-label="保存冲突">
      <div className="revision-line">
        <div>
          <h2><AlertCircle size={16} aria-hidden/>需要核对服务器版本</h2>
          <p>当前输入仍保留在编辑器中。可以下载正文，或查看服务器版本后手动合并。</p>
        </div>
        <div className="tools">
          <button type="button" className="outline" onClick={downloadMarkdown}>下载当前正文</button>
          <button type="button" className="outline" disabled={checking} onClick={checkLatest}>
            {checking ? '正在读取…' : '查看服务器版本'}
          </button>
        </div>
      </div>
      {latest && <>
        <div className="diff">
          <div><h3>当前编辑内容</h3><pre tabIndex={0}>{post.title}{'\n\n'}{post.content}</pre></div>
          <div><h3>服务器正文</h3>
            <pre tabIndex={0}>{latest.title}{'\n\n'}{latest.content}</pre>
            {latest.revision && <p>服务器还有一份修订草稿，切换后可以在修订面板查看。</p>}
          </div>
        </div>
        <button type="button" className="outline" onClick={loadLatest}>改用服务器版本</button>
      </>}
    </section>}
    {revision && <section className="sheet revision">
      <div className="revision-line">
        <div>
          <h2><History size={16} aria-hidden/>有一份修订草稿</h2>
          <time dateTime={revision.savedAt}>{new Date(revision.savedAt).toLocaleString()} 保存</time>
        </div>
        <div className="tools">
          <button type="button" className="outline" disabled={!canSubmit || usingRevision} onClick={resume}>{usingRevision ? '已载入修订' : '载入修订草稿'}</button>
          <button type="button" className="editor-quiet" disabled={!canSubmit} onClick={discard}>丢弃修订</button>
        </div>
      </div>
      {revision.outdated && <p className="revision-warning">原文在修订后有更新，请先核对差异。</p>}
      <details>
        <summary>对照正文</summary>
        <div className="diff">
          <div><h3>当前正文</h3><pre tabIndex={0}>{initial.content || '暂无正文'}</pre></div>
          <div><h3>修订草稿</h3><pre tabIndex={0}>{revision.changes.content || '暂无正文'}</pre></div>
        </div>
      </details>
    </section>}

    <fieldset disabled={busy} aria-labelledby="editor-heading" aria-busy={busy} className="editor-fields">
      <div className="sheet editor-document">
        <div className="editor-intro">
          <label htmlFor="editor-title" className="sr-only">{label}标题</label>
          <input id="editor-title" ref={titleInput} aria-label="标题" title={post.title} className="title-input" placeholder={label+'标题'}
            value={post.title} {...validation('title')} onChange={e => patch({title:e.target.value})}/>
          <Problem field="title" message={touched.title ? issues.title : ''}/>
          <label className="editor-path">
            <span className="sr-only">{label}地址</span>
            <Link2 size={15} aria-hidden/>
            <span aria-hidden>/{page?'pages':'posts'}/</span>
            <input ref={slugInput} title={post.slug} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="hello-quillstack"
              value={post.slug} {...validation('slug')} onChange={e => patch({slug:e.target.value.trim()})}/>
          </label>
          <Problem field="slug" message={touched.slug ? issues.slug : ''}/>
        </div>

        {picker && <div className="media-picker" id="editor-media" ref={pickerBody} role="region" aria-label="选择正文图片或附件">
          <button type="button" className="icon editor-close-media" aria-label="关闭媒体库" title="关闭媒体库 (Esc)" onClick={closePicker}>
            <X size={17}/>
          </button>
          <Media api={api} pick={(url, image) => {
            replaceMode('edit');
            insert(editorMediaMarkdown(url, image),'');
            togglePicker(false);
          }}/>
        </div>}

        <div className={'split '+(preview?'show-preview':'')} data-sync={scrollSync.enabled}>
          <AdminTabs label="正文显示方式" className="mobile-tabs tabs" options={editorViews}
            value={mode} onChange={setMode}/>
          <div className="write" id="editor-write">
            <div className="format" role="group" aria-label="Markdown 格式与媒体">
              {tools.map(([Icon,name,start,end]) => {
                const shortcut = name==='加粗' ? 'B' : name==='链接' ? 'K' : '';
                return <button type="button" key={name} className="icon"
                  title={shortcut ? name+' ('+modifier+'+'+shortcut+')' : name} aria-label={name}
                  aria-keyshortcuts={shortcut ? 'Control+'+shortcut+' Meta+'+shortcut : undefined}
                  onClick={() => insert(start,end)}><Icon size={17} aria-hidden/></button>;
              })}
              {filePicker(false)}
              <button type="button" className="icon" title="媒体库" aria-label="媒体库" ref={pickerTrigger}
                aria-expanded={picker} aria-controls={picker?'editor-media':undefined}
                onClick={() => togglePicker(!picker)}><Images size={17} aria-hidden/></button>
            </div>
            <label className="sr-only" htmlFor="editor-content">Markdown 正文</label>
            <textarea id="editor-content" ref={input} aria-label="Markdown 正文" placeholder="开始写作，支持 Markdown 语法"
              value={post.content||''} onChange={e => patch({content:e.target.value})}/>
          </div>
          <div className="preview" id="editor-preview">
            <div className="format"><Eye size={16} aria-hidden/>实时预览</div>
            <div className="render" ref={previewBody} role="region" aria-label="正文预览" tabIndex={0} aria-busy={markdown !== (post.content || '')}>
              {metrics.minutes ? <Preview content={markdown} sanitize={sanitize} sourceMap/> :
                <div className="editor-preview-empty"><FileText size={24} strokeWidth={1.5} aria-hidden/>输入正文后可预览，音视频可从媒体库插入</div>}
            </div>
          </div>
        </div>
        <div className="editor-foot">
          <span className="editor-hint"><kbd>{modifier}</kbd><kbd>S</kbd>{saveLabel}</span>
          <button className="editor-sync" type="button" role="switch" aria-checked={scrollSync.enabled}
            aria-controls="editor-content editor-preview" title="按段落同步滚动 Markdown 正文和预览"
            onClick={scrollSync.toggle}>
            同步滚动<span aria-hidden="true"/>
          </button>
          <span className="editor-metrics" title="统计正文字符，含 Markdown 标记，不含空白">
            {metrics.count} 字{metrics.minutes > 0 && <> · 约 {metrics.minutes} 分钟阅读</>}
          </span>
        </div>
      </div>

      <section className="sheet editor-options" aria-labelledby="editor-options-heading">
        <div className="editor-publish">
          <h2 id="editor-options-heading">发布设置</h2>
          <div className="editor-properties">
            <label>页面模板
              <AdminSelect aria-label="页面模板" value={post.pageTemplate??'article'}
                onValueChange={value=>patch({pageTemplate:value as Post['pageTemplate']})}
                options={[{value:'article',label:'文章 · 经典阅读'},{value:'docs',label:'文档 · 左侧目录'},
                  {value:'product',label:'产品 · 图文介绍'}]}/>
            </label>
            {!page && <>
              <label>分类
                <AdminSelect aria-label="分类" value={post.categoryId||''} onValueChange={categoryId=>patch({categoryId})}
                  options={[{value:'',label:'未分类'},
                    ...(post.categoryId && !settings.categories.some(c=>c.id===post.categoryId)
                      ? [{value:post.categoryId,label:post.categoryId+'（未定义）'}] : []),
                    ...settings.categories.map(c=>({value:c.id,label:c.name}))]}/>
              </label>
              <label>标签
                <input placeholder="用逗号分隔多个标签" title='标签本身有逗号时请用英文双引号包围，例如 "NY, USA"' value={tags} onChange={e=>updateTags(e.target.value)}/>
              </label>
              <label>系列名称
                <input maxLength={100} placeholder="同名文章自动组成系列" value={post.series ?? ''}
                  onChange={e=>patch({series:e.target.value})}/>
              </label>
              <label>系列顺序
                <input type="number" min={1} max={1_000_000} step={1} placeholder="留空按发布时间排列"
                  disabled={!post.series?.trim()} value={post.series?.trim() ? post.seriesOrder ?? '' : ''}
                  onChange={e=>patch({seriesOrder:e.target.value ? e.target.valueAsNumber : undefined})}/>
              </label>
            </>}
            <div className="editor-date">
              <label>发布时间（本地）
                <input type="datetime-local" ref={dateInput} value={date} {...validation('date')}
                  onChange={e=>{setDate(e.target.value); setImmediate(false);}}/>
              </label>
              {!page && (!initial.id || initial.draft) && <label className="inline-field">
                <input type="checkbox" checked={immediate} onChange={e=>{
                  setImmediate(e.target.checked);
                  if (e.target.checked) setDate(localTime(new Date().toISOString()));
                }}/>发布时使用当前时间
              </label>}
              <Problem field="date" message={touched.date ? issues.date : ''}/>
            </div>
          </div>
          {scheduled && <p className="editor-schedule">
            <CalendarClock size={15} aria-hidden/>
            {live ? '定时发布会先撤下当前公开版本。' : '将在所选时间自动发布。'}
          </p>}
        </div>
        <details>
          <summary>
            <span><Images size={16} aria-hidden/>{page?'摘要与封面':'摘要与展示'}</span>
            {appearance && <small>{appearance}</small>}
            <ChevronDown size={16} aria-hidden/>
          </summary>
          <div className="editor-more">
            <label>摘要<textarea rows={3} value={post.excerpt||''} onChange={e=>patch({excerpt:e.target.value})}/></label>
            <div className="editor-cover">
              <label>封面地址<input type="text" placeholder="本地路径或图片网址" value={post.imageUrl||''} onChange={e=>patch({imageUrl:e.target.value})}/></label>
              {filePicker(true)}
            </div>
            {!page && <div className="toggles">
              <label><input type="checkbox" checked={!!post.pinned} onChange={e=>patch({pinned:e.target.checked})}/>置顶</label>
              <label><input type="checkbox" checked={!!post.featured} onChange={e=>patch({featured:e.target.checked})}/>精选</label>
            </div>}
          </div>
        </details>
        <details>
          <summary>
            <span><MessagesSquare size={16} aria-hidden/>互动与访问统计</span>
            <small>{custom ? custom+' 项自定义' : '继承全站'}</small>
            <ChevronDown size={16} aria-hidden/>
          </summary>
          <div className="editor-rules"><InteractionFields value={post.interaction} onChange={interaction=>patch({interaction})}/></div>
        </details>
      </section>
    </fieldset>

    {initial.id && <div className="tools destructive">
      {(live || planned) && <button type="button" className="outline" disabled={!canSubmit} onClick={()=>save(true,true)}>{planned ? '取消定时并转草稿' : '撤稿'}</button>}
      <button type="button" className="editor-quiet" disabled={!canSubmit} onClick={remove}>
        <Trash2 size={15} aria-hidden/>删除{label}
      </button>
    </div>}
  </div>;
}
