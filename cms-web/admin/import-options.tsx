import { FileText, Files, Image, SlidersHorizontal, ContactRound, UserRound, FileQuestion } from 'lucide-react';

const parts = [
  ['articles','文章',Files], ['pages','独立页面',FileText], ['settings','站点设置',SlidersHorizontal],
  ['friends','友链',ContactRound], ['about','关于页',UserRound], ['media','媒体文件',Image],
  ['unlisted','未登记正文',FileQuestion],
] as const;
export type Scope = (typeof parts)[number][0];
export const allScopes = parts.map(([scope])=>scope);
export function scopeNames(scopes:Scope[]){
  return parts.filter(([id])=>scopes.includes(id)).map(([,name])=>name).join('、');
}

export function ScopePicker({scopes,set,first,busy}:{
  scopes:Scope[];set:(scopes:Scope[])=>void; first:boolean; busy:boolean;
}){
  return <fieldset className="import-scope" disabled={busy} aria-label="导入范围">
    <div className="scope-heading"><h3>导入范围</h3>
      <button type="button" className="quiet" onClick={()=>set(allScopes)}>全选</button>
      {!first && <button type="button" className="quiet" onClick={()=>set(['articles'])}>仅文章</button>}
      <button type="button" className="quiet" onClick={()=>set(['settings'])}>仅站点设置</button>
    </div>
    <div className="scope-options">
      {parts.map(([id,label,Icon])=><label key={id}>
        <Icon size={16} aria-hidden/>{label}
        <input type="checkbox" checked={scopes.includes(id)} disabled={first && id==='settings'}
          onChange={e=>set(e.target.checked?[...scopes,id]:scopes.filter(item=>item!==id))}/>
      </label>)}
    </div>
    <small>{!scopes.length?'请至少选择一项。':first?'空站首次导入需要站点设置。':
      scopes.includes('media')?'只写入选中的内容。媒体文件包含包内所有可导入的图片和附件。':'未选媒体文件，导入后会沿用站内已有文件。'}</small>
  </fieldset>;
}

const labels:Record<string,string> = {
  siteTitle:'站点名称',siteDescription:'站点描述',navigation:'导航菜单',categories:'分类列表',
  header:'首页',title:'标题',bio:'简介',heroImageUrl:'头图',heroImageHint:'头图说明',
  avatarUrl:'头像',avatarHint:'头像说明',author:'作者',name:'昵称',branding:'站点标识',
  logoUrl:'导航 Logo',faviconUrl:'站点图标',theme:'主题',bodyFont:'正文字体',headlineFont:'标题字体',
  season:'主题模式',seasons:'四季',spring:'春季',summer:'夏季',autumn:'秋季',winter:'冬季',
  primaryColor:'强调色',footer:'页脚',text:'版权声明',enabled:'启用',brandName:'品牌名称',
  brandDescription:'品牌介绍',brandHref:'品牌链接',logoIcon:'品牌图标',madeIn:'署名',
  socialLinks:'社交链接',legalLinks:'法律链接',linkSections:'链接分栏',showHalo:'背景光效',
  showRss:'显示 RSS',rssLabel:'订阅名称',rssHref:'订阅地址',seo:'搜索与分享',siteUrl:'站点公开地址',
  keywords:'关键词',twitterHandle:'X 账号',fallbackOgImage:'默认分享图',ogImageGenerationLimit:'静态文章分享图生成数量',ogImageCacheLimit:'CMS 分享图最大缓存数量',
  rss:'RSS',description:'说明',ogImage:'分享图',slogan:'标语',backgroundColor:'背景色',gradientEndColor:'渐变结束色',
  textColor:'文字颜色',secondaryTextColor:'次要文字颜色',tertiaryTextColor:'辅助文字颜色',
  articleRoutes:'文章别名',postsId:'/posts/ID',postId:'/post/ID',postSlug:'/post/slug',featured:'精选',
  sitemap:'站点地图',priority:'优先级',changefreq:'更新频率',pagination:'分页',postsPerPage:'每页文章数',
  backToTop:'返回顶部',showAfter:'显示阈值',
  i18n:'多语言',defaultLanguage:'默认语言',en:'英文文案',posts:'双语文章配对',
};
export const settingName=(path:string)=>path.split('.').map(key=>labels[key]||key).join(' / ');

type Field = {key:string;title:string;local?:string;incoming?:string};
export function SettingDecisions({changes,choices,decide}:{
  changes:Field[];choices:Record<string,string>;decide:(choices:Record<string,string>)=>void;
}){
  if(!changes.length)return null;
  const unresolved=changes.filter(item=>!choices[item.key]).length;
  const overwrite=changes.filter(item=>choices[item.key]==='incoming').length;
  function all(action:string){
    decide(Object.fromEntries(changes.map(item=>[item.key,action])));
  }
  return <section className="setting-diffs" aria-label="站点配置差异">
    <div className="scope-heading">
      <h3>站点配置差异 <small>{changes.length} 项</small></h3>
      <button type="button" className="outline" onClick={()=>all('keep')}>全部跳过</button>
      <button type="button" className="outline" onClick={()=>all('incoming')}>全部覆盖</button>
    </div>
    <p className="muted" role="status">待选择 {unresolved} 项，保留 {changes.length-unresolved-overwrite} 项，覆盖 {overwrite} 项。批量选择后仍可单独调整。</p>
    {changes.map(item=>{
      const title=settingName(item.title);
      return <div key={item.key} className="setting-diff" role="group" aria-label={title}>
        <h4>{title}</h4>
        <div className="diff-choices">
          {(['keep','incoming'] as const).map(action=><label key={action}>
            <span><input type="radio" name={item.key} checked={choices[item.key]===action}
              aria-label={title+(action==='keep'?' 保留当前':' 使用导入值')}
              onChange={()=>decide({[item.key]:action})}/>
              {action==='keep'?'保留当前':'使用导入值'}</span>
            <pre tabIndex={0}>{action==='keep'?item.local:item.incoming}</pre>
          </label>)}
        </div>
      </div>;
    })}
  </section>;
}
