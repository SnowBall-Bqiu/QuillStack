import assert from 'node:assert/strict';
import test from 'node:test';
import { createScrollSync } from './editor-scroll';

function pane(scrollHeight: number, scrollTop = 0) {
  return { clientHeight: 400, scrollHeight, scrollTop };
}

test('缺少段落标记时退回进度同步，两边都能滚到中间、顶部和底部', () => {
  const write = pane(1400, 250);
  const preview = pane(2000);
  const sync = createScrollSync(write, preview);
  sync.refresh();
  assert.equal(preview.scrollTop, 400);
  preview.scrollTop = 800;
  sync.scroll(preview);
  assert.equal(write.scrollTop, 500);
  write.scrollTop = 1000;
  sync.scroll(write);
  assert.equal(preview.scrollTop, 1600);
  preview.scrollTop = 0;
  sync.scroll(preview);
  assert.equal(write.scrollTop, 0);
});

test('按图文段落双向对齐，只在两个相邻标记之间插值，滚动时不重新测量', () => {
  const write = pane(1400, 200);
  const preview = pane(3400);
  let reads = 0;
  const sync = createScrollSync(write, preview, () => {
    reads++;
    return [
      { write: 0, preview: 0 },
      { write: 100, preview: 80 },
      { write: 100, preview: 170 }, // image in the same source line
      { write: 200, preview: 1580 },
      { write: 300, preview: 1680 },
      { write: 400, preview: 1680 }, // two images on one rendered line
      { write: 1100, preview: 2900 },
    ];
  });
  sync.refresh();
  assert.equal(preview.scrollTop, 1580);
  write.scrollTop = 199; // rounding one pixel before the paragraph after a tall image
  sync.scroll(write);
  assert.equal(preview.scrollTop, 1580);
  preview.scrollTop = 830;
  sync.scroll(preview);
  assert.equal(write.scrollTop, 150);
  write.scrollTop = 250;
  sync.scroll(write);
  assert.equal(preview.scrollTop, 1630);
  preview.scrollTop = 3000;
  sync.scroll(preview);
  assert.equal(write.scrollTop, 1000);
  write.scrollTop = 0;
  sync.scroll(write);
  assert.equal(preview.scrollTop, 0);
  assert.equal(reads, 1);
});

test('图片延迟加载时，两边保持在图片之后的同一段落', () => {
  const write = pane(1400, 200);
  const preview = pane(1800);
  let imageHeight = 0;
  const sync = createScrollSync(write, preview, () => [
    { write: 200, preview: 250 + imageHeight },
    { write: 400, preview: 520 + imageHeight },
  ]);
  sync.refresh();
  assert.equal(preview.scrollTop, 250);
  imageHeight += 800;
  preview.scrollHeight += 800;
  sync.refresh();
  assert.equal(preview.scrollTop, 1050);
  preview.scrollTop = 1320;
  sync.scroll(preview);
  assert.equal(write.scrollTop, 400);
  imageHeight += 400;
  preview.scrollHeight += 400;
  sync.refresh();
  assert.equal(write.scrollTop, 400);
  assert.equal(preview.scrollTop, 1720);
});

test('窄屏编辑和预览页签交替隐藏时仍按各自的段落位置同步', () => {
  const write = pane(1400, 320);
  const preview = { ...pane(0), clientHeight: 0 };
  let desktop = false;
  const sync = createScrollSync(write, preview, () => desktop ? [
    { write: 180, preview: 1700 }, { write: 240, preview: 1800 },
  ] : [
    { write: 320, preview: 1300 }, { write: 400, preview: 1400 },
  ]);
  sync.refresh();
  write.clientHeight = 0;
  write.scrollTop = 0;
  Object.assign(preview, pane(2400));
  sync.refresh();
  assert.equal(preview.scrollTop, 1300);
  preview.scrollTop = 1400;
  sync.scroll(preview);
  preview.clientHeight = 0;
  preview.scrollTop = 0;
  write.clientHeight = 400;
  sync.refresh();
  assert.equal(write.scrollTop, 400);
  desktop = true;
  preview.clientHeight = 400;
  preview.scrollHeight = 3000;
  write.scrollHeight = 1200;
  sync.refresh();
  assert.equal(write.scrollTop, 240);
  assert.equal(preview.scrollTop, 1800);
});

test('预览滚动取整后的回调不反推正文，图片加载后按原进度重新对齐', () => {
  const write = pane(1400, 333);
  let top = 0;
  const preview = {
    ...pane(500),
    get scrollTop() { return top; },
    set scrollTop(value: number) { top = Math.round(value); },
  };
  const sync = createScrollSync(write, preview);
  sync.refresh();
  assert.equal(preview.scrollTop, 33);
  sync.scroll(preview);
  assert.equal(write.scrollTop, 333);
  preview.scrollHeight = 2400;
  sync.refresh();
  assert.equal(preview.scrollTop, 666);
});

test('短内容或隐藏的预览不把正文拉回顶部', () => {
  for (const preview of [pane(400), pane(200), { ...pane(0), clientHeight: 0 }]) {
    const write = pane(1400, 500);
    const sync = createScrollSync(write, preview);
    sync.refresh();
    sync.scroll(preview);
    assert.equal(write.scrollTop, 500);
    assert.equal(preview.scrollTop, 0);
  }
});

test('从预览滚动后继续编辑，插入图片不会把正文带离原处', () => {
  const write = pane(1400);
  const preview = pane(2000, 800);
  const sync = createScrollSync(write, preview);
  sync.scroll(preview);
  assert.equal(write.scrollTop, 500);
  preview.scrollHeight = 3000;
  sync.refresh(write);
  assert.equal(write.scrollTop, 500);
  assert.equal(preview.scrollTop, 1300);
});

test('窄屏切换编辑和预览时，显示的窗格接续另一边的进度', () => {
  const write = pane(1400);
  const preview = { ...pane(0), clientHeight: 0 };
  const sync = createScrollSync(write, preview);
  sync.refresh();
  write.scrollTop = 500;
  sync.scroll(write);
  write.clientHeight = 0;
  Object.assign(preview, pane(2000));
  sync.refresh();
  assert.equal(preview.scrollTop, 800);
  preview.scrollTop = 1200;
  sync.scroll(preview);
  preview.clientHeight = 0;
  write.clientHeight = 400;
  sync.refresh();
  assert.equal(write.scrollTop, 750);
});
