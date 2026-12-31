import { useLayoutEffect, useRef, useState } from 'react';
import { Check, Save } from 'lucide-react';
import { Client, errorText } from '../api';
import { Moderation, Stats, useManagementData } from '../community/management';
import { useUnsavedChanges } from './unsaved';
import { interactionJumps, interactionTabs as tabs } from './interaction-jumps';
import { focusJumpTarget } from './jump-focus';
import { AdminSelect } from './admin-select';
import { AdminTabs } from './tabs';
import { useAdminTab } from './routing';
import {
  access, registrations, registrationHints, reviews, scenes, providers, sources, sceneKeys, providerKeys,
  resolveProvider, serviceReady, validateServices,
  type CaptchaSettings, type Provider, type ServiceConfig, type Settings,
} from '../community/rules';
import './interaction-preview.css';

type Tab = keyof typeof tabs;
const tabOptions = (Object.keys(tabs) as Tab[]).map(id => ({
  id, label: tabs[id], interactionField: 'interaction-tab-' + id,
}));
const reviewHints = {
  first: '站主手动批准过一条评论后，该读者的新评论直接公开。',
  all: '每条新评论都由站主逐条审核。',
  none: '新评论直接公开，不计入人工审核通过记录。',
};
const services = { off: '关闭验证', ...providers };

function Select<T extends string>({ field, label, options, value, onChange, hiddenLabel, disabled }: {
  field: string; label: string; options: Record<T, string>; value: T;
  onChange: (value: T) => void; hiddenLabel?: boolean; disabled?: (value: T) => boolean;
}) {
  return <label>
    <span className={hiddenLabel ? 'sr-only' : undefined}>{label}</span>
    <AdminSelect aria-label={label} data-interaction-field={field} value={value} onValueChange={next => onChange(next as T)}
      options={(Object.keys(options) as T[]).map(key => ({value:key,label:options[key],disabled:disabled?.(key)}))}/>
  </label>;
}

function Rules({ value, patch }: { value: Settings; patch: (change: Partial<Settings>) => void }) {
  const toggles = { likes: '开启点赞', comments: '开启评论', stats: '记录访问统计', friendRequests: '允许读者申请友链' };
  return <>
    <div className="sheet ip-block ip-rule">
      <h2>读者注册</h2>
      <Select field="interaction-registration" label="注册方式" options={registrations} value={value.registration}
        onChange={registration => patch({ registration })}/>
      <p className="muted">{registrationHints[value.registration]}切换方式会保留待审申请。
        {value.registration === 'invite' && '保存后可在「读者管理」生成邀请码。'}</p>
    </div>
    <div className="sheet ip-block ip-rule">
      <h2>全站互动规则</h2>
      <Select field="interaction-access" label="点赞与评论的共同登录要求" options={access} value={value.access}
        onChange={access => patch({ access })}/>
      <p className="muted">文章和独立页面默认继承这些设置。可在编辑器的「互动与访问统计」中逐项调整。</p>
      <div className="toggles">
        {(Object.keys(toggles) as (keyof typeof toggles)[]).map(k => <label key={k}>
          <input type="checkbox" data-interaction-field={'interaction-' + k} checked={value[k]}
            onChange={e => patch({ [k]: e.target.checked })}/>{toggles[k]}
        </label>)}
      </div>
    </div>
    <div className="sheet ip-block ip-rule">
      <h2>评论审核</h2>
      <Select field="interaction-review" label="已登录读者的评论" options={reviews} value={value.review}
        onChange={review => patch({ review })}/>
      <p className="muted">{reviewHints[value.review]}已有评论状态保持不变。</p>
      <p className="ip-wide muted">访客需要填写昵称，每条访客评论均由站主审核后公开。</p>
    </div>
    <div className="sheet ip-block ip-rule">
      <h2>友链审核</h2>
      <div className="toggles ip-wide">
        <label><input type="checkbox" data-interaction-field="interaction-friendAutoApprove"
          checked={value.friendAutoApprove} onChange={e => patch({ friendAutoApprove: e.target.checked })}/>
          自动通过受信任域名的友链申请</label>
      </div>
      <label className="ip-wide">受信任域名
        <input data-interaction-field="interaction-friendTrustedDomains" placeholder="blog.example.org, img.example.org"
          value={value.friendTrustedDomains.join(',')} onChange={e => patch({ friendTrustedDomains: e.target.value.split(/[,，]/) })}/>
        <small>用逗号分隔完整域名。仅当站点为首页地址，且站点和头像的域名均精确匹配时自动发布。其他申请请在「友情链接 → 申请审核」处理。</small>
      </label>
      <p className="ip-wide muted">系统不会验证域名归属。自动发布会直接展示读者填写的名称和简介，请仅在信任申请人的情况下开启。</p>
    </div>
  </>;
}

function ServiceFields({ name, value, update }: {
  name: Provider; value: ServiceConfig; update: (patch: ServiceConfig) => void;
}) {
  const saved = value.secretSet || value.hasSecret;
  const title = providers[name];
  const secretField = 'captcha-' + name + '-secret';
  return <details className="ip-service">
    <summary><strong>{title}</strong>
      <span className={serviceReady(name, value) ? 'status published' : 'status'}>
        {serviceReady(name, value) ? '已填写' : '未配齐'}</span>
    </summary>
    <div className="ip-pair">
      {name === 'cap' && <>
        <label>Cap 实例根地址<input type="url" data-interaction-field="captcha-cap-endpoint"
          value={value.endpoint || ''} placeholder="https://cap.example.com"
          onChange={e => update({ endpoint: e.target.value })}/></label>
        <Select field="captcha-cap-source" label="Cap 组件资源来源" value={value.source || 'instance'} options={sources}
          onChange={source => update({ source })}/>
        <p className="muted ip-wide">实例根地址不含站点公钥。更换实例需重新填写密钥。
          {value.source === 'cdn' ? '由 jsDelivr 提供组件脚本和两个 WebAssembly 文件。'
            : '请在可信实例上启用 Widget files，提供组件脚本和两个 WebAssembly 文件。旧版浏览器可能还需要 CDN 兼容脚本。'}
          验证请求仍发送到同一实例。</p>
      </>}
      <label>{name === 'geetest' ? '极验验证 ID' : title + ' 站点公钥'}
        <input data-interaction-field={'captcha-' + name + '-key'} autoComplete="off"
          value={value.siteKey || ''} onChange={e => update({ siteKey: e.target.value })}/></label>
      <label>{title} 服务端密钥
        <input type="password" disabled={!!value.clearSecret} autoComplete="new-password"
          data-interaction-field={value.clearSecret ? undefined : secretField}
          value={value.secret || ''} placeholder={saved ? '已保存，留空保留原值' : '尚未保存'}
          onChange={e => update({ secret: e.target.value })}/></label>
      {name === 'turnstile' && <label className="ip-wide">允许的主机名
        <input data-interaction-field="captcha-turnstile-hostnames" value={value.hostnames?.join(',') || ''}
          placeholder="blog.example.com,admin.example.com"
          onChange={e => update({ hostnames: e.target.value.split(/[,，]/) })}/>
        <small>填写启用验证的前台与后台域名，以逗号分隔，不含协议、路径和端口。</small>
      </label>}
      {saved && <div className="toggles ip-wide">
        <label><input type="checkbox" checked={value.clearSecret || false}
          data-interaction-field={value.clearSecret ? secretField : undefined}
          onChange={e => update({ clearSecret: e.target.checked, secret: '' })}/>保存时清除 {title} 密钥</label>
      </div>}
    </div>
  </details>;
}

function Verification({ value, patch, closed }: {
  value: CaptchaSettings; patch: (change: Partial<CaptchaSettings>) => void; closed: boolean;
}) {
  const disabled = (key: string) => key !== 'inherit' && key !== 'off' && !serviceReady(key as Provider, value[key as Provider]);
  return <>
    <div className="sheet ip-block">
      <h2>配置服务</h2>
      <p className="muted">填写必要参数后即可选择服务。已保存的密钥不会回传。请核对域名和密钥后再为站主登录启用验证。</p>
      {providerKeys.map(k => <ServiceFields key={k} name={k} value={value[k]}
        update={change => patch({ [k]: { ...value[k], ...change } })}/>)}
    </div>
    <div className="sheet ip-block">
      <h2>应用范围</h2>
      <Select field="captcha-provider" label="全局默认服务" options={services} value={value.provider} disabled={disabled}
        onChange={provider => patch({ provider })}/>
      <p className="muted">仅继承项跟随全局设置。关闭验证不会改变登录或审核要求。</p>
      <div className="ip-scenes">
        <div className="ip-scene muted" aria-hidden="true"><span>场景</span><span>选择服务</span><span>保存后使用</span></div>
        {sceneKeys.map(scene => {
          const service = resolveProvider(value, scene);
          return <div className="ip-scene" key={scene}>
            <span>{scenes[scene]}</span>
            <Select field={'captcha-scene-' + scene} label={scenes[scene] + '验证'} hiddenLabel disabled={disabled}
              options={{ inherit: '继承全局', ...services }} value={value.checks[scene]}
              onChange={choice => patch({ checks: { ...value.checks, [scene]: choice } })}/>
            <output>{scene === 'signup' && closed ? '当前关闭注册' :
              services[service] + (service === 'cap' ? ' · ' + sources[value.cap.source || 'instance'] : '')}</output>
          </div>;
        })}
      </div>
    </div>
  </>;
}

function validation(value: CaptchaSettings, original: CaptchaSettings) {
  const report = validateServices(value);
  if (report) return report;
  const cap = value.cap;
  if (cap.secretSet && !cap.clearSecret && !cap.secret?.trim() &&
    cap.endpoint?.trim().replace(/\/+$/, '') !== original.cap.endpoint) return '更换 Cap 实例时请同时更换密钥，或先停用并移除原密钥。';
  if (resolveProvider(value, 'owner') === 'turnstile' &&
    !value.turnstile.hostnames?.some(host => host.trim().toLowerCase() === location.hostname.toLowerCase())) {
    return '站主登录已选择 Turnstile，请先将后台主机名 ' + location.hostname + ' 加入允许列表。';
  }
  return '';
}

export function InteractionSettings({ api, jump }: { api: Client; jump?: { field: string } }) {
  const destination = interactionJumps.find(item => item.field === jump?.field);
  const [tab, select, replaceTab] = useAdminTab(tabOptions, 'tab', destination?.tab);
  const root = useRef<HTMLDivElement>(null);
  const handled = useRef<typeof jump>();
  const { value: saved, set, waiting } = useManagementData<Settings>(api, 'settings');
  const [draft, update] = useState<Settings>();
  useUnsavedChanges(!!draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, notify] = useState('');
  const editing = tab === 'settings' || tab === 'verification';
  const value = draft || saved;
  useLayoutEffect(() => {
    // Consume each request once, so manual tab changes and edits keep their focus and draft.
    if (!jump || !destination || handled.current === jump || !saved || busy) return;
    if (tab !== destination.tab) {
      replaceTab(destination.tab);
      return;
    }
    const target = root.current?.querySelector<HTMLElement>('[data-interaction-field="' + destination.field + '"]');
    if (target) {
      handled.current = jump;
      focusJumpTarget(target);
    }
  }, [jump, destination, saved, busy, tab, replaceTab]);
  if (!saved || !value) return <div>{waiting}</div>;
  const problem = draft && (draft.friendAutoApprove && !draft.friendTrustedDomains.some(domain => domain.trim())
    ? '开启友链自动审核前请至少填写一个受信任域名。' : validation(draft.captcha, saved.captcha));
  function patch(change: Partial<Settings>) {
    update({ ...value!, ...change });
    setError('');
    notify('');
  }
  async function save() {
    if (!draft || busy || problem) return;
    setBusy(true);
    setError('');
    const captcha = { ...draft.captcha };
    captcha.turnstile = { ...captcha.turnstile, hostnames: captcha.turnstile.hostnames?.map(s => s.trim()).filter(Boolean) };
    try {
      const settings = await api.save<Settings>('community/settings', { ...draft, captcha });
      set(settings);
      update(undefined);
      notify('互动设置已保存');
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return <div className="ip-admin" ref={root}>
    <div className="title-row"><h1>互动管理</h1></div>
    <AdminTabs label="互动管理" value={tab} options={tabOptions} disabled={busy}
      onChange={id => { select(id); setError(''); notify(''); }}/>
    {draft && !editing && <p className="muted">有未保存的设置。当前显示已生效的站点数据。</p>}
    {editing && <>
      <fieldset disabled={busy}>
        {tab === 'settings' ? <Rules value={value} patch={patch}/> :
          <Verification value={value.captcha} closed={value.registration === 'closed'}
            patch={change => patch({ captcha: { ...value.captcha, ...change } })}/>}
      </fieldset>
      <div className="ip-actions" data-dirty={!!draft}>
        {(problem || error) && <p role="alert">{problem || error}</p>}
        <div className="ip-inline">
          {notice && <span role="status" className="ip-inline"><Check size={16}/>{notice}</span>}
          {draft && <button type="button" className="outline" disabled={busy} onClick={() => {
            update(undefined); setError('');
          }}>放弃更改</button>}
          <button type="button" className="primary" onClick={save} disabled={!!problem || !draft || busy}>
            <Save size={16}/>{busy ? '正在保存…' : '保存设置'}
          </button>
        </div>
      </div>
    </>}
    {(tab === 'users' || tab === 'comments') && <Moderation key={tab} kind={tab} api={api} registration={saved.registration}/>}
    {tab === 'stats' && <Stats api={api} enabled={saved.stats}/>}
  </div>;
}
