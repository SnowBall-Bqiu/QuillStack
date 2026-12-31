import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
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
    'CMS_ALLOWED_ORIGINS='+address.origin,
    'CMS_ADMIN_TOKEN='+randomBytes(32).toString('hex'),
    'CMS_SEED_CONTENT='+Boolean(seed),
    "DATABASE_URL='"+(mysql??'sqlite:///data/cms.db?mode=rwc')+"'",
    'CMS_CACHE_ENABLED=false',
    'REDIS_URL=',
    '',
  ].join('\n');
}
async function setup() {
  const cli=createInterface({input:process.stdin,output:process.stdout});
  try {
    const engine=(await cli.question('数据库  1 · SQLite（默认）  2 · 已有 MySQL 空库  ')).trim()||'1';
    if(!['1','2'].includes(engine))throw new Error('数据库选项应为 1 或 2。');
    const port=(await cli.question('本机监听端口 [9100]  ')).trim()||'9100';
    const defaultUrl='http://localhost:'+port;
    const site=(await cli.question('读者站点根地址 ['+defaultUrl+']  ')).trim()||defaultUrl;
    const source=(await cli.question('首装内容  1 · 导入仓库内容（默认）  2 · 在后台创建或导入  ')).trim()||'1';
    if(!['1','2'].includes(source))throw new Error('内容选项应为 1 或 2。');
    const file=deployment({site,port,mysql:engine==='2'?process.env.DATABASE_URL||'':undefined,seed:source==='1'});
    await writeFile('.env',file,{mode:0o600,flag:'wx'});
    console.log('已创建本地 .env，端口仅绑定回环地址。');
    console.log('运行 docker compose --profile cms up -d --build 后打开 '+new URL(site).origin+'/admin/ 。');
    console.log('从 .env 取出 CMS_ADMIN_TOKEN 创建站主。安装后如不使用运维令牌，请移除该值并重新创建 API 容器。');
  } finally {cli.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  setup().catch(e=>{
    console.error(e.code==='EEXIST'?'已存在 .env，原配置未改动。':e.message);
    process.exitCode=1;
  });
}
