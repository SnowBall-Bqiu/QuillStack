import type { RendererExtension, TokenizerExtension } from 'marked';

const audio = new Set(['mp3', 'wav', 'flac', 'ogg', 'aac', 'm4a', 'opus', 'oga']);
const video = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'avi', 'mkv']);
export type PlayerKind = 'audio' | 'video';
function pathKind(path: string): PlayerKind | undefined {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return audio.has(ext) ? 'audio' : video.has(ext) ? 'video' : undefined;
}

export function playerKind(url: string): PlayerKind | undefined {
  try {
    return pathKind(decodeURIComponent(url.split(/[?#]/, 1)[0]));
  } catch {
    return;
  }
}

// Keep a playable URL in the original Markdown link syntax. The static index,
// CMS file reference scanner and rename operation can all recognize it.
export function mediaSource(raw: string, kind: PlayerKind) {
  const value = raw.replace(/^\.\.\/(files|uploads)\//, '/$1/');
  if (value.length > 4096 || /[\\\s\x00-\x1f<>"']/.test(value)) return;
  const local = /^\/(?!\/)/.test(value);
  if (!local && !/^https?:\/\/[^/]/i.test(value)) return;
  try {
    const url = new URL(value, 'https://local.invalid');
    if (url.username || url.password || !/^https?:$/.test(url.protocol)) return;
    const path = decodeURIComponent(value.split(/[?#]/, 1)[0]);
    if (
      path.includes('\\') ||
      path.split('/').some((part) => part === '..' || part === '.') ||
      /[\x00-\x1f]/.test(path)
    )
      return;
    // Encoded # and ? are part of the filename, not query/fragment delimiters.
    const actual = pathKind(path);
    if (actual ? actual !== kind : local || /\.[a-z0-9]{1,10}$/i.test(url.pathname)) return;
    return value;
  } catch {
    return;
  }
}

export function playerMarkdown(url: string, kind: PlayerKind, title = '') {
  const path = url.trim().replaceAll('(', '%28').replaceAll(')', '%29').replaceAll(' ', '%20');
  if (!mediaSource(path, kind)) throw new Error('请填写有效的音视频文件地址，并检查所选类型。');
  const name = Array.from(title.replace(/[\r\n"\\<>]/g, ' ').trim()).slice(0, 120).join('');
  return '\n@[' + kind + '](' + path + (name ? ' "' + name + '"' : '') + ')\n';
}

const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
export const mediaExtension: TokenizerExtension & RendererExtension = {
  name: 'qsPlayer',
  level: 'block',
  start(src) {
    return src.match(/^@\[(?:audio|video)\]\(/m)?.index;
  },
  tokenizer(src) {
    const line = /^@\[(audio|video)\]\(([^\n]*)\)[ \t]*(?:\n|$)/.exec(src);
    if (!line) return;
    const details = /^(\S+?)(?:[ \t]+"([^"\n]*)")?$/.exec(line[2].trim());
    const kind = line[1] as PlayerKind;
    return {
      type: 'qsPlayer',
      raw: line[0],
      kind,
      src: details && mediaSource(details[1], kind),
      title: details?.[2],
    };
  },
  renderer(token) {
    if (!token.src || (token.kind !== 'audio' && token.kind !== 'video'))
      return '<p>' + escape(token.raw.trim()) + '</p>\n';
    const src = escape(token.src);
    const label = escape(token.title || token.kind);
    return (
      '<div class="qs-player"><' +
      token.kind +
      ' controls preload="none"' +
      (token.kind === 'video' ? ' playsinline data-qs-player="video"' : '') +
      ' aria-label="' +
      label +
      '" src="' +
      src +
      '"></' +
      token.kind +
      '><a href="' +
      src +
      '" rel="noreferrer">' +
      label +
      '</a></div>\n'
    );
  },
};
