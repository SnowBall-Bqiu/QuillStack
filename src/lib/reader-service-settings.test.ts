import assert from 'node:assert/strict';
import test from 'node:test';
import { readerServicePatch, readerServicesSchema } from './reader-service-settings';

const saved = {
  comments: 'giscus',
  repository: 'org/site',
  category: 'Announcements',
  categoryId: 'C_1',
  repoId: 'R_1',
  monitor: 'report',
  reportPath: '/api/metrics',
} as const;

test('关闭读者服务时，隐藏的无效输入不会阻塞保存或覆盖原有配置', () => {
  const draft = Object.freeze({
    comments: 'off',
    repository: 'org/',
    category: ' ',
    categoryId: '',
    repoId: 'bad id',
    monitor: 'local',
    reportPath: '//invalid',
    activity: false,
  } as const);
  const patch = readerServicePatch(draft);
  assert.deepEqual(patch, { comments: 'off', monitor: 'local', activity: false });
  assert.deepEqual(readerServicesSchema.parse({ ...saved, ...patch }), {
    ...saved,
    comments: 'off',
    monitor: 'local',
    activity: false,
  });
  assert.deepEqual(readerServicePatch({ ...saved, comments: 'off' }), {
    ...saved,
    comments: 'off',
  });
});

test('启用服务后标明具体错误字段，友链和评论共享的仓库仍校验', () => {
  const editable = readerServicePatch({
    ...saved,
    category: ' ',
    repoId: '?',
    categoryId: '',
    reportPath: 'invalid',
  });
  const checked = readerServicesSchema.safeParse(editable);
  assert.equal(checked.success, false);
  assert.deepEqual(Object.keys(checked.error.flatten().fieldErrors).sort(), [
    'category',
    'categoryId',
    'repoId',
    'reportPath',
  ]);
  for (const options of [{ friendIssues: true }, { comments: 'utterances' as const }]) {
    const patch = readerServicePatch({ ...options, repository: 'org/', repoId: 'bad id' });
    assert.equal(patch.repoId, undefined);
    assert.equal(patch.repository, 'org/');
    assert.equal(readerServicesSchema.safeParse(patch).success, false);
  }
});
