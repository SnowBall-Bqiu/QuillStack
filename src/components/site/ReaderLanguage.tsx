'use client';
import type { ElementType } from 'react';
import { tagPath, type TagAliases } from '@/lib/taxonomy';

import { createContext, startTransition, useContext, useEffect, useState, type ReactNode } from 'react';
import { categoryLabel } from '@/lib/reader-locale';
import type { Languages } from '@/lib/types';
import { buildCanonicalArticlePath } from '@/lib/article-paths';

const fallback = {
  '首页':'Home', '文章':'Posts', '分类':'Categories', '全部分类':'All categories', '标签':'Tags', '标签云':'Tags',
  '友链':'Friends', '友情链接':'Friends', '归档':'Archives', '文章归档':'Archives', '关于':'About',
  '读者账号':'Account', '浏览':'Explore', '搜索':'Search', '站内搜索':'Search', '搜索文章':'Search posts',
  '浅色':'Light', '深色':'Dark', '跟随系统':'System', '最近更新':'Recently updated', '精选文章':'Featured posts',
  '文章分类':'Categories', '置顶':'Pinned', '未分类':'Uncategorized', '上一篇':'Previous', '下一篇':'Next',
  '相关文章':'Related posts', '相关标签':'Related tags', '返回标签云':'Back to tags', '浏览所有标签':'Browse all tags',
  '标签总数':'Tags', '平均每标签':'Posts per tag', '文章总数':'Posts', '分类总数':'Categories',
  '暂无文章':'No posts yet', '暂无标签':'No tags yet', '目录':'Contents', '文章目录':'Contents', '更新于':'Updated',
  '搜索排序':'Sort by', '相关性':'Relevance', '发布时间':'Date', '未找到结果':'No results', '开始搜索':'Start a search',
  '分享':'Share', '复制文章链接':'Copy link', '已复制链接':'Copied', '下载 EPUB':'Download EPUB', '生成中…':'Preparing…',
  '打印 / PDF':'Print / PDF', '分钟':'min', '分钟阅读':'min read', '阅读原文':'Read online',
  '探索不同主题的文章，找到您感兴趣的内容':'Explore posts by topic', '平均':'Average', '活跃':'Active',
  '还没有为文章添加标签，快去为文章添加标签吧！':'Tags will appear here once added to posts.', '最多文章':'Most posts',
  '输入关键词开始搜索':'Enter a search term', '正在查找文章…':'Searching…', '暂时无法加载搜索结果':'Unable to load results',
  '在上方输入框输入关键词，搜索文章标题、内容或标签':'Search titles, content and tags using the field above.',
  '暂时无法加载搜索索引。':'The search index is unavailable.', '重试':'Retry', '搜索建议':'Suggestions',
  '• 检查关键词拼写':'• Check your spelling', '• 尝试使用更简单的关键词':'• Try a shorter term',
  '• 尝试搜索':'• Browse ', '或者浏览这些标签':'Or explore these tags',
};
type English = NonNullable<Languages['en']>;
type Field = Exclude<keyof English,'navigation'|'categories'>;
type Locale = 'zh-CN'|'en';
const storage = 'qs.readerLanguage';
const Language = createContext<{tagAliases?: TagAliases;enabled:boolean;english:boolean;set:(language:Locale)=>void;config?:Languages}>({
  enabled:false,english:false,set:()=>{},
});

export function useReaderLanguage() { return useContext(Language); }

export function ReaderLanguage({config, children, title, description, tagAliases}: {
  tagAliases?:TagAliases;
  config?:Languages; children:ReactNode; title:string; description:string;
}) {
  const enabled = !!config?.enabled;
  const [choice, choose] = useState<Locale>();
  const english = enabled && (choice ?? config?.defaultLanguage) === 'en';
  useEffect(()=>{
    if (!enabled) return;
    try {
      const saved=localStorage.getItem(storage);
      // Allow the static page's Suspense boundaries to hydrate in their
      // rendered language before applying the returning reader's preference.
      if (saved==='en' || saved==='zh-CN') startTransition(() => choose(saved));
    } catch { /* language still works for the open page */ }
  },[enabled]);
  useEffect(()=>{
    document.documentElement.lang=english?'en':'zh-CN';
    if (!enabled || location.pathname !== '/') return;
    document.title = (english && config?.en?.siteTitle?.trim()) || title;
    const summary = (english && config?.en?.siteDescription?.trim()) || description;
    document.querySelector('meta[name="description"]')?.setAttribute('content', summary);
  },[english,enabled,title,description,config]);
  function set(value:Locale){
    choose(value);
    try { localStorage.setItem(storage,value); } catch { /* optional persistence */ }
  }
  return <Language.Provider value={{enabled,english,set,config,tagAliases}}>{children}</Language.Provider>;
}

export function ReaderNavigation({ label, englishLabel, className, children }: {
  label: string; englishLabel: string; className: string; children: ReactNode;
}) {
  const {english} = useReaderLanguage();
  return <nav aria-label={english ? englishLabel : label} className={className}>{children}</nav>;
}

export function TagLink({ name, children, className, linkComponent: Link = 'a' }: {
  name: string; children: ReactNode; className: string; linkComponent?: ElementType;
}) {
  const {tagAliases} = useReaderLanguage();
  return <Link className={className} href={tagPath(name, tagAliases)}>{children}</Link>;
}

export function englishText(text:string) {
  if (Object.hasOwn(fallback,text)) return fallback[text as keyof typeof fallback];
  return text.replace(/^共 (\d+) 篇文章$/, '$1 posts').replace(/^标签: /, 'Tag: ')
    .replace(/^搜索: /, 'Search: ').replace(/^找到 (\d+) 篇相关文章$/, '$1 results')
    .replace(/^共 (\d+) 个标签，(\d+) 篇文章$/, '$1 tags and $2 posts');
}

export function ReaderText({ children, en, field, category }: {
  children: string; en?:string; field?:Field; category?:string;
}) {
  const {english,config}=useReaderLanguage();
  if (!english) return children;
  if (field) return config?.en?.[field]?.trim() || children;
  if (category) return categoryLabel(config, category, children, 'en');
  return en || englishText(children);
}

export function TranslationLink({slug}:{slug:string}) {
  const { enabled,config,set } = useReaderLanguage();
  if (!enabled) return null;
  const pair=config?.posts?.find(p=>p.en===slug || p.zh===slug);
  if (!pair) return null;
  const english=pair.zh===slug;
  const lang=english?'en':'zh-CN';
  return <a hrefLang={lang} lang={lang} href={buildCanonicalArticlePath(english?pair.en:pair.zh)}
    onClick={()=>set(lang)} className="text-sm underline underline-offset-4">{english?'Read in English':'阅读中文版'}</a>;
}
