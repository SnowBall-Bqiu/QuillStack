import { spawnSync } from 'node:child_process';
import { incrementalBuild } from '../src/lib/static-build';
import { errorMessage } from '../src/lib/utils';

incrementalBuild(process.cwd(), async (instant, inputs) => {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('请使用 npm run build:incremental');
  const result = spawnSync(process.execPath, [npm, 'run', 'build:static'], {
    stdio: 'inherit',
    env: { ...process.env, QS_BUILD_TIME: instant, QS_NEXT_MODE: 'static', QS_EXPECTED_INPUTS: inputs },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('静态构建未通过，未缓存本次结果');
})
  .then(({ reused }) =>
    console.log(
      reused
        ? '源文件、发布范围与产物一致，复用已校验的 out。'
        : '已完成静态构建并记录产物校验值。',
    ),
  )
  .catch((error) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
