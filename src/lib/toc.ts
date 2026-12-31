import { marked, type Tokens } from 'marked';

export interface TOCItem {
  id: string;
  text: string;
  level: number;
}

function stripMarkdownInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
}

export function createHeadingId(text: string): string {
  const normalizedText = stripMarkdownInline(text);

  return normalizedText
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'section';
}

// Called once per document. Generated IDs must not collide with literal "title-2".
export function headingFactory() {
  const used = new Set<string>();
  const counts = new Map<string, number>();
  return (token: Tokens.Heading): TOCItem => {
    const base = createHeadingId(token.text);
    let counter = counts.get(base) ?? 1;
    let id = base;
    while (used.has(id)) id = base + '-' + (++counter);
    used.add(id);
    counts.set(base, counter);
    return { id, level: token.depth, text: stripMarkdownInline(token.text) || id };
  };
}

export function extractHeadings(content: string): TOCItem[] {
  const makeHeading = headingFactory();
  const items: TOCItem[] = [];
  marked.walkTokens(marked.lexer(content || '', { gfm: true }), token => {
    if (token.type === 'heading') items.push(makeHeading(token as Tokens.Heading));
  });
  return items;
}
