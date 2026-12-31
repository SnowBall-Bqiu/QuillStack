import { Marked, Renderer, type Token, type TokenizerExtensionFunction } from 'marked';
import hljs from 'highlight.js/lib/common';
import { headingFactory, type TOCItem } from './toc';
import { bilibiliExtension, bilibiliRenderer } from './bilibili-extension';
import { admonitionRenderer, admonitionTokenizer } from './markdown-extensions';
import type { ReaderArticle } from './reader';

import { mediaExtension } from './media-embed';
import { displayMath, inlineMath } from './math-extension';
import { siteMarkdownPlugins, type MarkdownPlugin } from './markdown-plugins';

export const builtinPlugins: readonly MarkdownPlugin[] = [
  { name:'highlight', highlight(source, language) {
    return language && hljs.getLanguage(language)
      ? hljs.highlight(source, {language,ignoreIllegals:true}).value : undefined;
  }},
  { name:'bilibili', extensions:[bilibiliExtension,bilibiliRenderer] },
  { name:'admonitions', extensions:[admonitionTokenizer,admonitionRenderer] },
  { name:'math', extensions:[displayMath,inlineMath] },
  { name:'media', extensions:[mediaExtension] },
];

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function withOffset(html: string, offset?: number) {
  if (offset === undefined) return html;
  return html.replace(/^(\s*<[a-z][\w-]*)(?=[\s/>])/i, `$1 data-source-offset="${offset}"`);
}

function renderWithOffsets(content: string, renderer: Renderer, markdown: Marked) {
  const source = content.replace(/\r\n?/g, '\n');
  // Observe the lexer's actual position before each top-level block. Markdown
  // definitions consume input without emitting tokens, so summing raw lengths
  // would cause drift. Undo Marked's expansion of leading tabs to four spaces.
  const starts: number[] = [];
  const tabs = source.matchAll(/^ *(\t+)/gm);
  let tab = tabs.next().value;
  let extra = 0;
  let length = 0;
  const recordStart: TokenizerExtensionFunction = function (remaining, tokens) {
    if (tokens === this.lexer.tokens) {
      length ||= remaining.length;
      const position = length - remaining.length;
      while (tab && tab.index + extra < position) {
        extra += 3 * tab[1].length;
        tab = tabs.next().value;
      }
      starts[tokens.length] = position - extra;
    }
    return undefined;
  };
  const extensions = markdown.defaults.extensions!;
  const blocks = markdown.lexer(source, {
    ...markdown.defaults,
    extensions: { ...extensions, block: [recordStart, ...(extensions.block ?? [])] },
  });
  const parser = new markdown.Parser({ ...markdown.defaults, renderer });
  const offsets = new WeakMap<Token, number>();
  const image = renderer.image;
  const html = renderer.html.bind(renderer);
  const listItem = renderer.listitem.bind(renderer);
  const paragraph = renderer.paragraph.bind(renderer);
  renderer.image = token => withOffset(image(token), offsets.get(token));
  renderer.html = token => withOffset(html(token), offsets.get(token));
  renderer.listitem = token => withOffset(listItem(token), offsets.get(token));
  renderer.paragraph = token => withOffset(paragraph(token), offsets.get(token));

  // Walk in source order, including text and code spans, so repeated images
  // within the same paragraph each get their own position.
  function locate(children: Token[], raw: string, start: number, cursor = 0): number {
    for (const child of children) {
      const nested = child.type === 'list' ? child.items : 'tokens' in child && child.tokens;
      const index = raw.indexOf(child.raw, cursor);
      if (index < 0) {
        // Marked removes indentation and quote prefixes in nested text. Its
        // individual image tokens still match the original block verbatim.
        if (nested) cursor = locate(nested, raw, start, cursor);
        continue;
      }
      cursor = index + child.raw.length;
      if (child.type === 'image' || child.type === 'list_item' || child.type === 'paragraph' ||
          (child.type === 'html' && /^<img\b/i.test(child.raw))) {
        offsets.set(child, start + index);
      }
      if (nested) locate(nested, child.raw, start + index);
    }
    return cursor;
  }

  return blocks.map((block, i) => {
    const start = starts[i];
    if ('tokens' in block && block.tokens) locate(block.tokens, block.raw, start);
    if (block.type === 'list') locate(block.items, block.raw, start);
    const rendered = parser.parse([block]);
    if (block.type === 'html' && /^ *<img\b/i.test(rendered)) {
      // Adjacent raw image lines can form a single HTML block.
      return rendered.replace(/^ *<img(?=[\s/>])/gim, (tag, index) =>
        `${tag} data-source-offset="${start + index}"`);
    }
    return withOffset(rendered, start);
  }).join('');
}

export function createMarkdownRenderer(plugins: readonly MarkdownPlugin[]) {
  const names = new Set<string>();
  for (const p of plugins) {
    if (!/^[a-z][a-z0-9-]*$/.test(p.name) || names.has(p.name)) throw new Error('无效或重复的 Markdown 插件名称 ' + p.name);
    names.add(p.name);
  }
  const markdown = new Marked({ extensions:plugins.flatMap(p => p.extensions ?? []) });
  const highlighters = plugins.flatMap(p => p.highlight ? [p.highlight] : []).reverse();

  return function render(content: string, variants?: ReaderArticle['imageVariants'], sourceMap = false) {
    const headings: TOCItem[] = [];
    const makeHeading = headingFactory();
    const renderer = new Renderer();
    renderer.heading = token => {
      const heading = makeHeading(token);
      headings.push(heading);
      const tag = 'h' + token.depth;
      return '<' + tag + ' tabindex="-1" id="' + heading.id + '">' +
        renderer.parser.parseInline(token.tokens) + '</' + tag + '>\n';
    };
    renderer.code = token => {
      const language = token.lang?.trim().split(/\s+/)[0].toLowerCase() || '';
      let value: string | undefined;
      for (const highlight of highlighters) {
        value = highlight(token.text, language);
        if (value !== undefined) break;
      }
      value ??= escapeHtml(token.text);
      return '<div class="article-code"><div class="article-code-bar"><span>' +
        escapeHtml(language || 'text') + '</span></div><pre><code class="hljs">' +
        value + '</code></pre></div>\n';
    };
    const table = renderer.table.bind(renderer);
    renderer.table = token => '<div class="article-table">' + table(token) + '</div>\n';
    const image = renderer.image.bind(renderer);
    renderer.image = token => {
      const fallback = image(token).replace('<img ', '<img loading="lazy" decoding="async" ');
      const variant = variants?.[token.href];
      if (!variant?.srcSet) return fallback;
      return '<picture><source type="image/webp" sizes="(max-width: 860px) 100vw, 800px" srcset="' +
        escapeHtml(variant.srcSet) + '">' + fallback.replace('<img ', '<img width="' +
        variant.width + '" height="' + variant.height + '" ') + '</picture>';
    };
    const html = sourceMap
      ? renderWithOffsets(content || '', renderer, markdown)
      : markdown.parse(content || '', { gfm: true, renderer, async: false }) as string;
    return { html, headings };
  };
}

export const renderMarkdown = createMarkdownRenderer([...builtinPlugins,...siteMarkdownPlugins]);
