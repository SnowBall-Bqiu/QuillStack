import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function run(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr + result.stdout);
  return result.stdout.replaceAll('\r\n', '\n');
}

function rustTests(...filters) {
  const output = run('cargo', [
    'test',
    '--locked',
    '--manifest-path',
    'services/cms/Cargo.toml',
    '--',
    '--list',
    ...filters,
  ]);
  return Array.from(output.matchAll(/^(.+): test$/gm), (match) => match[1]);
}

const all = rustTests();
const separate = rustTests('--ignored');
const standard = all.filter((name) => !separate.includes(name));
const tests = run(process.execPath, [process.env.npm_execpath, 'test']);
const frontend = Array.from(tests.matchAll(/^# Subtest: (.*)$/gm), (match) => match[1]);
if (!frontend.length || !all.length || !separate.length) throw new Error('未能生成完整测试清单');
const entries = { frontend, rust: standard, separate };
const folder = join('_qs', 'checks');
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'tests.json'), JSON.stringify(entries, null, 2) + '\n');
console.log(
  '前端已通过 %d 项。Rust 常规 %d 项，需单独运行 %d 项。',
  frontend.length,
  standard.length,
  separate.length,
);
console.log(separate.join('\n'));
console.log(
  '清单已保存到 _qs/checks/tests.json。Rust 清单统计注册项，执行结果以 cargo test 日志为准。',
);
