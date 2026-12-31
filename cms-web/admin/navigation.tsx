import { preference, setPreference } from './browser-preferences';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight, Check, CornerDownLeft, Feather, Globe, LogOut, Menu, PanelLeftClose, PanelLeftOpen,
  Search, SlidersHorizontal, X,
} from 'lucide-react';
import { useThemeOptions } from '@/components/site/ThemeSwitcher';
import { AdminSelect } from './admin-select';
import type { SiteSettings } from '@/lib/types';
import type { Client } from '../api';
import { PluginMenu, type PluginTarget } from './plugins';
import { groups, searchJumps, sections, type JumpResult } from './jump-search';
import './navigation.css';

type Change = (section: number, page?: PluginTarget, field?: string) => boolean;

export function Brand() {
  return <div className="brand"><Feather size={22} strokeWidth={2} aria-hidden/><span>QuillStack</span></div>;
}

export function AdminThemeSwitcher() {
  const { active, options, setTheme } = useThemeOptions();
  return <AdminSelect iconOnly className="theme-picker" aria-label={'切换主题，当前' + active.label}
    options={options} value={active.value} onValueChange={setTheme}/>;
}

function animateJump(dialog: HTMLDialogElement, trigger: HTMLButtonElement | null, closing = false) {
  if (!trigger || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const button = trigger.getBoundingClientRect();
  if (!button.width || button.bottom <= 0 || button.top >= window.innerHeight) {
    return dialog.animate({ opacity: closing ? [1, 0] : [0, 1] }, { duration: 130, fill: 'forwards' });
  }

  // Measure again on exit: filtering, resize or an interrupted entrance can
  // leave the menu at a different size and position from its initial bounds.
  const menu = dialog.getBoundingClientRect();
  const flight: KeyframeAnimationOptions = closing
    ? { duration: 230, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }
    : { duration: 290, easing: 'cubic-bezier(.22,.8,.22,1)' };
  const sourceIcon = trigger.querySelector('svg')?.getBoundingClientRect();
  const icon = dialog.querySelector('header svg');
  if (sourceIcon && icon) {
    const current = getComputedStyle(icon).transform;
    icon.getAnimations().forEach(animation => animation.cancel());
    const target = icon.getBoundingClientRect();
    const x = sourceIcon.left - button.left - (target.left - menu.left);
    const y = sourceIcon.top - button.top - (target.top - menu.top);
    const small = `translate(${x}px,${y}px) scale(${sourceIcon.width / target.width})`;
    icon.animate({ transform: closing ? [current, small] : [small, 'none'] }, flight);
  }
  const buttonRadius = getComputedStyle(trigger).borderRadius;
  const menuRadius = getComputedStyle(dialog).borderRadius;
  if (closing) {
    // Use viewport coordinates so short search results don't snap back to center.
    const frame = (box: DOMRect, borderRadius: string) => ({
      margin: '0px', transform: `translate(${box.left}px,${box.top}px)`,
      width: box.width + 'px', height: box.height + 'px', borderRadius,
    });
    dialog.getAnimations().forEach(animation => animation.cancel());
    return dialog.animate([frame(menu, menuRadius), frame(button, buttonRadius)], flight);
  }
  const dx = button.left + button.width / 2 - menu.left - menu.width / 2;
  const dy = button.top + button.height / 2 - menu.top - menu.height / 2;
  dialog.animate([
    { transform: `translate(${dx}px,${dy}px)`, width: button.width + 'px' },
    { transform: 'none', width: menu.width + 'px' },
  ], flight);
  return dialog.animate([
    { height: button.height + 'px', marginTop: 'auto', borderRadius: buttonRadius },
    { height: menu.height + 'px', marginTop: 'auto', borderRadius: menuRadius },
  ], { duration: 310, easing: 'cubic-bezier(.34,.02,.2,1)' });
}

function QuickJump({ current, choose, close, trigger }: {
  current: number; choose: (result: JumpResult) => void; close: () => void; trigger: React.RefObject<HTMLButtonElement>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const results = searchJumps(query);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    animateJump(dialog, trigger.current);
    return () => dialog.close();
  }, [trigger]);
  useEffect(() => {
    ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [index, query]);
  function dismiss(result?: JumpResult) {
    const dialog = ref.current;
    if (!dialog?.open || dialog.hasAttribute('data-closing')) return;
    dialog.setAttribute('data-closing', '');
    const finish = () => {
      if (!dialog.isConnected || !dialog.open) return;
      dialog.close();
      if (result) choose(result);
      else close();
    };
    const exit = animateJump(dialog, trigger.current, true);
    if (exit) void exit.finished.then(finish, finish);
    else finish();
  }
  return <dialog ref={ref} className="quick-jump" aria-label="快速跳转"
    onCancel={e => { e.preventDefault(); dismiss(); }}
    data-searching={query.trim() ? '' : undefined} style={{ '--jump-rows': sections.length } as React.CSSProperties}
    onClick={e => { if (e.target === e.currentTarget) dismiss(); }}>
    <div>
      <header>
        <Search size={19} aria-hidden/>
        <input role="combobox" aria-label="搜索后台栏目或配置项" placeholder="搜索栏目或配置项" autoComplete="off"
          aria-expanded="true" aria-controls="jump-results" aria-autocomplete="list"
          aria-activedescendant={results.length ? 'jump-' + index : undefined}
          value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={e => {
            if (ref.current?.hasAttribute('data-closing')) { e.preventDefault(); return; }
            if (e.nativeEvent.isComposing || !results.length) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (!e.repeat) dismiss(results[index]);
              return;
            }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            setIndex(i => (i + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
          }}/>
        <button className="icon" aria-label="关闭快速跳转" onClick={() => dismiss()}><X size={17}/></button>
      </header>
      <div className="jump-body">
        <div role="listbox" aria-label="后台栏目与配置项" id="jump-results">
          {results.map((result, i) => {
            const { id, group, field, label } = result;
            const section = sections[id];
            const Icon = field ? SlidersHorizontal : section.icon;
            return <button key={id + '/' + (field ?? '')} type="button" role="option" id={'jump-' + i} tabIndex={-1}
              aria-selected={index === i} onMouseDown={e => e.preventDefault()} onClick={() => dismiss(result)}>
              <Icon size={17} aria-hidden/>
              {field ? <span className="jump-field">{label}
                <small>{section.label}{group !== section.label && ' › ' + group}</small>
              </span> : <>
                {label}{current === id && <Check size={15} aria-label="当前栏目"/>}
                <small>{group}</small>
              </>}
            </button>;
          })}
        </div>
        {!results.length && <p role="status">没有匹配的栏目或配置项，试试其他关键词。</p>}
      </div>
      <footer><span>↑ ↓ 选择</span><span><CornerDownLeft size={13}/> 跳转</span><span>Esc 关闭</span></footer>
    </div>
  </dialog>;
}

export function Navigation({ api, settings, current, page, sectionName, change, logout, children }: {
  api: Client; settings: SiteSettings; current: number; page?: PluginTarget; sectionName: string;
  change: Change; logout: () => void; children: React.ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  const [jump, setJump] = useState(false);
  const [compact, setCompact] = useState(() => preference('qs.rail') === 'compact');
  const jumpTrigger = useRef<HTMLButtonElement>(null);
  const desk = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const closer = useRef<HTMLButtonElement>(null);
  const name = settings.author?.name || '站主';
  const toggleLabel = compact ? '展开侧栏' : '收起侧栏';
  useEffect(() => {
    document.title = sectionName + ' · QuillStack';
  }, [sectionName]);
  useEffect(() => {
    if (!menu) return;
    const behind = desk.current!;
    const trigger = opener.current!;
    const wide = matchMedia('(width > 960px)');
    const dismiss = () => setMenu(false);
    wide.addEventListener('change', dismiss);
    behind.inert = true;
    closer.current?.focus();
    return () => {
      wide.removeEventListener('change', dismiss);
      behind.inert = false;
      const target = wide.matches ? behind.querySelector<HTMLButtonElement>('.rail-toggle') : trigger;
      target?.focus({ preventScroll: true });
    };
  }, [menu]);
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.key === 'Escape' && menu) setMenu(false);
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k' || menu || document.querySelector('dialog[open]')) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      setJump(true);
    }
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [menu]);
  function go(index: number, target?: PluginTarget, field?: string) {
    setMenu(false);
    setJump(false);
    if (!change(index, target, field) || field) return;
    requestAnimationFrame(() => desk.current?.querySelector('main')?.focus({ preventScroll: true }));
  }
  return <div className="workspace" data-compact={compact || undefined}>
    <a className="skip" href="#work" hidden={menu}>跳到工作区</a>
    {menu && <button tabIndex={-1} aria-label="收起菜单" className="veil" onClick={() => setMenu(false)}/>}
    <aside id="admin-rail" className={menu ? 'open' : ''} role={menu ? 'dialog' : undefined}
      aria-modal={menu || undefined} aria-label="站点管理">
      <Brand/>
      <button ref={closer} className="mobile-btn icon close" aria-label="关闭菜单" onClick={() => setMenu(false)}><X size={20}/></button>
      <nav aria-label="后台管理">
        <a className="site-name" href={api.config.siteUrl} target="_blank" rel="noopener noreferrer"
          title={settings.siteTitle} aria-label={settings.siteTitle}>
          <Globe size={17}/><span>{settings.siteTitle}</span><ArrowUpRight size={14}/>
        </a>
        {groups.map(group => <Fragment key={group.label}>
          <small className="nav-heading">{group.label}</small>
          {group.items.map(id => {
            const { label, icon: Icon } = sections[id];
            return <button key={label} aria-label={label} title={compact ? label : undefined}
              aria-current={current === id && !page ? 'page' : undefined} onClick={() => go(id)}>
              <Icon size={17} strokeWidth={1.75}/><span>{label}</span>
            </button>;
          })}
        </Fragment>)}
        <PluginMenu api={api} page={page} onOpen={target => go(9, target)}/>
      </nav>
      <div className="profile"><span>{Array.from(name)[0]}</span><div><b>{name}</b><small>站主</small></div>
        <button className="icon" aria-label="退出登录" title="退出登录" onClick={logout}><LogOut size={17}/></button></div>
    </aside>
    <div className="desk" ref={desk}>
      <header className="bar">
        <button ref={opener} className="mobile-btn icon" aria-label="打开菜单" aria-controls="admin-rail"
          aria-expanded={menu} onClick={() => setMenu(true)}><Menu size={21}/></button>
        <button className="rail-toggle icon" aria-controls="admin-rail" aria-expanded={!compact}
          aria-label={toggleLabel} title={toggleLabel} onClick={() => {
            setPreference('qs.rail', compact ? 'full' : 'compact');
            setCompact(!compact);
          }}>{compact ? <PanelLeftOpen size={18}/> : <PanelLeftClose size={18}/>}</button>
        <Brand/>
        <button ref={jumpTrigger} className="jump-trigger" aria-label="快速跳转" aria-haspopup="dialog" aria-expanded={jump}
          aria-keyshortcuts="Control+k Meta+k" onClick={() => setJump(true)}>
          <Search size={16}/><span>快速跳转</span><kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
        </button>
        <div className="bar-tools">
          <a href={api.config.siteUrl} target="_blank" rel="noopener noreferrer" aria-label="查看站点" title="查看站点"><span>查看站点</span><ArrowUpRight size={16}/></a>
          <AdminThemeSwitcher/>
        </div>
      </header>
      {children}
    </div>
    {jump && <QuickJump trigger={jumpTrigger} current={page ? -1 : current}
      choose={({ id, field }) => go(id, undefined, field)} close={() => setJump(false)}/>}
  </div>;
}
