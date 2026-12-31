import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { reviewIssue, propose } from './review-friend.mjs';

const file = (name) => parse(readFileSync(new URL('../.github/' + name, import.meta.url), 'utf8'));
const form = file('ISSUE_TEMPLATE/friend-link.yml');
const values = [
  '站名 & 示例',
  'https://example.org/notes/',
  'https://cdn.example.org/a.PNG',
  '中文简介 #1',
];
const issue = {
  number: 42,
  state: 'open',
  labels: [],
  title: form.title + 'example',
  body: form.body
    .filter((i) => i.type === 'input')
    .map(({ attributes: { label } }, i) => '### ' + label + '\n\n' + values[i])
    .join('\n\n'),
};
const original =
  '# 保留注释\ncustom: yes\nlinks:\n  - { id: old, url: https://old.example.org, custom: true }\n';
const domains = 'example.org, CDN.example.org';
test('opt-in workflows and link form stay compatible with the review script', () => {
  assert.match(file('workflows/friend-requests.yml').jobs.review.if, /QS_FRIEND_REVIEW/);
  assert.match(file('workflows/pages.yml').jobs.build.if, /QS_DEPLOY_PAGES/);
  const ok = reviewIssue(issue, original, domains);
  assert.equal(ok.status, 'approved');
  assert.equal(ok.record.id, 'github-42');
  assert.match(ok.yaml, /保留注释/);
  const expected = parse(original);
  expected.links.push(ok.record);
  assert.deepEqual(parse(ok.yaml), expected);
  assert.equal(reviewIssue(issue, ok.yaml, domains).status, 'duplicate');
  assert.equal(reviewIssue({ ...issue, number: 43 }, ok.yaml, domains).status, 'duplicate');
  const legacy = '\uFEFF' + original.replaceAll('\n', '\r\n');
  const updated = reviewIssue(issue, legacy, domains);
  assert.ok(updated.yaml.startsWith('\uFEFF# 保留注释\r\n'));
  assert.doesNotMatch(updated.yaml, /(?<!\r)\n/);
  assert.equal(reviewIssue(issue, original.replace('old.example.org', 'example.org.'), domains).status, 'duplicate');
  assert.throws(() => reviewIssue(issue, 'links: invalid', domains));
});
test('only exact trusted site and avatar domains are automatic, manual review still validates', () => {
  for (const allow of [
    '',
    'example.org',
    'otherexample.org cdn.example.org',
    'example.org *.example.org',
  ]) {
    assert.equal(reviewIssue(issue, original, allow).status, 'pending');
  }
  for (const patch of [
    { title: null },
    { number: 0 },
    { state: 'closed' },
    { pull_request: {} },
    { body: issue.body + '\n### 新段落' },
    { body: issue.body.replace('中文', '<a>') },
    { body: issue.body.replace('中文', '另起\u2028一行') },
    { body: issue.body.replace('a.PNG', 's.svg') },
    ...[
      'http://example.org',
      'https://x@example.org',
      'https://localhost',
      'https://127.0.0.1',
      'https://example.org:444/',
      'https://example.org/?secret=value',
    ].map((s) => ({ body: issue.body.replace(values[1], s) })),
  ]) {
    assert.equal(reviewIssue({ ...issue, ...patch }, original, domains, true).status, 'invalid');
  }
});

function github({
  live = issue,
  existing = false,
  action = 'opened',
  trusted = domains,
  branch,
  otherChange = false,
  current = live,
  afterSave = current,
  parent = 'head',
  finalHead = 'proposal',
} = {}) {
  const calls = [];
  const repository = { full_name: 'team/notes', default_branch: 'main' };
  const env = {
    GITHUB_REPOSITORY: repository.full_name,
    GITHUB_TOKEN: 'fixture',
    QS_FRIEND_DOMAINS: trusted,
  };
  const run = () =>
    propose(
      { issue, action, label: { name: 'friend-approved' }, repository },
      env,
      async (url, opts) => {
        const root = 'https://api.github.com/repos/team/notes';
        assert.ok(url.startsWith(root + '/'));
        assert.equal(opts.redirect, 'error');
        const op = opts.method + ' ' + url.slice(root.length);
        const replies = {
          'GET /issues/42': [live, current, afterSave][calls.filter((c) => c.op === 'GET /issues/42').length],
          'GET /git/matching-refs/heads/quillstack/friend-42': [
            { ref: 'refs/heads/quillstack/friend-420', object: { sha: 'unrelated' } },
            ...(branch
              ? [{ ref: 'refs/heads/quillstack/friend-42', object: { sha: branch } }]
              : []),
          ],
          'GET /commits/proposal': {
            parents: [{ sha: 'head' }],
            files: [
              { filename: otherChange ? 'README.md' : 'content/friends.yaml', status: 'modified' },
            ],
          },
          'GET /contents/content/friends.yaml?ref=proposal': {
            encoding: 'base64',
            content: Buffer.from(reviewIssue(issue, original, domains).yaml).toString('base64'),
          },
          'GET /git/ref/heads/main': { object: { sha: 'head' } },
          'GET /git/ref/heads/quillstack/friend-42': { object: { sha: finalHead } },
          'GET /contents/content/friends.yaml?ref=head': {
            sha: 'file',
            encoding: 'base64',
            content: Buffer.from(original).toString('base64'),
          },
          'GET /pulls?state=all&head=team%3Aquillstack%2Ffriend-42': existing ? [{}] : [],
          'POST /git/refs': {},
          'PUT /contents/content/friends.yaml': { commit: { sha: 'proposal', parents: [{ sha: parent }] } },
          'POST /pulls': { number: 99 },
        };
        assert.ok(op in replies, op);
        calls.push({ op, body: opts.body && JSON.parse(opts.body) });
        return Response.json(replies[op]);
      },
    );
  return { run, calls };
}
test('issue event on current revision only proposes a PR from an isolated branch', async () => {
  const { run, calls } = github();
  assert.deepEqual(await run(), { status: 'proposed', number: 99 });
  const [create, write, pr] = calls.filter((c) => !c.op.startsWith('GET '));
  assert.deepEqual(create.body, { ref: 'refs/heads/quillstack/friend-42', sha: 'head' });
  assert.equal(write.body.sha, 'file');
  assert.equal(write.body.branch, 'quillstack/friend-42');
  assert.equal(
    parse(Buffer.from(write.body.content, 'base64').toString()).links[1].name,
    values[0],
  );
  assert.equal(pr.body.base, 'main');
  assert.equal(pr.body.head, write.body.branch);
});

test('a changed branch or withdrawn approval after writing cannot open a stale PR', async () => {
  for (const args of [{ parent: 'unrelated' }, { finalHead: 'other' }, { branch: 'proposal', finalHead: 'other' }]) {
    const { run, calls } = github(args);
    await assert.rejects(run(), /审核分支已被其他程序修改/);
    assert.ok(!calls.some((c) => c.op === 'POST /pulls'));
  }
  const { run, calls } = github({
    trusted: '', action: 'labeled',
    live: { ...issue, labels: [{ name: 'friend-approved' }] },
    afterSave: issue,
  });
  assert.equal((await run()).status, 'stale');
  assert.ok(calls.some((c) => c.op.startsWith('PUT ')));
  assert.ok(!calls.some((c) => c.op === 'POST /pulls'));
});
test('stale or already-proposed issues have no writes, edits cannot reuse a label', async () => {
  const live = { ...issue, labels: [{ name: 'friend-approved' }] };
  for (const [args, status] of [
    [{ live: { ...issue, body: 'changed' } }, 'stale'],
    [{ existing: true }, 'existing'],
    [{ trusted: '', live, action: 'edited' }, 'pending'],
    [{ trusted: '', action: 'labeled' }, 'pending'],
  ]) {
    const { run, calls } = github(args);
    assert.equal((await run()).status, status);
    assert.ok(calls.every((c) => c.op.startsWith('GET ')));
  }
  assert.equal((await github({ trusted: '', live, action: 'labeled' }).run()).status, 'proposed');
});

test('interrupted friend proposals resume without overwriting other branches or reopening closed PRs', async () => {
  for (const [branch, writes] of [
    ['head', ['PUT /contents/content/friends.yaml', 'POST /pulls']],
    ['proposal', ['POST /pulls']],
  ]) {
    const { run, calls } = github({ branch });
    assert.equal((await run()).status, 'proposed');
    assert.deepEqual(
      calls.map((c) => c.op).filter((op) => !op.startsWith('GET ')),
      writes,
    );
  }
  const conflict = github({ branch: 'proposal', otherChange: true });
  await assert.rejects(conflict.run(), /其他变更/);
  assert.ok(conflict.calls.every((c) => c.op.startsWith('GET ')));
  const stale = github({ current: { ...issue, state: 'closed' } });
  assert.equal((await stale.run()).status, 'stale');
  assert.ok(stale.calls.every((c) => c.op.startsWith('GET ')));
});
