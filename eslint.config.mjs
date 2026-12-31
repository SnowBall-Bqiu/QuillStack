import js from '@eslint/js';
import next from '@next/eslint-plugin-next';
import globals from 'globals';
import ts from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';

export default ts.config(
  {
    ignores: [
      '**/node_modules/**',
      'dist/**',
      'out/**',
      'tools/cms-dev/dist/**',
      'tools/cms-dev/release/**',
      '_qs/**',
    ],
  },
  js.configs.recommended,
  { plugins: { '@next/next': next } },
  {
    files: ['src/**/*.{js,ts,tsx}'],
    rules: {
      ...next.configs.recommended.rules,
      // Shared components also run without Next in the CMS. Static images
      // use build-time variants and the optional server injects next/image.
      '@next/next/no-img-element': 'off',
      '@next/next/no-html-link-for-pages': 'off',
    },
  },
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      'no-control-regex': 'off',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [...ts.configs.recommended],
    plugins: { 'react-hooks': hooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', caughtErrors: 'none', varsIgnorePattern: '^_' },
      ],
    },
  },
);
