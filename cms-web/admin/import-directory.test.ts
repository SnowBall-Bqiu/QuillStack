import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { packDirectory, checkTransferSize } from './import-directory';

const entry = (path: string, body: string, size?: number) => {
  const file = new File([body], path.split('/').pop()!);
  Object.defineProperty(file, 'webkitRelativePath', {value: 'blog/' + path});
  if (size) {
    Object.defineProperty(file, 'size', {value:size});
    file.arrayBuffer = async () => { throw new Error('未选中的大文件不应读取'); };
  }
  return file;
};

test('相同目录重选范围时只读需要的清单和正文', async () => {
  const files = [
    entry('content/settings.yaml','siteTitle: Example'),
    entry('content/sitedoc.yaml','articles: [{contentPath: post.md}]\npages: [{contentPath: content/pages/f.md}]'),
    entry('content/posts/post.md','article'),
    entry('content/pages/f.md','page'),
    entry('content/doc/new.md','unknown'),
    entry('public/media/test.png','huge',129*1024*1024),
  ];
  for (const [scope,expected] of [
    ['settings',['content/settings.yaml']],
    ['articles',['content/sitedoc.yaml','content/posts/post.md']],
    ['pages',['content/sitedoc.yaml','content/pages/f.md']],
    ['unlisted',['content/sitedoc.yaml','content/doc/new.md']],
  ] as const) {
    const zip = await packDirectory(files,[scope]);
    assert.deepEqual(Object.keys(unzipSync(new Uint8Array(await zip.arrayBuffer()))),expected);
  }
  await assert.rejects(packDirectory(files,['media']),/64 MiB/);
  assert.doesNotThrow(() => checkTransferSize(new Blob(['a']),{}));
  assert.throws(() => checkTransferSize({size:128*1024*1024-1} as Blob,{}),/确认信息/);
});
