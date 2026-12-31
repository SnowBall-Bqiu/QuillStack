import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { matchesDomain, umamiOptions } from '../src/lib/umami-options.mjs';

const usage = '用法：--target static|cms|isr --url 站点地址 [--api CMS接口地址] [--site 预期公开地址]';
class CheckError extends Error {}
function check(valid, message) {
  if (!valid) throw new CheckError(message);
}

function address(raw, field, origin) {
  const invalid = field + ' 地址无效，请使用无凭据、查询或片段的 HTTP(S) 地址。';
  check(typeof raw === 'string' && raw && !/[?#\\\s\x00-\x1f\x7f]/.test(raw), invalid);
  check(origin ? !/^https?:(?!\/\/[^/])|^\/\/\//i.test(raw) : /^https?:\/\/[^/]/i.test(raw), invalid);
  let url;
  try { url = new URL(raw, origin); } catch { throw new CheckError(invalid); }
  check(/^https?:$/.test(url.protocol) && !url.username && !url.password, invalid);
  return url.href.replace(/\/+$/, '');
}

function options(args) {
  let values;
  try {
    const text = { type: 'string' };
    values = parseArgs({ args, options: { target: text, url: text, api: text, site: text } }).values;
  } catch { throw new CheckError(usage); }
  const { target, url, api, site } = values;
  check(['static', 'cms', 'isr'].includes(target) && url && (api === undefined || target === 'cms'), usage);
  const web = address(url, '--url');
  return { target, web, api: api === undefined ? web : address(api, '--api'),
    site: site === undefined ? undefined : address(site, '--site') };
}

async function read(request, base, path, type, limit = 8 << 20) {
  try {
    const response = await request(base + path, {
      method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new CheckError(path + ' 返回 HTTP ' + response.status + '，请确认服务已就绪并使用最终地址。');
    }
    const chunks = [];
    let size = 0;
    for await (const bytes of response.body) {
      size += bytes.length;
      check(size <= limit, path + ' 超过检查大小上限。');
      chunks.push(bytes);
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    check(text, path + ' 返回空内容。');
    if (type === 'json') {
      try { return JSON.parse(text); } catch { throw new CheckError(path + ' 未返回有效 JSON。'); }
    }
    if (type === 'js') {
      check(/(?:java|ecma)script/i.test(response.headers.get('content-type')) && !text.startsWith('<'),
        path + ' 未返回可加载的 JavaScript。');
    }
    return text;
  } catch (error) {
    if (error instanceof CheckError) throw error;
    throw new CheckError(path + ' 请求失败或超时。');
  }
}

// Inspect the serialized public settings in Next's HTML without executing scripts.
function staticSettings(html) {
  // Join chunks before inspecting fields: the renderer may split a property
  // across scripts. Never treat a quoted article example as configuration.
  const chunks = html.matchAll(/self\.__next_f\.push\((\[1,[^<]*\])\);?\s*<\/script>/g);
  const data = Array.from(chunks, ([, chunk]) => JSON.parse(chunk)[1]).join('');
  // The payload can contain several Flight records, raw text and references
  // to an earlier config object. Inspect only JSON settings and component props.
  let settings, services;
  for (const line of data.split('\n')) {
    if (!line.includes('"siteTitle"') && !line.includes('"umami')) continue;
    try {
      JSON.parse(line.replace(/^[\da-f]+:/i, ''), (key, value) => {
        if (value && typeof value === 'object') {
          if ((key === 'settings' || key === '') && typeof value.siteTitle === 'string') {
            settings = value;
          }
          if ((key === 'readerServices' || key === 'config') &&
              Object.keys(value).some(name => name.startsWith('umami'))) services = value;
        }
        return value;
      });
    } catch {
      // Non-JSON records can contain excerpts or examples, never execute them.
    }
  }
  // Older builds may omit serialized settings. Still probe their public feeds.
  return {
    seo: settings?.seo,
    sitemap: settings?.sitemap ?? { enabled: !settings?.pagination },
    readerServices: typeof settings?.readerServices === 'object' ? settings.readerServices : services,
  };
}

function umami(config, site) {
  if (config?.umamiEnabled === false ||
      (config?.umamiEnabled === undefined && !config?.umamiWebsiteId)) return '';
  const options = umamiOptions(config);
  check(options, 'Umami 配置无效，请核对网站 ID、脚本、接收地址、域名、标签和事件开关。');
  if (site) check(matchesDomain(options, new URL(site).hostname), 'Umami 域名列表未包含 --site 的主机名。');
  return '，Umami 配置已检查';
}

function feed(xml, rss, site) {
  const label = rss ? 'RSS' : '站点地图';
  check(rss ? /<rss\b[^>]*>\s*<channel>[\s\S]*<\/channel>\s*<\/rss>$/i.test(xml)
    : /<urlset\b[^>]*>[\s\S]*<\/urlset>$/i.test(xml), label + ' XML 格式无效。');
  const links = xml.matchAll(rss ? /<link>([^<]+)<\/link>/gi : /<loc>([^<]+)<\/loc>/gi);
  let count = 0;
  for (const [, link] of links) {
    const url = address(link.trim(), label);
    if (site) check(url === site || url.startsWith(site + '/'), label + ' 公开地址与 --site 不符。');
    count++;
  }
  check(count, label + ' 缺少公开地址。');
}

export async function verifyDeployment(args, request = fetch) {
  const { target, web, api, site } = options(args);
  const get = (path, type, limit) => read(request, web, path, type, limit);
  const json = path => read(request, api, path, 'json');
  let settings, posts;
  if (target === 'cms') {
    const runtime = await get('/runtime-config.json', 'json', 64 << 10);
    const origin = new URL(web).origin;
    address(runtime?.siteUrl, 'runtime-config.json 的 siteUrl', origin);
    check(address(runtime?.apiBaseUrl, 'runtime-config.json 的 apiBaseUrl', origin) === api,
      'API 地址不匹配。分域或独立路径部署请用 --api 指定受信地址。');
    const health = await json('/healthz');
    check(health?.ok === true, 'CMS 健康检查失败。');
    check(health.initialized === true, 'CMS 尚未初始化，请先在管理后台创建或导入站点。');
    check((await json('/api/public/readyz'))?.ok === true, 'CMS 就绪检查失败。');
    settings = await json('/api/public/settings');
    check(typeof settings?.siteTitle === 'string', 'CMS 站点设置无效。');
    if (site) check(address(settings.seo?.siteUrl, 'CMS 公开地址') === site, 'CMS 公开地址与 --site 不符。');
    posts = await json('/api/public/archives');
    for (const entry of ['reader', 'admin']) {
      const path = entry === 'admin' ? '/admin/' : '/';
      const html = await get(path);
      const asset = '/assets/' + entry + '.js';
      check(html.includes('src="' + asset + '"') || html.includes("src='" + asset + "'"), path + ' 缺少入口脚本。');
      await get(asset, 'js');
    }
  } else {
    const html = await get('/');
    check(/<main\b[^>]*\bid=["']reader-main["']/i.test(html), '首页未返回阅读页面。');
    settings = staticSettings(html);
    if (site && settings.seo?.siteUrl !== undefined) {
      check(address(settings.seo.siteUrl, '静态站公开地址') === site, '静态站公开地址与 --site 不符。');
    }
    posts = await get('/search-index.json', 'json', 32 << 20);
  }
  check(Array.isArray(posts) && posts.every(post => typeof post?.slug === 'string' && typeof post.title === 'string'),
    target === 'cms' ? '文章归档无效。' : '搜索索引无效。');
  if (settings.seo?.rss?.enabled !== false) feed(await read(request, api, '/rss.xml'), true, site);
  if (settings.sitemap?.enabled) feed(await read(request, api, '/sitemap.xml'), false, site);
  return target + ' 验收通过，公开文章 ' + posts.length + ' 篇' + umami(settings.readerServices, site) + '。';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(await verifyDeployment(process.argv.slice(2))); }
  catch (error) {
    console.error('部署未就绪。' + (error instanceof CheckError ? error.message : '无法验证公开配置。'));
    process.exitCode = 1;
  }
}
