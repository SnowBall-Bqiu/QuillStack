import { marked } from 'marked';
import { decodeHTMLStrict } from 'entities';

// Mirror the reader text projection in services/cms/src/search.rs.
export function searchText(markdown: string) {
  const html = marked.parse(markdown, {gfm:true, async:false});
  if (typeof html !== 'string') throw new Error('Search indexing requires synchronous Markdown parsing');
  return decodeHTMLStrict(html
    .replace(/<!--[\s\S]*?-->|<(pre|script|style|iframe|template|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(?:strong|em|del|code|a|span|b|i)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi, '')
    .replace(/<(?:"[^"]*"|'[^']*'|[^>"'])*>/g, ' '))
    .replace(/\s+/g,' ').trim().normalize('NFC');
}
