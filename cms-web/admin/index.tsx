import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { AdminThemeSwitcher, Brand, Navigation } from './navigation';
import { sections } from './jump-search';
import { UnsavedContext } from './unsaved';
import { AdminRouting, useAdminRouter } from './routing';
import { leavesEditor } from './admin-history';
import { AccountForm, useIdentity } from '../community/account';
import { ownerSettings } from './installation';
import type { SiteSettings } from '@/lib/types';
import { Client, errorText, RequestError, type Post } from '../api';
import { boot } from '../site';
import { Library } from './library';
import { ArticleStage } from './article-stage';
import { Editor } from './editor';
import { Transfer, Settings } from './settings';
import { InteractionSettings } from './interaction-preview';
import './workspace.css';
import { PluginAdmin, type PluginTarget } from './plugins';
import { Pages, Media, Taxonomy, Friends } from './manage';
import { MediaCopyProvider } from './media-copy';
import { Preferences } from './preferences';
import './manage.css';

// List clicks already fetched the post. A direct URL, reload or history entry
// instead loads exactly that ID, never a list or a draft from history.state.
function EditorEntry({ api, settings, page, id, initial, close, onSettings }: {
  onSettings: (next: SiteSettings) => void;
  api: Client; settings: SiteSettings; page: boolean; id: string; initial?: Post;
  close: (message?: string) => void;
}) {
  const [post, setPost] = useState<Post | undefined>(() => initial ?? (id ? undefined : {
    id: '', title: '', slug: '', draft: true, content: '', excerpt: '', tags: [], publishedAt: new Date().toISOString(),
  }));
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (post) return;
    const ctl = new AbortController();
    const path = '/api/admin/' + (page ? 'pages/' : 'articles/') + encodeURIComponent(id);
    api.get<Post>(path, ctl.signal)
      .then(data => { if (!ctl.signal.aborted) setPost(data); })
      .catch(e => { if (!ctl.signal.aborted) setError(errorText(e)); });
    return () => ctl.abort();
  }, [api, id, page, post, attempt]);
  if (post) return <Editor api={api} settings={settings} page={page} initial={post}
    close={async message => {
      if (!mounted.current) return;
      // Slug changes and deletions also update translation links and the
      // optimistic settings version. Refresh only when a paired post was saved.
      if (message && !page && settings.i18n?.posts?.some(pair => pair.zh===post.slug || pair.en===post.slug)) {
        try {
          const next = await api.get<SiteSettings>('/api/admin/settings');
          if (mounted.current) onSettings(next);
        } catch { message += '，请刷新后再修改站点设置'; }
      }
      if (mounted.current) close(message);
    }}/>;
  return <div className="tools">
    {error ? <><p role="alert">{error}</p>
      <button className="outline" onClick={() => { setError(''); retry(n => n + 1); }}>重试</button>
    </> : <p role="status">正在打开{page ? '页面' : '文章'}…</p>}
    <button className="outline" onClick={() => close()}>返回列表</button>
  </div>;
}

function Workspace({ api, initial, logout }: { api: Client; initial: SiteSettings; logout: () => void }) {
  const [settings, setSettings] = useState(initial);
  const [dirtyForms, setDirtyForms] = useState(0);
  const unsaved = dirtyForms > 0;
  const markUnsaved = useCallback((dirty:boolean) => {
    setDirtyForms(count => Math.max(0, count + (dirty ? 1 : -1)));
  }, []);
  const router = useAdminRouter(unsaved);
  const { route, navigate, mayLeave, closeDetail } = router;
  const { section, jump, plugin: pluginPage } = route;
  const editing = route.edit !== undefined;
  const selected = useRef<Post>();
  useLayoutEffect(() => { selected.current = undefined; }, [section, route.edit]);
  const [notice, notify] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(''), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  function change(n: number, target?: PluginTarget, field?: string) {
    const base = n === section ? route : { section: n };
    const next = { ...base, edit: undefined, mode: undefined, plugin: target, jump: field ? { field } : undefined };
    if (leavesEditor(route, next) && !mayLeave()) return false;
    if (n === section && !target && (editing || pluginPage)) closeDetail();
    else navigate(next);
    if (!field || section !== n) window.scrollTo(0, 0);
    return true;
  }
  function edit(post: Post) {
    selected.current = post;
    navigate({ ...route, edit: post.id });
  }
  const sectionName = editing ? (route.edit ? '编辑' : '新建') + (section===4 ? '页面':'文章')
    : pluginPage ? '插件工具' : sections[section].label;
  const editor = route.edit !== undefined && <EditorEntry key={route.edit} api={api} settings={settings} page={section===4}
    id={route.edit} initial={selected.current} onSettings={setSettings} close={message => {
      closeDetail();
      if (message) notify(message);
    }} />;
  return <Navigation api={api} settings={settings} current={section} page={pluginPage}
    sectionName={sectionName} change={change} logout={() => {
      if (!unsaved || confirm('退出后未保存的更改将丢失，确认退出？')) logout();
    }}>
    <UnsavedContext.Provider value={markUnsaved}>
      <AdminRouting.Provider value={router}>
      <MediaCopyProvider siteUrl={settings.seo?.siteUrl}>
      <main id="work" tabIndex={-1} key={section}>
        {section === 0 ? <ArticleStage edit={route.edit} fromLibrary={!!selected.current}>
          <Library api={api} settings={settings} edit={edit} active={!editing} />
          {editor}
        </ArticleStage> : editor}
        {section === 1 && <Settings api={api} jump={jump} initial={settings} onSave={data => {setSettings(data); notify('站点设置已保存');}} />}
        {section === 2 && <Transfer api={api} jump={jump} onImport={setSettings} />}
        {section === 3 && <InteractionSettings api={api} jump={jump} />}
        {section === 4 && !editing && <Pages api={api} edit={edit}/>}
        {section === 5 && <Media api={api} onSettings={setSettings}/>}
        {section === 6 && <Taxonomy api={api} onSave={setSettings}/>}
        {section === 7 && <Friends api={api} jump={jump}/>}
        {section === 8 && <Preferences api={api} jump={jump}/>}
        {section === 9 && <PluginAdmin api={api} page={pluginPage} onOpen={target=>change(9, target)}
          onBack={()=>change(9)} onSettings={setSettings}/>}
      </main>
      </MediaCopyProvider>
      </AdminRouting.Provider>
    </UnsavedContext.Provider>
      {notice && <p className="notice" role="status"><Check size={16}/>{notice}</p>}
  </Navigation>;
}

function SignInPanel({ children }: { children: React.ReactNode }) {
  return <main className="signin"><div className="sheet">
    <div className="signin-bar"><Brand /><AdminThemeSwitcher/></div>
    {children}
  </div></main>;
}

function OwnerSite({ api, logout, expire, notice }: ReturnType<typeof useIdentity>) {
  const [settings, setSettings] = useState<SiteSettings>();
  const [first, setFirst] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    ownerSettings(api, signal)
      .then(data => {
        if (signal.aborted) return;
        setSettings(data);
        setFirst(!data);
      })
      .catch(e => {
        if (signal.aborted) return;
        if (e instanceof RequestError && e.status === 401) expire();
        else setError(errorText(e));
      });
    return () => controller.abort();
  }, [api, expire, retry]);
  return <>
    {notice && <p className="notice" role="status">{notice}</p>}
    {settings ? <Workspace api={api} initial={settings} logout={logout} /> :
      first ? <main className="first-run">
        <div className="tools">
          <button type="button" className="outline" onClick={() => {
            if (confirm('退出后未提交的站点信息将丢失，确认退出？')) logout();
          }}>退出登录</button>
        </div>
        <Transfer api={api} first onImport={data=>{setSettings(data);setFirst(false);}}/>
      </main> :
      <SignInPanel>
        {error && <p role="alert">{error}</p>}
        {error ? <div className="tools">
          <button className="primary" onClick={() => setRetry(n => n + 1)}>重试</button>
          <button className="outline" onClick={logout}>退出登录</button>
        </div> : <p role="status">正在加载站点…</p>}
      </SignInPanel>}
  </>;
}

class WorkspaceBoundary extends Component<{children: ReactNode}> {
  state = {failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="qs-admin signin"><section className="sheet" role="alert">
      <h1>工作区加载失败</h1>
      <p>已保存的内容不受影响。可以重试，或返回文章管理重新打开。</p>
      <div className="tools">
        <button className="primary" onClick={() => this.setState({failed:false})}>重试</button>
        <a href="/admin/">返回文章管理</a>
      </div>
    </section></main>;
  }
}

function Owner({ service }: { service: Client }) {
  const account = useIdentity(service, true);
  const { api, identity, database, error, notice, reload, authenticate, logout } = account;
  return <div className="qs-admin">
    {identity?.user?.role === 'owner' && api !== service ? <OwnerSite {...account}/> :
      <SignInPanel>
        {notice && <p role="status">{notice}</p>}
        {error ? <>
          <p role="alert">{error}</p>
          <div className="tools">
            <button className="outline" onClick={reload}>重新连接</button>
            {api !== service && <button className="outline" onClick={logout}>退出登录</button>}
          </div>
        </> : !identity ? <p role="status">{api === service ? '正在检查安装状态…' : '正在恢复登录…'}</p> : <>
          <h1>{identity.installed ? '站主登录' : '安装 QuillStack'}</h1>
          <AccountForm api={service} identity={identity} mode="owner" database={database} authenticated={authenticate} />
        </>}
      </SignInPanel>}
  </div>;
}
document.documentElement.classList.add('qs-admin-theme');
boot(api => <WorkspaceBoundary><Owner service={api} /></WorkspaceBoundary>,true);
