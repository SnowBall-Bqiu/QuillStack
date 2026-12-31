export default {
  '{src,cms-web,scripts,tools/cms-dev}/**/*.{ts,tsx,js,mjs}': [
    'prettier --write',
    'eslint --max-warnings 0',
  ],
  '{src,cms-web,scripts}/**/*.css': 'prettier --write',
  'services/cms/src/**/*.rs': () => 'cargo fmt --manifest-path services/cms/Cargo.toml --check',
};
