import type { TokenizerAndRendererExtension } from 'marked';

export interface MarkdownPlugin {
  readonly name: string;
  readonly extensions?: readonly TokenizerAndRendererExtension[];
  // Only trusted code bundled at build time can supply HTML. Return undefined
  // to defer to another highlighter or the built-in plain text fallback.
  readonly highlight?: (source: string, language: string) => string | undefined;
}

export function defineMarkdownPlugin<T extends MarkdownPlugin>(plugin: T) {
  return plugin;
}

// Local extensions registered here are included in the static reader, the
// CMS reader and editor. Configuration files never load executable modules.
export const siteMarkdownPlugins: readonly MarkdownPlugin[] = [];
