import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildCmsRelease } from './cms-output.mjs';
import { installTemplate } from './build-template.mjs';

const defaults = { apiBaseUrl: '/', siteUrl: '/' };
const configured = { ...defaults, apiBaseUrl: 'https://api.example.org/gateway' };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'qs-cms-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const read = file => readFile(join(root, file), 'utf8');
  const write = (file, data) => writeFile(join(root, file), data);
  async function build(title, config = defaults, hook, signal) {
    return buildCmsRelease(root, async stage => {
      await mkdir(join(stage, 'assets'), { recursive: true });
      await mkdir(join(stage, 'admin'));
      for (const file of ['admin/index.html', 'index.html', 'assets/reader.js', 'assets/admin.js', 'assets/site.css'])
        await writeFile(join(stage, file), title);
      await writeFile(join(stage, 'runtime-config.json'), JSON.stringify(config));
      await hook?.(stage);
    }, signal);
  }
  await build('initial');
  return { root, build, read, write };
}

test('CMS publishes only complete releases and keeps manual deployment configuration and one backup', async t => {
  const { root, build, read, write } = await fixture(t);
  const config = 'dist/cms/runtime-config.json';
  const previous = '_qs/cms-previous/cms/';
  const manual = JSON.stringify(configured, null, 2);
  await write(config, manual);
  await build('second', defaults, async () => {
    assert.equal(await read('dist/cms/index.html'), 'initial');
    await assert.rejects(build('concurrent'), /已锁定/);
  });
  assert.equal(await read(config), manual);
  assert.equal(await read(previous + 'runtime-config.json'), manual);
  assert.equal(await read(previous + 'index.html'), 'initial');
  await build('third');
  assert.equal(await read(previous + 'index.html'), 'second');
  await write(previous + 'assets/admin.js', 'keep this copy');
  await assert.rejects(build('fourth'), /备份已被修改/);
  assert.equal(await read(previous + 'assets/admin.js'), 'keep this copy');
  assert.equal(await read('dist/cms/index.html'), 'third');
  assert.deepEqual(await readdir(join(root, '_qs')), ['cms-previous']);
});

test('CMS preserves the current release on failed, incomplete or cancelled builds and concurrent edits', async t => {
  const { root, build, read, write } = await fixture(t);
  await assert.rejects(build('error', defaults, () => { throw new Error('bundling failed'); }), /bundling failed/);
  await assert.rejects(build('incomplete', defaults, stage => rm(join(stage, 'assets/admin.js'))), /不完整/);
  await assert.rejects(build('cancel', defaults, null, AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(build('race', defaults, () => write('dist/cms/index.html', 'manual edit')), /已变更/);
  assert.equal(await read('dist/cms/index.html'), 'manual edit');
  await write('dist/cms/note.txt', 'user file');
  await assert.rejects(build('unknown'), /额外文件/);
  assert.equal(await read('dist/cms/note.txt'), 'user file');
  assert.deepEqual(await readdir(join(root, '_qs')), []);
});

test('CMS refuses credentials and conflicts between two non-default runtime configurations', async t => {
  const { build, read } = await fixture(t);
  await build('site', configured);
  for (const apiBaseUrl of ['https://user:example@api.example.org', '/api?', '/api#', {}, '']) {
    await assert.rejects(build('unsafe', { ...defaults, apiBaseUrl }), /runtime-config/);
  }
  await assert.rejects(build('other', { ...defaults, apiBaseUrl: '/other' }), /两份/);
  assert.deepEqual(JSON.parse(await read('dist/cms/runtime-config.json')), configured);
  assert.equal(await read('dist/cms/index.html'), 'site');
});

test('manual template replacement only exposes a finished ZIP and removes failed temporary files', async t => {
  const { root, read } = await fixture(t);
  await installTemplate(root, Buffer.from('previous'));
  await assert.rejects(installTemplate(root, (async function*() {
    yield Buffer.from('partial');
    assert.equal(await read('_qs/template.zip'), 'previous');
    throw new Error('write interrupted');
  })()), /write interrupted/);
  assert.equal(await read('_qs/template.zip'), 'previous');
  await installTemplate(root, Buffer.from('complete'));
  assert.equal(await read('_qs/template.zip'), 'complete');
  assert.deepEqual(await readdir(join(root, '_qs')), ['template.zip']);
});
