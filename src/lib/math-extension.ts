import type { RendererExtension, TokenizerExtension } from 'marked';

const markup: RendererExtension['renderer'] = (token) => {
  const tag = token.type === 'qsDisplayMath' ? 'div' : 'span';
  const escaped = token.text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  return (
    '<' +
    tag +
    ' class="qs-math" data-tex="' +
    (tag === 'span' ? 'inline' : 'display') +
    '">' +
    escaped +
    '</' +
    tag +
    '>'
  );
};

export const displayMath: TokenizerExtension & RendererExtension = {
  name: 'qsDisplayMath',
  level: 'block',
  start(src) {
    return src.match(/^\$\$/m)?.index;
  },
  tokenizer(src) {
    const part = /^\$\$[ \t]*\n?([\s\S]{1,8192}?)\$\$[ \t]*(?:\n|$)/.exec(src);
    if (!part || !part[1].trim()) return;
    return { type: 'qsDisplayMath', raw: part[0], text: part[1].trim() };
  },
  renderer: markup,
};

export const inlineMath: TokenizerExtension & RendererExtension = {
  name: 'qsInlineMath',
  level: 'inline',
  start(src) {
    return src.match(/\\\(|\$(?![\s$])/)?.index;
  },
  tokenizer(src) {
    const delimited = /^\\\((.{1,2048}?)\\\)/.exec(src);
    const part = delimited || /^\$(?![\s$])([^$\n]{1,2048}?)\$(?![\d$])/.exec(src);
    if (this.lexer.state.inRawBlock) {
      // Keep escaped parentheses verbatim without consuming the closing HTML tag.
      if (delimited && !delimited[0].includes('<')) {
        return { type: 'text', raw: delimited[0], text: delimited[0] };
      }
      return;
    }
    // Leave prices and prose alone. Explicit \( … \) supports any expression.
    if (!part || (!delimited && !/^[a-zA-Z]$|[\\^_+={}\-*/]/.test(part[1]))) return;
    return { type: 'qsInlineMath', raw: part[0], text: part[1] };
  },
  renderer: markup,
};

export async function typeset(root: Element, active: () => boolean) {
  const nodes = root.querySelectorAll<HTMLElement>('.qs-math[data-tex]');
  if (!nodes.length) return;
  const { default: katex } = await import('katex');
  for (const node of nodes) {
    if (!active() || !node.isConnected || node.closest('pre,code') || node.querySelector('math'))
      continue;
    const source = node.textContent || '';
    if (!source || source.length > 8192) continue;
    try {
      // MathML uses native browser layout. Do not grant access to arbitrary
      // HTML, styles, images or network resources through TeX commands.
      katex.render(source, node, {
        displayMode: node.dataset.tex === 'display',
        trust: false,
        maxSize: 20,
        maxExpand: 500,
        output: 'mathml',
        throwOnError: true,
        strict: 'ignore',
      });
    } catch {
      node.textContent = source;
    }
  }
}
