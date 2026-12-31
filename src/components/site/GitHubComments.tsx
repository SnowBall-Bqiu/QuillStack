'use client';

import { useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { Button } from '@/components/ui/button';
import { githubComments } from '@/lib/reader-services';
import type { ReaderServices } from '@/lib/types';
import ReaderLoading from './ReaderLoading';
import { useReaderLanguage } from './ReaderLanguage';

type Props = {
  config: ReaderServices;
  kind: 'article' | 'page';
  id: string;
};

export default function GitHubComments(props: Props) {
  const { config, kind, id } = props;
  // A change of provider or repository must recheck this tab's consent before
  // mounting a third-party script. Theme and language still update in place.
  const scope = JSON.stringify([
    config.comments, config.repository, config.repoId, config.category, config.categoryId, kind, id,
  ]);
  return <CommentWidget key={scope} {...props} />;
}

function CommentWidget({ config, kind, id }: Props) {
  const { english } = useReaderLanguage();
  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  const widget = githubComments(config, kind, id, dark, english);
  const host = useRef<HTMLDivElement>(null);
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const consent = 'qs.github:' + config.comments + ':' + config.repository;
  const name = widget?.name;
  const origin = widget?.origin;
  const options = useRef(widget);
  options.current = widget;

  useEffect(() => {
    try {
      if (sessionStorage.getItem(consent) === 'load') retry(1);
    } catch {
      /* Manual activation still works. */
    }
  }, [consent]);

  useEffect(() => {
    const node = host.current;
    const initial = options.current;
    if (!attempt || !initial || !node) return;
    setState('loading');
    const script = document.createElement('script');
    script.src = initial.origin + '/client.js';
    script.async = true;
    script.crossOrigin = 'anonymous';
    for (const [key, value] of Object.entries(initial.attributes)) script.setAttribute(key, value);
    let active = true;
    const failed = () => {
      if (active) setState('failed');
    };
    const timer = window.setTimeout(failed, 20000);
    let frame: HTMLIFrameElement | null = null;
    const loaded = () => {
      if (!active || !frame || !frame.isConnected) return;
      clearTimeout(timer);
      setState('ready');
    };
    const observer = new MutationObserver(() => {
      const next = node.querySelector('iframe');
      if (!next || next === frame) return;
      frame?.removeEventListener('load', loaded);
      frame = next;
      frame.addEventListener('load', loaded);
    });
    observer.observe(node, { childList: true, subtree: true });
    script.onerror = failed;
    node.appendChild(script);
    return () => {
      active = false;
      observer.disconnect();
      frame?.removeEventListener('load', loaded);
      clearTimeout(timer);
      script.onerror = null;
      node.replaceChildren();
    };
  }, [attempt, consent, id, kind]);

  useEffect(() => {
    const frame = host.current?.querySelector('iframe');
    if (state !== 'ready' || !frame || !name || !origin) return;
    const update = () =>
      frame.contentWindow?.postMessage(
        name === 'Giscus'
          ? {
              giscus: {
                setConfig: { theme: dark ? 'dark' : 'light', lang: english ? 'en' : 'zh-CN' },
              },
            }
          : { type: 'set-theme', theme: dark ? 'github-dark' : 'github-light' },
        origin,
      );
    // The observer waits for the frame to navigate past about:blank.
    update();
  }, [state, dark, english, name, origin]);

  if (!widget) return null;
  return (
    <section id="qs-comments" className="space-y-4 rounded-xl border bg-card p-5 print:hidden">
      <h2 className="font-headline text-lg font-semibold">{english ? 'Comments' : '评论'}</h2>
      {state === 'loading' && (
        <ReaderLoading compact label="正在加载评论…" en="Loading comments…" />
      )}
      {(state === 'idle' || state === 'failed') && (
        <>
          {state === 'failed' && (
            <p role="alert">{english ? 'Comments could not be loaded.' : '暂时无法加载评论。'}</p>
          )}
          <p className="text-sm text-muted-foreground">
            {english
              ? 'Connect to ' +
                widget.name +
                ' to read comments and sign in with GitHub. Your choice lasts for this tab.'
              : '加载后将连接 ' +
                widget.name +
                '，可用 GitHub 登录评论。本次选择只在当前标签页生效。'}
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              try {
                sessionStorage.setItem(consent, 'load');
              } catch {
                /* Optional */
              }
              retry((n) => n + 1);
            }}
          >
            {state === 'failed'
              ? english
                ? 'Retry'
                : '重试'
              : english
                ? 'Load comments'
                : '加载评论'}
          </Button>
        </>
      )}
      <div ref={host} className={name === 'Giscus' ? 'giscus' : undefined} />
      <a
        className="inline-block py-1 text-sm underline underline-offset-4"
        href={widget.help}
        target="_blank"
        rel="noreferrer"
      >
        {english ? 'Open on GitHub' : '前往 GitHub'}
      </a>
    </section>
  );
}
