import { randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

export function deployment({site, mysql, seed, port}) {
  let address;
  try {address=new URL(site);} catch {throw new Error('站点地址无效');}
  if (!/^https?:\/\/[^/]/i.test(site) || /[?#\\\s\x00-\x1f\x7f]/.test(site) ||
      !['http:','https:'].includes(address.protocol) || address.username || address.password ||
      address.pathname!=='/' || address.search || address.hash) throw new Error('需要 HTTP(S) 站点的根地址。');
  if (!/^\d+$/.test(port)||Number(port)<1||Number(port)>65535) throw new Error('端口应为 1 到 65535 的整数。');
  if (mysql!==undefined) {
    let db;
    try {db=new URL(mysql);} catch {throw new Error('请先将 MySQL 连接串放入 DATABASE_URL。');}
    if (db.protocol!=='mysql:' || !db.host || db.port==='0' || !/^\/[^/]+$/.test(db.pathname) ||
        /['#\\\s\x00-\x1f\x7f]/.test(mysql)) {
      throw new Error('请检查 MySQL 主机及库名，账号和密码的特殊字符需要 URL 编码。');
    }
  }
  return [
    '# QuillStack 个人部署配置，勿提交到版本库或发给他人。',
    'CMS_SITE_URL='+address.origin,
    'CMS_PORT=127.0.0.1:'+Number(port),
    'CMS_ADMIN_TOKEN='+randomBytes(32).toString('hex'),
    'CMS_SEED_CONTENT='+Boolean(seed),
    "DATABASE_URL='"+(mysql??'sqlite:///data/cms.db?mode=rwc')+"'",
    '',
  ].join('\n');
}
// Compose mounts only ./data. Copy optional seed files once into an empty
// directory so neither the site sources nor public/ need a runtime mount.
export async function prepareData(root, seed) {
  const data = join(root, 'data');
  await mkdir(data, { recursive: true, mode: 0o700 });
  if (!(await lstat(data)).isDirectory()) throw new Error('请使用真实的 data 目录。');
  if (!seed) return;
  if ((await readdir(data)).length) throw new Error('data 目录已有文件，已取消首次导入。请保留已有数据并选择不导入。');
  for (const folder of ['content', 'public']) {
    const from = join(root, folder);
    const info = await lstat(from).catch((error) => {
      if (folder === 'public' && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) continue;
    if (!info.isDirectory()) throw new Error(folder + ' 必须是实际目录。');
    await cp(from, join(data, folder), {
      recursive: true, force: false, errorOnExist: true,
      filter: async (file) => {
        if (basename(file).startsWith('.') || file === join(root, 'public', 'og') ||
            file === join(root, 'public', '_qs-images')) return false;
        const entry = await lstat(file);
        return entry.isFile() || entry.isDirectory();
      },
    });
  }
}

async function setup() {
  const cli=createInterface({input:process.stdin,output:process.stdout});
  try {
    const envExists = await lstat('.env').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (envExists) throw new Error('已存在 .env，原配置未改动。');
    const engine=(await cli.question('数据库  1 · SQLite（默认）  2 · 已有 MySQL 空库  ')).trim()||'1';
    if(!['1','2'].includes(engine))throw new Error('数据库选项应为 1 或 2。');
    const port=(await cli.question('本机监听端口 [9100]  ')).trim()||'9100';
    const defaultUrl='http://localhost:'+port;
    const site=(await cli.question('读者站点根地址 ['+defaultUrl+']  ')).trim()||defaultUrl;
    const source=(await cli.question('首装内容  1 · 复制仓库内容到空的 ./data 并导入  2 · 使用已有数据或在后台创建（默认）  ')).trim()||'2';
    if(!['1','2'].includes(source))throw new Error('内容选项应为 1 或 2。');
    const file=deployment({site,port,mysql:engine==='2'?process.env.DATABASE_URL||'':undefined,seed:source==='1'});
    await prepareData(process.cwd(), source === '1');
    await writeFile('.env',file,{mode:0o600,flag:'wx'});
    console.log('已创建本地 .env，端口仅绑定回环地址。');
    console.log('运行 docker compose up -d --build 后打开 '+new URL(site).origin+'/admin/ 。');
    console.log('从 .env 取出 CMS_ADMIN_TOKEN 创建站主。安装后如不使用运维令牌，请移除该值并重新创建 CMS 容器。');
  } finally {cli.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  setup().catch(e=>{
    console.error(e.code==='EEXIST'?'已存在 .env，原配置未改动。':e.message);
    process.exitCode=1;
  });
}
