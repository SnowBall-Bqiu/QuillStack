// A field with punctuation is quoted, using the same escaped quote as CSV.
// Plain input keeps the existing Chinese and English comma shortcuts.
export function formatTags(tags: readonly string[] = []) {
  return tags.map(tag => /[,，"]/.test(tag) ? '"' + tag.replaceAll('"', '""') + '"' : tag).join('，');
}

export function parseTags(text: string) {
  const tags = new Set<string>();
  let field = '', quoted = false, closed = false;
  const finish = () => {
    if (field.trim()) tags.add(field.trim());
    field = '';
    closed = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',' || ch === '，') finish();
    else if (closed && ch.trim()) throw new Error('标签引号后需要用逗号分隔。');
    else if (!closed && !field.trim() && ch === '"') quoted = true;
    else field += ch;
  }
  if (quoted) throw new Error('请补齐标签末尾的英文双引号。');
  finish();
  return [...tags];
}
