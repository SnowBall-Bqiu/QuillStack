import { createHash } from 'node:crypto';
import { mapBounded } from '../src/lib/file-cache';
import { articleLocale, readerIdentity } from '../src/lib/reader-locale';
import { readerCategories } from '../src/lib/taxonomy';
import fs from 'fs/promises';
import path from 'path';
import React from 'react';
import sharp from 'sharp';
import { publishedArticles } from '../src/lib/publication';
import { renderOfflineCard } from './offline-og';
import { ImageResponse } from '@vercel/og';
import {
  loadSiteDocumentSync,
  loadSiteSettingsSync,
} from '../src/lib/content-config';
import type { ArticleMetadata, SiteSettings } from '../src/lib/types';

type Article = ArticleMetadata;

// OG 图片配置默认值
const defaultOgConfig = {
  slogan: '技术 · 生活 · 分享',
  primaryColor: '#3b82f6',
  backgroundColor: '#0f172a',
  gradientEndColor: '#1e293b',
  textColor: '#f8fafc',
  secondaryTextColor: '#94a3b8',
  tertiaryTextColor: '#64748b',
};

// Download the optional avatar once, without depending on external services to finish a build.
async function loadAvatar(src: string) {
  let input: string | Buffer;
  if (src.startsWith('/')) {
    const root = await fs.realpath(path.resolve('public'));
    input = await fs.realpath(path.resolve(root, '.' + decodeURIComponent(src.split(/[?#]/)[0])));
    if (!input.startsWith(root + path.sep)) throw new Error('头像路径无效');
  } else {
    const response = await fetch(src, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    input = Buffer.from(await response.arrayBuffer());
  }
  const bytes = await sharp(input).resize(160, 160, { fit: 'cover' }).png().toBuffer();
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

async function writeCard(jsx: React.ReactElement, target: string) {
  const image = new ImageResponse(jsx, { width: 1200, height: 630 });
  const jpeg = await sharp(Buffer.from(await image.arrayBuffer())).jpeg({ quality: 90 }).toBuffer();
  await fs.writeFile(target, jpeg);
}

// 获取 OG 配置（合并默认值）
function getOgConfig(settings: SiteSettings) {
  return { ...defaultOgConfig, ...settings.ogImage };
}

// 生成首页 OG 图片
async function generateHomeOg(settings: SiteSettings, outputDir: string) {
  console.log('🏠 生成首页 OG 图片...');
  const ogConfig = getOgConfig(settings);
  const authorAvatarSrc = settings.author.avatarUrl;

  const jsx = (
    <div
      style={{
        height: '100%',
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: ogConfig.backgroundColor,
        backgroundImage: `linear-gradient(135deg, ${ogConfig.backgroundColor} 0%, ${ogConfig.gradientEndColor} 100%)`,
        padding: '40px 60px',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          marginBottom: '30px',
        }}
      >
        <img
          src={authorAvatarSrc}
          width="80"
          height="80"
          style={{
            borderRadius: '50%',
            marginRight: '20px',
          }}
        />
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <span
            style={{
              fontSize: '48px',
              fontWeight: 'bold',
              color: ogConfig.textColor,
              marginBottom: '8px',
            }}
          >
            {settings.header.title}
          </span>
          <span style={{ fontSize: '24px', color: ogConfig.secondaryTextColor }}>
            {settings.author.name}
          </span>
        </div>
      </div>
      <h1
        style={{
          fontSize: '64px',
          fontWeight: 'bold',
          color: ogConfig.textColor,
          textAlign: 'center',
          marginBottom: '20px',
          maxWidth: '1000px',
        }}
      >
        {settings.siteTitle}
      </h1>
      <p
        style={{
          fontSize: '28px',
          color: ogConfig.secondaryTextColor,
          textAlign: 'center',
          maxWidth: '900px',
          lineHeight: 1.5,
        }}
      >
        {Array.from(settings.siteDescription).slice(0, 100).join('')}...
      </p>
      <div
        style={{
          position: 'absolute',
          bottom: '40px',
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <div
          style={{
            width: '12px',
            height: '12px',
            borderRadius: '50%',
            backgroundColor: ogConfig.primaryColor,
          }}
        />
        <span style={{ fontSize: '20px', color: ogConfig.tertiaryTextColor }}>
          {ogConfig.slogan}
        </span>
      </div>
    </div>
  );

  await writeCard(jsx, path.join(outputDir, 'home.jpg'));
  console.log('✅ 首页 OG 图片已生成');
}

// 生成分类页 OG 图片
async function generateCategoryOg(
  settings: SiteSettings,
  category: { id: string; name: string; color: string },
  outputDir: string
) {
  console.log(`📁 生成分类 "${category.name}" OG 图片...`);
  const ogConfig = getOgConfig(settings);
  const authorAvatarSrc = settings.author.avatarUrl;

  const jsx = (
    <div
      style={{
        height: '100%',
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: ogConfig.backgroundColor,
        backgroundImage: `linear-gradient(135deg, ${ogConfig.backgroundColor} 0%, ${ogConfig.gradientEndColor} 100%)`,
        padding: '40px 60px',
        position: 'relative',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: '40px',
          left: '60px',
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <img
          src={authorAvatarSrc}
          width="40"
          height="40"
          style={{ borderRadius: '50%' }}
        />
        <span style={{ fontSize: '20px', color: ogConfig.secondaryTextColor }}>
          {settings.header.title}
        </span>
      </div>
      <div
        style={{
          width: '24px',
          height: '24px',
          borderRadius: '50%',
          backgroundColor: category.color,
          marginBottom: '30px',
        }}
      />
      <h1
        style={{
          fontSize: '72px',
          fontWeight: 'bold',
          color: ogConfig.textColor,
          textAlign: 'center',
          marginBottom: '20px',
        }}
      >
        {category.name}
      </h1>
      <p style={{ fontSize: '28px', color: ogConfig.secondaryTextColor }}>文章分类</p>
      <div
        style={{
          position: 'absolute',
          bottom: '40px',
          display: 'flex',
          gap: '8px',
        }}
      >
        {settings.categories.slice(0, 4).map((cat) => (
          <div
            key={cat.id}
            style={{
              width: '12px',
              height: '12px',
              borderRadius: '50%',
              backgroundColor: cat.id === category.id ? cat.color : '#334155',
            }}
          />
        ))}
      </div>
    </div>
  );

  await writeCard(jsx, path.join(outputDir, `category-${category.id}.jpg`));
  console.log(`✅ 分类 "${category.name}" OG 图片已生成`);
}

// 生成文章页 OG 图片
async function generateArticleOg(
  settings: SiteSettings,
  article: Article,
  categoryName: string | null,
  outputDir: string
) {
  console.log(`📝 生成文章 "${article.title}" OG 图片...`);
  const ogConfig = getOgConfig(settings);
  const authorAvatarSrc = settings.author.avatarUrl;

  const jsx = (
    <div
      style={{
        height: '100%',
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        backgroundColor: ogConfig.backgroundColor,
        backgroundImage: `linear-gradient(135deg, ${ogConfig.backgroundColor} 0%, ${ogConfig.gradientEndColor} 100%)`,
        padding: '50px 60px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <img
          src={authorAvatarSrc}
          width="48"
          height="48"
          style={{ borderRadius: '50%' }}
        />
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <span style={{ fontSize: '18px', color: ogConfig.textColor, fontWeight: 600 }}>
            {settings.author.name}
          </span>
          <span style={{ fontSize: '14px', color: ogConfig.tertiaryTextColor }}>
            {settings.header.title}
          </span>
        </div>
      </div>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
        {categoryName && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              backgroundColor: `rgba(59, 130, 246, 0.2)`,
              padding: '8px 16px',
              borderRadius: '20px',
              marginBottom: '20px',
              alignSelf: 'flex-start',
            }}
          >
            <span style={{ fontSize: '16px', color: '#60a5fa' }}>{categoryName}</span>
          </div>
        )}
        <h1
          style={{
            fontSize: '52px',
            fontWeight: 'bold',
            color: ogConfig.textColor,
            lineHeight: 1.3,
            maxWidth: '1000px',
          }}
        >
          {Array.from(article.title).length > 40 ? Array.from(article.title).slice(0, 40).join('') + '...' : article.title}
        </h1>
        <p
          style={{
            fontSize: '22px',
            color: ogConfig.secondaryTextColor,
            marginTop: '16px',
            maxWidth: '900px',
            lineHeight: 1.5,
          }}
        >
          {Array.from(article.excerpt).slice(0, 80).join('')}...
        </p>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
        <span style={{ fontSize: '16px', color: ogConfig.tertiaryTextColor }}>
          {new Date(article.publishedAt).toLocaleDateString('zh-CN')}
        </span>
        <span style={{ color: '#475569' }}>·</span>
        <span style={{ fontSize: '16px', color: ogConfig.tertiaryTextColor }}>阅读文章</span>
      </div>
    </div>
  );

  await writeCard(jsx, path.join(outputDir, `article-${article.slug}.jpg`));
  console.log(`✅ 文章 "${article.title}" OG 图片已生成`);
}

// 生成默认 OG 图片
async function generateDefaultOg(settings: SiteSettings, outputDir: string) {
  console.log('🖼️ 生成默认 OG 图片...');
  const ogConfig = getOgConfig(settings);
  const authorAvatarSrc = settings.author.avatarUrl;

  const jsx = (
    <div
      style={{
        height: '100%',
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: ogConfig.backgroundColor,
        backgroundImage: `linear-gradient(135deg, ${ogConfig.backgroundColor} 0%, ${ogConfig.gradientEndColor} 100%)`,
        padding: '40px 60px',
      }}
    >
      <img
        src={authorAvatarSrc}
        width="120"
        height="120"
        style={{ borderRadius: '50%', marginBottom: '30px' }}
      />
      <h1
        style={{
          fontSize: '56px',
          fontWeight: 'bold',
          color: ogConfig.textColor,
          textAlign: 'center',
          marginBottom: '16px',
        }}
      >
        {settings.siteTitle}
      </h1>
      <p style={{ fontSize: '24px', color: ogConfig.secondaryTextColor, textAlign: 'center' }}>
        {settings.header.title} · {ogConfig.slogan}
      </p>
    </div>
  );

  await writeCard(jsx, path.join(outputDir, 'default.jpg'));
  console.log('✅ 默认 OG 图片已生成');
}

type CachedCard = { input: string; output: string };
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

async function cardCache(outputDir: string) {
  const file = path.resolve('_qs','og-cache.json');
  let old: Record<string, CachedCard> = {};
  try { old = JSON.parse(await fs.readFile(file,'utf8')) || {}; } catch { /* first run or invalid cache */ }
  const saved: Record<string, CachedCard> = Object.create(null);
  const version = digest(JSON.stringify([
    process.platform, process.arch, sharp.versions, process.env.QS_OG_CACHE_KEY, Intl.DateTimeFormat().resolvedOptions(),
    digest(await fs.readFile(new URL('./generate-og.tsx',import.meta.url))),
    digest(await fs.readFile(new URL('./offline-og.ts',import.meta.url))),
  ]));
  let reused = 0;
  return {
    async render(name: string, data: unknown, generate: () => Promise<void>) {
      const input = digest(JSON.stringify([version, data]));
      const target = path.join(outputDir, name);
      const previous = old[name];
      if (previous?.input === input && previous.output &&
          await fs.readFile(target).then(digest).catch(() => '') === previous.output) {
        saved[name] = previous;
        reused++;
        return;
      }
      await generate();
      saved[name] = { input, output: digest(await fs.readFile(target)) };
    },
    async finish() {
      await fs.mkdir(path.dirname(file),{recursive:true});
      await fs.writeFile(file, JSON.stringify(saved));
      return reused;
    },
  };
}

async function main() {
  sharp.concurrency(Math.min(2, sharp.concurrency()));
  const source = loadSiteSettingsSync();
  const published = publishedArticles(loadSiteDocumentSync().articles);
  const identity = readerIdentity(source);
  const settings = { ...source, siteTitle:identity.title, siteDescription:identity.description,
    author: {...source.author, name:identity.author}, categories: readerCategories(source.categories, published.map(a => a.categoryId)) };
  const outputDir = path.resolve('public', 'og');
  const limit = settings.seo?.ogImageGenerationLimit ?? 10;
  const articles = published.slice(0, limit);
  const categories = new Map(settings.categories.map((category) => [category.id, category]));
  const keep = new Set([
    ...articles.map((article) => `article-${article.slug}.jpg`),
    ...settings.categories.map((category) => `category-${category.id}.jpg`),
  ]);
  await fs.mkdir(outputDir, { recursive: true });
  for (const file of await fs.readdir(outputDir, { withFileTypes: true })) {
    if (file.isFile() && /^(article|category)-.+\.jpg$/.test(file.name) && !keep.has(file.name)) {
      await fs.rm(path.join(outputDir, file.name));
    }
  }

  const cache = await cardCache(outputDir);
  const style = getOgConfig(settings);
  const localArticle = (article: ArticleMetadata) => readerIdentity(source, articleLocale(source.i18n, article.slug));
  async function renderOffline() {
    const cards: Array<Parameters<typeof renderOfflineCard>[1]> = [
      { filename: 'home.jpg', label: settings.header.title, title: settings.siteTitle,
        description: settings.siteDescription, footer: style.slogan },
      { filename: 'default.jpg', label: settings.author.name, title: settings.siteTitle,
        description: style.slogan, footer: settings.header.title },
    ];
    for (const category of settings.categories) {
      cards.push({
        filename: `category-${category.id}.jpg`, label: settings.siteTitle,
        title: category.name, description: identity.language === 'en' ? 'Categories' : '文章分类', footer: style.slogan, accent: category.color,
      });
    }
    for (const article of articles) {
      const category = categories.get(article.categoryId ?? '');
      const post = localArticle(article);
      cards.push({
        filename: `article-${article.slug}.jpg`, label: post.title,
        title: article.title, description: article.excerpt, accent: category?.color,
        footer: [post.author, category?.name, article.publishedAt.slice(0, 10)].filter(Boolean).join('  ·  '),
      });
    }
    await mapBounded(cards,2,card => cache.render(card.filename, ['offline',card,style],
      () => renderOfflineCard(outputDir, card, style)));
  }
  if (process.env.QS_OFFLINE_OG === '1') {
    console.log('QS_OFFLINE_OG=1，跳过远程头像和字体，使用系统字体生成分享图');
    await renderOffline();
  } else {
    try {
      settings.author.avatarUrl = await loadAvatar(settings.author.avatarUrl);
      const common = digest(JSON.stringify([settings,style]));
      await cache.render('home.jpg',common,() => generateHomeOg(settings,outputDir));
      await cache.render('default.jpg',common,() => generateDefaultOg(settings,outputDir));
      await mapBounded(settings.categories,2,category =>
        cache.render(`category-${category.id}.jpg`,common,() => generateCategoryOg(settings, category, outputDir)));
      await mapBounded(articles,2,article => {
        const category = categories.get(article.categoryId ?? '');
        const post = localArticle(article);
        const localized = {...settings,siteTitle:post.title,author:{...settings.author,name:post.author}};
        return cache.render(`article-${article.slug}.jpg`, [common,article,post],
          () => generateArticleOg(localized, article, category?.name ?? null, outputDir));
      });
    } catch (error) {
      console.warn('分享图资源不可用，改用系统字体生成', (error as Error).message);
      await renderOffline();
    }
  }
  console.log('已生成 %d 张分享图，其中 %d 张文章图片，复用 %d 张', keep.size + 2, articles.length, await cache.finish());
}

main().catch((error) => {
  console.error('分享图生成失败', error);
  process.exitCode = 1;
});
