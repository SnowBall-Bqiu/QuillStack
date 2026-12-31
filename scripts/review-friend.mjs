import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { isSeq, parseDocument, parse } from 'yaml';

const fields = ['站点名称', '站点网址', '头像地址', '站点简介'];
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const reject = (reason) => ({ status: 'invalid', reason });

function publicLink(raw) {
  if (raw.length > 2048 || !/^https:\/\/[^/\s?#\\]+(?:\/[^?#\\\s]*)?$/i.test(raw)) return;
  try {
    const url = new URL(raw);
    if (
      !url.port &&
      !url.username &&
      !url.password &&
      hostname.test(url.hostname) &&
      !/\.(local|localhost|internal|invalid)$/.test(url.hostname)
    )
      return url;
  } catch {
    /* invalid URL */
  }
}

export function reviewIssue(issue, source, domains = '', manual = false) {
  if (
    !Number.isSafeInteger(issue?.number) ||
    issue.number <= 0 ||
    issue.state !== 'open' ||
    issue.pull_request ||
    typeof issue.title !== 'string' ||
    !issue.title.startsWith('[友链]') ||
    typeof issue.body !== 'string' ||
    issue.body.length > 8192
  )
    return reject('申请格式无效');
  const blocks = issue.body.replaceAll('\r\n', '\n').trim().split(/^### /m);
  if (blocks.shift() !== '' || blocks.length !== fields.length)
    return reject('请使用完整的友链申请表');
  const values = [];
  for (let i = 0; i < blocks.length; i++) {
    const [key, ...lines] = blocks[i].split('\n');
    const value = lines.join('\n').trim();
    if (
      key.trim() !== fields[i] ||
      !value ||
      /[\x00-\x1f\x7f-\x9f<>\u2028-\u202e\u2066-\u2069]/.test(value)
    )
      return reject('请按顺序填写，每项一行且不含 HTML');
    values.push(value);
  }
  const [name, site, picture, description] = values;
  const url = publicLink(site),
    avatar = publicLink(picture);
  if (
    name.length > 64 ||
    description.length > 300 ||
    !url ||
    !avatar ||
    !/\.(png|jpe?g|webp|gif|avif)$/i.test(avatar.pathname)
  )
    return reject('请检查名称、简介和 HTTPS 地址，不要填写凭据、查询或片段');
  const doc = parseDocument(source);
  const links = doc.get('links');
  if (doc.errors.length || !isSeq(links)) throw Error('现有友链文档无效，未写入任何更改');
  const current = doc.toJS();
  const id = 'github-' + issue.number;
  if (
    current.links.some((entry) => {
      if (entry.id === id) return true;
      try {
        return new URL(entry.url).hostname.replace(/\.$/, '') === url.hostname;
      } catch {
        return false;
      }
    })
  )
    return { status: 'duplicate', reason: '已收录该域名或申请' };
  const trusted = new Set(
    domains
      .toLowerCase()
      .split(/[\s,]+/)
      .filter((host) => hostname.test(host)),
  );
  if (!manual && (!trusted.has(url.hostname) || !trusted.has(avatar.hostname))) {
    return { status: 'pending', reason: '请由站主核对域名，确认后添加 friend-approved 标签' };
  }
  const record = { id, name, url: url.href, avatar: avatar.href, description, tags: [] };
  links.add(doc.createNode(record));
  let yaml = doc.toString({ lineWidth: 0 });
  if (source.startsWith('\uFEFF') && !yaml.startsWith('\uFEFF')) yaml = '\uFEFF' + yaml;
  if (source.includes('\r\n')) yaml = yaml.replace(/\r?\n/g, '\r\n');
  if (!isDeepStrictEqual(parse(yaml), { ...current, links: [...current.links, record] }))
    throw Error('无法完整保留原有字段，已中止');
  return { status: 'approved', record, yaml };
}

// All destinations and ref names come from the GitHub event envelope, never
// the application text. No network access to URLs submitted by applicants.
export async function propose(event, env, request = fetch) {
  const repo = env.GITHUB_REPOSITORY;
  const number = event.issue?.number;
  const base = event.repository?.default_branch;
  if (
    !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo) ||
    event.repository?.full_name !== repo ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    !base ||
    !env.GITHUB_TOKEN
  )
    throw Error('仓库事件或授权无效');
  const api = async (path, method = 'GET', data) => {
    const response = await request('https://api.github.com/repos/' + repo + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: 'Bearer ' + env.GITHUB_TOKEN,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    if (!response.ok)
      throw Error(
        'GitHub 请求未完成，状态码 ' + response.status + '。请检查工作流权限或同名分支。',
      );
    return response.json();
  };
  const live = await api('/issues/' + number);
  if (
    live.body !== event.issue.body ||
    live.title !== event.issue.title ||
    live.state !== 'open' ||
    live.number !== number
  )
    return { status: 'stale' };
  const manual =
    event.action === 'labeled' &&
    event.label?.name === 'friend-approved' &&
    Array.isArray(live.labels) &&
    live.labels.some((label) => label.name === 'friend-approved');
  const branch = 'quillstack/friend-' + number;
  if (base === branch) throw Error('审核分支与默认分支重名，已中止');
  const head = await api('/git/ref/heads/' + base.split('/').map(encodeURIComponent).join('/'));
  const sha = head.object.sha;
  const path = '/contents/content/friends.yaml';
  const original = await api(path + '?ref=' + encodeURIComponent(sha));
  if (original.encoding !== 'base64' || !original.content) throw Error('未读到完整的友链文档');
  const decision = reviewIssue(
    live,
    Buffer.from(original.content, 'base64').toString('utf8'),
    env.QS_FRIEND_DOMAINS,
    manual,
  );
  if (decision.status !== 'approved') return decision;
  const prs = await api(
    '/pulls?state=all&head=' + encodeURIComponent(repo.split('/')[0] + ':' + branch),
  );
  if (prs.length) return { status: 'existing' };

  // A previous run can fail after creating the branch or writing the file.
  // Only resume an exact match. Never reset, force-push or delete another ref.
  const ref = 'refs/heads/' + branch;
  const matches = await api('/git/matching-refs/heads/' + branch);
  const existing = matches.find((item) => item.ref === ref);
  const title = '友链申请 #' + number;
  if (existing && existing.object.sha !== sha) {
    const commit = await api('/commits/' + encodeURIComponent(existing.object.sha));
    if (
      commit.parents?.length !== 1 ||
      commit.parents[0].sha !== sha ||
      commit.files?.length !== 1 ||
      commit.files[0].filename !== 'content/friends.yaml' ||
      commit.files[0].status !== 'modified'
    ) {
      throw Error('同名分支有其他变更，请站主核对后再处理');
    }
    const previous = await api(path + '?ref=' + encodeURIComponent(existing.object.sha));
    if (
      previous.encoding !== 'base64' ||
      !previous.content ||
      Buffer.from(previous.content, 'base64').toString('utf8') !== decision.yaml
    ) {
      throw Error('同名分支中的友链与本次申请不同，已保留原有内容');
    }
  }
  const stillApproved = async () => {
    const current = await api('/issues/' + number);
    return current.number === number && current.body === live.body &&
      current.title === live.title && current.state === 'open' &&
      (!manual || current.labels?.some((label) => label.name === 'friend-approved'));
  };
  if (!(await stillApproved())) return { status: 'stale' };
  if (!existing) await api('/git/refs', 'POST', { ref, sha });
  let proposal = existing?.object.sha;
  if (!existing || existing.object.sha === sha) {
    const saved = await api(path, 'PUT', {
      message: title,
      branch,
      sha: original.sha,
      content: Buffer.from(decision.yaml).toString('base64'),
    });
    // The Contents API's sha guards just this file. Another writer can add
    // unrelated changes to the branch while leaving that file unchanged.
    if (!saved.commit?.sha || saved.commit.parents?.length !== 1 || saved.commit.parents[0].sha !== sha)
      throw Error('审核分支已被其他程序修改，请站主核对后再处理');
    proposal = saved.commit.sha;
  }
  if (!(await stillApproved())) return { status: 'stale' };
  const latest = await api('/git/ref/heads/' + branch);
  if (latest.object?.sha !== proposal)
    throw Error('审核分支已被其他程序修改，请站主核对后再处理');
  const pr = await api('/pulls', 'POST', {
    title,
    head: branch,
    base,
    body: '请核对站点和头像地址后再合并。\n\nCloses #' + number,
  });
  return { status: 'proposed', number: pr.number };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== '--propose' || process.env.GITHUB_ACTIONS !== 'true')
    throw Error('仅由启用的友链工作流提交变更');
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const result = await propose(event, process.env);
  console.log('申请处理结果', result.status, result.reason || result.number || '');
}
