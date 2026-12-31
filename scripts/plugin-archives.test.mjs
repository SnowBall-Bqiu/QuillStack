import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';

const sample = (file) => readFile(new URL('../docs/plugins/examples/' + file, import.meta.url));

test('Public plugin archives match their manifests, declared assets and entry points', async () => {
  for (const name of ['cat', 'frame', 'events', 'tools']) {
    const files = unzipSync(await sample(name + '.zip'));
    const manifest = JSON.parse(strFromU8(files['manifest.json']));
    assert.deepEqual(manifest, JSON.parse(await sample(name + '.json')), name);
    assert.deepEqual(Object.keys(files).sort(), ['manifest.json', ...manifest.assets].sort(), name);
    assert.deepEqual(Object.keys(manifest.integrity).sort(), [...manifest.assets].sort(), name);
    for (const path of manifest.assets) {
      const digest = createHash('sha256').update(files[path]).digest('hex');
      assert.equal(manifest.integrity[path], 'sha256:' + digest, name + '/' + path);
    }
    if (manifest.entry.browser) {
      const page = files[manifest.entry.browser];
      assert.ok(page.length > 0 && page.length <= 65536);
      assert.equal(strFromU8(page).replaceAll('\r\n', '\n'),
        (await sample(manifest.entry.browser)).toString().replaceAll('\r\n', '\n'));
    }
    if (manifest.entry.server) {
      const program = files[manifest.entry.server];
      assert.ok(program.length <= 256 * 1024 && WebAssembly.validate(program));
    }
  }
});
