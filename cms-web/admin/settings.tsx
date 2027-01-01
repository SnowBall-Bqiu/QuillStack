import { checkTransferSize, packDirectory } from './import-directory';
import { allScopes, scopeNames, ScopePicker, SettingDecisions, settingName, type Scope } from './import-options';
import { AdminSelect } from './admin-select';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  ArrowDownToLine, Check, CircleAlert, FileArchive, FolderInput, FolderOpen,
  FolderOutput, Globe, LayoutTemplate, LoaderCircle, Menu, RefreshCw, Rss, Save, Search, Type, Upload,
} from 'lucide-react';
import type { Season, SiteSettings } from '@/lib/types';
import { readerServicePatch } from '@/lib/reader-service-settings';
import { seasonColors } from '@/lib/reader-appearance';
import { readerFonts, readerFontUrls } from '@/lib/reader';
import { Client, errorText } from '../api';
import { Initialize, Navigation } from './manage';
import { FooterEditor } from './footer-editor';
import { FontSelect } from './font-select';
import { AppearanceSettings } from './appearance-settings';
import ReaderServiceSettings from './reader-services';
import { LanguageSettings } from './language-settings';
import { AdminTabs } from './tabs';
import { useAdminTab } from './routing';
import { useUnsavedChanges } from './unsaved';
import { focusJumpTarget } from './jump-focus';
import './settings.css';

type Jump = { field: string };
const settingTabs = [
  ['general', '基本信息', '基本'], ['appearance', '站点外观', '外观'], ['home', '首页与作者', '首页'],
  ['navigation', '导航菜单', '导航'], ['footer', '页脚设置', '页脚'],
  ['posts', '文章与订阅', '文章'], ['seo', '搜索与分享', 'SEO'], ['languages', '多语言', '语言'],
].map(([id, label, short]) => ({
  id, label, controls: 'preferences-' + id,
  content: <><span>{label}</span><span>{short}</span></>,
}));

const frequencies = [
  ['always','每次访问'], ['hourly','每小时'], ['daily','每天'], ['weekly','每周'],
  ['monthly','每月'], ['yearly','每年'], ['never','从不'],
] as const;
const ogFields = [
  ['slogan','分享图标语','技术 · 生活 · 分享'], ['primaryColor','点缀色','#3b82f6'],
  ['backgroundColor','背景色','#0f172a'], ['gradientEndColor','渐变尾色','#1e293b'],
  ['textColor','文字颜色','#f8fafc'], ['secondaryTextColor','次要文字','#94a3b8'],
  ['tertiaryTextColor','辅助文字','#64748b'],
] as const;
const articleRoutes = [
  ['postsId','/posts/:id'], ['postSlug','/post/:slug'], ['postId','/post/:id'],
] as const;

function changedOptions<T extends object>(keys: readonly (keyof T)[], before: T | undefined, after: T | undefined) {
  return Object.fromEntries(keys.flatMap(key =>
    before?.[key] === after?.[key] ? [] : [[key, after?.[key] ?? null]]));
}

function panelOf(field: HTMLElement) {
  return field.closest<HTMLElement>('[data-panel]')?.dataset.panel;
}

function useSettingJump<T extends HTMLElement>(jump: Jump | undefined, busy: boolean, tab?: string, select?: (id:string)=>void) {
  const root = useRef<T>(null);
  const handled = useRef<Jump>();
  useLayoutEffect(() => {
    if (!jump || handled.current === jump || busy) return;
    const field = root.current?.querySelector<HTMLElement>(`[name="${jump.field}"],[data-jump="${jump.field}"]`);
    if (field) {
      const panel = panelOf(field);
      if (panel && select && panel !== tab) {
        select(panel);
        return;
      }
      handled.current = jump;
      focusJumpTarget(field);
    }
  }, [jump, busy, tab, select]);
  return root;
}

export function Settings({ api, initial, onSave, jump }: {
  api: Client; initial: SiteSettings; onSave: (data:SiteSettings) => void; jump?: Jump;
}) {
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab, replaceTab] = useAdminTab(settingTabs);
  const form = useSettingJump<HTMLFormElement>(jump, busy, tab, replaceTab);
  const [footer, setFooter] = useState(initial.footer);
  const [branding, setBranding] = useState(initial.branding);
  const [theme, setTheme] = useState(initial.theme);
  const [services, setServices] = useState(initial.readerServices);
  const [i18n, setLanguages] = useState(initial.i18n);
  const [heroImage, setHeroImage] = useState(initial.header.heroImageUrl);
  const [rss, setRss] = useState(initial.seo?.rss?.enabled !== false);
  const [saveState, setSaveState] = useState<'initial' | 'dirty' | 'saved'>('initial');
  useUnsavedChanges(saveState === 'dirty');
  const [navigation,setNavigation]=useState(initial.navigation||[]);
  function changed() {
    setSaveState('dirty');
    fail('');
  }
  // Keep every panel mounted so FormData includes edits made before switching tabs.
  function panel(id: string) {
    return {id:'preferences-'+id, 'data-panel':id, hidden:tab!==id, className:'sheet settings', disabled:busy};
  }
  return <form ref={form} className="site-preferences" noValidate onChange={changed} onSubmit={async e=>{
      e.preventDefault();
      if (busy) return;
      if (i18n?.posts?.some(pair => !pair.zh || !pair.en)) {
        setTab('languages');
        fail('请选完整的中文和英文文章，或移除未完成的关联。');
        return;
      }
      // Make the first invalid field visible before the browser displays its message.
      const invalid = e.currentTarget.querySelector<HTMLInputElement>('input:invalid,textarea:invalid,select:invalid');
      if (invalid) {
        const panel = panelOf(invalid);
        if (panel && panel !== tab) flushSync(() => setTab(panel));
        focusJumpTarget(invalid);
        invalid.reportValidity();
        return;
      }
      const data = new FormData(e.currentTarget);
      setBusy(true);
      fail('');
      try {
        const brandPatch = changedOptions(['logoUrl','faviconUrl'], initial.branding, branding);
        const seasonPatch = Object.fromEntries((Object.keys(seasonColors) as Season[]).flatMap(season => {
          const patch = changedOptions(['primaryColor','heroImageUrl'], initial.theme.seasons?.[season], theme.seasons?.[season]);
          return Object.keys(patch).length ? [[season, patch]] : [];
        }));
        const saved = await api.save<SiteSettings>('settings',{
          editVersion:initial.editVersion,
          ...(i18n ? {i18n} : {}),
          ...(services && services !== initial.readerServices ? {readerServices:readerServicePatch(services)} : {}),
          siteTitle:data.get('title'), siteDescription:data.get('description'),
          header:{title:data.get('hero'),bio:data.get('bio'),heroImageUrl:heroImage,avatarUrl:data.get('photo'),
            heroImageHint:data.get('heroImageHint'),avatarHint:data.get('photoHint')},
          author:{name:data.get('author'),avatarUrl:data.get('avatar'),avatarHint:data.get('avatarHint')},navigation,
          footer:Object.fromEntries(Object.entries(footer).filter(([key,value])=>value!==initial.footer[key])),
          ...(Object.keys(brandPatch).length ? {branding:brandPatch} : {}),
          theme:{bodyFont:String(data.get('body')).trim(),headlineFont:String(data.get('headline')).trim(),
            ...changedOptions(['primaryColor','season','layout','cardGap','cardRadius','readingWidth'],initial.theme,theme),
            ...(Object.keys(seasonPatch).length ? {seasons:seasonPatch} : {})},
          featured:{enabled:data.has('featured')},
          articleRoutes:Object.fromEntries(articleRoutes.map(([name]) => [name,data.has(name)])),
          backToTop:{showAfter:Number(data.get('backToTop'))},
          sitemap:{enabled:data.has('sitemap'),changefreq:data.get('sitemapFrequency'),priority:Number(data.get('sitemapPriority'))},
          pagination:{postsPerPage:Number(data.get('page'))}, seo:{siteUrl:data.get('siteUrl'),
            fallbackOgImage:data.get('fallback'),ogImageCacheLimit:Number(data.get('ogLimit')),
            keywords:[...new Set(String(data.get('seoKeywords')).split(/\r?\n/).map(word=>word.trim()).filter(Boolean))],
            twitterHandle:String(data.get('twitterHandle')).trim(),
            rss:{enabled:rss,title:String(data.get('rssTitle')).trim(),description:String(data.get('rssDescription')).trim()}},
          ogImage:Object.fromEntries(ogFields.map(([name]) => [name,data.get('og-'+name)])),
        });
        setFooter(saved.footer);
        setBranding(saved.branding);
        setTheme(saved.theme);
        setLanguages(saved.i18n);
        setServices(saved.readerServices);
        onSave(saved);
        setSaveState('saved');
      } catch(err) {fail(errorText(err));} finally {setBusy(false);}
    }}>
      <header className="title-row">
        <h1>站点设置</h1>
        <div className="tools">
          <span role="status" className="preference-state">
            {!busy && !error && saveState === 'dirty' && '未保存'}
            {!busy && !error && saveState === 'saved' && <span><Check size={15}/>已保存</span>}
          </span>
          <button className="primary" disabled={busy}>
            {busy ? <><LoaderCircle className="settings-spinner" size={16}/>保存中…</> : <><Save size={16}/>保存设置</>}
          </button>
        </div>
        {error && <p role="alert" tabIndex={0}>{error}</p>}
      </header>
      <AdminTabs label="站点设置板块" value={tab} options={settingTabs} onChange={setTab}/>
      <fieldset {...panel('general')} aria-label="基本信息">
        <section>
          <h2><Globe size={17}/>站点信息</h2>
          <div className="pair">
            <label>站点名称<input name="title" required defaultValue={initial.siteTitle}/></label>
            <label>站点公开地址<input required type="url" name="siteUrl" spellCheck={false} defaultValue={initial.seo?.siteUrl||api.config.siteUrl}/></label>
          </div>
          <small>通过部署环境变量 CMS_SITE_URL 指定地址时，该地址优先用于线上页面。静态导出使用这里保存的地址。</small>
          <label>站点描述<textarea name="description" rows={2} defaultValue={initial.siteDescription}/></label>
        </section>
        <section>
          <h2><Type size={17}/>站点字体</h2>
          <div className="pair">
            <FontSelect name="body" value={theme.bodyFont} onChange={bodyFont=>{setTheme(prev=>({...prev,bodyFont}));changed();}}/>
            <FontSelect name="headline" value={theme.headlineFont} onChange={headlineFont=>{setTheme(prev=>({...prev,headlineFont}));changed();}}/>
          </div>
          {(tab === 'general' || tab === 'footer') && createPortal(
            readerFontUrls(theme).map(href => <link key={href} rel="stylesheet" href={href}/>), document.head
          )}
          <div className="font-preview font-body" role="group" aria-label="字体预览" style={readerFonts(theme)}>
            <strong className="font-headline">文章标题 · Hello World</strong>
            <p>这是一段正文示例，包含中文、English 和数字 0123456789。</p>
          </div>
        </section>
      </fieldset>
      <fieldset {...panel('appearance')} aria-label="站点外观">
        <AppearanceSettings api={api} active={tab==='appearance'} branding={branding} theme={theme} defaultHero={heroImage}
          onBrandingChange={next=>{setBranding(next);changed();}} onThemeChange={next=>{setTheme(next);changed();}}/>
      </fieldset>
      <fieldset {...panel('home')} aria-label="首页与作者">
        <section>
          <h2><LayoutTemplate size={17}/>首页与作者</h2>
          <div className="pair">
            <label>首页标题<input name="hero" required defaultValue={initial.header.title}/></label>
            <label>作者昵称<input name="author" required defaultValue={initial.author.name}/></label>
          </div>
          <label>个人简介<textarea name="bio" rows={2} defaultValue={initial.header.bio}/></label>
          <div className="pair">
            <label>首页封面<input required name="heroImage" spellCheck={false} value={heroImage} onChange={e=>setHeroImage(e.target.value)}/></label>
            <label>首页头像<input required name="photo" spellCheck={false} defaultValue={initial.header.avatarUrl}/></label>
            <label>作者头像<input required name="avatar" spellCheck={false} defaultValue={initial.author.avatarUrl}/></label>
            <label>默认分享图<input required name="fallback" spellCheck={false} defaultValue={initial.seo?.fallbackOgImage||initial.header.heroImageUrl}/></label>
          </div>
          <small>图片可填站内路径或完整的 HTTP(S) 网址。</small>
          <div className="pair">
            <label>首页封面替代文字<input name="heroImageHint" defaultValue={initial.header.heroImageHint}/></label>
            <label>首页头像替代文字<input name="photoHint" defaultValue={initial.header.avatarHint}/></label>
            <label>作者头像替代文字<input name="avatarHint" defaultValue={initial.author.avatarHint}/></label>
          </div>
        </section>
      </fieldset>
      <fieldset {...panel('navigation')} aria-label="导航菜单">
        <section className="preference-menu">
          <h2 data-jump="navigation" tabIndex={-1}><Menu size={17}/>顶部导航与子菜单<small>{navigation.length} 个主菜单</small></h2>
          <Navigation items={navigation} set={items=>{setNavigation(items);changed();}}/>
        </section>
      </fieldset>
      <fieldset {...panel('footer')} aria-label="页脚设置">
        <FooterEditor api={api} site={{...initial,theme}} rss={rss} value={footer} onChange={next=>{setFooter(next);changed();}}/>
      </fieldset>
      <fieldset {...panel('posts')} aria-label="文章与订阅">
        <section>
          <h2><Rss size={17}/>文章展示与订阅</h2>
          <label className="preference-page-size">每页文章数
            <input name="page" type="number" inputMode="numeric" min="1" max="1000" required defaultValue={initial.pagination.postsPerPage}/>
            <small>1 至 1000 篇</small>
          </label>
          <div className="preference-checks">
            <label className="inline-field"><input name="featured" type="checkbox" defaultChecked={initial.featured?.enabled !== false}/>展示精选文章</label>
            <label className="inline-field"><input name="rss" type="checkbox" checked={rss} onChange={e=>setRss(e.target.checked)}/>启用 RSS 订阅</label>
          </div>
          <label>RSS 标题<input name="rssTitle" defaultValue={initial.seo?.rss?.title} placeholder={initial.siteTitle}/></label>
          <label>RSS 简介<textarea name="rssDescription" rows={2} defaultValue={initial.seo?.rss?.description} placeholder="沿用站点描述"/></label>
        </section>
        <section>
          <h2>文章链接与阅读</h2>
          <div className="preference-checks" role="group" aria-label="启用兼容文章链接">
            {articleRoutes.map(([name,route])=><label key={name} className="inline-field">
              <input name={name} type="checkbox" defaultChecked={initial.articleRoutes?.[name]===true}/>{route}
            </label>)}
          </div>
          <small>关闭兼容路径后，使用这些路径的旧链接可能失效。</small>
          <label className="preference-page-size">返回顶部按钮显示阈值
            <input name="backToTop" type="number" min="0" step="any" required defaultValue={initial.backToTop?.showAfter ?? 400}/>
            <small>页面滚动距离（像素）</small>
          </label>
        </section>
        <ReaderServiceSettings api={api} value={services} onChange={next=>{setServices(next);changed();}}/>
      </fieldset>
      <fieldset {...panel('languages')} aria-label="多语言">
        <LanguageSettings api={api} active={tab==='languages'} navigation={navigation}
          categories={initial.categories || []} value={i18n} onChange={value=>{setLanguages(value);changed();}}/>
      </fieldset>
      <fieldset {...panel('seo')} aria-label="搜索与分享">
        <section>
          <h2><Search size={17}/>搜索引擎与站点地图</h2>
          <label>站点关键词<textarea name="seoKeywords" rows={3} defaultValue={initial.seo?.keywords?.join('\n')} placeholder="每行一个关键词"/></label>
          <label>X / Twitter 账号<input name="twitterHandle" defaultValue={initial.seo?.twitterHandle} placeholder="@username"/></label>
          <label className="inline-field"><input name="sitemap" type="checkbox" defaultChecked={!!initial.sitemap?.enabled}/>启用站点地图</label>
          <div className="pair">
            <label>文章更新频率<AdminSelect aria-label="文章更新频率" name="sitemapFrequency"
              defaultValue={initial.sitemap?.changefreq || 'weekly'} onValueChange={changed}
              options={frequencies.map(([value,label])=>({value,label}))}/></label>
            <label>文章收录优先级<input name="sitemapPriority" type="number" min="0" max="1" step="any" required defaultValue={initial.sitemap?.priority ?? 0.7}/></label>
          </div>
        </section>
        <section>
          <h2>社交分享图（OG）</h2>
          <label className="preference-page-size">OG 图片最大缓存数量
            <input name="ogLimit" type="number" min="0" step="1" required defaultValue={initial.seo?.ogImageCacheLimit ?? initial.seo?.ogImageGenerationLimit ?? 10}/>
          </label>
          <p>复制公开页面的网址即可分享。CMS 按需生成分享图，文章数量不限。缓存满后会移除最久未使用的图片，填 0 则每次重新生成。</p>
          <div className="pair">
            {ogFields.map(([name,label,fallback])=><label key={name}>{label}
              <input name={'og-'+name} defaultValue={initial.ogImage?.[name] ?? fallback}/>
            </label>)}
          </div>
        </section>
      </fieldset>
    </form>;
}

const statusLabels = {
  add: '新增', update: '更新', kept: '保留现有版本', same: '相同', conflict: '两边都有改动', blocked: '路径或标识冲突',
};
type Change = {
  key: string; title: string; status: keyof typeof statusLabels; reason?: string; canReplace?: boolean;
  local?: string; incoming?: string; localHash?: string; incomingHash?: string;
};
type Report = {
  added: number; updated: number; skipped: number; conflicts: number; warnings: string[];
  articles: number; pages: number; friends: number; snapshot: string; changes: Change[];
  categories: { id: string; name: string }[]; unknownCategories: string[]; unlisted: string[]; existingUnlisted?: string[]; ignoredFiles?: string[];
};
type Decisions = { moveReservedMedia?: boolean; scopes: Scope[]; choices: Record<string,string>; categoryMap: Record<string,string>; drafts: string[] };
type Job = {file:Blob; name:string; report:Report; decisions:Decisions; dirty:boolean};
type ExportReport = {
  articles: number; pages: number; friends: number; about: boolean; assets: number;
  drafts: number; scheduled: number; revisions: number; snapshot: string; bytes: number;
  siteUrl?: string; loopback?: boolean; reimportWarnings?: string[];
  pluginPages: string[]; manual: string[]; excluded: string[]; missing: string[];
  files: { name: string; bytes: number }[];
};

function formatSize(bytes: number) {
  return bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(2) + ' MB';
}

function Comparison({ item, selected, choose }: {
  item: Change; selected: string; choose: (action: string) => void;
}) {
  const conflict = item.status === 'conflict' || item.status === 'blocked';
  const order = item.key === 'friendOrder';
  return <details open={conflict}>
    <summary><span className="transfer-change" data-kind={item.status}>{statusLabels[item.status]}</span>{item.title}</summary>
    <p className="muted">{item.reason}</p>
    <div className="transfer-compare">
      {(['local','incoming'] as const).map(side => <div key={side}>
        <strong>{order ? (side==='local'?'保留后台排序':'采用导入排序') : (side==='local'?'CMS 当前内容':'本次导入内容')}</strong>
        <pre tabIndex={0}>{item[side]}</pre>
        {(side==='local'?item.localHash:item.incomingHash) &&
          <small>SHA-256 · {(side==='local'?item.localHash:item.incomingHash)?.slice(0,12)}</small>}
      </div>)}
    </div>
    <label>处理方式
      <AdminSelect aria-label={item.title+' 处理方式'} value={selected} onValueChange={choose} options={[
        {value:'',label:conflict?'请选择处理方式':'按预检结果处理'},
        {value:'keep',label:order?'保留后台排序':'保留 CMS，跳过这一项'},
        ...(item.canReplace?[{value:'incoming',label:order?'采用导入排序':'使用导入包中的版本'}]:[]),
      ]}/>
    </label>
  </details>;
}

const progress = {
  inspect: '正在预检站点文件…',
  review: '正在重新核对变更…',
  import: '正在写入内容并更新索引…',
  check: '正在检查导出范围…',
  download: '正在准备 ZIP 文件…',
};
type Operation = keyof typeof progress;


export function Transfer({ api, onImport, first = false, jump }: {
  api: Client; onImport: (data:SiteSettings) => void; first?:boolean; jump?: Jump;
}) {
  const [job, setJob] = useState<Job>();
  const [scopes,setScopes] = useState<Scope[]>(allScopes);
  const [source,setSource] = useState<{files:File[];name:string}>();
  function chooseScopes(next:Scope[]){
    setScopes(next);
    setJob(undefined);
    fail('');show('');
  }
  async function inspectSource(files:File[],name:string){
    setSource({files,name});
    const file = files[0].webkitRelativePath ? await packDirectory(files, scopes) : files[0];
    checkTransferSize(file,{scopes,choices:{},categoryMap:{},drafts:[],snapshot:'0'.repeat(64)});
    const query=new URLSearchParams({dryRun:'true',scopes:scopes.join(',')});
    const res=await api.send('/api/admin/import?'+query,{method:'POST',body:file});
    setJob({file,name,report:await res.json(),dirty:false,decisions:{scopes,choices:{},categoryMap:{},drafts:[]}});
  }
  const [message, show] = useState('');
  const [error, fail] = useState('');
  const [operation, setOperation] = useState<Operation>();
  const [busy, setBusy] = useState(false);
  const root = useSettingJump<HTMLDivElement>(jump, busy);
  const [full, setFull] = useState(false);
  const [summary, setSummary] = useState<ExportReport>();
  const folder = useRef<HTMLInputElement>(null);
  const archive = useRef<HTMLInputElement>(null);
  async function run(action: Operation, task:()=>Promise<void>) {
    setOperation(action);
    setBusy(true);fail('');show('');
    try {await task();} catch(err) {fail(errorText(err));} finally {setBusy(false);}
  }
  async function inspect(input: HTMLInputElement) {
    const files = Array.from(input.files || []);
    input.value='';
    if (!files.length) return;
    setJob(undefined);setSource(undefined);
    await run('inspect', async () => {
      const dir = files[0].webkitRelativePath;
      await inspectSource(files,dir?dir.split('/')[0]:files[0].name);
    });
  }
  function decide(changes: Partial<Decisions>) {
    if (job) {
      if(changes.choices) changes.choices=Object.fromEntries(Object.entries(changes.choices).filter(([,v])=>v));
      setJob({...job,dirty:true,decisions:{...job.decisions,...changes}});
    }
  }
  async function apply(preview: boolean) {
    if (!job) return;
    if (!preview && (job.dirty || job.report.conflicts || !confirm('确认导入'+scopeNames(job.decisions.scopes)+'？\n将覆盖 '+job.report.changes.filter(item=>item.key.startsWith('setting:')&&item.status==='update').length+' 项站点配置。'))) return;
    await run(preview ? 'review' : 'import', async () => {
      const options = checkTransferSize(job.file,{...job.decisions, snapshot:job.report.snapshot});
      const body = new Blob([options,job.file],{type:'application/octet-stream'});
      const res = await api.send('/api/admin/import?review=true&dryRun='+preview,{method:'POST',body});
      const data: Report = await res.json();
      if (preview) {
        setJob({...job, report:data, dirty:false});
        return;
      }
      setJob(undefined);setSource(undefined);
      setSummary(undefined);
      show('已导入站点，共 ' + data.articles + ' 篇文章、' + data.pages + ' 个独立页、' + data.friends + ' 条友链。');
      onImport(await api.get('/api/admin/settings'));
    });
  }
  const exportPath = '/api/admin/export?project=' + full;
  async function inspectExport() {
    setSummary(undefined);
    await run('check', async () => setSummary(await api.get<ExportReport>(exportPath + '&report=true')));
  }
  async function download() {
    if (!summary) return;
    await run('download', async () => {
      const res = await api.send(exportPath + '&snapshot=' + summary.snapshot);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = full ? 'quillstack-project.zip':'quillstack-content.zip';
      a.click();
      show('已请求下载 ' + a.download + '。');
      setTimeout(() => URL.revokeObjectURL(a.href),30000);
    });
  }
  const exporting = operation === 'check' || operation === 'download';
  function selectFormat(project: boolean) {
    setFull(project);
    setSummary(undefined);
    if (exporting) { show(''); fail(''); }
  }
  const feedback = <>
    {busy && operation && <p role="status" className="transfer-message"><LoaderCircle className="settings-spinner" size={16}/>{progress[operation]}</p>}
    {message && <p role="status" className="transfer-message success"><Check size={16}/>{message}</p>}
    {error && <p role="alert">{error}</p>}
  </>;
  return <div ref={root} className="site-transfer">
    <div className="title-row"><h1>{first?'设置首个站点':'站点迁移'}</h1></div>
    {first && <Initialize api={api} onSave={onImport}/>}
    <section className="sheet settings" aria-label="导入静态博客">
      <header>
        <h2><FolderInput size={18}/>导入静态博客</h2>
        <p className="muted">选择要导入的内容，再打开项目目录、content 目录或 ZIP。预检不会写入数据。</p>
      </header>
      <ScopePicker scopes={scopes} first={first} set={chooseScopes} busy={busy}/>
      <div className="tools">
        <input hidden type="file" accept=".zip" ref={archive} onChange={e => inspect(e.target)} />
        <input hidden type="file" multiple {...{webkitdirectory:''}} ref={folder} onChange={e=>inspect(e.target)} />
        <button data-jump="folder" disabled={busy||!scopes.length} className="outline" onClick={()=>folder.current?.click()}><FolderOpen size={17}/>选择目录</button>
        <button data-jump="zip" disabled={busy||!scopes.length} className="outline" onClick={()=>archive.current?.click()}><Upload size={16}/>选择 ZIP</button>
      </div>
      {source&&!job&&<div className="tools scope-rescan">
        <FileArchive size={16}/><span>{source.name}</span>
        <button type="button" className="primary" disabled={busy||!scopes.length} onClick={()=>run('inspect',()=>inspectSource(source.files,source.name))}>按当前范围预检</button>
        <button type="button" className="quiet" disabled={busy} onClick={()=>{setSource(undefined);fail('');}}>移除</button>
      </div>}
      {job && <div className="report">
        <div className="transfer-summary" role="status">
          <strong><FileArchive size={16}/>{job.name}</strong>
          <p>本次导入 · {scopeNames(job.decisions.scopes)}</p>
          {scopes.some(s=>s==='articles'||s==='pages'||s==='unlisted')&&<p>文章与独立页新增 {job.report.added} 篇，更新 {job.report.updated} 篇，跳过 {job.report.skipped} 篇。</p>}
          <p className={job.dirty || job.report.conflicts ? 'transfer-warning' : 'success'}>
            {job.dirty || job.report.conflicts ? <CircleAlert size={16}/> : <Check size={16}/>}
            {job.dirty ? '已修改处理方式，请重新预检。' : job.report.conflicts
              ? '有 ' + job.report.conflicts + ' 项冲突，请逐项选择处理方式后重新预检。' : '预检通过，可以导入。'}
          </p>
        </div>
        <fieldset disabled={busy}>
          <SettingDecisions changes={job.report.changes.filter(item=>item.key.startsWith('setting:'))} choices={job.decisions.choices}
            decide={fields=>decide({choices:{...job.decisions.choices,...fields},...('setting:categories' in fields ? {categoryMap:{}}:{})})}/>
          {job.report.changes.filter(item => item.local !== undefined && !item.key.startsWith('setting:')).map(item =>
            <Comparison key={item.key} item={item} selected={job.decisions.choices[item.key] || ''}
              choose={choice=>decide({choices:{...job.decisions.choices,[item.key]:choice},
                ...(item.key==='settings'?{categoryMap:{}}:{})})}/>)}
          {job.report.unknownCategories.map(id => <label key={id} className="transfer-category">
            未定义的分类「{id}」
            <AdminSelect aria-label={id+' 的目标分类'} value={job.decisions.categoryMap[id]||''}
              options={[{value:'',label:'保留原值，显示为未分类'},...job.report.categories.map(c=>({value:c.id,label:'映射到 '+c.name}))]}
              onValueChange={value=>{
                const categoryMap = {...job.decisions.categoryMap};
                if (value) categoryMap[id] = value;
                else delete categoryMap[id];
                decide({categoryMap});
              }}/>
          </label>)}
          {job.decisions.scopes.includes('media') && (job.decisions.moveReservedMedia || job.report.changes.some(row=>row.reason?.includes('媒体与站点路由冲突'))) &&
            <label className="inline-field"><input type="checkbox" checked={!!job.decisions.moveReservedMedia}
              onChange={event=>decide({moveReservedMedia:event.target.checked})}/>
              将与站点路由冲突的图片迁入 public/images/ 并改写本次包内引用，重新预检后生效
            </label>}
          {!!job.report.ignoredFiles?.length && <details><summary>本次未导入的文件 · {job.report.ignoredFiles.length}</summary>
            {job.report.ignoredFiles.map(path=><p key={path}>{path}</p>)}</details>}
          {([['本次未登记正文',job.report.unlisted],['库中已有散稿',job.report.existingUnlisted ?? []]] as const).map(([title,paths])=>!!paths.length && <details key={title}>
            <summary>{title} · 已选 {paths.filter(p=>job.decisions.drafts.includes(p)).length} / {paths.length} 份补录为草稿</summary>
            <p className="muted">勾选后会创建草稿。未勾选的文件留在库中，不参与公开索引。</p>
            {paths.map(path=><label className="inline-field" key={path}>
              <input type="checkbox" checked={job.decisions.drafts.includes(path)}
                onChange={e=>decide({drafts:e.target.checked?[...job.decisions.drafts,path]:job.decisions.drafts.filter(p=>p!==path)})}/>
              {path}
            </label>)}
          </details>)}
          {!!job.report.changes.length && <details>
            <summary>查看逐项结果 · {job.report.changes.length} 项</summary>
            <div className="transfer-list" tabIndex={0}>{job.report.changes.map(item=>
              <p key={item.key}><span className="transfer-change" data-kind={item.status}>{statusLabels[item.status]}</span>{item.key.startsWith('setting:')?settingName(item.title):item.title}</p>)}</div>
          </details>}
        </fieldset>
        {!!job.report.warnings.length && <details open><summary className="transfer-warning">预检提示 · {job.report.warnings.length} 项</summary>
          {job.report.warnings.map((text,i)=><p key={i}>{text}</p>)}
        </details>}
        {job.dirty && <p className="transfer-warning">请重新预检，确认最新的处理结果。</p>}
        <div className="tools transfer-actions">
          <button className="outline" disabled={busy} onClick={()=>{setJob(undefined);setSource(undefined);fail('');}}>取消</button>
          <button className={job.dirty ? 'primary' : 'outline'} disabled={busy} onClick={()=>apply(true)}><RefreshCw size={15}/>重新预检</button>
          <button className={job.dirty || job.report.conflicts ? 'outline' : 'primary'} disabled={busy || job.dirty || !!job.report.conflicts} onClick={()=>apply(false)}>确认导入</button>
        </div>
      </div>}
      {!exporting && feedback}
    </section>
    {!first && <section className="sheet settings" aria-label="导出为静态博客">
      <header>
        <h2><FolderOutput size={18}/>导出为静态博客</h2>
        <p className="muted">导出公开内容、站点配置、友链和引用的本地媒体文件。账号、评论、点赞、统计与插件留在 CMS。请另行保管数据库和媒体原件。</p>
      </header>
      <fieldset className="pair transfer-packages" aria-label="导出格式" disabled={busy}>
        <label>
          <input type="radio" name="archive" data-jump="content" checked={!full} onChange={()=>selectFormat(false)}/>
          <span>内容包<small>合入已有的静态博客仓库</small></span>
        </label>
        <label>
          <input type="radio" name="archive" data-jump="project" checked={full} onChange={()=>selectFormat(true)}/>
          <span>完整工程包<small>包含静态前台源码和构建文件</small></span>
        </label>
      </fieldset>
      <button className="outline" onClick={inspectExport} disabled={busy}>{summary ? <><RefreshCw size={15}/>重新检查导出范围</> : '检查导出范围'}</button>
      {summary && <div className="report">
        <div className="transfer-summary" role="status">
          <strong><FileArchive size={16}/>将导出 {summary.articles} 篇文章、{summary.pages} 个独立页{summary.about?'、关于页面':''}</strong>
          <p>{summary.friends} 条友链 · {summary.assets} 个媒体文件 · 3 份 YAML</p>
          {summary.siteUrl && <p>静态站点地址 {summary.siteUrl}</p>}
          {summary.loopback && <p role="alert" className="transfer-warning">导出地址指向本机。正式发布前请在站点设置中保存实际域名，并重新导出。</p>}
          {summary.siteUrl === '' && <p className="transfer-warning">静态构建前请在 settings.yaml 中补齐 seo.siteUrl。</p>}
          <p className="muted">已排除 {summary.drafts} 份草稿、{summary.scheduled} 份未到期内容、{summary.revisions} 份未发布修订。</p>
        </div>
        {!!summary.reimportWarnings?.length && <div className="transfer-warning" role="status">
          <strong>此 ZIP 可下载，但无法整包重新导入 CMS。</strong>
          {summary.reimportWarnings.map(text=><p key={text}>{text}</p>)}
          <p>回导时请先解压，只打包三份 YAML、对应正文和媒体文件。文件较多时可分批导入，每批都保留三份 YAML 和对应正文。</p>
        </div>}
        <details><summary>查看包内文件 · {summary.files.length} 份</summary>
          <div className="transfer-list transfer-files" tabIndex={0}>{summary.files.map(file=>
            <p key={file.name}>{file.name} <small>{formatSize(file.bytes)}</small></p>)}</div>
        </details>
        <details><summary>不会迁移的数据</summary>
          {summary.excluded.map(item=><p key={item}>{item}</p>)}
        </details>
        {!!summary.missing.length && <details open><summary className="transfer-warning">请补齐本地媒体文件 · {summary.missing.length} 个</summary>
          {summary.missing.map(name=><p key={name}>{name}</p>)}
        </details>}
        {!!summary.pluginPages.length && <p>依赖插件的页面有 {summary.pluginPages.join('、')}。</p>}
        {summary.manual.map(line=><p className="muted" key={line}>{line}</p>)}
        <button className="primary" onClick={download} disabled={busy}><ArrowDownToLine size={17}/>下载 ZIP · {formatSize(summary.bytes)}</button>
      </div>}
      {exporting && feedback}
    </section>}
  </div>;
}
