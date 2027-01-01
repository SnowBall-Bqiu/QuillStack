import test from 'node:test';
import assert from 'node:assert/strict';
import { getArticleOgImage, getOgImageUrl } from './seo';
import type { Article, SiteSettings } from './types';

test('纯静态版按构建上限生成分享图，封面和默认图使用完整网址', () => {
  const seo = { siteUrl: 'https://blog.example/', ogImageGenerationLimit: 1,
    ogImageCacheLimit: 0, fallbackOgImage: '/images/fallback.jpg' };
  const settings = { siteTitle: '示例', seo } as SiteSettings;
  const article = { slug: '分享', title: '文章', imageUrl: '/images/test.jpg' } as Article;
  assert.equal(getArticleOgImage(article, settings, 0).url,
    'https://blog.example/og/article-%E5%88%86%E4%BA%AB.jpg');
  for (const i of [1, 10, -1]) {
    assert.equal(getArticleOgImage(article, settings, i).url, 'https://blog.example/images/test.jpg');
  }
  delete article.imageUrl;
  assert.equal(getArticleOgImage(article, settings, 1).url, 'https://blog.example/images/fallback.jpg');
  assert.equal(getOgImageUrl('home', '', settings).url, 'https://blog.example/og/home.jpg');
  assert.equal(getOgImageUrl('category', 'test', settings).url, 'https://blog.example/og/category-test.jpg');
  article.imageUrl = 'https://cdn.example/post.jpg';
  assert.equal(getArticleOgImage(article, settings, 1).url, article.imageUrl);
});
