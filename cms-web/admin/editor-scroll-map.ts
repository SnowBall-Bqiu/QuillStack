export type ScrollPoint = { write: number; preview: number };

// A textarea doesn't expose line boxes. Lay out its plain text once with the
// same wrapping and usable width, including any space reserved for a scrollbar.
function measureText(value: string, width: number, style: CSSStyleDeclaration, offsets: number[]) {
  const mirror = document.createElement('div');
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', pointerEvents: 'none', contain: 'strict',
    top: '0', left: '0', height: '0', overflow: 'hidden', boxSizing: 'border-box',
    width: width + 'px', paddingInline: style.paddingInline,
    fontFamily: style.fontFamily, fontSize: style.fontSize, fontStyle: style.fontStyle,
    fontWeight: style.fontWeight, letterSpacing: style.letterSpacing,
    // Keep the textarea's unitless line height. Rounding it to a CSS pixel
    // length can accumulate several pixels of error over a long article.
    lineHeight: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
    wordSpacing: style.wordSpacing, tabSize: style.tabSize, whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap, wordBreak: style.wordBreak,
  });
  // Each range starts at its own text node so the browser doesn't have to
  // search an increasingly long prefix for every paragraph.
  offsets.sort((a, b) => a - b);
  const nodes = offsets.map((start, i) => document.createTextNode(value.slice(start, offsets[i + 1])));
  const first = document.createTextNode(value.slice(0, offsets[0]));
  if (first.length) mirror.append(first);
  for (const node of nodes) mirror.append(node);
  document.body.append(mirror);
  try {
    const range = document.createRange();
    function top(node: Text) {
      range.setStart(node, 0);
      range.collapse(true);
      return range.getBoundingClientRect().top;
    }
    const origin = top(first.length ? first : nodes[0]);
    return new Map(offsets.map((offset, i) => [offset, Math.round(top(nodes[i]) - origin)]));
  } finally {
    mirror.remove();
  }
}

export function paragraphReader(write: HTMLTextAreaElement, preview: HTMLDivElement) {
  // Each pane can be hidden independently on mobile. Retain its last layout
  // until it becomes measurable again, keyed by source position, not text.
  let lines = new Map<number, number>();
  let blocks = new Map<number, number>();
  let lastValue = '';
  let lastLayout = '';

  return function read(): ScrollPoint[] {
    const value = write.value;
    const nodes = new Map<number, HTMLElement>();
    for (const el of preview.querySelectorAll<HTMLElement>('[data-source-offset]')) {
      const offset = Number(el.dataset.sourceOffset);
      if (Number.isInteger(offset) && offset >= 0 && offset < value.length && !nodes.has(offset)) {
        nodes.set(offset, el);
      }
    }
    if (!nodes.size) return [];
    if (write.clientWidth) {
      const style = getComputedStyle(write);
      const width = parseFloat(style.width) - (write.offsetWidth - write.clientWidth);
      const layout = [width, style.paddingInline, style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight,
        style.letterSpacing, style.wordSpacing, style.tabSize].join('|');
      const offsets = [...nodes.keys()];
      if (lastValue !== value || lastLayout !== layout || lines.size !== nodes.size ||
          offsets.some(offset => !lines.has(offset))) {
        lines = measureText(value, width, style, offsets);
        lastValue = value;
        lastLayout = layout;
      }
    }
    if (preview.clientHeight) {
      const origin = preview.getBoundingClientRect().top + preview.clientTop +
        parseFloat(getComputedStyle(preview).paddingTop) - preview.scrollTop;
      blocks = new Map();
      for (const [offset, el] of nodes) {
        blocks.set(offset, el.getBoundingClientRect().top - origin);
      }
    }
    const points: ScrollPoint[] = [];
    for (const [offset, top] of blocks) {
      const line = lines.get(offset);
      if (line !== undefined) points.push({ write: line, preview: top });
    }
    return points;
  };
}
