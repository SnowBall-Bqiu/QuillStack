import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Cloud, Download, HardDrive, PlugZap, RefreshCw, Save } from 'lucide-react';
import { type Client, errorText, RequestError } from '../api';
import { focusJumpTarget } from './jump-focus';
import { useAdminTab } from './routing';
import { AdminTabs } from './tabs';
import { AdminSelect } from './admin-select';
import { useUnsavedChanges } from './unsaved';
import { canReuseKey, fileSize, profileFields, storageTarget, validCdnUrl, type Profile, type StorageSettings } from './storage-fields';

const modes = [
  { id: 'local', label: '本地目录', content: <><HardDrive size={15}/>本地目录</> },
  { id: 's3', label: 'S3 兼容存储', content: <><Cloud size={15}/>S3 兼容存储</> },
] as const;

function preferredProfile(settings: StorageSettings): Profile | undefined {
  return settings.profiles.find(profile => profile.id === settings.profileId) ?? settings.profiles[0];
}

function profileLabel(profile: Profile) {
  const folder = profile.prefix ? '/' + profile.prefix : '';
  const style = profile.pathStyle ? '路径式' : '虚拟主机式';
  return profile.bucket + folder + ' · ' + profile.endpoint + ' · ' + style;
}

export function MediaStorage({ api, settings, onSaved, jump }: {
  api: Client;
  settings: StorageSettings;
  onSaved: (settings: StorageSettings) => void;
  jump?: { field: string };
}) {
  const [tab, selectTab, replaceTab] = useAdminTab(modes, 'storage', settings.mode);
  const [profile, selectProfile] = useState(() => preferredProfile(settings));
  const [fields, setFields] = useState(() => profileFields(profile));
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'reload' | 'migrate'>();
  const [migrate, setMigrate] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const handled = useRef<typeof jump>();
  const mounted = useRef(false);

  const { migration, remoteCount, remoteBytes } = settings;
  const locked = !!busy || migration.running;
  const reuseKey = canReuseKey(fields, profile);
  const original = profileFields(profile);
  const edited = secret !== '' || (Object.keys(original) as (keyof typeof original)[]).some(key => fields[key] !== original[key]);
  const active = settings.mode === tab && (tab === 'local' || profile?.id === settings.profileId && !edited);
  useUnsavedChanges(edited);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Returning through history must not silently opt the owner into a move.
  useEffect(() => { setMigrate(false); }, [tab]);

  useEffect(() => {
    if (!migration.running) return;
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      try {
        const next = await api.get<StorageSettings>('/api/admin/media/storage', controller.signal);
        if (controller.signal.aborted) return;
        onSaved(next);
        setError('');
        if (!next.migration.running) {
          loadProfile(preferredProfile(next));
          return;
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setError('进度暂时无法刷新，正在重试。' + errorText(err));
      }
      timer = window.setTimeout(poll, 2000);
    }
    timer = window.setTimeout(poll, 1000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api, migration.running, onSaved]);

  useLayoutEffect(() => {
    if (migration.running && tab !== 'local') {
      replaceTab('local');
      return;
    }
    if (!jump || jump === handled.current || busy) return;
    const isS3 = !migration.running && jump.field.startsWith('s3');
    const targetTab = isS3 ? 's3' : jump.field === 'localDirectory' ? 'local' : undefined;
    if (targetTab && targetTab !== tab) {
      replaceTab(targetTab);
      return;
    }
    const target = isS3 ? form.current?.querySelector<HTMLElement>(`[data-jump="${jump.field}"],[name="${jump.field}"]`)
      : jump.field !== 'enabled' && jump.field !== 'cacheStorage' ? heading.current : null;
    if (target) {
      handled.current = jump;
      focusJumpTarget(target);
    }
  }, [jump, tab, replaceTab, busy, migration.running]);

  function loadProfile(next?: Profile) {
    selectProfile(next);
    setFields(profileFields(next));
    setSecret('');
  }

  function clearMessages() {
    setMessage('');
    if (!conflict) setError('');
  }

  function confirmDiscard() {
    return !edited || confirm('放弃尚未保存的 S3 配置？');
  }

  async function perform(action: 'save' | 'test' | 'reload' | 'migrate') {
    if (locked) return;
    if ((action === 'reload' || tab === 'local') && !confirmDiscard()) return;
    if (action !== 'reload' && !form.current?.reportValidity()) return;
    setBusy(action);
    clearMessages();
    try {
      const target = storageTarget(tab, fields, secret, migrate);
      if (action === 'test') {
        await api.save('media/storage/test', target, 'POST');
        setMessage('S3 测试通过，可写入、读取和删除对象。');
        return;
      }
      let next: StorageSettings;
      if (action === 'reload') {
        next = await api.get('/api/admin/media/storage');
      } else if (action === 'migrate') {
        next = await api.save('media/storage/migrate', { revision: settings.revision }, 'POST');
      } else {
        next = await api.save('media/storage', { mode: tab, revision: settings.revision, ...target });
      }
      // A slow connection test can finish after navigation to another workspace.
      if (!mounted.current) return;
      onSaved(next);
      loadProfile(preferredProfile(next));
      setConflict(false);
      setError('');
      setMigrate(false);
      replaceTab(next.mode);
      if (action === 'reload') setMessage('已读取最新配置。');
      if (action === 'save' && !next.migration.running) setMessage('存储设置已保存。');
    } catch (err) {
      if (err instanceof RequestError && err.status === 409) setConflict(true);
      setError(errorText(err));
    } finally {
      setBusy(undefined);
    }
  }

  return <form className="sheet manage-panel media-storage" ref={form} autoComplete="off"
    onChange={clearMessages} onSubmit={event => {
      event.preventDefault();
      if (!active && !conflict) void perform('save');
    }}>
    <div className="manage-head">
      <h2 ref={heading} tabIndex={-1}>媒体存储 <span className="status published">
        {settings.mode === 's3' ? 'S3 使用中' : '本地使用中'}
      </span></h2>
      <AdminTabs label="媒体存储方式" options={modes} value={tab} disabled={locked}
        onChange={next => { clearMessages(); selectTab(next); }}/>
    </div>
    <p className="muted">切换后，新上传和导入的文件会写入所选位置。已有文件默认从原位置读取。</p>
    {tab === 'local' ? <>
      <dl>
        <div><dt>本地目录</dt><dd><code>{settings.directory}</code></dd></div>
        <div><dt>部署环境变量</dt><dd><code>CMS_MEDIA_DIR</code></dd></div>
      </dl>
      {(remoteCount > 0 || migration.total > 0 || migration.running || migration.error) &&
        <div className="storage-transfer">
          <div className="manage-head">
            <strong>仍由 S3 提供的文件</strong>
            <span>{remoteCount} 个 · {fileSize(remoteBytes)}</span>
          </div>
          {migration.running && <div role="status" className="storage-progress">
            <span>正在迁回本地，已处理 {migration.completed + migration.failed} / {migration.total} 个文件</span>
            <progress aria-label="迁回进度" value={migration.completed + migration.failed} max={migration.total || 1}/>
          </div>}
          {!migration.running && migration.completed > 0 && <p role="status">已迁回 {migration.completed} 个文件。</p>}
          {!migration.running && (migration.failed > 0 || migration.error) && <p role="alert">
            {migration.failed > 0 && migration.failed + ' 个文件迁回失败。'}{migration.error}
          </p>}
          {settings.mode === 's3' && remoteCount > 0 && <label className="inline-field">
            <input type="checkbox" disabled={locked} checked={migrate} onChange={event => setMigrate(event.target.checked)}/>
            同时迁回所有 S3 文件
          </label>}
          <small>迁回后文件链接不变，S3 原件会保留。</small>
          {settings.mode === 'local' && remoteCount > 0 && !migration.running && !conflict &&
            <button type="button" className="outline" disabled={locked} onClick={() => void perform('migrate')}>
              <Download size={15}/>{busy === 'migrate' ? '正在启动…' :
                migration.failed || migration.error ? '重试迁回剩余文件' : '全部迁回本地'}
            </button>}
        </div>}
    </> : <fieldset disabled={locked} className="storage-fields">
      {settings.profiles.length > 0 && <label>存储配置
        <AdminSelect aria-label="存储配置" value={profile?.id ?? ''} onValueChange={id => {
          if (confirmDiscard()) loadProfile(settings.profiles.find(item => item.id === id));
        }} options={[...settings.profiles.map(item => ({
          value:item.id,label:(settings.mode === 's3' && item.id === settings.profileId ? '使用中 · ' : '') + profileLabel(item),
        })),{value:'',label:'添加新配置'}]}/>
      </label>}
      <label>服务端点（Endpoint）
        <input name="s3Endpoint" type="url" required spellCheck={false} placeholder="https://s3.example.com"
          value={fields.endpoint} onChange={event => setFields({...fields, endpoint: event.target.value.trim()})}/>
        <small>填写协议、主机名和可选端口，存储桶单独填写。</small>
      </label>
      <label>CDN 加速地址（可选）
        <input name="s3CdnUrl" type="url" spellCheck={false} autoCapitalize="none" placeholder="https://cdn.example.com"
          value={fields.cdnUrl} onChange={event => setFields({...fields, cdnUrl: event.target.value.trim()})}
          ref={input => input?.setCustomValidity(validCdnUrl(fields.cdnUrl) ? '' : '请填写不含账号、密码、查询参数或片段的 HTTP(S) 地址。')}/>
        <small>仅加速公开图片。填写指向存储桶根目录的地址，系统会自动拼接对象前缀。留空关闭。</small>
      </label>
      <div className="pair">
        <label>存储桶（Bucket）
          <input name="s3Bucket" required spellCheck={false} placeholder="blog-media"
            value={fields.bucket} onChange={event => setFields({...fields, bucket: event.target.value.trim()})}/>
        </label>
        <label>区域（Region）
          <input name="s3Region" required spellCheck={false} placeholder="us-east-1 或 auto"
            value={fields.region} onChange={event => setFields({...fields, region: event.target.value.trim()})}/>
        </label>
        <label>对象前缀（可选）
          <input name="s3Prefix" spellCheck={false} placeholder="例如 blog/images"
            value={fields.prefix} onChange={event => setFields({...fields, prefix: event.target.value})}/>
        </label>
        <label>寻址方式
          <AdminSelect aria-label="寻址方式" name="s3PathStyle" value={fields.pathStyle ? 'path' : 'host'}
            onValueChange={mode => setFields({...fields, pathStyle: mode === 'path'})}
            options={[{value:'path',label:'路径式（Path-style）'},{value:'host',label:'虚拟主机式（Virtual-hosted）'}]}/>
        </label>
      </div>
      <div className="pair storage-credentials">
        <label>Access Key ID
          <input name="s3AccessKeyId" required spellCheck={false} autoCapitalize="none"
            value={fields.accessKeyId} onChange={event => setFields({...fields, accessKeyId: event.target.value.trim()})}/>
        </label>
        <label>Secret Access Key
          <input name="s3Secret" required={!reuseKey} type="password" autoComplete="new-password"
            placeholder={reuseKey ? '已配置，留空沿用现有密钥' : '填写访问密钥'}
            value={secret} onChange={event => setSecret(event.target.value)}/>
        </label>
      </div>
      <small>测试和保存都会临时写入、读取并删除一个测试对象。</small>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
    {!migration.running && (tab === 's3' || !active || message || conflict || edited) && <div className="storage-actions">
      {conflict ? <button type="button" className="outline" disabled={!!busy} onClick={() => void perform('reload')}>
        <RefreshCw size={15}/>{busy === 'reload' ? '正在读取…' : '重新读取配置'}
      </button> : <>
        {message ? <span role="status"><Check size={15}/>{message}</span>
          : edited && <small>S3 配置未保存</small>}
        <div className="tools">
          {tab === 's3' && <button type="button" className="outline" disabled={!!busy} onClick={() => void perform('test')}>
            <PlugZap size={15}/>{busy === 'test' ? '测试中…' : '测试连接'}
          </button>}
          {!active && <button type="submit" className="primary" disabled={!!busy}>
            <Save size={15}/>{busy === 'save' ? '正在保存…' :
              tab === 's3' ? '保存并启用 S3' : migrate ? '切换并迁回' : '切换到本地'}
          </button>}
        </div>
      </>}
    </div>}
  </form>;
}
