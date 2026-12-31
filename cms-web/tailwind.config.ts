import shared from '../tailwind.config';

export default {
  ...shared,
  content: [
    './src/components/**/*.{ts,tsx}',
    './src/lib/render-markdown.ts',
    './src/lib/markdown-extensions.ts',
    './cms-web/**/*.{ts,tsx}',
    './services/cms/src/document.rs',
  ],
};
