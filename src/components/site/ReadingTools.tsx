'use client';

import { useReadingPreferences } from './ReadingPreferences';
import { ReaderText, useReaderLanguage } from './ReaderLanguage';
import { useEffect, useRef, useState } from 'react';
import { BookDown, Link2, List, Printer, Share2 } from 'lucide-react';
import type { BookDetails } from '@/lib/article-epub';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import type { TOCItem } from '@/lib/toc';

const sectionSelector = '.reader-prose :is(h1,h2,h3,h4,h5,h6)';

export function readerHeading(id: string) {
  const first = document.getElementById(id);
  if (first?.matches(sectionSelector)) return first;
  // A heading such as "Reader main" can share an ID with the page shell.
  return document.querySelector<HTMLElement>(sectionSelector + '#' + CSS.escape(id));
}

export function navigateToHeading(id: string, behavior: ScrollBehavior = 'auto') {
  const heading = readerHeading(id);
  if (!heading) return false;
  let details = heading.closest('details');
  while (details) {
    details.open = true;
    details = details.parentElement?.closest('details') ?? null;
  }
  // Raw HTML headings do not necessarily carry the Markdown renderer's tabindex.
  if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
  history.replaceState(history.state, '', '#' + encodeURIComponent(id));
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ behavior });
  return true;
}

export function ReadingProgress({ target }: { target: string }) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const article = document.getElementById(target);
    if (!article) return;
    let frame = 0;
    function update() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!bar.current || !article) return;
        const { top, height } = article.getBoundingClientRect();
        const distance = height - window.innerHeight + 96;
        const progress = distance > 0 ? (96 - top) / distance : Number(top + height <= window.innerHeight);
        bar.current.style.transform = 'scaleX(' + Math.min(1, Math.max(0, progress)) + ')';
      });
    }
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(article);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [target]);

  return <div ref={bar} aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-40 h-1 origin-left scale-x-0 bg-primary" />;
}

export function MobileContents({ items }: { items: TOCItem[] }) {
  const {english} = useReaderLanguage();
  const { value: { contents } } = useReadingPreferences();
  const [open, setOpen] = useState(false);
  const selected = useRef<string>();
  if (!items.length) return null;
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button type="button" className="reader-floating-action fixed bottom-6 left-6 z-[25] h-11 gap-2 rounded-full border border-border/70 bg-background/90 text-foreground shadow-lg backdrop-blur transition-colors hover:bg-accent lg:hidden">
          <List className="h-4 w-4" /><ReaderText>目录</ReaderText>
        </Button>
      </SheetTrigger>
      <SheetContent side={contents} closeLabel={english?'Close':'关闭'} className={contents === 'left' ? 'max-w-sm pb-8' : 'rounded-t-2xl pb-8'} aria-describedby={undefined}
        onCloseAutoFocus={event => {
          if (!selected.current) return;
          const id = selected.current;
          selected.current = undefined;
          if (navigateToHeading(id)) event.preventDefault();
        }}>
        <SheetTitle><ReaderText>文章目录</ReaderText></SheetTitle>
        <nav aria-label={english ? 'Table of contents' : '文章目录'} className={'mt-4 overflow-y-auto overscroll-contain ' + (contents === 'left' ? 'max-h-[calc(100dvh-6rem)]' : 'max-h-[60dvh]')}>
          {items.map(item => (
            <a className="block break-words rounded-lg px-3 py-3 text-sm hover:bg-accent"
              style={{ paddingLeft: item.level * 12 }} key={item.id} href={'#' + encodeURIComponent(item.id)}
              onClick={event => {
                event.preventDefault();
                selected.current = item.id;
                setOpen(false);
              }}>
              {item.text}
            </a>
          ))}
        </nav>
      </SheetContent>
    </Sheet>
  );
}

export function ShareArticle({ title, url, book }: {title: string; url: string; book?: Omit<BookDetails, 'title'> & { target: string }}) {
  const {english} = useReaderLanguage();
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  async function saveBook() {
    if (!book) return;
    const body = document.getElementById(book.target)?.querySelector<HTMLElement>('.reader-prose');
    if (!body || exporting) return;
    setExporting(true);
    setNotice('');
    try {
      const { downloadBook } = await import('@/lib/article-epub');
      const skipped = await downloadBook({ title, ...book }, body);
      setNotice(english
        ? (skipped ? 'EPUB created. Online images linked: ' + skipped + '.' : 'EPUB created.')
        : skipped ? '已生成 EPUB，' + skipped + ' 张图片保留在线链接。' : '已生成 EPUB。');
    } catch {
      setNotice(english ? 'Unable to create EPUB. Try again.' : '无法生成电子书，请重试。');
    } finally { setExporting(false); }
  }
  const [shared, setShared] = useState(false);
  const [nativeShare, setNativeShare] = useState(false);
  useEffect(() => { setNativeShare(typeof navigator.share === 'function'); }, []);
  useEffect(() => {
    if (!shared) return;
    const timer = window.setTimeout(() => setShared(false), 2200);
    return () => window.clearTimeout(timer);
  }, [shared]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setShared(true);
    } catch {
      window.prompt(english ? 'Copy link' : '请复制文章链接', url);
    }
  }

  return (
    <div className="flex flex-wrap gap-2" data-requires-script="">
      {book && <><Button type="button" data-qs-action="print-article" size="sm" variant="outline" onClick={()=>window.print()} title={english ? 'Choose Save as PDF in the print dialog' : '在打印窗口中选择另存为 PDF'}>
        <Printer className="mr-2 h-4 w-4" /><ReaderText>打印 / PDF</ReaderText>
      </Button>
      <Button type="button" data-qs-action="download-epub" size="sm" variant="outline" disabled={exporting} onClick={saveBook}>
        <BookDown className="mr-2 h-4 w-4" /><ReaderText>{exporting ? '生成中…' : '下载 EPUB'}</ReaderText>
      </Button></>}
      <Button type="button" data-qs-action="copy-link" size="sm" variant="outline" onClick={copy} aria-live="polite">
        <Link2 className="mr-2 h-4 w-4" /><ReaderText>{shared ? '已复制链接' : '复制文章链接'}</ReaderText>
      </Button>
      {nativeShare && <Button type="button" data-qs-action="share-article" size="sm" variant="outline" onClick={async () => {
        try { await navigator.share({ title, url }); }
        catch (error) { if ((error as Error).name !== 'AbortError') await copy(); }
      }}><Share2 className="mr-2 h-4 w-4" /><ReaderText>分享</ReaderText></Button>}
      {notice && <span className="w-full text-sm text-muted-foreground" role="status">{notice}</span>}
    </div>
  );
}
