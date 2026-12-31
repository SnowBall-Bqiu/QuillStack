import { NewsletterSettings } from './newsletter';
import { MailSettings } from './mail-settings';
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { Check, Database, Images, Save, Mail, Send } from 'lucide-react';
import { Client, errorText, RequestError } from '../api';
import { Cache, useData } from './manage';
import { FormatPicker } from './format-picker';
import { mediaRulesPath, sizeUnits, uploadSize, type MediaRules } from './media-upload';
import { focusJumpTarget } from './jump-focus';
import { AdminRouting, useAdminTab } from './routing';
import { AdminTabs } from './tabs';
import { useUnsavedChanges } from './unsaved';
import './preferences.css';

type Props = { api: Client; jump?: { field: string } };
const panels = [
  { id: 'media', label: '媒体库设置', content: <><Images size={15}/>媒体库设置</> },
  { id: 'cache', label: '缓存与存储', content: <><Database size={15}/>缓存与存储</> },
  { id: 'newsletter', label: '邮件订阅', content: <><Mail size={15}/>邮件订阅</> },
  { id: 'mail', label: '发件设置', content: <><Send size={15}/>发件设置</> },
] as const;
const units = [{ id: 'KB', label: 'KB' }, { id: 'MB', label: 'MB' }] as const;
type Unit = keyof typeof sizeUnits;

export function Preferences({ api, jump }: Props) {
  const [tab, select] = useAdminTab(panels);
  const router = useContext(AdminRouting)!;
  return <div className="preferences">
    <div className="title-row"><h1>首选项</h1></div>
    <AdminTabs label="首选项板块" options={panels} value={tab}
      onChange={id => { if (id !== tab && router.mayLeave()) select(id); }}/>
    {tab === 'media' && <MediaPreferences api={api} jump={jump}/>}
    {tab === 'cache' && <Cache api={api} jump={jump}/>}
    {tab === 'newsletter' && <NewsletterSettings api={api} openMail={() => select('mail')}/>}
    {tab === 'mail' && <MailSettings api={api} jump={jump}/>}
  </div>;
}

function MediaPreferences({ api, jump }: Props) {
  const { data, set, status, reload } = useData<MediaRules>(api, mediaRulesPath);
  return <>{status}{data && <MediaForm key={data.revision} api={api} jump={jump} saved={data}
    reload={reload} onSaved={set}/>}</>;
}

function MediaForm({ api, jump, saved, reload, onSaved }: Props & {
  saved: MediaRules; reload: () => void; onSaved: (value: MediaRules) => void;
}) {
  const [formats, setFormats] = useState(saved.formats);
  const [unit, setUnit] = useState<Unit>(saved.maxBytes < sizeUnits.MB ? 'KB' : 'MB');
  const [size, setSize] = useState(String(saved.maxBytes / sizeUnits[unit]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const maxBytes = Math.round(Number(size) * sizeUnits[unit]);
  const dirty = maxBytes !== saved.maxBytes || formats.length !== saved.formats.length
    || formats.some(id => !saved.formats.includes(id));
  useUnsavedChanges(dirty);
  const problem = !formats.length ? '请至少选择一种文件格式。' :
    !Number.isSafeInteger(maxBytes) || maxBytes < sizeUnits.KB || (maxBytes > saved.limitBytes && maxBytes !== saved.maxBytes)
      ? '单个文件大小上限应在 1 KB 到 ' + uploadSize(saved.limitBytes) + ' 之间。' : '';

  useLayoutEffect(() => {
    if (!jump) return;
    const field = form.current?.querySelector<HTMLElement>('[name="' + jump.field + '"]');
    if (field) focusJumpTarget(field);
  }, [jump]);

  async function save() {
    if (busy || conflict || !dirty || problem) return;
    setBusy(true);
    setError('');
    try {
      const next = await api.save<MediaRules>('preferences/media', { revision: saved.revision, formats, maxBytes });
      onSaved(next);
    } catch (err) {
      setError(errorText(err));
      setConflict(err instanceof RequestError && err.status === 409);
    } finally { setBusy(false); }
  }

  return <form className="sheet media-rules" ref={form} noValidate
    onSubmit={e => { e.preventDefault(); void save(); }} onChange={() => { if (!conflict) setError(''); }}>
    <header>
      <h2>文件上传</h2>
      <p className="muted">适用于媒体库和编辑器中的新上传，不影响已有文件。</p>
    </header>
    <fieldset disabled={busy}>
      <legend>允许上传的格式</legend>
      <FormatPicker options={saved.availableFormats} blockedExtensions={saved.blockedExtensions ?? []}
        value={formats} onChange={setFormats} disabled={busy}/>
      <small>可粘贴多个后缀，用逗号或空格分隔。自定义后缀按附件下载。</small>
    </fieldset>
    <div>
      <label htmlFor="media-limit">单个文件大小上限</label>
      <div className="media-limit">
        <input id="media-limit" name="mediaSize" type="number" inputMode="decimal" step="any" required disabled={busy}
          value={size} min={sizeUnits.KB / sizeUnits[unit]} max={saved.limitBytes / sizeUnits[unit]}
          onChange={event => setSize(event.target.value)}/>
        <AdminTabs label="大小单位" value={unit} options={units} disabled={busy} onChange={next => {
          if (size) setSize(String(maxBytes / sizeUnits[next]));
          setUnit(next);
        }}/>
      </div>
      <small>可设置 1 KB 至 {uploadSize(saved.limitBytes)}。1 MB = 1000 KB，切换单位时自动换算。</small>
      {saved.maxBytes > saved.limitBytes && <small>已保留之前的上限 {uploadSize(saved.maxBytes)}，修改大小时请使用上述范围。</small>}
    </div>
    {(error || problem) && <p role="alert">{error || problem}</p>}
    <footer className="manage-actions">
      <span role="status" className="muted">{dirty ? '未保存' : <><Check size={15}/>已生效</>}</span>
      {conflict ? <button type="button" className="outline" onClick={() => {
        if (confirm('放弃当前修改并读取最新设置？')) reload();
      }}>读取最新设置</button> :
        <button type="submit" className="primary" disabled={!dirty || busy || !!problem}>
          <Save size={15}/>{busy ? '保存中…' : '保存设置'}
        </button>}
    </footer>
  </form>;
}
