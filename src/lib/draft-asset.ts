import path from 'node:path';
import { playerTypes } from '../../scripts/playback.mjs';

// Same namespaces as CMS media. Custom downloads are always served as attachments.
const images: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  tiff: 'image/tiff',
  tif: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  jxl: 'image/jxl',
  jpg: 'image/jpeg',
};
const blocked = new Set('htm html xhtml xht shtml mht mhtml hta css js mjs cjs jsx ts tsx wasm xml xsl xslt svgz swf php php3 php4 php5 php7 php8 phps phtml phar asp aspx ascx jsp jspx cgi htaccess htpasswd exe dll com scr msi msp msix appx bat cmd ps1 psm1 psd1 vbs vbe wsf wsh jse reg lnk url scf sh bash zsh fish py pyw pl rb jar apk dmg iso docm dotm xlsm xlam xltm xlsb pptm potm ppam ppsm sldm'.split(' '));

export function draftAsset(name: string) {
  if (!name.startsWith('/') || /[\0-\x1f\\:]/.test(name)
    || name.slice(1).split('/').some(part => !part || part.startsWith('.') || /[ .]$/.test(part))) return;
  const ext = path.extname(name).slice(1).toLowerCase();
  if (!/^[a-z0-9]{1,16}$/.test(ext) || blocked.has(ext)) return;
  if (Object.hasOwn(images, ext)) return { type: images[ext], download: false };
  if (!/^\/(?:uploads|files)\//.test(name)) return;
  if (Object.hasOwn(playerTypes, ext)) return { type: playerTypes[ext as keyof typeof playerTypes], download:false };
  if (ext === 'txt') return { type: 'text/plain; charset=utf-8', download: false };
  return { type: 'application/octet-stream', download: true };
}
