import { useLayoutEffect, useRef, useState } from 'react';
import { Check, MailCheck, Save, Send } from 'lucide-react';
import { Client, errorText, RequestError } from '../api';
import { AdminSelect } from './admin-select';
import { focusJumpTarget } from './jump-focus';
import { useData } from './manage';
import { useUnsavedChanges } from './unsaved';

type Provider = 'smtp' | 'baota' | 'environment';
type Profile = {
  revision: string; configured: boolean; environmentConfigured: boolean; hasPassword: boolean;
  provider: Provider; from?: string; endpoint?: string;
  host?: string; port?: number; security?: string; username?: string;
};

const services = { smtp: 'SMTP', baota: '宝塔发件 API', environment: '服务端环境变量' };
const encryption = [
  { value: 'tls', label: 'SSL/TLS', port: '465' },
  { value: 'starttls', label: 'STARTTLS', port: '587' },
  { value: 'plain', label: '不加密（仅本机）', port: '25' },
];
function draft(profile: Profile) {
  return {
    provider: profile.configured ? profile.provider : 'smtp' as Provider,
    from: profile.from ?? '', endpoint: profile.endpoint ?? '', password: '',
    host: profile.host ?? '', port: String(profile.port ?? 465), security: profile.security ?? 'tls',
    username: profile.username ?? '',
  };
}

type Props = { api: Client; jump?: { field: string } };
export function MailSettings({ api, jump }: Props) {
  const { data, status, set, reload } = useData<Profile>(api, '/api/admin/community/mail');
  return <>{status}{data && <MailForm key={data.revision} api={api} saved={data}
    jump={jump} onSave={set} reload={reload}/>}</>;
}

function MailForm({ api, saved, jump, onSave, reload }: Props & {
  saved: Profile; onSave: (profile: Profile) => void; reload: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const recipient = useRef<HTMLInputElement>(null);
  const original = draft(saved);
  const [values, setValues] = useState(original);
  const [busy, setBusy] = useState<'test' | 'save'>();
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const { provider, from, endpoint, host, port, security, username, password } = values;
  const smtp = provider === 'smtp';
  const env = provider === 'environment';
  const local = smtp && security === 'plain';
  const canReuse = saved.hasPassword && provider === saved.provider && from.trim() === saved.from &&
    (smtp ? host.trim().toLowerCase() === saved.host && Number(port) === saved.port &&
      security === saved.security && username.trim() === saved.username : endpoint.trim() === saved.endpoint);
  const dirty = (Object.keys(values) as (keyof typeof values)[]).some(key => values[key] !== original[key]);
  const locked = !!busy || conflict;
  const canTest = !env || saved.environmentConfigured;
  useUnsavedChanges(dirty);

  useLayoutEffect(() => {
    if (!jump) return;
    const target = jump.field === 'mailTest' ? recipient.current : form.current?.querySelector<HTMLElement>('#mail-provider');
    if (target) focusJumpTarget(target);
  }, [jump]);

  function update(fields: Partial<typeof values>) {
    setValues({ ...values, ...fields });
    setResult('');
    if (!conflict) setError('');
  }

  async function submit(action: 'save' | 'test') {
    if (locked || !form.current?.reportValidity()) return;
    if (action === 'test' && !recipient.current?.reportValidity()) return;
    if (action === 'save' && saved.provider !== 'environment' && provider !== saved.provider &&
        !confirm('切换后会清除已保存的' + services[saved.provider] + '配置，确认继续？')) return;
    const payload = {
      revision: saved.revision, provider,
      ...(!env && { from: from.trim(), password }),
      ...(smtp && { host: host.trim(), port: Number(port), security, username: username.trim() }),
      ...(provider === 'baota' && { endpoint: endpoint.trim() }),
    };
    setBusy(action);
    setError('');
    setResult('');
    try {
      if (action === 'test') {
        await api.save('community/mail/test', { ...payload, to: recipient.current?.value.trim() }, 'POST');
        setResult('发件服务已接受测试邮件，请检查收件箱。');
      } else {
        onSave(await api.save<Profile>('community/mail', payload));
      }
    } catch (err) {
      setError(errorText(err));
      setConflict(err instanceof RequestError && err.status === 409);
    } finally { setBusy(undefined); }
  }

  return <section className="sheet settings mail-settings" aria-label="邮件发件设置">
    <header className="manage-head">
      <h2><Send size={17}/>发件服务</h2>
      <span className={saved.configured ? 'status published' : 'status'}>
        {saved.configured ? services[saved.provider] + ' 使用中' : '未配置'}
      </span>
    </header>
    <form id="mail-sender" ref={form} onSubmit={event => { event.preventDefault(); void submit('save'); }}>
      <fieldset disabled={locked}>
        <div className="pair">
          <label htmlFor="mail-provider">发件方式
            <AdminSelect id="mail-provider" value={provider} disabled={locked} options={[
              { value: 'smtp', label: 'SMTP 邮件服务' },
              { value: 'baota', label: services.baota },
              { value: 'environment', label: saved.environmentConfigured ? services.environment : '不配置发件服务' },
            ]} onValueChange={next => update({ ...original, provider: next as Provider, from: values.from, password: '' })}/>
          </label>
          {!env && <label>发件邮箱
            <input type="email" required maxLength={254} autoComplete="off" placeholder="blog@example.com"
              value={from} onChange={event => update({ from: event.target.value })}/>
          </label>}
        </div>
        {smtp && <>
          <div className="mail-server">
            <label>SMTP 服务器
              <input required placeholder="smtp.example.com" maxLength={253} value={host}
                onChange={event => update({ host: event.target.value })}/>
            </label>
            <label htmlFor="mail-security">加密方式
              <AdminSelect id="mail-security" options={encryption} value={security} disabled={locked}
                onValueChange={next => update({ security: next,
                  port: encryption.some(item => item.port === port) ? encryption.find(item => item.value === next)!.port : port,
                  ...(next === 'plain' && { username: '', password: '' }) })}/>
            </label>
            <label>端口
              <input type="number" inputMode="numeric" min={1} max={65535} required value={port}
                onChange={event => update({ port: event.target.value })}/>
            </label>
          </div>
          {local && <small>明文只支持免认证的本机中继，请填写 localhost、127.0.0.1 或 ::1。</small>}
        </>}
        {env ? <small>{saved.environmentConfigured
          ? '使用部署时设置的邮件接口，发件地址和密钥由服务端管理。'
          : '保存后清除后台发件配置。若已开启邮件订阅，请先暂停订阅。'}</small> :
          !local && <>
            <div className="pair">
              {smtp ? <label>SMTP 用户名
                <input value={username} autoComplete="off" maxLength={320} required={!!password}
                  placeholder="通常为发件邮箱" onChange={event => update({ username: event.target.value })}/>
              </label> : <label>宝塔发件 API 地址
                <input type="url" required maxLength={2048} value={endpoint} autoComplete="off"
                  placeholder="https://mail.example.com:8888/mail_sys/send_mail_http.json"
                  onChange={event => update({ endpoint: event.target.value })}/>
              </label>}
              <label>{smtp ? '密码或授权码' : '宝塔邮局邮箱密码'}
                <input type="password" autoComplete="new-password" maxLength={4096}
                  value={password} required={!canReuse && (!smtp || !!username.trim())}
                  placeholder={canReuse ? '已设置，留空沿用' : smtp ? '填写邮箱密码或授权码' : '填写发件邮箱的密码'}
                  onChange={event => update({ password: event.target.value })}/>
              </label>
            </div>
            <small>{smtp ? '如服务商要求授权码，请用授权码登录。免认证中继可将用户名和密码同时留空。' :
              '填写宝塔邮局的 HTTPS 发件地址。只填面板域名和端口时，将自动补上 /mail_sys/send_mail_http.json。'}</small>
          </>}
      </fieldset>
    </form>
    {canTest && <form className="mail-test" onSubmit={event => { event.preventDefault(); void submit('test'); }}>
      <label>测试收件邮箱
        <input ref={recipient} type="email" disabled={locked} required autoComplete="off"
          placeholder="输入用于接收测试邮件的地址" maxLength={254}
          onChange={() => { setResult(''); setError(''); }}/>
      </label>
      <button className="outline" disabled={locked}><MailCheck size={16}/>{busy === 'test' ? '正在发送…' : '发送测试邮件'}</button>
      <small>使用当前填写的配置试发一封邮件，不保存设置，也不会通知订阅者。</small>
      {result && <p role="status">{result}</p>}
    </form>}
    {error && <p role="alert">{error}</p>}
    <footer className="manage-actions">
      <span className="muted">{dirty ? '未保存' : saved.configured ? <><Check size={15}/>已生效</> : '用于订阅确认和新文章通知'}</span>
      {conflict ? <button type="button" className="outline" onClick={() => {
        if (confirm('放弃当前修改并读取最新发件设置？')) reload();
      }}>读取最新设置</button> :
        <button type="submit" form="mail-sender" className="primary" disabled={locked || !dirty || (!saved.configured && env)}>
          <Save size={15}/>{busy === 'save' ? '保存中…' : '保存设置'}
        </button>}
    </footer>
  </section>;
}
