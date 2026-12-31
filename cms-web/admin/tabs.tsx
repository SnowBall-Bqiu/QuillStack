import { useLayoutEffect, useRef, type ReactNode } from 'react';

type TabOption<Id extends string> = {
  id: Id;
  label: string;
  content?: ReactNode;
  title?: string;
  disabled?: boolean;
  controls?: string;
  interactionField?: string;
};

export function AdminTabs<Id extends string>({ label, className = 'tabs', options, value, onChange, disabled }: {
  label: string;
  className?: string;
  options: readonly TabOption<Id>[];
  value: Id;
  onChange: (id: Id) => void;
  disabled?: boolean;
}) {
  const selected = useRef<HTMLSpanElement>(null);
  const previous = useRef<HTMLSpanElement | null>(null);
  const slide = useRef<Animation>();

  useLayoutEffect(() => () => slide.current?.cancel(), []);
  useLayoutEffect(() => {
    const next = selected.current;
    const last = previous.current;
    previous.current = next;
    if (last === next) return;

    // Read the in-flight rectangle before cancelling, even on A → B → A.
    // The new indicator belongs to its button and stays aligned through reflows.
    const from = last?.getBoundingClientRect();
    slide.current?.cancel();
    if (!next?.animate || !from?.width || !from.height || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const to = next.getBoundingClientRect();
    if (!to.width || !to.height) return;
    slide.current = next.animate([
      {
        transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`,
        width: from.width + 'px', height: from.height + 'px',
      },
      { transform: 'none', width: '100%', height: '100%' },
    ], { duration: 180, easing: 'cubic-bezier(.2,.75,.25,1)' });
  });

  return <div className={'admin-tabs ' + className} role="group" aria-label={label}>
    {options.map(({ id, label, title, content, controls, interactionField, disabled: unavailable }) =>
      <button key={id} type="button" data-state={id} aria-pressed={id === value} disabled={disabled || unavailable}
        aria-label={label} title={title} aria-controls={controls} data-interaction-field={interactionField}
        onClick={() => onChange(id)}>
        <span className="tab-indicator" aria-hidden ref={id === value ? selected : undefined}/>
        {content ?? label}
      </button>)}
  </div>;
}
