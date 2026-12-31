import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDown, ArrowUp, ArrowUpRight, Check, ContactRound, GripVertical, Inbox, Pencil, Plus,
  Search, Settings2, Trash2, Undo2, X,
} from 'lucide-react';
import type { FriendLink, FriendLinkSettings } from '@/lib/types';
import { Client, errorText } from '../api';
import { reorderLinks, useFriendSort } from './friend-sort';
import { focusJumpTarget } from './jump-focus';
import { friendJumps } from './manage-jumps';
import './friends.css';

type Jump = { field: string };
type Editor = { kind: 'settings'; jump?: Jump } | { kind: 'add' } | { kind: 'edit' | 'remove'; link: FriendLink };
type FriendChanges = { links: FriendLink[] } | { description: string; applyInfo: Partial<FriendLinkSettings['applyInfo']> };
type Save = (changes: FriendChanges, message: string, undo?: FriendLink[]) => Promise<void>;

function website(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url;
  } catch { /* Old imports may contain malformed URLs. */ }
}

function tagsOf(link: FriendLink) {
  return Array.isArray(link.tags) ? link.tags.filter(tag => typeof tag === 'string') : [];
}

function Avatar({ src, name }: { src?: string; name: string }) {
  const [loaded, setLoaded] = useState(false);
  return <span className="friend-avatar" aria-hidden="true">
    {!loaded && (Array.from(name)[0] || <ContactRound size={20}/>)}
    {src && <img src={src} draggable={false} loading="lazy" referrerPolicy="no-referrer" alt=""
      width={42} height={42} onLoad={() => setLoaded(true)} onError={() => setLoaded(false)}
      style={{ opacity: loaded ? 1 : 0 }}/>}
  </span>;
}

function FriendDialog({ editor, value, close, busy, error, save }: {
  editor: Editor; value: FriendLinkSettings; close: () => void;
  busy: boolean; error: string; save: Save;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const link = 'link' in editor ? editor.link : undefined;
  const info = value.applyInfo;
  const [invalid, setInvalid] = useState('');
  const labels = {
    settings: ['友链页面设置', '保存设置'], add: ['添加友链', '添加友链'],
    edit: ['编辑友链', '保存友链'], remove: ['移除友链', '确认移除'],
  };
  const [title, action] = labels[editor.kind];

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const jump = editor.kind === 'settings' ? editor.jump : undefined;
  useEffect(() => {
    if (!jump) return;
    const field = ref.current?.querySelector('form')?.elements.namedItem(jump.field);
    if (field instanceof HTMLElement) focusJumpTarget(field);
  }, [jump]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setInvalid('');
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? '');
    if (editor.kind === 'settings') {
      const email = field('email').trim();
      void save({
        description: field('pageDescription'),
        applyInfo: { ...info, title: field('title'), description: field('instructions'),
          agreement: field('agreement'), email: email || undefined },
      }, '友链页面设置已保存');
      return;
    }
    if (editor.kind === 'remove') {
      void save({ links: value.links.filter(item => item.id !== editor.link.id) }, '已移除 ' + editor.link.name);
      return;
    }
    const name = field('name').trim();
    const url = field('url').trim();
    const avatar = field('avatar').trim();
    if (!name) return setInvalid('请输入站点名称。');
    if (!website(url)) return setInvalid('站点网址需以 https:// 或 http:// 开头。');
    if (!/^\/(?!\/)/.test(avatar) && !website(avatar)) {
      return setInvalid('头像请填写以 / 开头的站内路径或完整的 HTTP(S) 网址。');
    }
    const tags = field('tags').split(/[,，]/).map(tag => tag.trim()).filter(Boolean);
    const next: FriendLink = {
      ...link, id: link?.id ?? 'friend-' + Date.now(), name, url, avatar,
      description: field('description'), tags: [...new Set(tags)],
    };
    const links = link ? value.links.map(item => item.id === link.id ? next : item) : [...value.links, next];
    void save({ links }, (link ? '已更新 ' : '已添加 ') + name);
  }

  return <dialog className="friend-dialog" ref={ref} aria-labelledby="friend-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={submit}>
      <header>
        <h2 id="friend-dialog-title">{title}</h2>
        <button type="button" className="icon" onClick={close} disabled={busy} aria-label="关闭"><X size={17}/></button>
      </header>
      <fieldset disabled={busy}>
        {editor.kind === 'settings' ? <>
          <label>页面介绍<textarea name="pageDescription" defaultValue={value.description} rows={2}/></label>
          <div className="pair">
            <label>申请标题<input name="title" defaultValue={info?.title ?? '申请友链'}/></label>
            <label>联系邮箱<input type="email" name="email" required={!!info?.email} defaultValue={info?.email}/></label>
          </div>
          <label>申请说明<textarea name="instructions" defaultValue={info?.description} rows={3}/></label>
          <label>交换约定<textarea name="agreement" defaultValue={info?.agreement} rows={7}/></label>
        </> : editor.kind === 'remove' ?
          <p>确定移除「{editor.link.name}」吗？移除后，前台友链页将不再显示这个站点。</p>
        : <>
          <label>名称<input name="name" required defaultValue={link?.name}/></label>
          <label>站点网址<input name="url" required type="url" placeholder="https://" defaultValue={link?.url}/></label>
          <label>头像路径<input name="avatar" required placeholder="站内路径或完整图片网址" defaultValue={link?.avatar}/></label>
          <label>简介<textarea name="description" rows={3} defaultValue={link?.description}/></label>
          <label>标签<input name="tags" placeholder="多个标签用逗号分隔" defaultValue={link ? tagsOf(link).join(', ') : ''}/></label>
        </>}
        {(invalid || error) && <p role="alert">{invalid || error}</p>}
      </fieldset>
      <footer>
        <button className="outline" type="button" disabled={busy} onClick={close}>取消</button>
        <button className={editor.kind === 'remove' ? 'primary friend-danger' : 'primary'} disabled={busy}>
          {busy ? '正在保存…' : action}
        </button>
      </footer>
    </form>
  </dialog>;
}

type FriendQueue = { total: number; items: {
  id: string; link: FriendLink; username: string; active: boolean; createdAt: string;
}[] };

function FriendReviews({ api, close, onSaved }: {
  api: Client; close: () => void; onSaved: (value: FriendLinkSettings) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [queue, setQueue] = useState<FriendQueue>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pageSize = 6;

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setQueue(undefined);
    setError('');
    api.get<FriendQueue>('/api/admin/community/friend-requests?page=' + page + '&pageSize=' + pageSize, controller.signal)
      .then(next => {
        if (controller.signal.aborted) return;
        const last = Math.max(1, Math.ceil(next.total / pageSize));
        if (page > last) setPage(last);
        else setQueue(next);
      })
      .catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  }, [api, page, refresh]);

  async function review(id: string, status: 'approved' | 'rejected') {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await api.save<{ friends?: FriendLinkSettings }>('community/friend-requests/' + id, { status });
      if (saved.friends) onSaved(saved.friends);
      setNotice(saved.friends ? '已通过申请，友链已发布。' : '已拒绝申请。');
      setRefresh(n => n + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return <dialog className="friend-dialog friend-reviews" ref={ref} aria-labelledby="friend-review-title"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <header>
      <h2 id="friend-review-title">友链申请审核{queue && ' · ' + queue.total}</h2>
      <button type="button" className="icon" onClick={close} disabled={busy} aria-label="关闭"><X size={17}/></button>
    </header>
    <div className="review-list" aria-busy={busy || (!queue && !error)}>
      {error && <div role="alert">{error} <button className="outline" onClick={() => setRefresh(n => n + 1)}>刷新列表</button></div>}
      {notice && <p role="status">{notice}</p>}
      {!queue && !error && <p>正在读取申请…</p>}
      {queue?.total === 0 && <p>暂无待审核的友链申请。</p>}
      {queue?.items.map(({ id, username, active, createdAt, link }) => <article key={id}>
        <h3>{link.name}</h3>
        <small>{username}{!active && '（账号已停用）'} · {new Date(createdAt).toLocaleString('zh-CN')}</small>
        <p>{link.description}</p>
        <a href={link.url} rel="noopener noreferrer nofollow" target="_blank">站点 · {link.url} <ArrowUpRight size={13}/></a>
        <a href={link.avatar} rel="noopener noreferrer nofollow" target="_blank">头像 · {link.avatar} <ArrowUpRight size={13}/></a>
        <div className="review-actions">
          <button className="outline" disabled={busy} onClick={() => void review(id, 'rejected')}>拒绝</button>
          <button className="primary" disabled={busy || !active} onClick={() => void review(id, 'approved')}>通过并发布</button>
        </div>
      </article>)}
    </div>
    {queue && queue.total > pageSize && <footer>
      <button className="outline" disabled={busy || page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
      {page} / {Math.ceil(queue.total / pageSize)}
      <button className="outline" disabled={busy || page * pageSize >= queue.total} onClick={() => setPage(page + 1)}>下一页</button>
    </footer>}
  </dialog>;
}

export function FriendManager({ api, value, onSaved, jump }: {
  api: Client; value: FriendLinkSettings; onSaved: (value: FriendLinkSettings) => void; jump?: Jump;
}) {
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<Editor>();
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingOrder, setPendingOrder] = useState<FriendLink[]>();
  const [notice, setNotice] = useState<{ message: string; undo?: FriendLink[] }>();
  const undo = notice?.undo;
  const term = query.trim().toLowerCase();
  const sortable = !term && !busy && !editor && !reviewing && value.links.length > 1;
  const { start, drag, hint } = useFriendSort(value.links, sortable, move);
  const ordered = drag && sortable ? reorderLinks(value.links, drag.from, drag.to) : pendingOrder ?? value.links;
  const entries = ordered.map((link, index) => ({ link, index })).filter(({ link }) =>
    !term || [link.name, link.url, link.description, ...tagsOf(link)].join('\n').toLowerCase().includes(term));

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(undefined), notice.undo ? 6500 : 3000);
    return () => window.clearTimeout(id);
  }, [notice]);

  function open(next?: Editor) {
    setEditor(next);
    setError('');
    setNotice(undefined);
  }

  const handled = useRef<Jump>();
  useEffect(() => {
    if (busy || !jump || handled.current === jump || !friendJumps.some(item => item.field === jump.field)) return;
    handled.current = jump;
    const review = jump.field === 'friendReviews';
    open(review ? undefined : { kind: 'settings', jump });
    setReviewing(review);
  }, [jump, busy]);

  const save: Save = async (changes, message, undo) => {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    setError('');
    try {
      const saved = await api.save<FriendLinkSettings>('friends', { ...changes, editVersion: value.editVersion });
      onSaved(saved);
      if (editor?.kind === 'add') setQuery('');
      setEditor(undefined);
      setNotice({ message, undo });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  function move(from: number, to: number) {
    if (!sortable) return;
    const links = reorderLinks(value.links, from, to);
    if (links === value.links) return;
    setPendingOrder(links);
    void save({ links }, '已将「' + links[to].name + '」移至第 ' + (to + 1) + ' 位', value.links)
      .finally(() => setPendingOrder(undefined));
  }

  return <section className="friend-manager" aria-label="友情链接">
    <div className="title-row">
      <h1>友情链接 <span>{term ? entries.length + ' / ' : ''}{value.links.length}</span></h1>
      <div className="search">
        <Search size={15} aria-hidden="true"/>
        <input type="search" aria-label="搜索友链" placeholder="搜索名称、网址或标签" value={query} onChange={e => setQuery(e.target.value)}/>
      </div>
      <div className="tools">
        <button className="outline" onClick={() => { open(); setReviewing(true); }} disabled={busy}><Inbox size={15}/>申请审核</button>
        <button className="outline" onClick={() => open({ kind: 'settings' })} disabled={busy}><Settings2 size={15}/>页面设置</button>
        <button className="primary" onClick={() => open({ kind: 'add' })} disabled={busy}><Plus size={16}/>添加友链</button>
      </div>
    </div>
    {!editor && error && <p role="alert">{error}</p>}
    {entries.length ? <div className="friend-grid" aria-busy={busy && !editor}
      data-sortable={sortable || undefined} data-dragging={!!drag || undefined}>
      {entries.map(({ link, index }) => {
        const site = website(link.url);
        const tags = tagsOf(link);
        const avatar = api.media(link.avatar);
        return <article key={link.id} className="friend-tile" aria-label={link.name}
          data-moving={drag && link === value.links[drag.from] ? true : undefined}
          onPointerDown={event => start(event, index)}>
          <header>
            <Avatar key={avatar} src={avatar} name={link.name}/>
            <div>
              <h2 title={link.name}>{link.name}</h2>
              {site ? <a href={link.url} target="_blank" rel="noopener noreferrer" title={link.url}>
                <span>{site.host}</span><ArrowUpRight size={13}/>
              </a> : <small>网址待修正</small>}
            </div>
            {!term && value.links.length > 1 &&
              <span className="friend-grip" title="按住拖动排序" aria-hidden="true"><GripVertical size={17}/></span>}
          </header>
          <p title={link.description}>{link.description || '暂无简介'}</p>
          <div className="friend-tags">
            {tags.slice(0, 3).map((tag, i) => <span key={i} title={tag}>{tag}</span>)}
            {tags.length > 3 && <span title={tags.slice(3).join('、')}>+{tags.length - 3}</span>}
          </div>
          <footer>
            <span className="friend-position" aria-label={'第 ' + (index + 1) + ' 位'}>{String(index + 1).padStart(2, '0')}</span>
            {!term && <>
              <button className="icon" title="上移" aria-label={'上移 ' + link.name}
                disabled={busy || index === 0} onClick={() => move(index, index - 1)}><ArrowUp size={15}/></button>
              <button className="icon" title="下移" aria-label={'下移 ' + link.name}
                disabled={busy || index === value.links.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={15}/></button>
            </>}
            <button className="friend-edit" onClick={() => open({ kind: 'edit', link })} disabled={busy}
              aria-label={'编辑 ' + link.name}><Pencil size={14}/>编辑</button>
            <button className="icon friend-remove" title="移除" aria-label={'移除 ' + link.name}
              onClick={() => open({ kind: 'remove', link })} disabled={busy}><Trash2 size={15}/></button>
          </footer>
        </article>;
      })}
    </div> : <div className="sheet empty">
      <ContactRound size={30}/>{term ? '未找到匹配的友链' : '还没有添加友链'}
      {term && <button className="outline" onClick={() => setQuery('')}>清空搜索</button>}
    </div>}
    <div ref={hint} className="friend-drag-hint" hidden={!drag} aria-hidden="true">
      {drag && <><GripVertical size={16}/><strong>{value.links[drag.from]?.name}</strong>
        <span>{drag.to < 0 ? '松开取消' : '第 ' + (drag.to + 1) + ' 位'}</span></>}
    </div>
    {editor && <FriendDialog editor={editor} value={value} close={() => open()} busy={busy} error={error} save={save}/>}
    {reviewing && <FriendReviews api={api} onSaved={onSaved} close={() => setReviewing(false)}/>}
    {!drag && notice && <div className="notice" role="status">
      <Check size={16}/><span>{notice.message}</span>
      {undo && <button onClick={() => void save({ links: undo }, '已恢复原顺序')}><Undo2 size={14}/>撤销</button>}
    </div>}
  </section>;
}
