import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs, { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import createNextConfig from '../../next.config';
import { stageStaticBuild, staticOutputDirectory } from './static-output';

async function fixture(t: TestContext) {
  // stageRelease canonicalizes the root before calling rename. Match that exact path.
  const root = await mkdtemp(path.join(await fs.realpath(tmpdir()), 'qs-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = (name: string) => path.join(root, name);
  const read = (name: string) => readFile(file(name), 'utf8');
  const write = (name: string, text: string) => writeFile(file(name), text);
  await mkdir(file('content'));
  await write('content/sitedoc.yaml', '{"articles":[]}');
  const release = async (stage: string, name: string) => {
    const out = staticOutputDirectory(stage);
    await mkdir(file(out + '/_next/static'), { recursive: true });
    await write(out + '/_next/static/app.js', name);
    await write(out + '/index.html', '<script src="/_next/static/app.js"></script>' + name);
    await write(out + '/404.html', name);
    await write(out + '/search-index.json', '[]');
  };
  const build = (label: string) => stageStaticBuild(root, 0, (id) => release(id, label));
  return { root, file, read, write, release, build };
}

test('Next and the route verifier only accept isolated export directories', (t) => {
  for (const key of ['QS_NEXT_MODE', 'QS_EXPORT_STAGE']) {
    const original = process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    delete process.env[key];
  }
  assert.equal(staticOutputDirectory(), 'out');
  for (const invalid of ['out', '../out', 'export-123456/../public', 'export-..\\bad', 'C:/temp']) {
    process.env.QS_EXPORT_STAGE = invalid;
    assert.throws(() => staticOutputDirectory(), /临时目录/);
    assert.throws(() => createNextConfig(), /临时目录/);
  }
  process.env.QS_EXPORT_STAGE = 'export-Ab1203';
  assert.equal(createNextConfig().distDir, staticOutputDirectory());
  process.env.QS_NEXT_MODE = 'isr';
  assert.equal(createNextConfig().distDir, '.next-isr');
});

test('a failed, incomplete or cancelled build leaves the verified release in place', async (t) => {
  const { root, file, read, write, release, build } = await fixture(t);
  await build('original');
  await assert.rejects(stageStaticBuild(root, 0, async (id) => {
    await release(id, 'unverified');
    assert.equal(await read('out/404.html'), 'original');
    throw new Error('route check failed');
  }), /route check failed/);
  await assert.rejects(stageStaticBuild(root, 0, async (id) => {
    await release(id, 'incomplete');
    await write(staticOutputDirectory(id) + '/index.html', '');
  }), /不完整/);
  await assert.rejects(stageStaticBuild(root, 0, async (id) => {
    await release(id, 'pending');
    await write('content/change.md', 'changed while building');
  }), /输入已变更/);
  await assert.rejects(stageStaticBuild(root, 0, (id) => release(id, 'cancelled'),
    undefined, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(await read('out/404.html'), 'original');
  await assert.rejects(stageStaticBuild(root, 0, async (id) => {
    await release(id, 'conflict');
    await write('out/404.html', 'concurrent edit');
  }), /out 已变更/);
  assert.equal(await read('out/404.html'), 'concurrent edit');
  assert.deepEqual(await readdir(file('_qs')), []);
});

test('short output locks can clear without losing edits made while the builder waits', async (t) => {
  const { file, read, write, build } = await fixture(t);
  await build('first');
  const rename = fs.rename;
  let calls = 0;
  const hook = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (path.relative(file('out'), from) === '') {
      calls++;
      if (calls === 3) await write('out/404.html', 'preserve this');
      if (calls !== 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    }
    await rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await build('second');
    assert.equal(await read('out/404.html'), 'second');
    assert.equal(await read('_qs/static-previous/out/404.html'), 'first');
    await assert.rejects(build('third'), /out 已变更/);
    assert.equal(await read('out/404.html'), 'preserve this');
    assert.equal(calls, 3);
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a failed directory switch rolls back or names the intact recovery copy', async (t) => {
  const { file, read, build } = await fixture(t);
  await build('original');
  const rename = fs.rename;
  let refuseRestore = false;
  const hook = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (path.relative(file('out'), to) === '' &&
        (refuseRestore || path.basename(path.dirname(from)).startsWith('export-')))
      throw new Error('simulated rename failure');
    await rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(build('candidate'), /simulated rename failure/);
    assert.equal(await read('out/404.html'), 'original');
    refuseRestore = true;
    let recovery = '';
    await assert.rejects(build('next'), (error: Error) => {
      assert.match(error.message, /恢复上一版/);
      assert.ok('recoveryDirectory' in error && typeof error.recoveryDirectory === 'string');
      recovery = error.recoveryDirectory;
      assert.ok(error.message.includes(recovery));
      return true;
    });
    const relative = path.relative(file('_qs'), recovery).split(path.sep).join('/');
    assert.match(relative, /^export-[A-Za-z0-9]{6}\/previous\/out$/);
    assert.equal(await readFile(path.join(recovery, '404.html'), 'utf8'), 'original');
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('legacy feed-only and damaged exports upgrade cleanly with one protected backup', async (t) => {
  const { file, read, write, build } = await fixture(t);
  await mkdir(file('out'));
  await write('out/rss.xml', 'legacy feed');
  await build('first');
  assert.equal(await read('_qs/static-previous/out/rss.xml'), 'legacy feed');
  await assert.rejects(read('out/rss.xml'), { code: 'ENOENT' });
  await rm(file('out/_next'), { recursive: true });
  await build('second');
  await build('third');
  assert.equal(await read('out/404.html'), 'third');
  assert.equal(await read('_qs/static-previous/out/404.html'), 'second');
  await write('_qs/static-previous/out/custom.txt', 'preserve');
  await assert.rejects(build('fourth'), /备份已被修改/);
  assert.equal(await read('out/404.html'), 'third');
  assert.equal(await read('_qs/static-previous/out/custom.txt'), 'preserve');
  assert.deepEqual(await readdir(file('_qs')), ['static-previous']);
});

test('unrelated output directories are never relocated or overwritten', async (t) => {
  const { file, read, write, build } = await fixture(t);
  await mkdir(file('out'));
  await write('out/keep.txt', 'owner data');
  await assert.rejects(build('wrong target'), /不是可识别/);
  assert.equal(await read('out/keep.txt'), 'owner data');
});

test('linked build paths cannot be moved, followed or overwritten', async (t) => {
  const { file, read, write, build } = await fixture(t);
  await mkdir(file('other'));
  await write('other/keep.txt', 'owner data');
  for (const name of ['_qs', 'out', 'public']) {
    try {
      await symlink(file('other'), file(name), 'junction');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      return t.skip('This sandbox does not allow test directory links');
    }
    await assert.rejects(build('linked'), /链接/);
    await unlink(file(name));
  }
  try {
    await link(file('other/keep.txt'), file('_qs/images.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    return t.skip('This sandbox does not allow test hard links');
  }
  await assert.rejects(build('hard link'), /链接/);
  assert.equal(await read('other/keep.txt'), 'owner data');
});

test('two static writers cannot overlap and an exited process does not leave a permanent lock', async (t) => {
  const { root, file, release, build, read } = await fixture(t);
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  await mkdir(file('_qs/static-build.lock/' + exited.pid + '-' + randomUUID()), { recursive: true });
  await stageStaticBuild(root, 0, async (stage) => {
    await assert.rejects(build('concurrent'), /已锁定/);
    await release(stage, 'winner');
  });
  assert.equal(await read('out/404.html'), 'winner');
});
