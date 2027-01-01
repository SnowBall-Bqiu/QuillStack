import { useReaderCopy } from './reader-text';
import { useReaderLanguage } from '@/components/site/ReaderLanguage';
import { visitorId as browserId } from '@/lib/reader-services';
import { createPortal } from 'react-dom';
import { MetricLabels } from '@/components/site/Activity';
import ReaderLoading from '@/components/site/ReaderLoading';
import { Newsletter } from './newsletter';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Eye, Heart, Link2, MessageSquare, Reply } from 'lucide-react';
import { Client, errorText, RequestError } from '../api';
import { AccountForm } from './account';
import { useIdentity } from './identity';
import { useChallenge } from './challenge';
import type { AuthResult, Identity, Kind } from './rules';
import './reader.css';

type Session = {
  api: Client;
  identity?: Identity;
  error: string;
  notice: string;
  reload: () => void;
  authenticate: (auth: AuthResult) => void;
  logout: () => void;
};
const Context = createContext<Session | null>(null);

export function Community({ api: service, children }: { api: Client; children: ReactNode }) {
  const account = useIdentity(service);
  return <Context.Provider value={account}>{children}</Context.Provider>;
}

function Account({ identity }: { identity: Identity }) {
  const { api, authenticate, logout } = useContext(Context)!;
  const t = useReaderCopy();
  const [signup, setSignup] = useState(false);
  const [pending, setPending] = useState(false);
  if (identity.user) return <div className="qs-inline">
    <div><b>{identity.user.displayName}</b> <small>@{identity.user.username}</small></div>
    <button type="button" className="qs-light" onClick={logout}>{t("退出登录")}</button>
  </div>;
  const open = identity.registration !== 'closed';
  const mode = signup && open ? 'signup' : 'login';
  return <>
    <div className="qs-inline">
      <h2 className="text-lg font-semibold">{signup ? t('读者注册') : t('读者登录')}</h2>
      {open && <button type="button" className="qs-link" onClick={() => { setSignup(!signup); setPending(false); }}>
        {signup ? t('已有账号，去登录') : t('注册读者账号')}</button>}
    </div>
    {pending && <p role="status">{t("注册申请已提交，站主批准后即可登录。")}</p>}
    <AccountForm key={mode} mode={mode} identity={identity} api={api} authenticated={authenticate}
      pending={() => { setPending(true); setSignup(false); }} />
    {!open && <small>{t("本站暂未开放注册，已有读者仍可登录。")}</small>}
  </>;
}

function Connection() {
  const { error, reload } = useContext(Context)!;
  const t = useReaderCopy();
  return error ? <div className="qs-inline"><p role="alert">{t(error)}</p>
    <button className="qs-light" type="button" onClick={reload}>{t("重新连接")}</button></div>
    : <ReaderLoading compact label="正在连接…" en="Connecting…" />;
}

export function ReaderAccount() {
  const { api, identity, notice, reload } = useContext(Context)!;
  const t = useReaderCopy();
  return <div className="qs-reader mx-auto max-w-lg px-4 pb-16 pt-32">
    <section className="qs-reader-panel">
      {notice && <p role="status">{t(notice)}</p>}
      {identity ? <Account identity={identity}/> : <Connection/>}
      <a href="/" className="qs-link">{t("返回首页")}</a>
    </section>
    <Newsletter api={api} reader={identity?.user?.id} reload={reload}/>
  </div>;
}

export function FriendApplication() {
  const { identity, notice, error } = useContext(Context)!;
  const t = useReaderCopy();
  const [open, toggle] = useState(false);
  if (error) return <div className="qs-reader"><Connection /></div>;
  if (!identity?.friendRequests) return null;
  return <section className="qs-reader grid min-w-0 gap-4 border-t border-border/60 pt-5" aria-label={t("在线友链申请")}>
    <div className="qs-inline">
      <button type="button" className="primary" aria-expanded={open} onClick={() => toggle(!open)}>
        <Link2 size={16}/>{open ? t('收起申请') : t('在线申请友链')}
      </button>
      <small>{t("登录读者可提交申请，审核通过后公开。")}</small>
    </div>
    {open && (identity.user ? <FriendForm key={identity.user.id} identity={identity}/> :
      <div className="qs-inline-account">{notice && <p role="status">{t(notice)}</p>}<Account identity={identity}/></div>)}
  </section>;
}

type RequestState = { status: 'pending' | 'approved' | 'rejected' | null };
function FriendForm({ identity }: { identity: Identity }) {
  const { api, reload } = useContext(Context)!;
  const t = useReaderCopy();
  const [last, setLast] = useState<RequestState>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const challenge = useChallenge(identity.captcha.friendRequest, 'friendRequest', !!last && last.status !== 'pending');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fail('');
    api.get<RequestState>('/api/community/friend-requests', signal).then(data => {
      if (!signal.aborted) setLast(data);
    }).catch(e => {
      if (signal.aborted) return;
      if (e instanceof RequestError && e.status === 401) reload();
      fail(errorText(e));
    });
    return () => controller.abort();
  }, [api, attempt, reload]);
  if (!last) return error ? <div className="qs-inline">
    <p role="alert">{t(error)}</p><button type="button" className="qs-light" onClick={() => retry(n => n + 1)}>{t("重试")}</button>
  </div> : <ReaderLoading compact label="正在读取申请状态…" en="Loading request…"/>;
  if (last.status === 'pending') return <p role="status">{t("友链申请已提交，正在等待站主审核。")}</p>;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !challenge.ready) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    fail('');
    try {
      setLast(await api.community<RequestState>('friend-requests', {
        name: data.get('name'), description: data.get('description'), url: data.get('url'),
        avatar: data.get('avatar'), captcha: challenge.proof,
      }));
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) reload();
      fail(errorText(e));
    } finally { setBusy(false); challenge.reset(); }
  }
  return <form className="grid min-w-0 gap-4" onSubmit={submit}>
    {last.status && <p role="status">{last.status === 'approved' ? t('上次申请已通过。') : t('上次申请未通过，请核对申请须知后再提交。')}</p>}
    <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2" disabled={busy}>
      <label>{t("站点名称")}<input name="name" required maxLength={64}/></label>
      <label>{t("站点网址")}<input name="url" type="url" placeholder="https://example.org" required maxLength={2048}/></label>
      <label className="sm:col-span-2">{t("头像地址")}<input name="avatar" type="url" required placeholder="https://example.org/avatar.png" maxLength={2048}/></label>
      <label className="sm:col-span-2">{t("站点简介")}<textarea name="description" rows={2} required maxLength={300}/></label>
    </fieldset>
    {challenge.widget}
    {error && <p role="alert">{t(error)}</p>}
    <div className="qs-inline">
      <small>{t("请填写 HTTPS 域名地址。每个账号同时只能有一条待审申请。")}</small>
      <button className="primary" disabled={busy || !challenge.ready}>{busy ? t('正在提交…') : t('提交友链申请')}</button>
    </div>
  </form>;
}

type Target = { kind: Kind; id: string };
type Comment = { id: string; author: string; isGuest: boolean; body: string; createdAt: string; parentId?: string };
type Discussion = {
  likes: number; liked: boolean; views: number; comments: Comment[]; commentCount: number;
  likesEnabled: boolean; commentsEnabled: boolean; statsEnabled: boolean; requireLogin: boolean;
};
const pageSize = 12;

export function Thread({ kind, id }: Target) {
  const { api, identity } = useContext(Context)!;
  // A new identity must not inherit another reader's draft, reply or like state.
  // Count the page visit only once across sign-in and sign-out.
  const visited = useRef('');
  const scope = JSON.stringify([api.config.siteUrl, kind, id, identity?.user?.id]);
  return <DiscussionPanel key={scope} kind={kind} id={id} visited={visited}/>;
}

function DiscussionPanel({ kind, id, visited }: Target & { visited: React.MutableRefObject<string> }) {
  const { api, identity, notice, error:connectionError, reload: reloadIdentity } = useContext(Context)!;
  const t = useReaderCopy();
  const { english } = useReaderLanguage();
  const [visitorId] = useState(() => browserId(api.config.siteUrl));
  const [page, setPage] = useState(1);
  const [revision, reload] = useState(0);
  const [thread, set] = useState<Discussion>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [accountOpen, open] = useState(false);
  const [reply, replyTo] = useState<Comment>();
  const [message, notify] = useState('');
  const [body, write] = useState('');
  const editor = useRef<HTMLTextAreaElement>(null);
  const target = useMemo(() => ({ kind, id: String(id), visitorId }), [kind, id, visitorId]);
  useEffect(()=>{
    const slot=document.getElementById('qs-header-metrics');
    if (!slot) return;
    slot.toggleAttribute('data-loading', !thread && !error && !connectionError);
    return () => slot.removeAttribute('data-loading');
  },[thread,error,connectionError]);
  const retry = () => reload(n => n + 1);
  useEffect(() => {
    if (!identity) return;
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ ...target, page: String(page), pageSize: String(pageSize) });
    setLoading(true);
    setError('');
    api.get<Discussion>('/api/community/thread?' + params, signal).then(data => {
      if (signal.aborted) return;
      const lastPage = Math.max(1, Math.ceil(data.commentCount / pageSize));
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }
      set(data);
      setLoading(false);
      const key = api.config.siteUrl + '/' + target.kind + '/' + target.id;
      if (data.statsEnabled && visited.current !== key) {
        visited.current = key;
        api.community<{ views: number }>('view', target).then(({ views }) => {
          if (visited.current === key) set(prev => prev && { ...prev, views: Math.max(prev.views, views) });
        }).catch(() => { /* Statistics must not block reading or discussion. */ });
      }
    }).catch(e => {
      if (!signal.aborted) {
        if (e instanceof RequestError && e.status === 401 && identity.user) reloadIdentity();
        set(undefined);
        setLoading(false);
        setError(errorText(e));
      }
    });
    return () => controller.abort();
  }, [api, identity, page, target, revision, reloadIdentity, visited]);

  useEffect(() => {
    if (page !== 1 || !thread?.comments || !/^#comment-[a-z0-9]+$/i.test(location.hash)) return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView({block:'center'});
  }, [page, thread?.comments]);
  if (!identity) return <div className="qs-reader"><Connection /></div>;
  if (!thread && !error) return <ReaderLoading compact label="正在加载互动…" en="Loading discussion…" />;
  if (thread && !thread.likesEnabled && !thread.commentsEnabled && !thread.statsEnabled) return null;
  const signedIn = !!identity.user;
  const blocked = Boolean(thread?.requireLogin && !signedIn);
  const interactive = !!(thread?.likesEnabled || thread?.commentsEnabled);
  const pages = Math.ceil((thread?.commentCount || 0) / pageSize);
  const changePage = (n: number) => {
    setPage(n);
    document.getElementById('qs-comments')?.scrollIntoView({ block: 'start' });
  };
  const header = document.getElementById('qs-header-metrics');
  return <section className="qs-reader qs-reader-panel" id="qs-discussion" aria-label={t("文章互动")}>
    {header && thread && (thread.likesEnabled || thread.statsEnabled) && createPortal(
      <a className="inline-flex flex-wrap items-center gap-x-3 py-1 hover:underline" href="#qs-discussion">
        <MetricLabels data={thread} />
      </a>, header)}
    {error && <div className="qs-inline"><p role="alert">{t(error)}</p>
      <button type="button" className="qs-light" disabled={loading} onClick={retry}>{t("重试")}</button></div>}
    {thread && <>
      <div className="qs-inline">
        {thread.likesEnabled && <Like identity={identity} target={target} thread={thread} blocked={blocked} busy={loading}
          update={data => set(prev => prev && { ...prev, ...data })} />}
        {thread.statsEnabled && <span className="qs-metric"><Eye size={16}/>{thread.views.toLocaleString()} {english && thread.views === 1 ? 'view' : t("次阅读")}</span>}
        {thread.commentsEnabled && <span className="qs-metric"><MessageSquare size={16}/>{thread.commentCount.toLocaleString()} {english && thread.commentCount === 1 ? 'comment' : t("条评论")}</span>}
        {interactive && <button type="button" className="qs-link" aria-expanded={accountOpen} onClick={() => open(!accountOpen)}>
          {accountOpen ? t('收起账号') : identity.user?.displayName || t('读者登录')}</button>}
      </div>
      {interactive && notice && <p role="status">{t(notice)}</p>}
      {interactive && blocked && !accountOpen && <p className="muted">{t("请先登录再参与互动。")}</p>}
      {interactive && accountOpen && <div className="qs-inline-account"><Account identity={identity}/></div>}
      {thread.commentsEnabled && <>
        {!blocked && <CommentForm identity={identity} target={target} editor={editor} body={body} write={write}
          reply={reply} clearReply={() => replyTo(undefined)} notify={notify}
          refresh={() => { setPage(1); retry(); }} />}
        {message && <p role="status">{t(message)}</p>}
        {loading && <ReaderLoading compact label="正在加载评论…" en="Loading comments…" />}
        <ol id="qs-comments" className="divide-y" aria-busy={loading}>
          {thread.comments.map(item => {
            const parent = item.parentId && thread.comments.find(c => c.id === item.parentId);
            return <li key={item.id} className="grid gap-2 py-4" id={'comment-' + item.id}>
              <div className="qs-inline"><b>{item.author}</b>
                {item.isGuest && <small>{t("访客")}</small>}
                <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(english ? 'en' : 'zh-CN')}</time>
                {!blocked && <button className="qs-link" type="button" onClick={() => {
                  replyTo(item); editor.current?.focus();
                }}><Reply size={15}/>{t("回复")}</button>}
              </div>
              {parent ? <a href={'#comment-' + parent.id} className="muted truncate">{t("回复")} {parent.author} · {parent.body}</a>
                : item.parentId && <small>{t("回复了另一条评论")}</small>}
              <p className="whitespace-pre-wrap leading-relaxed">{item.body}</p>
            </li>;
          })}
        </ol>
        {(pages > 1 || page > 1) && <nav className="qs-inline" aria-label={t("评论分页")}>
          <button type="button" className="qs-light" disabled={loading || page <= 1} onClick={() => changePage(page - 1)}>{t("上一页")}</button>
          <span>{english ? 'Page ' + page : '第 ' + page + ' 页'}</span>
          <button type="button" className="qs-light" disabled={loading || page >= pages} onClick={() => changePage(page + 1)}>{t("下一页")}</button>
        </nav>}
      </>}
    </>}
  </section>;
}

function Like({ identity, thread, blocked, busy, target, update }: {
  identity: Identity; thread: Discussion; blocked: boolean; busy: boolean; target: Target & { visitorId: string };
  update: (data: Pick<Discussion, 'likes' | 'liked'>) => void;
}) {
  const { api, reload } = useContext(Context)!;
  const t = useReaderCopy();
  const [pending, setPending] = useState(false);
  const [verify, show] = useState(false);
  const [error, setError] = useState('');
  const challenge = useChallenge(identity.captcha.like, 'like', verify);
  async function like() {
    if (blocked || busy || pending) return;
    if (!challenge.ready) { show(true); return; }
    setPending(true);
    setError('');
    try {
      const result = await api.community<Pick<Discussion, 'likes' | 'liked'>>('like',
        { ...target, liked: !thread.liked, captcha: challenge.proof });
      update(result);
      show(false);
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) reload();
      setError(errorText(e));
    } finally { challenge.reset(); setPending(false); }
  }
  return <div className="qs-like">
    {challenge.widget}
    <button type="button" className="qs-light" aria-pressed={thread.liked} onClick={like}
      disabled={blocked || pending || busy || (verify && !challenge.ready)}>
      <Heart size={16} fill={thread.liked ? 'currentColor' : 'none'} />
      {thread.liked ? t('取消点赞') : verify ? t('确认点赞') : t('点赞')} · {thread.likes.toLocaleString()}
    </button>
    {verify && <button type="button" className="qs-link" disabled={pending} onClick={() => { show(false); challenge.reset(); }}>{t("取消")}</button>}
    {error && <p role="alert">{t(error)}</p>}
  </div>;
}

function CommentForm({ identity, target, editor, body, write, reply, clearReply, notify, refresh }: {
  identity: Identity; target: Target; editor: React.RefObject<HTMLTextAreaElement>;
  body: string; write: (value: string) => void; reply?: Comment; clearReply: () => void;
  notify: (text: string) => void; refresh: () => void;
}) {
  const { api, reload } = useContext(Context)!;
  const t = useReaderCopy();
  const { english } = useReaderLanguage();
  const [nickname, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scene = identity.user ? 'memberComment' : 'guestComment';
  const challenge = useChallenge(identity.captcha[scene], scene, !!body.trim());
  async function comment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !challenge.ready || !body.trim()) return;
    setBusy(true);
    setError('');
    notify('');
    try {
      const result = await api.community<{ status: 'approved' | 'pending' }>('comment', {
        kind: target.kind, id: target.id, body: body.trim(), nickname: identity.user ? undefined : nickname.trim(),
        parentId: reply?.id, captcha: challenge.proof,
      });
      clearReply();
      write('');
      notify(result.status === 'approved' ? '评论已公开。' : '评论已提交，站主审核通过后公开。');
      if (result.status === 'approved') refresh();
    } catch (e) {
      setError(errorText(e));
      if (e instanceof RequestError && e.status === 401) reload();
    } finally { challenge.reset(); setBusy(false); }
  }
  return <form className="grid min-w-0 gap-3" onSubmit={comment}>
    {reply && <div className="qs-inline">{t("回复")} {reply.author}
      <button type="button" className="qs-link" onClick={clearReply}>{t("取消回复")}</button></div>}
    {!identity.user && <label>{t("访客昵称")}<input required disabled={busy} autoComplete="nickname" maxLength={48}
      value={nickname} onChange={e => setName(e.target.value)} /></label>}
    <label>{t("发表评论")}<textarea ref={editor} required disabled={busy} value={body} rows={4} maxLength={4000}
      onChange={e => { write(e.target.value); notify(''); }} placeholder={t("分享你的想法…")} /></label>
    {challenge.widget}
    {error && <p role="alert">{t(error)}</p>}
    <div className="qs-inline">
      <small>{identity.user ? (english ? 'Comment as ' + identity.user.displayName : '以 ' + identity.user.displayName + ' 的身份评论') : t('访客评论需逐条审核后公开。')}</small>
      <button type="submit" className="primary" disabled={!body.trim() || (!identity.user && !nickname.trim()) || busy || !challenge.ready}>
        {busy ? t('正在提交…') : t('提交评论')}
      </button>
    </div>
  </form>;
}
