import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { paragraphReader, type ScrollPoint } from './editor-scroll-map';

type Pane = Pick<HTMLElement, 'clientHeight' | 'scrollHeight' | 'scrollTop'>;

function range(pane: Pane) {
  return pane.clientHeight ? Math.max(0, pane.scrollHeight - pane.clientHeight) : 0;
}

function scrollMap(points: ScrollPoint[], end: ScrollPoint) {
  const map = [{ write: 0, preview: 0, block: 0 }];
  for (const [index, point] of points.entries()) {
    const prev = map[map.length - 1];
    // Nested blocks and inline images can share a line. Keep the mapping
    // strictly increasing in both directions and reserve both scroll limits.
    if (point.write > prev.write && point.preview > prev.preview &&
        point.write < end.write && point.preview < end.preview) map.push({ ...point, block: index + 1 });
  }
  map.push({ ...end, block: points.length + 1 });
  return map;
}

type Layout = ReturnType<typeof scrollMap>;
type Axis = keyof Layout[number];

function project(map: Layout, top: number, from: Axis, to: Axis) {
  let low = 0, high = map.length - 1;
  if (top <= 0) return 0;
  if (top >= map[high][from]) return map[high][to];
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (map[mid][from] <= top) low = mid;
    else high = mid;
  }
  const a = map[low], b = map[high];
  // One pixel of textarea rounding can otherwise become dozens of pixels
  // in the preview immediately before or after a tall image.
  if (from === 'write' && to === 'preview') {
    if (low > 0 && top - a.write <= 1) return a.preview;
    if (high < map.length - 1 && b.write - top <= 1) return b.preview;
  }
  const fraction = (top - a[from]) / (b[from] - a[from]);
  return a[to] + fraction * (b[to] - a[to]);
}

export function createScrollSync(write: Pane, preview: Pane, readPoints?: () => ScrollPoint[]) {
  let source = range(write) > 0 || !range(preview) ? write : preview;
  let position = source.scrollTop;
  let end = { write: range(write), preview: range(preview) };
  let map = scrollMap([], end);
  const applied = new Map<Pane, number>();

  function move(target: Pane, top: number) {
    if (target.clientHeight && target.scrollTop !== top) {
      target.scrollTop = top;
      // Read back the browser's rounded position. Ignore only this write's
      // scroll event, so an immediate gesture in the other pane still works.
      applied.set(target, target.scrollTop);
    }
  }

  function align() {
    if (!end.write || !end.preview) return;
    if (source === write) move(preview, project(map, position, 'write', 'preview'));
    else move(write, project(map, position, 'preview', 'write'));
  }

  function refresh(from?: Pane) {
    const next = {
      write: write.clientHeight ? range(write) : end.write,
      preview: preview.clientHeight ? range(preview) : end.preview,
    };
    if (from && range(from)) source = from;
    const nextMap = scrollMap(readPoints?.() ?? [], next);
    const axis = source === write ? 'write' : 'preview';
    if (!from && end[axis] !== next[axis] && map.length > 2 && nextMap.length > 2) {
      // Width changes and late images can move even the pane being read.
      // Carry the paragraph and its local progress over to the new layout.
      const block = project(map, position, axis, 'block');
      position = project(nextMap, block, 'block', axis);
      move(source, position);
    } else if (source.clientHeight) {
      position = source.scrollTop;
    }
    end = next;
    map = nextMap;
    align();
  }

  function scroll(pane: Pane) {
    const expected = applied.get(pane);
    applied.delete(pane);
    if (pane.scrollTop === expected || !range(pane)) return;
    source = pane;
    position = pane.scrollTop;
    align();
  }

  return { scroll, refresh };
}

const preference = 'qs.editorSyncScroll';

export function useEditorScrollSync(
  input: RefObject<HTMLTextAreaElement>, render: RefObject<HTMLDivElement>, markdown: string,
) {
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(preference) !== '0'; } catch { return true; }
  });
  const sync = useRef<ReturnType<typeof createScrollSync>>();
  const hasContent = !!markdown.trim();

  useLayoutEffect(() => {
    const write = input.current;
    const preview = render.current;
    if (!enabled || !write || !preview) return;
    const pair = createScrollSync(write, preview, paragraphReader(write, preview));
    sync.current = pair;
    const fromWrite = () => pair.scroll(write);
    const fromPreview = () => pair.scroll(preview);
    write.addEventListener('scroll', fromWrite, { passive: true });
    preview.addEventListener('scroll', fromPreview, { passive: true });
    // Observe the content as well as the panes: images can load long after
    // Markdown was rendered without changing the preview's outer dimensions.
    const observer = new ResizeObserver(() => pair.refresh());
    observer.observe(write);
    observer.observe(preview);
    if (preview.firstElementChild) observer.observe(preview.firstElementChild);
    pair.refresh();
    return () => {
      observer.disconnect();
      write.removeEventListener('scroll', fromWrite);
      preview.removeEventListener('scroll', fromPreview);
      sync.current = undefined;
    };
  }, [enabled, input, render, hasContent]);

  // After a text edit, preserve the caret's viewport even if the last scroll
  // came from the preview and its new HTML is much taller or shorter.
  useLayoutEffect(() => { sync.current?.refresh(input.current ?? undefined); }, [input, markdown]);

  function toggle() {
    setEnabled(!enabled);
    try { localStorage.setItem(preference, enabled ? '0' : '1'); } catch { /* In-memory preference only. */ }
  }
  return { enabled, toggle };
}
