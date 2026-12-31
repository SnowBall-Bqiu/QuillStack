import { type ReactNode } from 'react';
import ReaderLoading from '@/components/site/ReaderLoading';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from 'next-themes';
import DOMPurify from 'dompurify';
import { Client, errorText, runtime } from './api';

export function boot(render: (api: Client) => ReactNode, admin = false) {
  const root = createRoot(document.getElementById('app')!);
  if (!document.getElementById('reader-fallback')) {
    root.render(admin ? <div className="p-8" role="status">正在载入站点…</div> : <ReaderLoading/>);
  }
  runtime().then(config => root.render(
    <ThemeProvider attribute="class" defaultTheme={admin?'dark':'system'} storageKey={admin?'qs-admin-theme':'theme'} enableSystem disableTransitionOnChange={!admin}>
      {render(new Client(config))}
    </ThemeProvider>
  )).catch(error => root.render(<Failure error={error} />));
}

export function Failure({ error }: { error: unknown }) {
  return <div className="mx-auto max-w-lg space-y-4 p-10" role="alert">
    <p>{errorText(error)}</p>
    <button className="rounded-lg bg-primary px-4 py-2 text-primary-foreground" onClick={() => location.reload()}>重新加载</button>
  </div>;
}

export function sanitizer(api: Client) {
  const purifier = DOMPurify(window);
  purifier.addHook('afterSanitizeAttributes', element => {
    if (element.nodeName === 'IFRAME') {
      if (!/^https:\/\/player\.bilibili\.com\/player\.html\?bvid=BV[a-zA-Z0-9]+(?:&|$)/.test(element.getAttribute('src') || '')) element.remove();
      else element.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    }
    if (element.nodeName === 'IMG' || element.nodeName === 'SOURCE') {
      const candidates = element.getAttribute('srcset');
      if (candidates) element.setAttribute('srcset', candidates.replace(/(^|,\s*)((?:\.\.)?\/(?!\/)[^\s,]+)/g,
        (_match, prefix: string, path: string) => prefix + api.media(path)));
    }
    if (['IMG','VIDEO','AUDIO','SOURCE'].includes(element.nodeName)) {
      const poster = element.getAttribute('poster');
      if (poster) element.setAttribute('poster', api.media(poster)!);
      const src = element.getAttribute('src');
      if (src) element.setAttribute('src', api.media(src)!);
    }
    if (element.nodeName === 'A') {
      const href = element.getAttribute('href');
      if (href) element.setAttribute('href', api.mediaLink(href));
    }
  });
  return (html: string) => purifier.sanitize(html, {
    USE_PROFILES: { html: true }, ADD_TAGS: ['iframe'], ADD_ATTR: ['allowfullscreen'],
    FORBID_TAGS: ['style', 'form', 'input', 'object', 'embed'], FORBID_ATTR: ['style','srcdoc'],
  });
}
