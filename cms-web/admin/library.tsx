import { preference, setPreference } from './browser-preferences';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CalendarClock, CircleAlert, Files, LayoutGrid, List, LoaderCircle, Pencil, Pin, Plus, Search, SearchX, Star } from 'lucide-react';
import type { SiteSettings } from '@/lib/types';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import { Client, errorText, type Post, type Results } from '../api';
import CollectionExport from '@/components/site/CollectionExport';
import { loadChapter } from '../export';
import { ownerImage } from './media-archive';
import { AdminTabs } from './tabs';
import { AdminSelect } from './admin-select';
import { useAdminTab } from './routing';
import './library.css';

const statuses = { all: '全部', published: '已发布', draft: '草稿', scheduled: '定时发布' };
const filters = Object.entries(statuses).map(([id, label]) => ({ id, label, content: <><i aria-hidden/>{label}</> }));
const views = [
  { id: 'list', label: '列表视图', title: '列表视图', content: <List size={16} aria-hidden/> },
  { id: 'cards', label: '卡片视图', title: '卡片视图', content: <LayoutGrid size={16} aria-hidden/> },
];

export function state(post: Post) {
  return post.draft ? 'draft' : Date.parse(post.publishedAt) > Date.now() ? 'scheduled' : 'published';
}
function Cover({ post, api }: { post: Post; api: Client }) {
  const [failed, setFailed] = useState(false);
  return <span className="thumb" style={{backgroundColor: post.category?.color ? post.category.color+'20' : 'var(--qs-panel)'}}>
    {(!post.imageUrl || failed) ? <Files color={post.category?.color} size={21} /> :
      <img width={66} height={44} loading="lazy" decoding="async" src={api.media(post.imageUrl)} alt="" onError={() => setFailed(true)} />}
  </span>;
}
export function Library({api, settings, edit, active}: {
  api: Client; settings: SiteSettings; edit: (value: Post) => void; active: boolean;
}) {
  const [preferred] = useState(() => preference('qs.view') === 'cards' ? 'cards' : 'list');
  const [view, setView] = useAdminTab(views, 'view', preferred);
  const cards = view === 'cards';
  const [filter, setFilter] = useAdminTab(filters);
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Results>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState('');
  const request = useRef<AbortController>();
  const filtered = !!(query.trim() || category || filter !== 'all');
  const count = result?.total ?? 0;
  const pageCount = result ? Math.ceil(count / result.pageSize) : 0;
  const busy = !!opening;
  useLayoutEffect(() => { setPage(1); }, [filter]);
  useLayoutEffect(() => {
    setOpening('');
    return () => request.current?.abort();
  }, [api, active, filter, view, page, category, query]);
  useEffect(() => {
    if (!active) return;
    const ctrl = new AbortController();
    setLoading(true);
    setError('');
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({status:filter, page:String(page),pageSize:'10'});
        if (query.trim()) params.set('q',query.trim());
        if (category) params.set('category',category);
        const data = await api.get<Results>('/api/admin/articles?' + params,ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (!data.items.length && page > 1) { setPage(1); return; }
        setResult(data);
        setLoading(false);
      } catch(err) {
        if (ctrl.signal.aborted) return;
        setError(errorText(err));
        setLoading(false);
      }
    }, query.trim() ? 240 : 0);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [api,filter,page,query,category,retry,active]);
  async function open(id: string) {
    if (busy || loading) return;
    const ctrl = new AbortController();
    request.current = ctrl;
    setOpening(id);
    try {
      const post = await api.get<Post>('/api/admin/articles/' + encodeURIComponent(id), ctrl.signal);
      if (!ctrl.signal.aborted) edit(post);
    } catch (err) {
      if (!ctrl.signal.aborted) setError(errorText(err));
    } finally {
      if (!ctrl.signal.aborted) setOpening('');
    }
  }
  function reset() {
    setCategory('');
    setFilter('all');
    setQuery('');
    setPage(1);
  }
  function turn(next: number) {
    setPage(next);
    window.scrollTo(0, 0);
  }
  return <section className="library" aria-labelledby="library-title" hidden={!active}>
    <div className="title-row">
      <div className="library-heading">
        <h1 id="library-title">文章管理</h1>
        {result && !error && <span className="section-count">{count} 篇</span>}
      </div>
      <button className="primary" disabled={busy} onClick={() => edit({id:'', title:'', slug:'', draft:true,
        publishedAt:new Date().toISOString(), tags:[], excerpt:'', content:''})}><Plus size={17}/>写文章</button>
    </div>
    <div className="filter-row">
      <AdminTabs label="文章状态" options={filters} value={filter} disabled={busy} onChange={setFilter}/>
      <div className="tools">
        <label className="search">
          {loading && result ? <LoaderCircle className="library-spinner" size={16}/> : <Search size={16}/>}
          <span>搜索</span>
          <input aria-label="搜索文章" type="search" placeholder="关键词" value={query}
            onChange={e => {setQuery(e.target.value);setPage(1);}}/>
        </label>
        <label className="category-filter">
          <span>分类</span>
          <AdminSelect aria-label="筛选分类" value={category} onValueChange={next => {setCategory(next);setPage(1);}}
            options={[{value:'',label:'全部'}, ...settings.categories.map(c => ({value:c.id,label:c.name}))]}/>
        </label>
        <AdminTabs label="文章视图" className="segments" options={views} value={view} disabled={busy}
          onChange={id => { setView(id); setPreference('qs.view', id); }}/>
      </div>
    </div>
    <CollectionExport admin disabled={!active || busy || loading || !!error} load={loadChapter(api,true)} image={ownerImage(api)}
      site={{...settings,origin:settings.seo?.siteUrl}} items={result?.items.map(p=>({id:p.id,slug:p.slug,
        title:p.title,publishedAt:p.publishedAt,private:state(p)!=='published'}))??[]}/>
    <span className="sr-only" role="status">{loading ? '正在读取文章' : busy ? '正在打开文章' : !error && '共 ' + count + ' 篇文章'}</span>
    {error ? <div role="alert" className="library-error"><CircleAlert size={18}/><span>{error}</span>
        <button className="outline" onClick={() => setRetry(retry+1)}>重新加载</button></div>
    : !result ? <div className="empty sheet"><LoaderCircle className="library-spinner"/>正在读取文章…</div>
    : !count ? <div className="empty sheet">{filtered ? <>
      <SearchX/><b>没有符合条件的文章</b><button className="outline" onClick={reset}>清空筛选</button>
    </> : <><Files/><b>还没有文章</b><p>点击「写文章」开始创作，或从「站点迁移」导入已有文章。</p></>}</div>
    : <>
      <div className={cards ? 'cards' : 'rows'} key={cards?'grid':'list'} aria-busy={busy || loading}>
        {!cards && <div className="row labels"><span>文章标题</span><span>分类</span><span>状态</span><span>修改日期</span><span>操作</span></div>}
        {result.items.map(p => {
          const status = state(p);
          const stamp = p.updatedAt || p.publishedAt;
          const path = decodeURIComponent(buildCanonicalArticlePath(p.slug));
          return <article className="row" key={p.id} data-article={p.id}>
            <button className="summary" onClick={() => open(p.id)} disabled={busy || loading} title={p.title}>
              <Cover key={p.imageUrl} post={p} api={api}/><span className="copy">
                <strong>{p.pinned && <Pin aria-label="置顶"/>}{p.featured && <Star aria-label="精选"/>}{p.title || '无标题'}</strong>
                <small title={cards ? undefined : path}>{cards ? p.excerpt : path}</small>
              </span>
            </button>
            <span className="category" title={p.category?.name}><i style={{background:p.category?.color}}/><span>{p.category?.name || '未分类'}</span></span>
            <span className={'status ' + status} title={new Date(p.publishedAt).toLocaleString()}>{status==='scheduled' ? <CalendarClock size={13}/> : <i/>}{statuses[status]}</span>
            <time dateTime={stamp}>{stamp.slice(0,10).replaceAll('-','/')}</time>
            <button className="icon edit" title="编辑" disabled={busy || loading} aria-label={'编辑 '+p.title} onClick={() => open(p.id)}>
              {opening === p.id ? <LoaderCircle className="library-spinner" size={16}/> : <Pencil size={15}/>}
            </button>
          </article>;
        })}
      </div>
      <div className="pager"><span>第 {(result.page-1)*result.pageSize+1}–{(result.page-1)*result.pageSize+result.items.length} 篇，共 {count} 篇</span>
        <button aria-label="上一页" className="outline" disabled={page<=1 || loading || busy} onClick={() => turn(page-1)}><ArrowLeft size={15}/></button>
        <span>{result.page} / {pageCount}</span>
        <button aria-label="下一页" className="outline" disabled={page>=pageCount || loading || busy} onClick={() => turn(page+1)}><ArrowRight size={15}/></button>
      </div>
    </>}
  </section>;
}
