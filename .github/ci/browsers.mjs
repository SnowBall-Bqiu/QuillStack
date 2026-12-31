import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { preview } from '../../scripts/preview.mjs';
import { note } from './core.mjs';

const require = createRequire(join(process.env.RUNNER_TEMP, 'qs-playwright', 'package.json'));
const playwright = require('playwright');

export async function serve(port, options, fn) {
  const server = preview(options);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  try {
    return await fn('http://127.0.0.1:' + port);
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

export async function engines(check) {
  const failures = [];
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    let browser;
    try {
      browser = await playwright[engine].launch({ headless: true });
      await check(browser, engine);
      await note(engine + ' ' + browser.version() + ' passed');
    } catch (error) {
      console.error(engine, error);
      failures.push(engine);
    } finally {
      await browser?.close();
    }
  }
  assert.deepEqual(failures, [], 'Failed browser checks: ' + failures.join(', '));
}

// Keep the CLI checks and CI on the same source. Only load checked-in runner files.
export async function runCheck(browser, name, site) {
  assert.ok(['reader', 'community', 'umami'].includes(name));
  const file = 'scripts/verify-' + name + '.browser.js';
  const code = await readFile(file, 'utf8');
  const verify = new Script('(' + code + '\n)', { filename: file }).runInThisContext();
  const start = await browser.newPage();
  try {
    await start.goto(site + (name === 'community' ? '/runtime-config.json' : '/search-index.json'));
    const result = await verify(start);
    if (name === 'reader') {
      assert.ok(result.direct >= 4 && result.interactive >= 16);
      if (result.direct > 4) assert.ok(result.fragmentRestored);
    } else if (name === 'umami') {
      assert.deepEqual(
        result.cases.map((test) => test.count),
        [0, 0, 0, 0, 2, 3],
      );
    } else assert.ok(result.checks.length >= 9);
    console.log(name, JSON.stringify(result));
  } finally {
    await start.close();
  }
}
