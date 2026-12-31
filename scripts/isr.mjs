import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const [command, ...args] = process.argv.slice(2);
if (!['build', 'start'].includes(command)) throw new Error('Expected build or start');
const env = { ...process.env, QS_NEXT_MODE: 'isr' };
// A timestamp inherited from a static build must never freeze scheduled posts.
delete env.QS_BUILD_TIME;
const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const child = spawn(process.execPath, [next, command, ...args], { env, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
child.once('error', (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.once('exit', (code) => {
  process.exitCode = code ?? 1;
});
