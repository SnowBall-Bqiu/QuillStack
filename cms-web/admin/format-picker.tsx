import { useId, useLayoutEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import { isCustomExtension, normalizeExtension, type MediaFormat } from './media-upload';
import './admin-select.css';
import './format-picker.css';

type Props = {
  options: MediaFormat[];
  blockedExtensions: string[];
  value: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
};

const separators = /[\s,，、;；]+/;
function custom(id: string): MediaFormat {
  return { id, label: '.' + id, extensions: [id], mime: '', group: '自定义' };
}

export function FormatPicker({ options, blockedExtensions, value, onChange, disabled }: Props) {
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const alignOnOpen = useRef(false);
  const menuId = useId();
  const [expanded, expand] = useState(false);
  const [query, setQuery] = useState('');
  const [closingQuery, setClosingQuery] = useState('');
  const [cursor, setCursor] = useState<number>();
  const open = expanded && !disabled;
  const formats = new Map(options.map(option => [option.id, option]));
  for (const id of value) if (!formats.has(id)) formats.set(id, custom(id));
  const available = [...formats.values()].filter(option => !blockedExtensions.includes(option.id)
    && !option.extensions.some(ext => blockedExtensions.includes(ext)));
  const aliases = new Map<string, string>();
  for (const option of available) {
    aliases.set(option.id, option.id);
    for (const ext of option.extensions) aliases.set(ext, option.id);
  }

  // Parse the entire batch before committing. A blocked extension must not
  // silently turn a paste into a partial change.
  function parse(text: string) {
    const ids = new Set<string>();
    for (const token of text.split(separators).filter(Boolean)) {
      const ext = normalizeExtension(token);
      const known = aliases.get(ext);
      if (!known && !isCustomExtension(ext, blockedExtensions))
        return { ids: [], invalid: token };
      ids.add(known ?? ext);
    }
    return { ids: [...ids], invalid: '' };
  }

  // Clear the input immediately without expanding the results during exit.
  const filter = open ? query : closingQuery;
  const term = normalizeExtension(filter);
  const batch = parse(filter);
  const multiple = separators.test(filter.trim());
  const exact = aliases.get(term);
  const create = batch.ids.length > 0 && (multiple || !exact);
  const groups = new Map<string, MediaFormat[]>();
  for (const format of available) {
    if (multiple || blockedExtensions.includes(term) || (term && ![format.id, format.label, format.mime, format.group, ...format.extensions]
      .some(text => text?.toLowerCase().includes(term)))) continue;
    const group = format.group ?? '其他';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(format);
  }
  const choices = [...groups.values()].flat();
  const count = choices.length + Number(create);
  const active = cursor ?? (!term ? -1 : exact ? choices.findIndex(item => item.id === exact) : 0);
  const optionId = (index: number) => menuId + '-' + index;
  const activeId = open && active >= 0 && active < count ? optionId(active) : undefined;

  // A filter can replace the results without changing the highlighted index.
  // Wait for the portal to mount, then reveal the keyboard target as well.
  useLayoutEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const menu = document.getElementById(menuId);
      if (menu && cursor === undefined) {
        const selected = alignOnOpen.current && !query
          ? menu.querySelector<HTMLElement>('[aria-selected=true]') : null;
        menu.scrollTop = selected?.offsetTop ?? 0;
      }
      alignOnOpen.current = false;
      if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, menuId, query, cursor, activeId]);

  function search(text: string) {
    setQuery(text);
    setCursor(undefined);
  }
  function show(next: boolean) {
    if (next && !open) alignOnOpen.current = true;
    expand(next);
    if (!next && open) {
      setClosingQuery(query);
      search('');
    }
  }
  function add(ids: string[]) {
    const next = [...new Set([...value, ...ids])];
    if (next.length !== value.length) onChange(next);
    search('');
    input.current?.focus({ preventScroll: true });
  }
  function choose(index: number) {
    const format = choices[index - Number(create)];
    if (!format) add(batch.ids);
    else if (value.includes(format.id)) onChange(value.filter(id => id !== format.id));
    else add([format.id]);
  }
  function optionProps(index: number) {
    return {
      role: 'option', id: optionId(index), className: 'admin-select-option',
      'data-highlighted': active === index ? '' : undefined,
      onClick: () => choose(index),
    };
  }

  let index = Number(create);
  return <Popover.Root open={open} onOpenChange={show}>
    <Popover.Anchor ref={anchor} className="format-picker" data-open={open} data-disabled={disabled || undefined}>
      {!!value.length && <div className="format-picked">
        {value.map(id => {
          const label = formats.get(id)!.label;
          return <button key={id} type="button" disabled={disabled} aria-label={'移除 ' + label}
            onClick={() => {
              onChange(value.filter(item => item !== id));
              input.current?.focus({ preventScroll: true });
            }}>{label}<X size={13} aria-hidden/></button>;
        })}
      </div>}
      <div className="format-search">
        <input ref={input} name="mediaFormats" aria-label="允许上传的格式" role="combobox" aria-expanded={open}
          aria-controls={open ? menuId : undefined} aria-autocomplete="list"
          aria-activedescendant={activeId}
          placeholder="搜索或输入后缀，回车添加" autoComplete="off" spellCheck={false} autoCapitalize="none"
          value={query} disabled={disabled} onClick={() => show(true)}
          onChange={event => {
            const text = event.target.value;
            show(true);
            const parsed = parse(text);
            if (!(event.nativeEvent as InputEvent).isComposing && parsed.ids.length && separators.test(text.slice(-1))) add(parsed.ids);
            else search(text);
          }}
          onPaste={event => {
            const text = event.clipboardData.getData('text');
            if (!separators.test(text.trim())) return;
            event.preventDefault();
            const parsed = parse(text);
            if (parsed.ids.length) add(parsed.ids);
            else { search(text.replace(/\s+/g, ' ')); show(true); }
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              if (!open) show(true);
              else if (cursor === undefined && exact) add(batch.ids);
              else if (active >= 0 && active < count) choose(active);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              show(true);
              const down = event.key === 'ArrowDown';
              if (!open) {
                if (available.length) setCursor(down ? 0 : available.length - 1);
                return;
              }
              if (!count) return;
              const start = active < 0 ? choices.findIndex(item => value.includes(item.id)) : active;
              const next = start < 0 ? (down ? 0 : count - 1) : (start + (down ? 1 : -1) + count) % count;
              setCursor(next);
            } else if (event.key === 'Backspace' && !event.repeat && !query && value.length) {
              onChange(value.slice(0, -1));
            } else if (event.key === 'Tab') show(false);
          }}/>
        <button type="button" tabIndex={-1} aria-label={open ? '收起格式列表' : '展开格式列表'} disabled={disabled}
          onClick={() => { input.current?.focus(); show(!open); }}><ChevronDown size={16}/></button>
      </div>
    </Popover.Anchor>
    <Popover.Portal container={anchor.current?.closest('dialog')}>
      <Popover.Content className="admin-select-menu admin-select-viewport format-menu" id={menuId} role="listbox" aria-label="上传格式"
        aria-multiselectable="true" align="start" sideOffset={-1} collisionPadding={10}
        onOpenAutoFocus={e => e.preventDefault()} onCloseAutoFocus={e => { e.preventDefault(); setClosingQuery(''); }}
        onInteractOutside={e => { if (anchor.current?.contains(e.target as Node)) e.preventDefault(); }}
        onMouseDown={e => e.preventDefault()}>
        {create && <div {...optionProps(0)} aria-selected={false}>
          <Plus size={15} aria-hidden/>{multiple ? '添加 ' + batch.ids.length + ' 种格式' : '添加 .' + term}
        </div>}
        {[...groups].map(([group, items]) => <div key={group} role="group" aria-label={group}>
          <div className="admin-select-label">{group}</div>
          {items.map(item => {
            const selected = value.includes(item.id);
            return <div key={item.id} {...optionProps(index++)} aria-selected={selected}
              data-state={selected ? 'checked' : 'unchecked'}>
              <span>{item.label}</span>
              {item.label !== '.' + item.id && <small>{item.extensions.map(ext => '.' + ext).join('、')}</small>}
              {selected && <Check size={15} aria-hidden/>}
            </div>;
          })}
        </div>)}
        {!count && <p role="status">{!batch.invalid ? '没有匹配的格式' :
          blockedExtensions.includes(normalizeExtension(batch.invalid)) ? '“' + batch.invalid + '” 已被禁用，无法添加。'
            : '无法添加“' + batch.invalid + '”。后缀应为 1 至 16 个英文字母或数字。'}</p>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
