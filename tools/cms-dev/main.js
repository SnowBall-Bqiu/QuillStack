import '@/app/globals.css';
import iconUrl from '@/app/site-icon.ico?url';

// Let Vite resolve the source asset, including during HMR. Preserve custom
// icons already supplied by the reader document.
const icon = document.head.querySelector('link[rel="icon"]') || document.createElement('link');
icon.rel = 'icon';
icon.dataset.defaultIcon = iconUrl;
if (!icon.hasAttribute('href') || icon.getAttribute('href') === '/favicon.ico') icon.href = iconUrl;
if (!icon.isConnected) document.head.append(icon);

if (/^\/admin(?:\/|$)/.test(location.pathname)) {
  import('@cms/admin-entry.ts');
} else {
  import('@cms/reader-entry.ts');
}
