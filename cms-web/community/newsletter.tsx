import { useReaderCopy } from './reader-text';
import ReaderLoading from '@/components/site/ReaderLoading';
import { useState, useEffect, useRef } from 'react';
import { Client, errorText, RequestError } from '../api';

type Subscription = { enabled:boolean; active:boolean; pending:boolean; expired?:boolean };
const endpoint='/api/community/newsletter';

type NewsletterProps = {api:Client;reader?:string;reload:()=>void};
function readLink(version: number) {
  return { version, link: new URLSearchParams(location.hash.slice(1)), cancelled: false };
}

export function Newsletter(props: NewsletterProps) {
  const [route, navigate] = useState(() => readLink(0));
  useEffect(() => {
    function changed() {
      navigate(previous => readLink(previous.version + 1));
    }
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  // A cancellation link authenticates itself. Resolving the account in the
  // background must not tear down its request. Reset other panels on login
  // and logout without exposing the private token in a React key.
  const tokenOnly = !!route.link.get('unsubscribe');
  const key = JSON.stringify([route.version, tokenOnly, tokenOnly ? null : props.reader]);
  function clearLink(cancelled: boolean) {
    history.replaceState(history.state, '', location.pathname + location.search);
    navigate(previous => ({ ...previous, link: new URLSearchParams(), cancelled }));
  }
  return <SubscriptionPanel key={key} {...props} link={route.link}
    cancelled={route.cancelled} clearLink={clearLink}/>;
}

function SubscriptionPanel({api,reader,reload,link,cancelled,clearLink}: NewsletterProps & {
  link: URLSearchParams; cancelled: boolean; clearLink: (cancelled: boolean) => void;
}) {
  const t = useReaderCopy();
  const [info,set]=useState<Subscription>();
  const [pending,busy]=useState(false);
  const [error,fail]=useState('');
  const [notice,show]=useState(cancelled ? '已取消订阅。' : '');
  const [revision,retry]=useState(0);
  const request=useRef<AbortController>();
  const unsubscribe=link.get('unsubscribe');
  const confirm=link.get('confirm');
  useEffect(()=>{
    if(!reader || unsubscribe)return;
    const ctrl=new AbortController();
    fail('');
    api.get<Subscription>(endpoint,ctrl.signal).then(data=>{
      if(!ctrl.signal.aborted)set(data);
    }).catch(err=>{
      if(ctrl.signal.aborted)return;
      if(err instanceof RequestError && err.status===401)reload();
      fail(errorText(err));
    });
    return ()=>ctrl.abort();
  },[reader,api,revision,reload,unsubscribe]);
  useEffect(()=>()=>request.current?.abort(),[]);
  function dismiss(){
    clearLink(false);
    fail('');
  }
  async function act(action:string, data:Record<string,string>={}){
    if(pending)return;
    const ctrl=new AbortController();
    request.current=ctrl;
    busy(true);fail('');show('');
    try{
      const res=await api.send(endpoint+(action==='unsubscribe'?'/unsubscribe':''),{
        signal:ctrl.signal,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...data})
      });
      const next=action==='unsubscribe'?undefined:await res.json();
      if(ctrl.signal.aborted)return;
      set(next);
      if(confirm || unsubscribe) clearLink(action === 'unsubscribe');
      show(action==='subscribe'?'确认邮件已发出，请在 24 小时内打开邮件里的链接。':
        action==='confirm'?'已确认订阅。':'已取消订阅。');
    }catch(err){
      if(ctrl.signal.aborted)return;
      if(reader && err instanceof RequestError && err.status===401)reload();
      fail(errorText(err));
    }finally{if(!ctrl.signal.aborted)busy(false)}
  }
  // Token-only cancellation is independent of the current login. For all other
  // actions finish the status read first, so it cannot overwrite a successful POST.
  const waiting=reader && !info && !unsubscribe;
  if(waiting && !error && !notice) return <ReaderLoading compact label="正在读取订阅状态…" en="Loading subscription…"/>;
  if(!info?.enabled&&!info?.active&&!info?.pending&&!confirm&&!unsubscribe&&!notice&&!error)return null;
  return <section className="qs-reader-panel mt-5" aria-label={t("邮件订阅")}>
    <h2 className="text-lg font-semibold">{t("邮件订阅")}</h2>
    {waiting ? error ? <button type="button" className="qs-light" onClick={()=>retry(n=>n+1)}>{t("重试")}</button> :
      <ReaderLoading compact label="正在读取订阅状态…" en="Loading subscription…"/> :
      unsubscribe?<button type="button" disabled={pending} className="qs-light"
      onClick={()=>act('unsubscribe',{token:unsubscribe})}>{t("确认退订")}</button>:
      confirm && !info?.active && !info?.expired && (!reader || info?.enabled) ? reader ? <button type="button" disabled={pending}
        onClick={()=>act('confirm',{token:confirm})}>{t("确认订阅文章更新")}</button>:<p>{t("请先登录申请订阅时的读者账号。")}</p>:
      info && <>
      {info.active ? <p>{info.enabled?t('已订阅，文章发布后会通过邮件通知你。'):t('站主已暂停发送邮件。')}</p>:
       !info.enabled ? <p>{t('站主已暂停邮件订阅')}</p> :
       <form onSubmit={e=>{e.preventDefault();void act('subscribe',{email:String(new FormData(e.currentTarget).get('email'))});}}>
        <label>{t("接收新文章通知")}<input type="email" autoComplete="email" name="email" required maxLength={254} placeholder="name@example.com"/></label>
        <button type="submit" disabled={pending}>{info.pending?t('重新发送确认邮件'):t('发送确认邮件')}</button>
        {info.expired&&<small>{t("原确认链接已过期，请重新发送确认邮件。")}</small>}
        {info.pending&&<small>{t("请在原邮件中确认订阅，或在 5 分钟后重发。")}</small>}
      </form>}
      {(info.active||info.pending)&&<button type="button" className="qs-light" disabled={pending}
        onClick={()=>act('cancel')}>{info.active?t('取消订阅'):t('取消申请')}</button>}
    </>}
    {notice&&<p role="status">{t(notice)}</p>}
    {error&&<p role="alert">{t(error)}</p>}
    {error&&(confirm||unsubscribe)&&!waiting&&<button type="button" className="qs-light" onClick={dismiss}>{t("返回订阅设置")}</button>}
  </section>;
}
