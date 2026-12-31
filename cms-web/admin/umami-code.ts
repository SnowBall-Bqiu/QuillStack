import { umamiOptions } from '@/lib/umami-config';
import type { ReaderServices } from '@/lib/reader-service-settings';

// Read values as plain text. Never insert pasted HTML or retain inline code.
export function readUmamiCode(text: string): ReaderServices | undefined {
  if (text.length > 8192) return;
  const source = /^<script\b([^<>]*)>\s*<\/script\s*>$/i.exec(text.trim())?.[1];
  if (!source) return;
  const attributes = new Map<string, string>();
  const token = /\s+([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\u0060=<>]+)))?/y;
  let cursor = 0;
  while (cursor < source.trimEnd().length) {
    token.lastIndex = cursor;
    const pair = token.exec(source);
    if (!pair) return;
    const key = pair[1].toLowerCase();
    const value = pair[2] ?? pair[3] ?? pair[4];
    if (attributes.has(key) || key.startsWith('on')) return;
    if (value === undefined && key !== 'async' && key !== 'defer') return;
    attributes.set(key, value ?? '');
    cursor = token.lastIndex;
  }
  const script = attributes.get('src');
  if (!script) return;
  const settings = {
    umamiWebsiteId: attributes.get('data-website-id') ?? '',
    umamiScriptUrl: script,
    // A new script must not post to a previous proxy. Site-wide limits,
    // however, stay in effect unless the snippet explicitly changes them.
    umamiHostUrl: attributes.get('data-host-url') ?? '',
    ...(attributes.has('data-domains') ? { umamiDomains: attributes.get('data-domains') } : {}),
    umamiTag: attributes.get('data-tag') ?? '',
  };
  if (umamiOptions(settings)) return settings;
}
