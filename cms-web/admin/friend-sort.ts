import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { FriendLink } from '@/lib/types';

// The destination is the final position, including when moving forward across rows.
export function reorderLinks(links: FriendLink[], from: number, to: number) {
  if (from === to || !links[from] || !links[to]) return links;
  const next = links.slice();
  const [link] = next.splice(from, 1);
  next.splice(to, 0, link);
  return next;
}

function slotAt(grid: HTMLElement, x: number, y: number) {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !grid.contains(hit)) return -1;
  const cards = Array.from(grid.children);
  const tile = hit.closest('.friend-tile');
  if (tile) return cards.indexOf(tile);

  // Split gutters between adjacent cards, leaving empty cells in the last row invalid.
  const gap = parseFloat(getComputedStyle(grid).gap) / 2;
  return cards.findIndex(card => {
    const rect = card.getBoundingClientRect();
    return x >= rect.left - gap && x <= rect.right + gap && y >= rect.top - gap && y <= rect.bottom + gap;
  });
}

export function useFriendSort(links: FriendLink[], enabled: boolean, move: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<{ from: number; to: number }>();
  const hint = useRef<HTMLDivElement>(null);
  const cancel = useRef<() => void>();
  useEffect(() => () => cancel.current?.(), [enabled, links]);

  function start(event: ReactPointerEvent<HTMLElement>, from: number) {
    if (!enabled || cancel.current || !event.isPrimary || event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest('a, button') || (event.pointerType !== 'mouse' && !target.closest('.friend-grip'))) return;
    event.preventDefault();
    const { pointerId, clientX: startX, clientY: startY } = event;
    // Capture on the stable grid, since React moves individual cards during preview.
    const grid = event.currentTarget.parentElement!;
    grid.setPointerCapture(pointerId);
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let x = startX, y = startY, frame = 0;
    let to: number | undefined;

    function finish() {
      controller.abort();
      cancelAnimationFrame(frame);
      if (grid.hasPointerCapture(pointerId)) grid.releasePointerCapture(pointerId);
      cancel.current = undefined;
      setDrag(undefined);
    }
    function preview() {
      const destination = slotAt(grid, x, y);
      if (to !== destination) {
        to = destination;
        setDrag({ from, to });
      }
      if (hint.current) {
        hint.current.style.setProperty('--drag-x', x + 'px');
        hint.current.style.setProperty('--drag-y', y + 'px');
      }
    }
    function scroll() {
      frame = 0;
      const edge = 56;
      const dy = y < edge ? y - edge : Math.max(0, y - (window.innerHeight - edge));
      if (!dy || y < 0 || y > window.innerHeight || x < 0 || x > window.innerWidth) return;
      const before = window.scrollY;
      window.scrollBy(0, Math.sign(dy) * Math.ceil(Math.abs(dy) / 4));
      if (window.scrollY !== before) frame = requestAnimationFrame(scroll);
    }
    cancel.current = finish;
    grid.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (to === undefined && Math.hypot(x - startX, y - startY) < 5) return;
      preview();
      if (!frame) frame = requestAnimationFrame(scroll);
    }, options);
    grid.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return;
      const destination = to === undefined ? -1 : slotAt(grid, e.clientX, e.clientY);
      finish();
      if (destination >= 0 && destination !== from) move(from, destination);
    }, options);
    grid.addEventListener('lostpointercapture', e => { if (e.pointerId === pointerId) finish(); }, options);
    grid.addEventListener('pointercancel', e => { if (e.pointerId === pointerId) finish(); }, options);
    window.addEventListener('blur', finish, options);
    window.addEventListener('keydown', e => { if (e.key === 'Escape') finish(); }, options);
    window.addEventListener('scroll', () => { if (to !== undefined) preview(); }, options);
  }

  return { start, drag, hint };
}
