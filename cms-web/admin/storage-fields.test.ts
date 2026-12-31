import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { canReuseKey, profileFields, storageTarget, validCdnUrl, type Profile } from './storage-fields';

const profile: Profile = {
  id: 'target-a', endpoint: 'https://s3.example.com', bucket: 'blog', region: 'auto',
  prefix: 'images', pathStyle: true, accessKeyId: 'test-id', hasSecret: true,
};

test('旧配置默认关闭 CDN，修改或清空 CDN 地址沿用原 S3 密钥', () => {
  assert.equal(profileFields(profile).cdnUrl, '');
  const saved = { ...profile, cdnUrl: 'https://cdn.example.com/base' };
  assert.equal(profileFields(saved).cdnUrl, saved.cdnUrl);
  for (const cdnUrl of ['https://static.example.com', '']) {
    const fields = { ...profileFields(saved), cdnUrl };
    assert.ok(canReuseKey(fields, saved));
    assert.deepEqual(storageTarget('s3', fields, '', false), { s3: { ...profileFields(profile), cdnUrl } });
  }
});

test('CDN 可使用带路径的 HTTP(S) 地址，拒绝凭据、查询参数和片段', () => {
  for (const url of ['', 'http://localhost:9000', 'https://cdn.example.com/博客/']) {
    assert.ok(validCdnUrl(url), url);
  }
  for (const url of ['//cdn.example.com', 'https://', 'ftp://cdn.example.com', 'https://user:pass@cdn.example.com',
    'https://cdn.example.com?a=b', 'https://cdn.example.com/#id', 'https:///cdn.example.com',
    'https://cdn.example.com/a\nb', 'https://cdn.example.com/' + '图'.repeat(700)]) {
    assert.ok(!validCdnUrl(url), url);
  }
});

test('仅相同的 S3 目标可留空沿用密钥，切换访问方式或 ID 后需重新填写', () => {
  const fields = profileFields(profile);
  assert.ok(canReuseKey(fields, profile));
  assert.ok(canReuseKey({ ...fields, region: 'us-east-1' }, profile));
  assert.ok(!canReuseKey(fields));
  assert.ok(!canReuseKey(fields, { ...profile, hasSecret: false }));
  for (const change of [
    { bucket: 'other' }, { endpoint: 'https://another.example.com' },
    { pathStyle: false }, { accessKeyId: 'another-id' }, { prefix: 'other' },
  ]) {
    assert.ok(!canReuseKey({ ...fields, ...change }, profile));
  }
});

test('切回本地默认不迁回图片，勾选时只提交迁回标志，S3 不携带本地选项', () => {
  const fields = profileFields(profile);
  assert.deepEqual(storageTarget('local', fields, 'fixture', false), {});
  assert.deepEqual(storageTarget('local', fields, 'fixture', true), { migrate: true });
  assert.deepEqual(storageTarget('s3', fields, '', true), { s3: fields });
  assert.deepEqual(storageTarget('s3', fields, 'fixture', false), { s3: { ...fields, secretAccessKey: 'fixture' } });
  assert.ok(!('id' in fields) && !('hasSecret' in fields));
});
