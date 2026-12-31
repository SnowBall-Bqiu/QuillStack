import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { loadSiteSettings } from '../src/lib/content-config';
import { articleLookup, type ContentSource } from '../src/lib/content-source';
import { createContentReader } from '../src/lib/data';

async function benchmark() {
  const settings = await loadSiteSettings();
  const size = 5000;
  const articles = Array.from({ length: size }, (_, i) => ({
    id: 'id' + i,
    slug: 'slug-' + i,
    contentPath: 'content/post-' + i + '.md',
    title: '文章 ' + i,
    excerpt: '简短摘要',
    tags: ['测试'],
    publishedAt: '2023-01-01T00:00:00Z',
  }));
  const keys = Array.from(
    { length: 2000 },
    (_, i) => (i % 2 ? 'slug-' : 'id') + ((i * 7919) % size),
  );
  const lookup = articleLookup(articles);
  const scan = (key: string) => articles.find((a) => a.slug === key || a.id === key);
  for (const key of keys) assert.equal(lookup(key), scan(key));
  const source: ContentSource = {
    async document() {
      return { articles };
    },
    async settings() {
      return settings;
    },
    async friends() {
      throw Error('not used');
    },
    async body(article) {
      return '测试 ' + article.id;
    },
  };
  const baseline = createContentReader(source);
  const indexed = createContentReader({
    ...source,
    async revision() {
      return '1';
    },
  });
  const median = (samples: number[]) =>
    samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
  const measure = async (work: () => void | Promise<void>) => {
    await work();
    const durations: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await work();
      durations.push(performance.now() - start);
    }
    return median(durations);
  };
  const reads = (reader: typeof indexed) => async () => {
    for (const key of keys.slice(0, 30)) {
      const article = await reader.getArticle(key);
      assert.equal(article?.content, '测试 ' + lookup(key)?.id);
    }
  };
  const lookups = (find: typeof lookup) => () => {
    for (const key of keys) assert.ok(find(key));
  };
  const compare = async (before: () => void | Promise<void>, after: () => void | Promise<void>) => {
    const baselineMs = await measure(before);
    const optimizedMs = await measure(after);
    return { baselineMs, optimizedMs, reductionPercent: 100 * (1 - optimizedMs / baselineMs) };
  };
  console.log(
    JSON.stringify(
      {
        environment: { size, rounds: 5, node: process.version, platform: process.platform },
        lookup2000: await compare(lookups(scan), lookups(lookup)),
        reader30: await compare(reads(baseline), reads(indexed)),
      },
      null,
      2,
    ),
  );
}
benchmark().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
