import { renderMarkdown } from '@/lib/render-markdown';
import type { ReaderArticle } from '@/lib/reader';
import { MarkdownBody } from '@/components/site/MarkdownBody';

type MarkdownRendererProps = {
  content: string;
  sanitize?: (html: string) => string;
  imageVariants?: ReaderArticle['imageVariants'];
  sourceMap?: boolean;
};

export function MarkdownRenderer({ content, sanitize, imageVariants, sourceMap }: MarkdownRendererProps) {
  const { html } = renderMarkdown(content, imageVariants, sourceMap);
  return <MarkdownBody html={sanitize ? sanitize(html) : html} />;
}
