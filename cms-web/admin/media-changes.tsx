import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Pencil, Trash2 } from 'lucide-react';
import type { SiteSettings } from '@/lib/types';
import { errorText, RequestError, type Client } from '../api';
import { deleteSelected, mediaName, nameParts, planRename } from './media-operations';
import type { Asset } from './media-preview';
import { mediaPath } from './media-upload';

export type MediaChange = { action: 'rename' | 'delete'; items: Asset[] };
type Report = Awaited<ReturnType<typeof deleteSelected>>;
type RenameResult = { items: { path: string; url: string; name: string }[]; settings?: SiteSettings };

export function MediaChanges({ api, change, close, refresh, renamed, removed }: {
  api: Client; change: MediaChange; close: () => void; refresh: () => void;
  renamed: (result: RenameResult, count: number) => void; removed: (result: Report) => void;
}) {
  const { items, action } = change;
  const deleting = action === 'delete';
  const bulk = items.length > 1;
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController>();
  const first = nameParts(items[0]);
  const [text, setText] = useState(bulk ? '' : first.stem);
  const [start, setStart] = useState('1');
  const [done, progress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [report, setReport] = useState<Report>();
  const plan = deleting ? null : planRename(items, text, Number(start));

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    input.current?.select();
    return () => { request.current?.abort(); modal.close(); };
  }, []);

  async function submit() {
    if (busy || stale || report || (plan && (plan.error || !plan.changed))) return;
    setError('');
    setBusy(true);
    try {
      if (!plan) {
        const ctrl = new AbortController();
        request.current = ctrl;
        const result = await deleteSelected(api, items, progress, ctrl.signal);
        if (ctrl.signal.aborted) return;
        removed(result);
        if (result.failures.length) {
          setReport(result);
          return;
        }
      } else {
        // Only the server assigns the URL. Keep it separate from the preview.
        const result = await api.save<RenameResult>('media/library', {
          items: plan.items.map(({ path, previousName, name }) => ({ path, previousName, name })),
        });
        renamed(result, plan.changed);
      }
      close();
    } catch (err) {
      setError(errorText(err));
      setStale(err instanceof RequestError && (err.status === 404 || (err.status === 409 && err.message.includes('刷新'))));
    } finally { setBusy(false); }
  }

  return <dialog className="manage-dialog media-changes" ref={dialog} aria-labelledby="media-changes-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <h2 id="media-changes-title">
        {report ? '删除结果' : deleting ? '删除所选文件' : bulk ? '批量重命名' : '重命名文件'}
      </h2>
      {report ? <>
        <p>已删除 {report.deleted.size} 个，{report.failures.length} 个未能删除{report.remaining ? '，另有 ' + report.remaining + ' 个未处理' : ''}。</p>
        <ul className="media-change-list">
          {report.failures.map(({ item, reason }) => <li key={item.url}>
            <strong>{mediaName(item)}</strong><small>{reason}</small>
          </li>)}
        </ul>
        <footer><button type="button" className="primary" onClick={close}>完成</button></footer>
      </> : <>
        {deleting ? <>
          <p>确定永久删除这 {items.length} 个文件吗？操作无法撤销。仍被站点、文章、页面或草稿引用的文件将保留。</p>
          <ul className="media-change-list">
            {items.map(item => <li key={item.url}><strong>{mediaName(item)}</strong><small>{mediaPath(item.url)}</small></li>)}
          </ul>
        </> : <>
          <p>新名称会出现在文件网址中，文章和站点设置里的引用会同步更新。公开文件的旧网址会跳转到新网址。</p>
          <div className="media-change-fields">
            <label>{bulk ? '名称前缀' : '文件名'}
              <span className="media-name-input">
                <input ref={input} required maxLength={255} value={text} disabled={busy || stale}
                  placeholder={bulk ? '例如 旅行日记' : '输入新名称'} autoComplete="off"
                  onChange={event => { setText(event.target.value); setError(''); }}/>
                {!bulk && (text.trim() === first.stem || !text.trim().toLowerCase().endsWith(first.suffix.toLowerCase())) &&
                  <span aria-hidden="true">{first.suffix}</span>}
              </span>
            </label>
            {bulk && <label>起始编号
              <input type="number" min="1" max="999999" step="1" required value={start} disabled={busy || stale}
                onChange={event => { setStart(event.target.value); setError(''); }}/>
            </label>}
          </div>
          {bulk && <small>按当前列表顺序编号，共 {items.length} 个文件。</small>}
          {plan && !plan.error && <ul className="media-change-list" aria-label="重命名预览">
            {plan.items.map(item => <li key={item.path} className="media-name-pair">
              <div><span>{item.previousName}</span><code>{mediaPath(item.path)}</code></div>
              <ArrowRight size={14} aria-label="改为"/>
              <div><strong>{item.name}</strong><code>{mediaPath(item.url)}</code></div>
            </li>)}
          </ul>}
          {plan?.error && text && <p role="alert">{plan.error}</p>}
        </>}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" className="outline" disabled={busy} onClick={close}>取消</button>
          {stale ? <button type="button" className="primary" onClick={() => { refresh(); close(); }}>刷新列表</button> :
            deleting ? <button type="submit" className="primary media-confirm-delete" disabled={busy}>
              <Trash2 size={15}/>{busy ? '正在删除 ' + done + ' / ' + items.length : '确认删除'}
            </button> : <button type="submit" className="primary" disabled={busy || !!plan?.error || !plan?.changed}>
              {bulk ? <Pencil size={15}/> : <Check size={15}/>}{busy ? '保存中…' : '确认重命名'}
            </button>}
        </footer>
      </>}
    </form>
  </dialog>;
}
