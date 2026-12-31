import { execFileSync } from 'node:child_process';

const missing = execFileSync(
  'git',
  [
    'ls-files',
    '-z',
    '--others',
    '--exclude-standard',
    '--',
    'src',
    'cms-web',
    'scripts',
    'services/cms/src',
    'tools/cms-dev',
    'deploy',
    'plugins',
    '.github/workflows',
    '.github/ISSUE_TEMPLATE',
    '.husky',
    '*.config.mjs',
    'package*.json',
  ],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(Boolean);
if (missing.length) {
  console.error('以下源码或构建输入尚未纳入版本控制，交付前请逐项核对。');
  console.error(missing.join('\n'));
  process.exitCode = 1;
} else {
  console.log('源码目录未发现遗漏的未跟踪文件。');
}
