import { marked, type TokenizerExtension, type RendererExtension, type Tokens } from 'marked';
import { iconSvgs } from './admonition-icons';

export type AdmonitionType = 'info' | 'warning' | 'tip' | 'danger' | 'note';

// Admonition 配置（与 Admonition.tsx 中的配置保持一致）
const admonitionConfig = {
  info: {
    label: '信息',
    bgColor: 'bg-blue-50 dark:bg-blue-950/30',
    borderColor: 'border-blue-200 dark:border-blue-800',
    borderLeftColor: 'border-l-blue-500 dark:border-l-blue-400',
    textColor: 'text-blue-800 dark:text-blue-200',
    iconColor: 'text-blue-500 dark:text-blue-400',
  },
  warning: {
    label: '警告',
    bgColor: 'bg-yellow-50 dark:bg-yellow-950/30',
    borderColor: 'border-yellow-200 dark:border-yellow-800',
    borderLeftColor: 'border-l-yellow-500 dark:border-l-yellow-400',
    textColor: 'text-yellow-800 dark:text-yellow-200',
    iconColor: 'text-yellow-500 dark:text-yellow-400',
  },
  tip: {
    label: '技巧',
    bgColor: 'bg-green-50 dark:bg-green-950/30',
    borderColor: 'border-green-200 dark:border-green-800',
    borderLeftColor: 'border-l-green-500 dark:border-l-green-400',
    textColor: 'text-green-800 dark:text-green-200',
    iconColor: 'text-green-500 dark:text-green-400',
  },
  danger: {
    label: '危险',
    bgColor: 'bg-red-50 dark:bg-red-950/30',
    borderColor: 'border-red-200 dark:border-red-800',
    borderLeftColor: 'border-l-red-500 dark:border-l-red-400',
    textColor: 'text-red-800 dark:text-red-200',
    iconColor: 'text-red-500 dark:text-red-400',
  },
  note: {
    label: '备注',
    bgColor: 'bg-gray-50 dark:bg-gray-900/50',
    borderColor: 'border-gray-200 dark:border-gray-700',
    borderLeftColor: 'border-l-gray-500 dark:border-l-gray-400',
    textColor: 'text-gray-800 dark:text-gray-200',
    iconColor: 'text-gray-500 dark:text-gray-400',
  },
};

// Admonition 语法正则匹配
// 匹配格式: > [!TYPE]
// > content line 1
// > content line 2
const ADMONITION_REGEX = /^> \[!(INFO|WARNING|TIP|DANGER|NOTE)\]\s*\n(?:>.*\n?)+/i;

interface AdmonitionToken extends Tokens.Generic {
  type: 'admonition';
  admonitionType: AdmonitionType;
  content: string;
  raw: string;
}

/**
 * 提取 Admonition 内容（去除每行的 > 前缀）
 */
function extractAdmonitionContent(rawText: string): string {
  // Only strip the quote marker. Preserve list and code indentation.
  return rawText.split('\n').slice(1).map(line => line.replace(/^> ?/, '')).join('\n').trimEnd();
}

/**
 * Admonition Tokenizer Extension
 * 在 marked 解析前识别并提取 Admonition 语法
 */
const admonitionTokenizer: TokenizerExtension = {
  name: 'admonition',
  level: 'block',
  start(src: string) {
    const match = src.match(/^> \[!/m);
    return match ? match.index : -1;
  },
  tokenizer(this, src: string): AdmonitionToken | undefined {
    const match = ADMONITION_REGEX.exec(src);
    if (match) {
      const raw = match[0];
      const admonitionType = match[1].toLowerCase() as AdmonitionType;
      const content = extractAdmonitionContent(raw);

      return {
        type: 'admonition',
        raw,
        admonitionType,
        content,
      };
    }
    return undefined;
  },
};

/**
 * Admonition Renderer Extension
 * 将 Admonition Token 渲染为 HTML
 */
const admonitionRenderer: RendererExtension = {
  name: 'admonition',
  renderer(token: Tokens.Generic) {
    if (token.type === 'admonition') {
      const admonitionToken = token as AdmonitionToken;
      const { admonitionType, content } = admonitionToken;

      // Use this document's renderer so headings, video, pictures and code
      // behave the same inside and outside callouts.
      const blocks = marked.lexer(content, { ...this.parser.options, gfm: true, breaks: true });
      const first = blocks[0];
      const cleanContent = blocks.length === 1 && first?.type === 'paragraph' && first.tokens
        ? this.parser.parseInline(first.tokens)
        : this.parser.parse(blocks);

      return generateAdmonitionHtml(admonitionType, cleanContent);
    }
    return false;
  },
};

/**
 * 设置 marked 使用 Admonition 扩展
 */
export function setupMarkedWithAdmonition() {
  marked.use({
    extensions: [admonitionTokenizer, admonitionRenderer],
  });
}

/**
 * 生成 Admonition HTML（用于服务器端渲染）
 */
export function generateAdmonitionHtml(type: AdmonitionType, content: string): string {
  const config = admonitionConfig[type];
  const iconSvg = iconSvgs[type];

  return `
    <div class="admonition my-6 rounded-lg border border-l-4 p-4 ${config.bgColor} ${config.borderColor} ${config.borderLeftColor}" data-admonition-type="${type}">
      <div class="flex items-start gap-3">
        <div class="flex-shrink-0 mt-0.5 ${config.iconColor}" data-admonition-icon="${type}" aria-hidden="true">
          ${iconSvg}
        </div>
        <div class="flex-1 min-w-0">
          <div class="font-headline font-semibold text-sm mb-1 ${config.textColor}">
            ${config.label}
          </div>
          <div class="text-sm leading-relaxed admonition-content ${config.textColor}">
            ${content}
          </div>
        </div>
      </div>
    </div>
  `;
}

/**
 * 预处理 Markdown 内容，在 marked.parse 之前使用
 * 用于处理多行 Admonition 内容
 */
export function preprocessAdmonitions(content: string): string {
  // 保留原文，让 tokenizer 处理整段引用。
  return content;
}

export { admonitionTokenizer, admonitionRenderer };
