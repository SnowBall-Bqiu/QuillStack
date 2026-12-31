import { Marked, type Token } from 'marked';
import { mediaExtension } from './media-embed';

const markdown = new Marked({ extensions: [mediaExtension] });

// Keep the same distinction as the live CMS reader: attachments belong to
// the API origin, while article routes and ordinary site links stay local.
function mediaPath(raw: string) {
  const path = raw.startsWith('../') ? raw.slice(2) : raw;
  if (
    /^\/(?:uploads|images|files)\//.test(path) ||
    /^\/(?!\/|(?:posts?|pages|tags|category)\/)[^?#]+\.(?:png|svg|jpe?g|gif|avif|webp|ico|bmp|tiff?|heic|heif|jxl)(?:[?#]|$)/i.test(path)
  ) return path;
}

export function cmsMediaLink(href: string, origin: string) {
  const path = mediaPath(href.trim());
  return path ? origin + path : href;
}

// Preserve the original Markdown, including formatting, comments and examples.
// Only replace destinations in links, definitions, media blocks and HTML tags.
export function cmsMarkdown(source: string, origin: string) {
  const lines: string[] = [];
  const text = source.replace(/\r\n?|\n/g, (ending) => {
    lines.push(ending);
    return '\n';
  });
  const tokens = markdown.lexer(text);
  const edits = new Map<number, string>();
  const locate = (offset: number, raw: string) => {
    if (mediaPath(raw)) edits.set(offset, raw.startsWith('../') ? '..' : '');
  };
  function definitions(start: number, end: number) {
    const gap = text.slice(start, end);
    // Reference definitions are gaps in Marked's tokens, also inside quotes
    // and list items. The source still has the enclosing Markdown markers.
    for (const m of gap.matchAll(/^( {0,3}(?:>[ \t]{0,4}|(?:[*+-]|\d{1,9}[.)])[ \t]+)*\[[^\]\n]+\]:\s*)(?:<([^>\n]+)>|(\S+))/gm)) {
      locate(start + m.index + m[1].length + (m[2] ? 1 : 0), m[2] ?? m[3]);
    }
  }
  function candidates(value: string, at: number) {
    // Commas inside the URL are legal, including in image transformation
    // queries. Only a trailing comma or one after a descriptor ends a URL.
    let i = 0;
    while (i < value.length) {
      while (i < value.length && /[\s,]/.test(value[i])) i++;
      const start = i;
      while (i < value.length && !/\s/.test(value[i])) i++;
      const url = value.slice(start, i);
      locate(at + start, url.replace(/,+$/, ''));
      if (!url.endsWith(',')) {
        const comma = value.indexOf(',', i);
        if (comma < 0) break;
        i = comma + 1;
      }
    }
  }
  function htmlMedia(raw: string, pos: number) {
    // Ignore comments and examples individually, even when Marked returns the
    // entire HTML block as one token. Consume complete quoted attribute values.
    const tags = /<!--[\s\S]*?(?:-->|$)|<(pre|code|script|style)\b[\s\S]*?(?:<\/\1\s*>|$)|<(a|img|source|audio|video|track)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
    for (const tag of raw.matchAll(tags)) {
      if (!tag[2]) continue;
      const attrs = /\s+([^\s"'<>/=]+)\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>]+)/g;
      for (const attr of tag[0].matchAll(attrs)) {
        const name = attr[1].toLowerCase();
        const quote = +/^['"]/.test(attr[2]);
        const value = quote ? attr[2].slice(1, -1) : attr[2];
        const at = pos + tag.index + attr.index + attr[0].length - attr[2].length + quote;
        if (name === 'srcset') {
          candidates(value, at);
        } else if (['src', 'href', 'poster'].includes(name)) {
          locate(at + value.length - value.trimStart().length, value.trim());
        }
      }
    }
  }
  // Marked removes quote markers and list indentation on every nested line.
  // Consume a whole literal block before looking for repeated links after it.
  // Otherwise an example can be mistaken for the real destination, or for a
  // missing definition in the gap between neighbouring tokens.
  function wrappedBlock(raw: string, cursor: number, end: number) {
    const lines = raw.split('\n');
    const pos = text.indexOf(lines[0], cursor);
    if (!lines[0] || pos < 0 || pos >= end) return;
    let at = pos + lines[0].length;
    for (let i = 1; i < lines.length; i++) {
      if (at >= end || text[at] !== '\n') return;
      at++;
      if (!lines[i] && i === lines.length - 1) break;
      const next = text.indexOf('\n', at);
      const lineEnd = next < 0 ? end : Math.min(next, end);
      const from = lineEnd - lines[i].length;
      if (from < at || !/^[>\t ]*$/.test(text.slice(at, from)) || !text.startsWith(lines[i], from)) return;
      at = lineEnd;
    }
    return { pos, raw: text.slice(pos, at) };
  }
  function scan(items: Token[], start: number, end: number, top = false) {
    let cursor = start;
    for (const item of items) {
      let raw = item.raw;
      if (!raw) continue;
      let pos = text.indexOf(raw, cursor);
      if ((pos < 0 || pos + raw.length > end) && raw.includes('\n')) {
        const block = wrappedBlock(raw, cursor, end);
        if (block) ({ pos, raw } = block);
      }
      const children: Token[] | undefined =
        item.type === 'list'
          ? item.items
          : item.type === 'table'
            ? [...item.header, ...item.rows.flat()].flatMap((cell) => cell.tokens)
            : 'tokens' in item
              ? item.tokens
              : undefined;
      if (pos < 0 || pos + raw.length > end) {
        // Quoted and nested list text can lose indentation in Marked.
        if (children) cursor = scan(children, cursor, end);
        continue;
      }
      if (top && pos > cursor) definitions(cursor, pos);
      cursor = pos + raw.length;
      // An outer link can wrap a linked image or contain literal links in
      // inline code. Search for its destination after the label, not inside.
      const nestedBlock = item.type === 'blockquote' || item.type === 'list_item';
      const labelEnd = children && (children.length || nestedBlock)
        ? scan(children, pos, cursor, nestedBlock)
        : pos;
      if ((item.type === 'link' || item.type === 'image') && raw.endsWith(')')) {
        const m = /\]\(\s*<?(?=(?:\.\.)?\/)/.exec(raw.slice(labelEnd - pos));
        if (m) locate(labelEnd + m.index + m[0].length, item.href);
      }
      if (item.type === 'qsPlayer') {
        const m = /\]\(((?:\.\.)?\/[^\s)]+)/.exec(raw);
        if (m) locate(pos + m.index + 2, m[1]);
      }
      if (item.type === 'html' && !('inRawBlock' in item && item.inRawBlock)) htmlMedia(raw, pos);
    }
    if (top && end > cursor) definitions(cursor, end);
    return cursor;
  }
  scan(tokens, 0, text.length, true);
  if (!edits.size) return source;
  const parts: string[] = [];
  let cursor = 0,
    line = 0;
  for (const [at, prefix] of [...edits.entries()].sort((a, b) => a[0] - b[0])) {
    parts.push(text.slice(cursor, at), origin);
    cursor = at + prefix.length;
  }
  return (parts.join('') + text.slice(cursor)).replace(/\n/g, () => lines[line++]);
}
