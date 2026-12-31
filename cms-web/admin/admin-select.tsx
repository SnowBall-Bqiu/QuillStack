import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject } from 'react';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown, type LucideIcon } from 'lucide-react';
import './admin-select.css';

export type AdminSelectOption = { value: string; label: string; disabled?: boolean; group?: string; icon?: LucideIcon };

type AdminSelectProps = {
  options: readonly AdminSelectOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  id?: string;
  className?: string;
  iconOnly?: boolean;
  'aria-label'?: string;
  'data-jump'?: string;
  'data-interaction-field'?: string;
};

// Radix reserves the empty value for its placeholder. Prefix every option so
// even a real value equal to the prefix can coexist with an empty choice.
function encode(value: string) {
  return ':' + value;
}

// Radix unmounts the list immediately on close. Animate its last frame
// at the current scroll position so focus can return at once.
function collapseMenu(menu: HTMLDivElement, button: HTMLButtonElement, exit: MutableRefObject<Animation | undefined>) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = menu.getBoundingClientRect();
  const target = button.getBoundingClientRect();
  if (!box.height || !target.height) return;
  const frame = menu.cloneNode(true) as HTMLDivElement;
  frame.inert = true;
  frame.setAttribute('aria-hidden', 'true');
  frame.removeAttribute('role');
  frame.removeAttribute('id');
  frame.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
  frame.dataset.state = 'closed';
  Object.assign(frame.style, {
    position: 'fixed', left: box.left + 'px', top: box.top + 'px',
    width: box.width + 'px', height: box.height + 'px', maxHeight: 'none',
  });
  // Escape may interrupt expansion, including a menu lifted above the fold.
  const clip = getComputedStyle(menu).clipPath;
  if (clip !== 'none') frame.style.setProperty('--select-start', clip);
  frame.style.setProperty('--select-lift', target.top - box.top + 'px');
  frame.style.setProperty('--radix-select-trigger-height', target.height + 'px');
  frame.style.setProperty('--radix-select-trigger-width', target.width + 'px');
  (button.closest('dialog') ?? document.body).append(frame);
  const viewport = frame.querySelector('.admin-select-viewport');
  if (viewport) viewport.scrollTop = menu.querySelector('.admin-select-viewport')?.scrollTop ?? 0;
  const animation = frame.getAnimations()[0];
  if (!animation) return frame.remove();
  exit.current = animation;
  const remove = () => {
    frame.remove();
    if (exit.current === animation) exit.current = undefined;
  };
  void animation.finished.then(remove, remove);
}

function optionGroups(options: readonly AdminSelectOption[]) {
  const groups: { label?: string; items: AdminSelectOption[] }[] = [];
  for (const option of options) {
    const last = groups.at(-1);
    if (last && last.label === option.group) last.items.push(option);
    else groups.push({ label: option.group, items: [option] });
  }
  return groups.map(({ label, items }) => {
    const choices = items.map(option =>
      <Select.Item key={option.value} className="admin-select-option" value={encode(option.value)}
        disabled={option.disabled} textValue={option.label}
        onPointerLeave={event => {
          // A lifted menu can move out from under a stationary pointer during
          // expansion. Keep keyboard focus until another option takes it.
          if (event.currentTarget.dataset.state === 'checked') event.preventDefault();
        }}>
        {option.icon && <option.icon size={16} aria-hidden/>}
        <Select.ItemText>{option.label}</Select.ItemText>
        <Select.ItemIndicator><Check size={15}/></Select.ItemIndicator>
      </Select.Item>
    );
    return label ? <Select.Group key={items[0].value}>
      <Select.Label className="admin-select-label">{label}</Select.Label>
      {choices}
    </Select.Group> : choices;
  });
}

export function AdminSelect({
  options, value, defaultValue, onValueChange, name, required, disabled,
  className, iconOnly, 'data-jump': jump, ...triggerProps
}: AdminSelectProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const alignOnOpen = useRef(false);
  const exit = useRef<Animation>();
  useEffect(() => () => exit.current?.cancel(), []);
  const [local, setLocal] = useState(defaultValue);
  const [anchor, setAnchor] = useState<{ dialog: HTMLDialogElement | null; offset: number; lift: number }>();
  const selected = options.find(option => option.value === (value ?? local)) ?? options.find(option => !option.disabled);
  const TriggerIcon = iconOnly && selected?.icon;

  function alignMenu(open: boolean) {
    const button = trigger.current;
    exit.current?.cancel();
    if (!open || !button) {
      if (button && menu.current) collapseMenu(menu.current, button, exit);
      setAnchor(undefined);
      return;
    }
    const { top, height } = button.getBoundingClientRect();
    alignOnOpen.current = true;
    // Only lift the menu near the bottom edge if there isn't room for a few choices.
    const room = Math.min(window.innerHeight - 20, Math.min(options.length, 4) * height);
    const lift = Math.max(0, top + room + 10 - window.innerHeight);
    setAnchor({ dialog: button.closest('dialog'), offset: -height - lift, lift });
  }

  useEffect(() => {
    const form = trigger.current?.form;
    if (!form || value !== undefined) return;
    const reset = () => setLocal(defaultValue);
    form.addEventListener('reset', reset);
    return () => form.removeEventListener('reset', reset);
  }, [defaultValue, value]);

  return <>
    <Select.Root value={selected ? encode(selected.value) : ''} required={required} disabled={disabled}
      open={!!anchor} onOpenChange={alignMenu}
      onValueChange={encoded => {
        const next = encoded.slice(1);
        if (value === undefined) setLocal(next);
        onValueChange?.(next);
      }}>
      <Select.Trigger ref={trigger} className={className ? 'admin-select ' + className : 'admin-select'}
        data-jump={jump ?? name} {...triggerProps}>
        <Select.Value>{TriggerIcon ? <TriggerIcon size={17} aria-hidden/> : selected?.label}</Select.Value>
        {!TriggerIcon && <Select.Icon asChild><ChevronDown size={16}/></Select.Icon>}
      </Select.Trigger>
      <Select.Portal container={anchor?.dialog}>
        <Select.Content ref={menu} className="admin-select-menu admin-select-list" position="popper"
          align={TriggerIcon ? 'end' : 'start'} data-icon-only={TriggerIcon ? '' : undefined}
          side="bottom" sideOffset={anchor?.offset} avoidCollisions={false} collisionPadding={10}
          style={{ '--select-lift': (anchor?.lift ?? 0) + 'px' } as CSSProperties}>
          <Select.Viewport className="admin-select-viewport" onFocus={({ currentTarget, target }) => {
            // Radix focuses the selected row after placement. Scroll only the
            // list on that first focus, leaving subsequent navigation alone.
            if (!alignOnOpen.current) return;
            alignOnOpen.current = false;
            if (target.dataset.state === 'checked') currentTarget.scrollTop = target.offsetTop;
          }}>
            {optionGroups(options)}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
    {/* Radix bubbles change events through its unnamed select. Only the raw
        value belongs in FormData, including when the chosen value is empty. */}
    {name && selected && !selected.disabled &&
      <input type="hidden" name={name} value={selected.value} disabled={disabled}/>}
  </>;
}
