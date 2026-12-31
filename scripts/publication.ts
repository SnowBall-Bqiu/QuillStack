import { parseArgs } from 'node:util';
import { changePublication, publishSiteAction } from '../src/lib/actions';
import { errorMessage } from '../src/lib/utils';

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'build') {
    const { values } = parseArgs({ args, options: { incremental: { type: 'boolean' } } });
    const result = await publishSiteAction(process.cwd(), values.incremental);
    console.log(result.message, result.directory);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      at: { type: 'string' },
      page: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
    },
  });
  const [key, status] = positionals;
  if (
    command !== 'status' ||
    positionals.length !== 2 ||
    !key ||
    (status !== 'draft' && status !== 'scheduled' && status !== 'published')
  ) {
    throw new Error(
      '用法 npm run post:status -- <ID 或 slug> draft|scheduled|published [--at ISO时间] [--page] [--dry-run]',
    );
  }
  const result = await changePublication({
    key,
    status,
    at: values.at,
    page: values.page,
    dryRun: values['dry-run'],
  });
  console.log(result.written ? '索引已更新，静态站需重新构建。' : '未写入文件。', result);
}
main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
