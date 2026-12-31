import {createContext, useContext, useEffect, useRef, useState, type ReactNode} from 'react';
import {useTheme} from 'next-themes';
import {X} from 'lucide-react';
import {MarkdownRenderer} from '@/components/MarkdownRenderer';
import {ShareArticle} from '@/components/site/ReadingTools';
import {Client} from './api';
import {sanitizer} from './site';
import './extensions.css';

export interface Extension {
  pluginId:string; id:string; version:string; point:string;
  on?:'home'|'page'|'post'; title:string; content:string; summary?:string;
  frequency?:'session'|'once'|'daily'; path?:string; shareUrl?:string;
  frameUrl?:string; assetUrl?:string; placement?:string; alt?:string; alternate?:boolean;
  effect?:'confetti'|'snow'|'sparkle';
}
const Context=createContext<Extension[]|undefined>(undefined);
const identify=(x:Extension)=>[x.pluginId,x.id,x.version].join('/');
function storageKey(entry:Extension) {return 'qs.extension/'+identify(entry);}
const day=()=>new Date().toLocaleDateString('sv-SE');
function shown(entry:Extension) {
  try {
    const value=(entry.frequency==='session'?sessionStorage:localStorage).getItem(storageKey(entry));
    return entry.frequency==='daily' ? value===day() : !!value;
  } catch {return false;}
}
function Announcement({item,onClose}:{item:Extension;onClose:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const node=ref.current!;
    const before = document.activeElement;
    node.showModal();
    try {(item.frequency==='session'?sessionStorage:localStorage).setItem(storageKey(item),day());}catch{ /* session only */ }
    return ()=>{node.close();if(before instanceof HTMLElement) before.focus();};
  },[item.pluginId,item.id,item.version]);
  return <dialog className="qs-announcement" ref={ref} onClose={onClose} aria-labelledby="qs-announcement-heading">
    <form method="dialog"><button aria-label="关闭公告"><X size={19}/></button></form>
    <h2 id="qs-announcement-heading">{item.title}</h2>
    <p>{item.content}</p>
  </dialog>;
}
function Floating({item,api,index}:{item:Extension;api:Client;index:number}) {
  const [closed,close]=useState(false);
  if (closed || !item.assetUrl) return null;
  return <div className={'qs-decoration '+item.placement} style={{'--qs-slot':index} as React.CSSProperties}>
    <button aria-label={'关闭'+item.alt} onClick={()=>close(true)}><X size={14}/></button>
    <img alt={item.alt} onError={()=>close(true)} src={api.url(item.assetUrl)} />
  </div>;
}
function Frame({api,item}:{api:Client;item:Extension}) {
  const {resolvedTheme}=useTheme();
  const ref=useRef<HTMLIFrameElement>(null);
  const [closed,close]=useState(false);
  const [engaged,engage]=useState(false);
  // Only explicitly public display values may cross the opaque sandbox boundary.
  const send=()=>ref.current?.contentWindow?.postMessage({type:'qs.theme',theme:resolvedTheme==='dark'?'dark':'light',
    ...(typeof item.alternate==='boolean'?{alternate:item.alternate}:{})},'*');
  useEffect(send,[resolvedTheme,item.alternate]);
  useEffect(()=>{
    let hide:number|undefined;
    function receive(event:MessageEvent){
      if (event.origin!=='null'||!ref.current || event.source!==ref.current.contentWindow) return;
      if (event.data?.type==='qs.close') close(true);
      if (event.data?.type==='qs.interact' && item.placement==='edge-right') {
        // The parent's :hover and :focus-within do not reliably follow a tap
        // in an opaque-origin iframe, especially on touch devices.
        engage(true);
        clearTimeout(hide);
        hide=window.setTimeout(()=>engage(false),4500);
      }
    }
    window.addEventListener('message',receive);
    return ()=>{clearTimeout(hide);window.removeEventListener('message',receive)};
  },[item.placement]);
  if(closed || !item.frameUrl) return null;
  const edge=item.placement==='edge-right';
  const frame=<iframe ref={ref} onLoad={send} title={item.title} sandbox="allow-scripts" referrerPolicy="no-referrer"
    loading="lazy" src={api.url(item.frameUrl)} className={edge?'':'h-56 w-full border-none'}/>;
  if (edge) return <aside className="qs-edge-frame" data-engaged={engaged} aria-label={item.title}>
    {frame}
    <button type="button" onClick={()=>close(true)} aria-label={'关闭'+item.title}><X size={13}/></button>
  </aside>;
  return <section className="qs-extension-panel">
    <button className="float-right p-1" onClick={()=>close(true)} aria-label={'关闭'+item.title}><X size={16}/></button>
    <h2>{item.title}</h2>
    {frame}
  </section>;
}

export function Extensions({api,path,children}:{api:Client;path:string;children:ReactNode}) {
  const [entries,set]=useState<Extension[]>();
  const [announcement,announce]=useState<Extension>();
  const [dismissed,dismiss]=useState(false);
  const scope = path==='/'?'home':/^\/posts?\//.test(path)?'post':'page';
  useEffect(()=>{
    if(path==='/account') return;
    let active=true;
    let request:AbortController|undefined;
    const refresh=async()=>{
      if(!active||document.hidden||request) return;
      const ctrl=request=new AbortController();
      const deadline=setTimeout(()=>ctrl.abort(),4000);
      try {
        const data=await api.get<Extension[]>('/api/public/plugins',ctrl.signal);
        if(active)set(data.filter(entry=>!entry.on || entry.on===scope));
      }catch{if (active) set([]);}
      finally{clearTimeout(deadline);request=undefined;}
    };
    void refresh();
    const interval=setInterval(refresh,30000);
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('pageshow',refresh);
    return ()=>{active=false;request?.abort();clearInterval(interval);document.removeEventListener('visibilitychange',refresh);window.removeEventListener('pageshow',refresh);};
  },[api,path,scope]);
  useEffect(()=>{
    if(!entries || dismissed) return;
    announce(prior=>entries.find(x=>prior && identify(prior)===identify(x)) ??
      entries.find(x=>x.point==='site.dialog'&&!shown(x)));
  },[entries,dismissed]);
  const effects=entries?.find(entry=>entry.point==='site.effect');
  const slots = new Map<string,number>();
  return <Context.Provider value={entries}>
    {children}
    {announcement && <Announcement key={identify(announcement)} item={announcement} onClose={()=>{dismiss(true);announce(undefined);}}/>}
    {entries?.filter(x=>x.point==='site.overlay').map(item=>{
      const pos=item.placement!;
      const index=slots.get(pos)??0;
      slots.set(pos,index+1);
      return index<2 && <Floating key={identify(item)} item={item} api={api} index={index}/>;
    })}
    {effects && <div aria-hidden className={'qs-particles '+effects.effect} key={identify(effects)}>
      {Array.from({length:18},(_,i)=><i key={i} style={{left:((i*29)%100)+'%',animationDelay:(i%7)*.19+'s',animationDuration:(3+i%4)+'s'}}/>)}
    </div>}
    {entries?.filter(e=>e.point==='site.frame').map(item=>{
      if(item.placement==='edge-right'){
        if(slots.has('edge-right'))return null;
        slots.set('edge-right',1);
      }
      return <Frame key={identify(item)} api={api} item={item}/>;
    })}
  </Context.Provider>;
}
export function PostExtensions(){
  const entries=useContext(Context);
  return <>{entries?.filter(x=>x.point==='post.after').map(x=>
    <section className="qs-extension-panel" key={identify(x)}><h2>{x.title}</h2><p className="whitespace-pre-wrap">{x.content}</p></section>
  )}</>;
}
export function PluginPage({page,api}:{page:Extension;api:Client}){
  const entries=useContext(Context);
  const active=entries===undefined?page:entries.find(e=>e.point==='site.page'&&e.path===page.path);
  if(!active) return <p role="status" className="text-center py-28">此页面已停用或暂时不可用。</p>;
  return <article className="mx-auto max-w-3xl space-y-6 px-5 py-28">
    <h1 className="text-3xl font-bold">{active.title}</h1>
    <MarkdownRenderer content={active.content} sanitize={sanitizer(api)}/>
    {active.shareUrl && <ShareArticle title={active.title} url={api.url(active.shareUrl)}/>}
  </article>;
}
