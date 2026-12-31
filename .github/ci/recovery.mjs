import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { client, note, withApi, work } from './core.mjs';

const container = process.env.MYSQL_CONTAINER;
assert.match(container, /^[a-f0-9]{12,64}$/);
const port = 8787;
const site = 'http://127.0.0.1:' + port;
const guest = client(site);
const setupToken = randomUUID();
const community = '/api/community/';
const rules = '/api/admin/community/settings';
const articles = '/api/admin/articles';
const resolve = '/api/public/articles/resolve?prefix=posts&key=';
const id = 'ci-recovery';
const draft = id + '-draft';
const published = '恢复后仍然公开';
const privateBody = '私有草稿 🔐';
const change = '修订内容只对作者可见';
const target = { kind: 'article', id, visitorId: 'visitor-00000001' };
const picture = await sharp({ create: { width: 7, height: 6, channels: 3, background: '#0e5060' } })
  .png()
  .toBuffer();
const accounts = {
  owner: { username: 'BackupOwner', password: randomUUID() },
  reader: { username: 'BackupReader', password: randomUUID() },
};

async function seed() {
  const installed = await guest(community + 'install', { body: { ...accounts.owner, setupToken } });
  const owner = client(site, installed.token);
  await owner(rules, {
    method: 'PUT',
    body: { editVersion: (await owner(rules)).editVersion, registration: 'open', review: 'all' },
  });
  const registered = await guest(community + 'register', { body: accounts.reader });
  const reader = client(site, registered.token);
  const upload = await owner('/api/admin/uploads?name=private.png', { body: picture });
  assert.match(upload.url, /^\/uploads\/[0-9a-f]+\.png$/);
  const content = privateBody + '\n\n![附件](' + upload.url + ')';
  await owner(articles, {
    body: { id: draft, slug: draft, title: 'Hidden', content, draft: true },
  });
  const post = await owner(articles, {
    body: { id, slug: id, title: 'Public', content: published, draft: false },
  });
  await owner('/api/admin/drafts/article/' + id, {
    method: 'PUT',
    body: { editVersion: post.editVersion, content: change },
  });
  await reader(community + 'like', { body: { ...target, liked: true } });
  const comment = await reader(community + 'comment', { body: { ...target, body: '公开留言' } });
  assert.equal(comment.status, 'pending');
  await owner('/api/admin/community/comments/' + comment.id, {
    method: 'PUT',
    body: { expectedStatus: 'pending', status: 'approved' },
  });
  const pending = await reader(community + 'comment', { body: { ...target, body: '待审留言' } });
  assert.equal(pending.status, 'pending');
  return {
    content,
    url: upload.url,
    ownerId: installed.user.id,
    readerId: registered.user.id,
    commentId: comment.id,
    pendingId: pending.id,
  };
}

async function verify(snapshot) {
  async function login(role, expectedId) {
    const session = await guest(community + 'login', { body: { ...accounts[role], role } });
    assert.equal(session.user.id, expectedId);
    assert.equal(session.user.role, role);
    return client(site, session.token);
  }
  assert.ok((await guest('/api/public/readyz')).ok);
  const owner = await login('owner', snapshot.ownerId);
  const reader = await login('reader', snapshot.readerId);
  await reader(articles, { status: 401 });
  assert.equal((await owner(rules)).review, 'all');
  const privatePost = await owner(articles + '/' + draft);
  assert.equal(privatePost.draft, true);
  assert.equal(privatePost.content, snapshot.content);
  assert.ok(picture.equals(await owner('/api/admin/media?path=' + snapshot.url, { binary: true })));
  await guest(snapshot.url, { status: 404 });
  await guest(resolve + draft, { status: 404 });
  assert.equal((await guest(resolve + id)).content, published);
  const revision = (await owner(articles + '/' + id)).revision;
  assert.equal(revision.changes.content, change);
  const thread = await reader(community + 'thread?' + new URLSearchParams(target));
  assert.equal(thread.liked, true);
  assert.equal(thread.likes, 1);
  assert.equal(thread.commentCount, 1);
  assert.equal(thread.comments[0].id, snapshot.commentId);
  assert.equal(thread.comments[0].body, '公开留言');
  const queue = await owner('/api/admin/community/comments?status=pending');
  assert.equal(queue.total, 1);
  assert.equal(queue.items[0].id, snapshot.pendingId);
  assert.equal(queue.items[0].body, '待审留言');
}

// The API is fully stopped before each copy. Never accept an operator DB URL or file path.
const sql = (args, input) =>
  execFileSync('docker', ['exec', '-i', '-e', 'MYSQL_PWD=disposable', container, ...args], {
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
const mysql = (statement) =>
  sql(['mysql', '-uroot', '--batch', '--skip-column-names', '-e', statement]).toString().trim();
const source = 'quillstack_test_ci_backup';
const restored = 'quillstack_test_ci_restored';
const url = (name) => 'mysql://root:disposable@127.0.0.1:3306/' + name;
const marker = "SELECT hex(payload) FROM cms_options WHERE opt_key='index_schema'";
const legacy = "UPDATE cms_options SET payload=X'313A' WHERE opt_key='index_schema'";

for (const engine of ['sqlite', 'mysql']) {
  const isMysql = engine === 'mysql';
  const src = join(work, engine + '-original');
  const dest = join(work, engine + '-restore');
  await mkdir(src);
  if (isMysql)
    mysql(
      'CREATE DATABASE ' +
        source +
        ' CHARACTER SET utf8mb4; CREATE DATABASE ' +
        restored +
        ' CHARACTER SET utf8mb4',
    );
  const service = (recovered, task) =>
    withApi(
      {
        storage: recovered ? dest : src,
        port,
        site,
        token: setupToken,
        database: isMysql ? url(recovered ? restored : source) : undefined,
        seed: !recovered,
      },
      task,
    );
  const snapshot = await service(false, seed);
  await cp(src, dest, { recursive: true, errorOnExist: true, force: false });
  if (isMysql) {
    const dump = sql([
      'mysqldump',
      '-uroot',
      '--single-transaction',
      '--quick',
      '--hex-blob',
      '--no-tablespaces',
      '--set-gtid-purged=OFF',
      source,
    ]);
    assert.ok(dump.length);
    sql(['mysql', '-uroot', restored], dump);
  }
  // Exercise the same legacy index marker used by the Rust interrupted-upgrade test.
  // Only the disposable restored copy receives it. This is not an old release binary.
  function inspect(restore, simulate = false) {
    if (simulate) assert.ok(restore);
    if (isMysql)
      return mysql(
        'USE ' + (restore ? restored : source) + '; ' + (simulate ? legacy + '; ' : '') + marker,
      );
    const db = new DatabaseSync(join(restore ? dest : src, 'site.sqlite'), { readOnly: !simulate });
    try {
      if (simulate) db.exec(legacy);
      return Object.values(db.prepare(marker).get())[0];
    } finally {
      db.close();
    }
  }
  const current = inspect(false);
  assert.match(Buffer.from(current, 'hex').toString(), /^\d+:/);
  assert.notEqual(current, '313A');
  assert.equal(inspect(true), current);
  assert.equal(inspect(true, true), '313A');
  for (let i = 0; i < 2; i++) {
    await service(true, () => verify(snapshot));
    assert.equal(inspect(true), current);
  }
  assert.equal(inspect(false), current);
  await note(
    engine +
      ' backup restored in isolation. Index upgrade, second restart, both logins, drafts, revisions, private media, likes and moderated comments passed.',
  );
}
