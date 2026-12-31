import { useState } from 'react';
import { ArrowRight, Mail } from 'lucide-react';
import { Client, errorText } from '../api';
import { useData } from './manage';

type Config={revision:string;configured:boolean;enabled:boolean;confirmed:number};
export function NewsletterSettings({api,openMail}:{api:Client;openMail:()=>void}){
  const {data, set, status, reload}=useData<Config>(api,'/api/admin/community/newsletter');
  const [busy,wait]=useState(false);
  const [error,fail]=useState('');
  if(!data)return <>{status}</>;
  async function change(current:Config){
    wait(true);fail('');
    try{set(await api.save<Config>('community/newsletter',{revision:current.revision,enabled:!current.enabled}));}
    catch(err){fail(errorText(err));reload()}finally{wait(false)}
  }
  return <section className="sheet settings" aria-label="邮件订阅">
    <div className="manage-head"><h2><Mail size={17}/>文章更新通知</h2>
      <button className={data.enabled?'outline':'primary'} disabled={busy||!data.configured&&!data.enabled}
        onClick={()=>change(data)}>{data.enabled?'暂停发送':'开启订阅'}</button></div>
    <p>已确认订阅 {data.confirmed} 人。开启后，读者可在「读者账号」中申请订阅，确认邮箱后接收新文章通知。</p>
    <div className="manage-actions">
      <small>{data.configured?'发件服务已配置。重新开启后只通知新发布的文章。':'请先配置发件服务，再开启订阅。'}</small>
      <button type="button" className="outline" onClick={openMail}>发件设置<ArrowRight size={15}/></button>
    </div>
    {error&&<p role="alert">{error}</p>}
  </section>;
}
