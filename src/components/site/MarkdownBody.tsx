'use client';

import { useReaderLanguage } from './ReaderLanguage';
import { useEffect, useMemo, useRef } from 'react';
import { lineNumbers } from '@/lib/reading-preferences';
import { mediaSource } from '@/lib/media-embed';
import { iconSvgs } from '@/lib/admonition-icons';

const headingSelector = 'h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]';

function selectCode(code: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(code);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function addCopyButton(parent: Element, label: string, text: string, english: boolean, code?: HTMLElement) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = code ? 'code-copy' : 'heading-copy';
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-live', 'polite');
  button.title = label;
  const original = code ? label : '';
  button.textContent = original;
  parent.appendChild(button);
  let timer: number | undefined;
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = code ? (english ? 'Copied' : '已复制') : '✓';
      button.setAttribute('aria-label', english ? 'Copied' : '已复制');
      button.dataset.copied = 'true';
    } catch {
      if (code) {
        selectCode(code);
        button.textContent = english ? 'Copy manually' : '请手动复制';
      } else {
        window.prompt(english ? 'Copy section link' : '请复制章节链接', text);
      }
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      button.textContent = original;
      button.setAttribute('aria-label', label);
      delete button.dataset.copied;
    }, 2200);
  };
  return () => {
    window.clearTimeout(timer);
    button.remove();
  };
}

// Decorate existing HTML only after hydration. Content remains readable without JS.
export function MarkdownBody({ html, canonicalUrl }: { html: string; canonicalUrl?: string }) {
  const {english} = useReaderLanguage();
  const root = useRef<HTMLDivElement>(null);
  // A language preference can re-render the reader without changing its
  // language. Keep the prop stable so React does not replace the decorated
  // subtree, clear the copy controls or interrupt audio and video playback.
  const markup = useMemo(() => ({ __html: html }), [html]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const cleanup: Array<() => void> = [];
    element.querySelectorAll<HTMLVideoElement>('.qs-player > video:not([src])').forEach(video => {
      const link = video.nextElementSibling;
      if (link?.tagName !== 'A' || video.querySelector('source')) return;
      const src = mediaSource(link.getAttribute('href') || '', 'video');
      if (!src) return;
      const attach = () => {
        if (video.isConnected && !video.hasAttribute('src')) video.src = src;
      };
      if (document.readyState === 'complete') attach();
      else {
        window.addEventListener('load', attach, { once: true });
        video.addEventListener('pointerdown', attach, { once: true });
        video.addEventListener('focus', attach, { once: true });
        cleanup.push(() => {
          window.removeEventListener('load', attach);
          video.removeEventListener('pointerdown', attach);
          video.removeEventListener('focus', attach);
        });
      }
    });
    if (element.querySelector('.qs-math[data-tex]')) {
      let active = true;
      import('@/lib/math-extension').then(({typeset}) => typeset(element, () => active))
        .catch(() => { /* The original formula stays readable offline. */ });
      cleanup.push(() => { active=false; });
    }
    // CMS sanitization intentionally strips inline SVG. Only reinstate icons
    // bundled with the reader, never markup from the supplied document.
    element.querySelectorAll<HTMLElement>('.admonition div[data-admonition-icon]').forEach(slot => {
      const name = slot.dataset.admonitionIcon;
      if (name && Object.hasOwn(iconSvgs, name) && !slot.querySelector('svg')) {
        slot.innerHTML = iconSvgs[name as keyof typeof iconSvgs];
      }
    });
    element.querySelectorAll('.article-code').forEach(container => {
      const bar = container.querySelector('.article-code-bar');
      const code = container.querySelector<HTMLElement>('pre code');
      if (bar && code) {
        const source = code.textContent || '';
        cleanup.push(addCopyButton(bar, english ? 'Copy code' : '复制代码', source, english, code));
        // Use generated content outside <code>, so copy, select-all, PDF and EPUB stay clean.
        const gutter = document.createElement('span');
        gutter.className = 'code-lines';
        gutter.setAttribute('aria-hidden', 'true');
        gutter.dataset.lines = lineNumbers(source);
        code.before(gutter);
        cleanup.push(() => gutter.remove());
      }
    });
    if (canonicalUrl) {
      element.querySelectorAll<HTMLElement>(headingSelector).forEach(heading => {
        const url = canonicalUrl.split('#')[0] + '#' + encodeURIComponent(heading.id);
        cleanup.push(addCopyButton(heading, (english ? 'Copy section link ' : '复制章节链接 ') + heading.textContent, url, english));
      });
    }
    return () => cleanup.forEach(dispose => dispose());
  }, [html, canonicalUrl, english]);

  // The CMS body may arrive after the browser resolved the hash. Reapply it
  // on article navigation only, never when changing the copy button language.
  useEffect(() => {
    if (!canonicalUrl || !root.current || !location.hash) return;
    const raw = location.hash.slice(1);
    let id = raw;
    try { id = decodeURIComponent(raw); } catch { /* A literal % can occur in imported IDs. */ }
    const headings = Array.from(root.current.querySelectorAll<HTMLElement>(headingSelector));
    const target = headings.find(heading => heading.id === id) ?? headings.find(heading => heading.id === raw);
    target?.scrollIntoView();
  }, [html, canonicalUrl]);

  return <div ref={root} className="reader-prose prose max-w-none break-words dark:prose-invert prose-headings:font-headline"
    dangerouslySetInnerHTML={markup} />;
}
