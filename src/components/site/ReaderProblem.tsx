'use client';

import { Component, useEffect, type ReactNode } from 'react';
import { useReaderLanguage } from './ReaderLanguage';

export function MissingPage() {
  const { english } = useReaderLanguage();
  const title = english ? 'Page not found' : '找不到页面';
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <main className="mx-auto flex min-h-[80dvh] max-w-lg flex-col justify-center gap-4 px-6">
      <p className="font-headline text-sm font-semibold tracking-widest text-muted-foreground">
        404
      </p>
      <h1 className="font-headline text-3xl font-bold">{title}</h1>
      <p className="text-muted-foreground">
        {english
          ? 'The link may have expired. Check the address or look in the archives.'
          : '链接可能已失效，请检查地址，或在归档中查找文章。'}
      </p>
      <div className="mt-3 flex items-center gap-5">
        <a href="/" className="rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground">
          {english ? 'Back home' : '返回首页'}
        </a>
        <a href="/archives" className="underline underline-offset-4">
          {english ? 'Browse archives' : '查看归档'}
        </a>
      </div>
    </main>
  );
}

export function ReaderProblem({ retry }: { retry: () => void }) {
  const { english } = useReaderLanguage();
  useEffect(() => {
    window.dispatchEvent(new Event('qs-render-error'));
  }, []);
  return (
    <div className="mx-auto max-w-lg space-y-4 px-5 py-16" role="alert">
      <h1 className="font-headline text-xl font-bold">
        {english ? 'This page could not be displayed.' : '暂时无法显示此页面。'}
      </h1>
      <div className="flex flex-wrap items-center gap-5">
        <button
          type="button"
          className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
          onClick={retry}
        >
          {english ? 'Try again' : '重试'}
        </button>
        <a href="/" className="underline underline-offset-4">
          {english ? 'Back home' : '返回首页'}
        </a>
      </div>
    </div>
  );
}

// CMS pages share the Next reader's fallback, without importing the router.
export class ReaderBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <ReaderProblem retry={() => this.setState({ failed: false })} />
    ) : (
      this.props.children
    );
  }
}
