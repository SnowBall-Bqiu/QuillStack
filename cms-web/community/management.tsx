import { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy, RotateCw } from 'lucide-react';
import { Client, errorText } from '../api';
import { AdminTabs } from '../admin/tabs';
import { AdminSelect } from '../admin/admin-select';
import { useAdminTab } from '../admin/routing';
import type { Kind, Settings, User } from './rules';
import './stats.css';

export function useManagementData<T>(api: Client, path: string) {
  const [value, set] = useState<T>();
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const reload = () => refresh(v => v + 1);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    set(undefined);
    setError('');
    api.get<T>('/api/admin/community/' + path, signal)
      .then(data => { if (!signal.aborted) set(data); })
      .catch(e => { if (!signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [api, path, revision]);
  const waiting = !value && (error ? <div className="ip-inline">
    <p role="alert">{error}</p><button type="button" className="outline" onClick={reload}>重试</button>
  </div> : <p role="status">正在加载…</p>);
  return { value, set, reload, waiting };
}

type Invitation = { code: string; expiresAt: string };
function Invitations({ api }: { api: Client }) {
  const [invite, setInvite] = useState<Invitation>();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create() {
    if (invite && !confirm('当前邀请码仅显示一次，请先保存。继续生成新的邀请码？')) return;
    setBusy(true);
    setError('');
    setCopied(false);
    try { setInvite(await api.save<Invitation>('community/invites', {}, 'POST')); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function copy() {
    if (!invite) return;
    setError('');
    try { await navigator.clipboard.writeText(invite.code); setCopied(true); }
    catch { setError('无法访问剪贴板，请手动复制邀请码。'); }
  }
  return <div className="ip-block sheet">
    <div className="ip-inline ip-heading"><h2>邀请读者</h2>
      <button type="button" className="outline" disabled={busy} onClick={create}>生成邀请码</button>
    </div>
    <p className="muted">每个邀请码只能使用一次。请将邀请码单独交给受邀人，离开本页后无法再次查看。</p>
    {invite && <>
      <div className="ip-inline">
        <code className="select-all">{invite.code}</code>
        <button type="button" className="outline" onClick={copy}>
          {copied ? <Check size={15}/> : <Copy size={15}/>}{copied ? '已复制' : '复制邀请码'}
        </button>
      </div>
      <small>到期时间为 {new Date(invite.expiresAt).toLocaleString()}</small>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

const userStates = { pending: '待审核', active: '已启用', disabled: '已停用', rejected: '已拒绝' };
const commentStates = { pending: '待审核', approved: '已公开', rejected: '已拒绝' };
const pageSize = 15;
type Reader = User & { createdAt: string; status: keyof typeof userStates };
type Comment = {
  id: string; kind: Kind; targetId: string; title?: string;
  author: string; isGuest: boolean; body: string; createdAt: string; parentId?: string;
  status: keyof typeof commentStates;
};

function label(kind: Kind, id: string, title?: string) {
  return (kind === 'article' ? '文章' : '独立页') + ' · ' + (title || id);
}

export function Moderation({ api, kind, registration }: {
  api: Client; kind: 'users' | 'comments'; registration: Settings['registration'];
}) {
  const users = kind === 'users';
  const states = users ? userStates : commentStates;
  const [filter, setFilter] = useState('pending');
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ status: filter, page: String(page), pageSize: String(pageSize) });
  const { value, waiting, reload } = useManagementData<{ items: (Reader | Comment)[]; total: number }>(api, kind + '?' + query);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, notify] = useState('');
  const total = value?.total || 0;
  async function change(id: string, status: string, verb: string, expectedStatus: string) {
    if (busy) return;
    if (status === 'deleted' && !confirm('永久删除这条评论？删除后无法恢复。')) return;
    if (status === 'disabled' && !confirm('停用这位读者？所有登录会话都会失效。')) return;
    setBusy(true);
    setError('');
    notify('');
    try {
      await api.save('community/' + kind + '/' + encodeURIComponent(id), { status, expectedStatus });
      notify((users ? '读者' : '评论') + '已' + verb + '。');
      if ((filter !== 'all' || status === 'deleted') && value?.items.length === 1 && page > 1) setPage(page - 1);
      else reload();
    } catch (e) { setError(errorText(e)); reload(); }
    finally { setBusy(false); }
  }
  function actions(item: Reader | Comment) {
    const button = (state: string, text: string, primary = false) =>
      <button className={primary ? 'primary' : 'outline'} type="button" disabled={busy}
        onClick={() => change(item.id, state, text, item.status)}>{text}</button>;
    return <div className="ip-inline">
      {'username' in item ? <>
        {item.status !== 'active' && button('active', item.status === 'disabled' ? '启用' : '批准', true)}
        {item.status === 'pending' && button('rejected', '拒绝')}
        {item.status === 'active' && button('disabled', '停用')}
      </> : <>
        {item.status !== 'approved' && button('approved', '批准', true)}
        {item.status !== 'rejected' && button('rejected', '拒绝')}
        {button('deleted', '删除')}
      </>}
    </div>;
  }
  return <>
    {users && registration === 'invite' && <Invitations api={api}/>}
    <div className="ip-inline">
      <h2>{users ? '读者管理' : '评论管理'}</h2>
      <div className="ip-inline">
        <AdminSelect className="ip-filter" aria-label={users ? '读者状态' : '评论状态'} value={filter} disabled={busy}
          onValueChange={next => { setPage(1); setFilter(next); setError(''); notify(''); }}
          options={[...Object.entries(states).map(([value, label]) => ({value,label})),{value:'all',label:'全部状态'}]}/>
        <button type="button" className="outline" disabled={busy} onClick={reload}><RotateCw size={15}/>刷新</button>
      </div>
    </div>
    {users && <p className="muted">批准注册后，读者即可登录。评论是否免审仍由评论规则决定。</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {waiting}
    {value && <>
      {!value.items.length ? <p className="sheet empty">没有符合条件的{users ? '读者' : '评论'}</p> :
        <div className="sheet">{value.items.map(item =>
          <div className="ip-record" key={item.id}>
            <div>
              <div className="ip-inline">
                <strong>{'username' in item ? item.displayName : item.author}</strong>
                {'username' in item ? <span className="muted">@{item.username}</span>
                  : <span className="muted">{item.isGuest ? '访客' : '已登录'}</span>}
                <span className="status" data-state={item.status}>{'username' in item ? userStates[item.status] : commentStates[item.status]}</span>
                <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
              </div>
              {'body' in item && <>
                <p className="whitespace-pre-wrap py-2">{item.body}</p>
                <small>{label(item.kind, item.targetId, item.title)}{item.parentId && ' · 回复评论'}</small>
              </>}
            </div>
            {actions(item)}
          </div>)}</div>}
      <div className="pager">
        <span>共 {total} 项</span>
        <button className="outline" aria-label="上一页" disabled={busy || page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16}/></button>
        第 {page} 页
        <button className="outline" aria-label="下一页" disabled={busy || total <= page * pageSize} onClick={() => setPage(page + 1)}><ChevronRight size={16}/></button>
      </div>
    </>}
  </>;
}

const metrics = { views: '浏览量', visitors: '访客数', likes: '点赞数', comments: '公开评论' };
const keys = Object.keys(metrics) as (keyof typeof metrics)[];
type Totals = Record<keyof typeof metrics, number>;
type Statistics = Totals & { items: (Totals & { kind: Kind; id: string; title?: string })[] };
type Indicator = { id: string; key: keyof Totals; title: string; kind?: Kind; color: string };
const indicators: Indicator[] = [
  { id: 'views', key: 'views', title: metrics.views, color: 'var(--qs-accent)' },
  { id: 'visitors', key: 'visitors', title: metrics.visitors, color: 'var(--qs-success)' },
  { id: 'likes', key: 'likes', title: metrics.likes, color: 'var(--qs-apricot)' },
  { id: 'comments', key: 'comments', title: metrics.comments, color: 'var(--qs-error)' },
  { id: 'article-views', key: 'views', title: '文章浏览', kind: 'article', color: 'var(--qs-muted)' },
  { id: 'page-views', key: 'views', title: '独立页浏览', kind: 'page', color: '#b5a2ec' },
];

function Distribution({ data, selected, select }: {
  data: Statistics; selected: Indicator; select: (id: string) => void;
}) {
  const { key, kind } = selected;
  const rows = data.items.filter(item => !kind || item.kind === kind)
    .sort((a, b) => b[key] - a[key]);
  const chart = rows.filter(item => item[key] > 0).slice(0, 6);
  const highest = chart[0]?.[key] || 0;
  const category = kind === 'page' ? '独立页' : kind === 'article' ? '文章' : '内容';
  const options = indicators.map(metric => {
    // Visitors are deduplicated site-wide. Only views can be summed across pages.
    const count = metric.kind
      ? data.items.reduce((n, item) => n + (item.kind === metric.kind ? item.views : 0), 0)
      : data[metric.key];
    const amount = count.toLocaleString();
    const label = metric.title + ' · ' + amount;
    return {
      id: metric.id, label, title: label,
      content: <>
        <span className="ip-metric-label"><i style={{ background: metric.color }} aria-hidden="true"/>{metric.title}</span>
        <strong>{amount}</strong>
      </>,
    };
  });
  return <>
    <div className="ip-stats" style={{ '--ip-current': selected.color } as React.CSSProperties}>
      <AdminTabs label="选择统计指标" className="ip-totals" value={selected.id} options={options} onChange={select}/>
      <figure className="ip-chart" aria-live="polite">
        <figcaption><b>{selected.title}分布</b>
          {chart.length > 0 && <small>{category}排名 · 前 {chart.length} 项</small>}
        </figcaption>
        {chart.length ? <ol key={selected.title}>
          {chart.map(item => <li key={item.kind + item.id}>
            <span title={label(item.kind, item.id, item.title)}>{item.title || item.id}</span>
            <div aria-hidden="true"><i style={{ width: (item[key] / highest * 100) + '%' }}/></div>
            <b>{item[key].toLocaleString()}</b>
          </li>)}
        </ol> : <p className="muted">暂无{selected.title}记录</p>}
      </figure>
    </div>
    {rows.length > 0 && <div className="ip-breakdown">
      <div className="ip-metrics ip-labels">
        <span>{category}明细 · {rows.length}</span>
        {keys.map(k => <span key={k} className={k === key ? 'ip-sorted' : ''}>{metrics[k]}{k === key && ' ↓'}</span>)}
      </div>
      <div className="ip-data">
        {rows.map(item => <div className="ip-metrics" key={item.kind + item.id}>
          <b>{label(item.kind, item.id, item.title)}</b>
          {keys.map(k => <span key={k} className={k === key ? 'ip-sorted' : ''}>
            <small>{metrics[k]}</small>{item[k].toLocaleString()}
          </span>)}
        </div>)}
      </div>
    </div>}
  </>;
}

export function Stats({ api, enabled }: { api: Client; enabled: boolean }) {
  const [metric, select] = useAdminTab(indicators, 'metric');
  const selected = indicators.find(item => item.id === metric)!;
  const { value, waiting, reload } = useManagementData<Statistics>(api, 'stats');
  return <>
    <div className="ip-inline ip-stats-heading">
      <div><h2>全站概览</h2>
        <small>{enabled ? '全站默认记录访问。' : '全站默认关闭访问统计，仍显示历史数据。'}访客数按账号或浏览器标识去重。</small>
      </div>
      <button type="button" className="outline" onClick={reload}>
        <RotateCw size={14} aria-hidden="true"/>刷新
      </button>
    </div>
    {waiting}
    {value && <Distribution data={value} selected={selected} select={select}/>}
  </>;
}
