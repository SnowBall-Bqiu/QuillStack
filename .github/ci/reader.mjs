import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { verifyDeployment } from '../../scripts/verify-deployment.mjs';
import { fixtureSettings, note, npm } from './core.mjs';
import { engines, runCheck, serve } from './browsers.mjs';

await fixtureSettings({ umamiWebsiteId: 'c032668c-9f15-45ce-94b4-9b68187f85ac' });
npm('build:incremental');
const reused = execFileSync('npm', ['run', 'build:incremental'], { encoding: 'utf8' });
assert.match(reused, /复用已校验的 out/);
await note('Unchanged source reused the verified static export.');
await serve(9002, {}, async (site) => {
  await note(await verifyDeployment(['--target', 'static', '--url', site]));
  await engines(async (browser) => {
    await runCheck(browser, 'reader', site);
    await runCheck(browser, 'umami', site);
  });
});
