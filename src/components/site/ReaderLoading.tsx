'use client';

import { useReaderLanguage } from './ReaderLanguage';

export default function ReaderLoading({
  label = '正在读取内容…',
  en = 'Loading…',
  compact = false,
}: {
  label?: string;
  en?: string;
  compact?: boolean;
}) {
  const { english } = useReaderLanguage();
  return (
    <div
      role="status"
      data-requires-script=""
      className={compact ? 'space-y-3 py-3' : 'mx-auto max-w-5xl space-y-8 px-4 py-12'}
    >
      <span className="sr-only">{english ? en : label}</span>
      {Array.from({ length: compact ? 1 : 3 }, (_, i) => (
        <div key={i} aria-hidden className="space-y-3 motion-safe:animate-pulse">
          <div className="h-5 w-2/5 rounded bg-muted" />
          <div className="h-3 w-full rounded bg-muted" />
          <div className="h-3 w-4/5 rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}
