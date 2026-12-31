'use client';

import { useReaderLanguage } from './ReaderLanguage';
import { navigateToHeading, readerHeading } from './ReadingTools';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { TOCItem } from '@/lib/toc';

type TableOfContentsProps = {
  items: TOCItem[];
  className?: string;
};

type TOCTreeItem = TOCItem & {
  children: TOCTreeItem[];
};

function buildTOCTree(items: TOCItem[]): TOCTreeItem[] {
  const normalizedItems = items
    .filter((item) => item.level >= 1 && item.level <= 6)
    .map((item) => ({
      ...item,
      children: [] as TOCTreeItem[],
    }));

  const root: TOCTreeItem[] = [];
  const stack: TOCTreeItem[] = [];

  normalizedItems.forEach((item) => {
    while (stack.length > 0 && stack[stack.length - 1].level >= item.level) {
      stack.pop();
    }

    const parent = stack[stack.length - 1];

    if (parent) {
      parent.children.push(item);
    } else {
      root.push(item);
    }

    stack.push(item);
  });

  return root;
}

function collectAncestorIds(items: TOCTreeItem[], activeId: string): Set<string> {
  const ancestors = new Set<string>();

  function walk(nodes: TOCTreeItem[], chain: string[]) {
    for (const node of nodes) {
      if (node.id === activeId) {
        chain.forEach((id) => ancestors.add(id));
        return true;
      }

      if (walk(node.children, [...chain, node.id])) {
        return true;
      }
    }

    return false;
  }

  walk(items, []);
  return ancestors;
}

function TOCBranch({
  items,
  activeId,
  expandedIds,
  onNavigate,
  hidden = false,
}: {
  items: TOCTreeItem[];
  activeId: string;
  expandedIds: Set<string>;
  onNavigate: (id: string) => void;
  hidden?: boolean;
}) {
  return (
    <ul className="space-y-1">
      {items.map((item) => {
        const isActive = activeId === item.id;
        const isExpanded = expandedIds.has(item.id);
        const hasChildren = item.children.length > 0;

        return (
          <li key={item.id}>
            <button
              type="button"
              data-toc-id={item.id}
              aria-current={isActive ? 'location' : undefined}
              aria-expanded={hasChildren ? isExpanded : undefined}
              tabIndex={hidden ? -1 : undefined}
              onClick={() => onNavigate(item.id)}
              className={cn(
                'flex w-full items-start gap-2 rounded-md px-3 py-1.5 text-left text-sm transition-all duration-200 hover:text-foreground',
                isActive
                  ? 'bg-muted text-foreground font-medium'
                  : 'text-muted-foreground hover:bg-muted/60'
              )}
            >
              {hasChildren && (
                <ChevronRight
                  className={cn(
                    'mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-300 ease-out',
                    isExpanded && 'rotate-90 text-foreground'
                  )}
                />
              )}
              {!hasChildren && <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-border" />}
              <span className="line-clamp-2 flex-1">{item.text}</span>
            </button>

            {hasChildren && (
              <div
                aria-hidden={!isExpanded}
                className={cn(
                  'grid transition-all duration-300 ease-out',
                  isExpanded ? 'mt-1 grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                )}
              >
                <div className="overflow-hidden">
                  <div
                    className={cn(
                      'ml-4 border-l border-border pl-2 transition-all duration-300 ease-out',
                      isExpanded ? 'translate-y-0' : '-translate-y-1'
                    )}
                  >
                    <TOCBranch
                      items={item.children}
                      hidden={hidden || !isExpanded}
                      activeId={activeId}
                      expandedIds={expandedIds}
                      onNavigate={onNavigate}
                    />
                  </div>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function TableOfContents({ items, className }: TableOfContentsProps) {
  const {english} = useReaderLanguage();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<string>('');

  const tocTree = useMemo(() => buildTOCTree(items), [items]);
  const expandedIds = useMemo(() => {
    const ids = collectAncestorIds(tocTree, activeId);
    if (activeId) {
      ids.add(activeId);
    }
    return ids;
  }, [tocTree, activeId]);

  useEffect(() => {
    const allHeadings = items
      .map(item => readerHeading(item.id))
      .filter((element): element is HTMLElement => element !== null);
    if (!allHeadings.length) return;

    // A closed disclosure gives its headings a zero top offset, which would
    // break the document-order search used to highlight the current section.
    let headings: HTMLElement[] = [];
    function refresh() {
      headings = allHeadings.filter(heading => !heading.closest('details:not([open])'));
      update();
    }

    let frame = 0;
    function update() {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        // Find the most recent heading past the fixed header. Measuring the
        // visible position also handles URL jumps and images finishing loading.
        let low = 0;
        let high = headings.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (headings[middle].getBoundingClientRect().top <= 97) low = middle + 1;
          else high = middle;
        }
        const firstVisible = !low && headings.length && headings[0].getBoundingClientRect().top < window.innerHeight * .4;
        setActiveId(firstVisible ? headings[0].id : headings[low - 1]?.id || '');
      });
    }

    const article = allHeadings[0].closest('article');
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (article) resize?.observe(article);
    article?.addEventListener('toggle', refresh, true);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    refresh();
    return () => {
      article?.removeEventListener('toggle', refresh, true);
      resize?.disconnect();
      window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [items]);

  useEffect(() => {
    if (!activeId) {
      return;
    }

    const scrollContainer = scrollContainerRef.current;

    if (!scrollContainer) {
      return;
    }

    const keepActiveItemVisible = () => {
      const activeItem = Array.from(
        scrollContainer.querySelectorAll<HTMLButtonElement>('[data-toc-id]')
      ).find((item) => item.dataset.tocId === activeId);

      if (!activeItem) {
        return;
      }

      const containerRect = scrollContainer.getBoundingClientRect();
      const itemRect = activeItem.getBoundingClientRect();
      const edgePadding = 12;
      let nextScrollTop = scrollContainer.scrollTop;

      if (itemRect.top < containerRect.top + edgePadding) {
        nextScrollTop += itemRect.top - containerRect.top - edgePadding;
      } else if (itemRect.bottom > containerRect.bottom - edgePadding) {
        nextScrollTop += itemRect.bottom - containerRect.bottom + edgePadding;
      } else {
        return;
      }

      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      scrollContainer.scrollTo({
        top: Math.max(0, nextScrollTop),
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
      });
    };

    const animationFrame = window.requestAnimationFrame(keepActiveItemVisible);
    const expansionTimer = window.setTimeout(keepActiveItemVisible, 320);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      window.clearTimeout(expansionTimer);
    };
  }, [activeId]);

  if (items.length === 0) {
    return null;
  }

  const scrollToHeading = (id: string) => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (navigateToHeading(id, reduced ? 'auto' : 'smooth')) setActiveId(id);
  };

  return (
    <nav aria-label={english ? 'Table of contents' : '文章目录'} className={cn('toc flex flex-col', className)}>
      <h2 className="mb-3 text-sm font-semibold text-foreground flex-shrink-0">{english ? 'Contents' : '目录'}</h2>
      <div
        ref={scrollContainerRef}
        className="border-l border-border pl-1 overflow-y-auto max-h-[calc(100vh-20rem)] scrollbar-thin scrollbar-thumb-muted scrollbar-track-transparent"
      >
        <TOCBranch
          items={tocTree}
          activeId={activeId}
          expandedIds={expandedIds}
          onNavigate={scrollToHeading}
        />
      </div>
    </nav>
  );
}
