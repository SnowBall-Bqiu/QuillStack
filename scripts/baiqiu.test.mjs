import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';

const source = name => readFile(new URL('../plugins/baiqiu/' + name, import.meta.url));
test('Baiqiu ships only the declared, self-contained widget and its matching manifest', async () => {
  const files = unzipSync(await source('baiqiu.zip'));
  assert.deepEqual(Object.keys(files).sort(), ['baiqiu.html', 'manifest.json']);
  const manifest = JSON.parse(strFromU8(files['manifest.json']));
  assert.deepEqual(manifest, JSON.parse(await source('manifest.json')));
  const widget = files[manifest.entry.browser];
  assert.equal(strFromU8(widget), (await source('baiqiu.html')).toString().replaceAll('\r\n', '\n'));
  assert.equal(manifest.integrity['baiqiu.html'], 'sha256:' + createHash('sha256').update(widget).digest('hex'));
  assert.ok(widget.length <= 65536);
  assert.deepEqual(manifest.permissions.sort(), ['config.read','config.write','ui.admin','ui.public']);
  assert.equal(manifest.settingsSchema.angel.default, false);
  const frames = manifest.contributes.filter(x => x.point === 'site.frame');
  assert.deepEqual(frames.map(x=>x.on).sort(), ['home','page','post']);
  assert.ok(frames.every(x => x.placement === 'edge-right' && x.bindings.alternate === 'angel'));
});
