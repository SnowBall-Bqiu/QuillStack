import type { Scope } from './import-options';

const limit = 128 * 1024 * 1024;
export function checkTransferSize(zip: Blob, decisions: object) {
  const options = JSON.stringify(decisions) + '\n';
  const n = new TextEncoder().encode(options).length;
  if (n > 2 * 1024 * 1024) throw new Error('确认信息超过 2 MiB，请分批导入。');
  if (zip.size + n > limit) throw new Error('ZIP 和确认信息合计超过 128 MiB，请拆分后再上传。');
  return options;
}

export async function packDirectory(files: File[], scopes: Scope[]) {
  const selected = new Set(scopes);
  const picked = new Map<string,File>();
  const indexed = selected.has('articles') || selected.has('pages');
  const manuscripts = indexed || selected.has('unlisted');
  const candidates = new Map<string,File>();
  const known = new Set<string>();
  let size = 0;
  function take(path: string, file: File) {
    const normalized = path.normalize('NFC').toLowerCase();
    if (known.has(normalized)) throw new Error('目录中存在重复文件路径 ' + path);
    if (file.size > limit / 2) throw new Error('单个文件超过 64 MiB ' + path);
    if (file.size + size > limit || picked.size >= 5000) throw new Error('选中文件超过 5,000 份或 128 MiB，请分批导入。');
    picked.set(path, file);
    size += file.size;
    known.add(normalized);
  }
  for (const file of files) {
    const raw = file.webkitRelativePath;
    const path = /^(content|public)\//.test(raw) ? raw : raw.slice(raw.indexOf('/') + 1);
    if (path === 'content/settings.yaml' && selected.has('settings') ||
        path === 'content/friends.yaml' && selected.has('friends') ||
        path === 'content/sitedoc.yaml' && manuscripts ||
        path === 'content/about.md' && selected.has('about') ||
        selected.has('media') && /^public\/(?!og\/|_qs-images\/)(?:.+\.(?:png|jpe?g|webp|avif|gif|ico|svg|bmp|tiff?|heic|heif|jxl)|(?:uploads|files)\/(?:[^/.][^/]*\/)*[^/.][^/]*\.[a-z0-9]{1,16})$/i.test(path)) {
      take(path,file);
    } else if (manuscripts && path !== 'content/about.md' && /^content\/.+\.m(?:arkdown|d)$/i.test(path)) {
      if (candidates.has(path)) throw new Error('目录中存在重复文件路径 ' + path);
      candidates.set(path, file);
    }
  }
  const doc = picked.get('content/sitedoc.yaml');
  if (!doc && indexed) throw new Error('导入文章或独立页需要 content/sitedoc.yaml。');
  const listed = new Set<string>();
  if (doc) {
    const { parse } = await import('yaml');
    const index = parse(await doc.text());
    for (const group of ['articles', 'pages'] as const) {
      for (const item of index?.[group] ?? []) {
        const rel = String(item?.contentPath ?? '').trim().replaceAll('\\','/');
        const path = rel.startsWith('content/') ? rel : 'content/posts/' + rel;
        const file = candidates.get(path);
        if (file && selected.has(group) && !picked.has(path)) take(path,file);
        listed.add(path);
      }
    }
  }
  if (selected.has('unlisted')) {
    for (const [path,file] of candidates) if (!listed.has(path)) take(path,file);
  }
  if (!picked.size) throw new Error('所选范围内没有可导入的文件，请检查目录或修改范围。');
  const content: Record<string,Uint8Array> = Object.create(null);
  let batch = 0;
  for (const [path,file] of picked) {
    content[path] = new Uint8Array(await file.arrayBuffer());
    if (++batch % 32 === 0) await new Promise(resolve => setTimeout(resolve,0));
  }
  const {zip} = await import('fflate');
  return new Promise<Blob>((resolve,reject) => {
    zip(content,{level:0},(error,data) => {
      if (error) reject(error);
      else resolve(new Blob([new Uint8Array(data)],{type:'application/zip'}));
    });
  });
}
