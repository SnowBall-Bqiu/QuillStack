'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { MobileContents } from './ReadingTools';
import { TableOfContents } from './TableOfContents';
import type { TOCItem } from '@/lib/toc';

// Read the final DOM (including CMS sanitization and client plugins) once for
// both mobile and desktop. Never parse the full Markdown again in the browser.
export function documentHeadings(root: Element): TOCItem[] {
  const result: TOCItem[] = [];
  const seen = new Set<string>();
  for (const node of root.querySelectorAll<HTMLElement>(
    '.reader-prose :is(h1,h2,h3,h4,h5,h6)[id]',
  )) {
    if (!node.id || seen.has(node.id) || node.closest('[hidden],pre,template,[aria-hidden="true"]'))
      continue;
    seen.add(node.id);
    const copy = node.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('button,[aria-hidden="true"]').forEach((n) => n.remove());
    copy.querySelectorAll('img').forEach((img) => img.replaceWith(img.alt));
    result.push({
      id: node.id,
      level: Number(node.tagName[1]),
      text: copy.textContent?.trim() || node.id,
    });
  }
  return result;
}

export default function ClientContents({
  target,
  children,
}: {
  target: string;
  children?: ReactNode;
}) {
  const [items, set] = useState<TOCItem[]>([]);
  useEffect(() => {
    const body = document.getElementById(target);
    if (!body) return;
    const update = () => {
      const next = documentHeadings(body);
      set((before) =>
        before.length === next.length &&
        before.every(
          (h, i) => h.id === next[i].id && h.text === next[i].text && h.level === next[i].level,
        )
          ? before
          : next,
      );
    };
    update();
    const observer = new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            !(record.target instanceof Element && record.target.closest('button,.article-code')),
        )
      )
        update();
    });
    observer.observe(body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [target]);
  return (
    <>
      <MobileContents items={items} />
      <aside
        className="hidden w-64 flex-shrink-0 lg:block"
        aria-hidden={!items.length && !children}
      >
        <div className="sticky top-24 space-y-4">
          {items.length > 0 && (
            <TableOfContents items={items} className="rounded-lg border bg-card p-4" />
          )}
          {children}
        </div>
      </aside>
    </>
  );
}
