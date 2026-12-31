import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';

const local = name => new URL(name, import.meta.url);
const manifest = JSON.parse(await readFile(local('manifest.json'), 'utf8'));
const html = Buffer.from((await readFile(local('baiqiu.html'), 'utf8')).replaceAll('\r\n','\n'));
if (html.length > 65536) throw Error('插件入口超过 64 KiB');
manifest.integrity = { 'baiqiu.html': 'sha256:' + createHash('sha256').update(html).digest('hex') };
const data = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
await writeFile(local('manifest.json'), data);
// Only the two public files belong in the installation archive.
await writeFile(local('baiqiu.zip'), zipSync({ 'manifest.json':data, 'baiqiu.html':html },
  { level:9, mtime:new Date(2000,0,1) }));
