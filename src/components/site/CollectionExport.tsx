'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, BookOpen, X } from 'lucide-react';
import { useReaderLanguage } from './ReaderLanguage';
import type { ExportItem, ExportSite, LoadChapter } from '@/lib/collection-export';
import type { LoadImage } from '@/lib/article-epub';

export type ExportProps = {
  items: ExportItem[];
  site: ExportSite;
  admin?: boolean;
  disabled?: boolean;
  load?: LoadChapter;
  image?: LoadImage;
};

export default function CollectionExport({
  items,
  site,
  admin,
  load,
  image,
  disabled,
}: ExportProps) {
  const { english } = useReaderLanguage();
  const label = (zh: string, en: string) => (english ? en : zh);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<ExportItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController>();
  const key = (item: ExportItem) => item.id ?? item.slug;
  const chosen = new Set(selected.map(key));

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (disabled) pending.current?.abort();
  }, [disabled]);

  function update(next: ExportItem[]) {
    pending.current?.abort();
    setSelected(next);
    setMessage('');
    setFailed(false);
  }
  function toggle(item: ExportItem) {
    update(
      chosen.has(key(item)) ? selected.filter((s) => key(s) !== key(item)) : [...selected, item],
    );
  }
  function move(at: number, delta: number) {
    const next = selected.slice();
    next.splice(at + delta, 0, ...next.splice(at, 1));
    update(next);
  }
  async function start(format: 'epub' | 'pdf') {
    if (!selected.length || busy || disabled) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailed(false);
    const progress = (done: number) =>
      setMessage(label('正在整理文章 ', 'Preparing posts ') + done + ' / ' + selected.length);
    progress(0);
    const limit = setTimeout(() => controller.abort(), 120_000);
    try {
      const { exportCollection } = await import('@/lib/collection-export');
      const skipped = await exportCollection({
        items: selected,
        site,
        english,
        format,
        load,
        image,
        signal: controller.signal,
        progress,
      });
      setMessage(
        (format === 'epub'
          ? label('已生成 EPUB。', 'EPUB ready. ')
          : label('请在打印窗口选择“另存为 PDF”。', 'Choose Save as PDF in the print dialog. ')) +
          (skipped
            ? label(skipped + ' 张图片已保留为链接。', skipped + ' images kept as links.')
            : ''),
      );
    } catch (error) {
      setFailed(!controller.signal.aborted);
      setMessage(
        controller.signal.aborted
          ? label('已取消或超时。', 'Cancelled or timed out.')
          : error instanceof RangeError
            ? label('正文较大，请分批导出。', 'Please export fewer articles at once.')
            : label(
                '无法完整读取所选文章，请刷新后重试。',
                'Could not load all selected articles. Refresh and retry.',
              ),
      );
      controller.abort();
    } finally {
      clearTimeout(limit);
      setBusy(false);
      // Some browsers return from print() before afterprint. Keep the signal
      // reachable so logout, navigation or a changed selection clears the DOM.
      if (format !== 'pdf' || controller.signal.aborted) pending.current = undefined;
    }
  }
  if (!items.length && !selected.length) return null;
  return (
    <details className="qs-collection" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <span>
          <BookOpen size={16} aria-hidden />
          {label('批量导出', 'Export posts')}
          {selected.length > 0 && ' (' + selected.length + ')'}
        </span>
      </summary>
      {expanded && (
        <div className="qs-collection-body">
          <p>
            {label(
              '勾选文章，按下方顺序生成合订本。PDF 使用浏览器打印。',
              'Select posts and adjust the order below. Save PDFs using the print dialog.',
            )}
          </p>
          {admin && <p>可跨页选择。草稿和定时文章仅供站主保存，导出不会更改发布状态。</p>}
          <div className="qs-collection-tools">
            <button
              type="button"
              disabled={busy || disabled || items.every((item) => chosen.has(key(item)))}
              onClick={() =>
                update([...selected, ...items.filter((item) => !chosen.has(key(item)))])
              }
            >
              {admin ? '全选本页' : label('全选', 'Select all')}
            </button>
            <button type="button" disabled={busy || !selected.length} onClick={() => update([])}>
              {label('清空', 'Clear')}
            </button>
          </div>
          <div
            className="qs-collection-options"
            role="group"
            aria-label={label('选择文章', 'Select posts')}
          >
            {items.map((item) => (
              <label key={key(item)}>
                <input
                  type="checkbox"
                  disabled={busy || disabled}
                  checked={chosen.has(key(item))}
                  onChange={() => toggle(item)}
                />
                <span>
                  {item.private && '【未公开】'}
                  {item.title}
                </span>
              </label>
            ))}
          </div>
          {selected.length > 0 && (
            <>
              <h3>{label('导出顺序', 'Export order')}</h3>
              <ol>
                {selected.map((item, i) => (
                  <li key={key(item)}>
                    <span>
                      {i + 1}. {item.private && '【未公开】'}
                      {item.title}
                    </span>
                    <button
                      type="button"
                      disabled={busy || i === 0}
                      onClick={() => move(i, -1)}
                      aria-label={label('上移 ', 'Move up ') + item.title}
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      disabled={busy || i === selected.length - 1}
                      onClick={() => move(i, 1)}
                      aria-label={label('下移 ', 'Move down ') + item.title}
                    >
                      <ArrowDown size={15} />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => toggle(item)}
                      aria-label={label('移除 ', 'Remove ') + item.title}
                    >
                      <X size={15} />
                    </button>
                  </li>
                ))}
              </ol>
            </>
          )}
          <div className="qs-collection-tools">
            <button
              type="button"
              disabled={!selected.length || busy || disabled}
              data-qs-action={admin ? undefined : 'download-collection'}
              onClick={() => start('epub')}
            >
              {label('下载 EPUB', 'Download EPUB')}
            </button>
            <button
              type="button"
              disabled={!selected.length || busy || disabled}
              data-qs-action={admin ? undefined : 'print-collection'}
              onClick={() => start('pdf')}
            >
              {label('另存为 PDF', 'Save as PDF')}
            </button>
            {busy && (
              <button type="button" onClick={() => pending.current?.abort()}>
                {label('取消', 'Cancel')}
              </button>
            )}
          </div>
          {message && <p role={failed ? 'alert' : 'status'}>{message}</p>}
        </div>
      )}
    </details>
  );
}
