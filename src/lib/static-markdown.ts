import sanitizeHtml from 'sanitize-html';

// The exported site can now be built from a remote CMS or a JSON snapshot.
// Filter the HTML after Markdown and plugins have run. Never rewrite the source.
// CMS browser views continue to use DOMPurify and their own media resolver.
const imageSize = /^(?:auto|\d+(?:\.\d+)?(?:px|%|em|rem|vw|vh)?)$/;

// Older articles use //cdn.example/... links. Upgrade only well-formed
// network paths and keep sanitize-html's protocol-relative ban as a fallback.
function networkLink(raw: string) {
  const value = raw.trim();
  if (!/^\/\/[^/?#\\]/.test(value) || /[\\\s\x00-\x1f]/.test(value)) return raw;
  try {
    const url = new URL('https:' + value);
    if (url.hostname && !url.username && !url.password) return 'https:' + value;
  } catch { /* Leave malformed URLs for the sanitizer to discard. */ }
  return raw;
}

const options: sanitizeHtml.IOptions = {
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    'del',
    'ins',
    'details',
    'summary',
    'img',
    'picture',
    'source',
    'audio',
    'video',
    'track',
    'iframe',
    'input',
  ],
  selfClosing: [...sanitizeHtml.defaults.selfClosing, 'source', 'track'],
  // The library otherwise removes a bare hidden attribute as an empty value.
  nonBooleanAttributes: sanitizeHtml.defaults.nonBooleanAttributes.filter(attr => attr !== 'hidden'),
  allowedAttributes: {
    '*': [
      'id',
      'class',
      'title',
      'hidden',
      'dir',
      'lang',
      'aria-label',
      'aria-hidden',
      'data-admonition-type',
      'data-admonition-icon',
      'data-tex',
      { name: 'tabindex', values: ['-1'] },
    ],
    a: ['href', 'rel', 'hreflang', 'download', { name: 'target', values: ['_blank', '_self'] }],
    img: [
      'alt',
      'src',
      'srcset',
      'sizes',
      'width',
      'height',
      'loading',
      'decoding',
      'referrerpolicy',
      'style',
    ],
    audio: ['controls', 'src', 'preload', 'loop', 'muted'],
    video: [
      'controls',
      'src',
      'preload',
      'poster',
      'width',
      'height',
      'playsinline',
      'loop',
      'muted',
    ],
    source: ['src', 'srcset', 'type', 'media', 'sizes'],
    track: ['src', 'srclang', 'kind', 'label', 'default'],
    iframe: [
      'src',
      'width',
      'height',
      'loading',
      'scrolling',
      'allowfullscreen',
      'sandbox',
      'frameborder',
      'referrerpolicy',
      'allow',
    ],
    input: ['type', 'checked', 'disabled'],
    time: ['datetime'],
    details: ['open'],
    ol: ['start', 'type', 'reversed'],
    li: ['value'],
    th: ['colspan', 'rowspan', 'align', 'scope'],
    td: ['colspan', 'rowspan', 'align'],
    col: ['span'],
    blockquote: ['cite'],
    q: ['cite'],
  },
  allowedStyles: {
    img: { zoom: [imageSize], width: [imageSize], height: [imageSize], 'max-width': [imageSize] },
  },
  allowedSchemes: ['http', 'https'],
  allowedSchemesByTag: { a: ['http', 'https', 'mailto', 'tel'] },
  allowedSchemesAppliedToAttributes: ['href', 'src', 'poster', 'cite'],
  allowedIframeHostnames: ['player.bilibili.com'],
  allowProtocolRelative: false,
  transformTags: {
    '*': (tagName, attribs) => {
      if (tagName !== 'iframe') {
        for (const attr of ['src', 'href', 'poster', 'cite']) {
          if (attribs[attr]) attribs[attr] = networkLink(attribs[attr]);
        }
        if (attribs.srcset) {
          // A density/width descriptor can be followed by a comma with no space.
          attribs.srcset = attribs.srcset.replace(/(^|\s|\s\d+(?:\.\d+)?[wx],)(\/\/\S+)/g,
            (_, prefix, value) => prefix + networkLink(value));
        }
      }
      return { tagName, attribs };
    },
    input: (tagName, attribs) => {
      if (attribs.type?.toLowerCase() === 'checkbox') {
        attribs.type = 'checkbox';
        attribs.disabled = 'disabled';
      }
      return { tagName, attribs };
    },
    iframe: sanitizeHtml.simpleTransform('iframe', {
      sandbox: 'allow-scripts allow-same-origin allow-presentation',
      referrerpolicy: 'strict-origin-when-cross-origin',
      allow: 'encrypted-media; picture-in-picture',
    }),
    a: (tagName, attribs) => {
      if (!attribs.id && attribs.name && !/[\s\x00-\x1f]/.test(attribs.name)) {
        attribs.id = attribs.name;
      }
      if (attribs.target === '_blank') {
        const tokens = (attribs.rel || '').split(/\s+/).filter(token => token && !/^opener$/i.test(token));
        attribs.rel = [...new Set([...tokens, 'noopener', 'noreferrer'])].join(' ');
      }
      return { tagName, attribs };
    },
  },
  exclusiveFilter: (frame) =>
    (frame.tag === 'input' && frame.attribs.type !== 'checkbox') ||
    (frame.tag === 'iframe' &&
    !/^https:\/\/player\.bilibili\.com\/player\.html\?bvid=BV[a-zA-Z0-9]+(?:&|$)/.test(
      frame.attribs.src ?? '',
    )),
};

// Some WebKit builds start fetching a video during HTML parsing even with
// preload="none", blocking window.load indefinitely. The player generated
// by the Markdown extension keeps a normal, sanitized link beside it. Let
// the hydrated reader attach that link after load or on first interaction.
// Leave author-supplied video elements and standalone draft previews alone.
const readerOptions: sanitizeHtml.IOptions = {
  ...options,
  transformTags: {
    ...options.transformTags,
    video: (tagName, attribs) => {
      if (attribs['data-qs-player'] === 'video') delete attribs.src;
      return { tagName, attribs };
    },
  },
};

export function staticMarkdown(html: string) {
  return sanitizeHtml(html, options);
}

export function staticReaderMarkdown(html: string) {
  return sanitizeHtml(html, readerOptions);
}
