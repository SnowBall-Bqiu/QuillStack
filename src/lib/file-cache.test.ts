import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, rmdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { readConfig, readConfigSync } from './content-config';
import { mapBounded, readSource } from './file-cache';

test('cached text and YAML reflect edits and deletion without sharing caller mutations', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'quillstack-cache-'));
  const file = path.join(dir, 'test.yaml');
  // Windows can place the workspace and system temporary directory on different drives.
  const original = process.cwd();
  process.chdir(dir);
  t.after(async () => { process.chdir(original); await rm(file,{force:true}); await rmdir(dir); });
  const key = '../test.yaml';
  const schema = z.object({title:z.string()});
  await writeFile(file, 'title: one');
  const [first, second] = await Promise.all([readConfig(key,schema),readConfig(key,schema)]);
  first.title = 'mutated';
  assert.equal(second.title,'one');
  assert.equal(readConfigSync(key,schema).title,'one');
  assert.equal(await readSource(file), 'title: one');
  await writeFile(file, 'title: two');
  await utimes(file, new Date(0), new Date(0));
  assert.equal(readConfigSync(key,schema).title,'two');
  assert.equal((await readConfig(key,schema)).title,'two');
  assert.equal(await readSource(file), 'title: two');
  await rm(file);
  await assert.rejects(readConfig(key,schema));
  await assert.rejects(readSource(file));
});

test('bounded work preserves order and waits for earlier workers before retry', async () => {
  let active = 0, peak = 0;
  const values = await mapBounded([3,2,1,0],2,async item => {
    peak = Math.max(peak,++active);
    await new Promise(resolve => setTimeout(resolve,item));
    active--;
    return item;
  });
  assert.equal(peak,2);
  assert.deepEqual(values,[3,2,1,0]);
  let complete = false;
  await assert.rejects(mapBounded([1,2,3],2,async item => {
    if (item === 2) throw new Error('stop');
    await new Promise(resolve => setTimeout(resolve,4));
    complete = true;
  }));
  assert.ok(complete);
});
