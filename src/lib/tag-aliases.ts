import { createHash } from 'node:crypto';
import { compareLabels, type TagAliases } from './taxonomy';

// Use Alphabetic + Number to match Rust char::is_alphanumeric, including
// vowel signs that are outside the Unicode Letter general category.
// Keep existing portable URLs. The first label in UTF-8 order owns a spelling
// on case-insensitive volumes. The reserved prefix can never be a literal slug.
export function tagAliases(names: Iterable<string>): TagAliases {
  const used = new Set<string>();
  const aliases = new Map<string, string>();
  for (const label of [...new Set(names)].sort(compareLabels)) {
    const key = label.normalize('NFC').toUpperCase();
    if (Buffer.byteLength(label) <= 96 && /^[\p{Alphabetic}\p{N}_+ -][\p{Alphabetic}\p{N}._+ ~-]*$/u.test(label)
        && !label.endsWith('.') && !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/.test(key)
        && !used.has(key)) {
      used.add(key);
    } else {
      aliases.set(label, '~t-' + createHash('sha256').update(label).digest('hex'));
    }
  }
  return Object.fromEntries(aliases);
}
