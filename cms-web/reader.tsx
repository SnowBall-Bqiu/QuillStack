import { categoryLabel, defaultLocale, sectionTitle, articleLocale, effectiveModified, readerIdentity } from '@/lib/reader-locale';
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import SiteHeader from '@/components/site/SiteHeader';
import { tagLabel, tagPath } from '@/lib/taxonomy';
import { ReaderLanguage } from '@/components/site/ReaderLanguage';
import AboutView from '@/components/site/AboutView';
import ArticleListView, { ArticlesSkeleton } from '@/components/site/ArticleListView';
import CategoryOverview from '@/components/site/CategoryOverview';
import TagOverview from '@/components/site/TagOverview';
import FriendsView from '@/components/site/FriendsView';
import SearchView from '@/components/site/SearchView';
import SiteFooter from '@/components/site/SiteFooter';
import { loadChapter } from './export';
import { ArchivesView } from '@/components/site/ArchiveTimeline';
import BackToTopButton from '@/components/site/BackToTopButton';
import PostHeader from '@/components/site/PostHeader';
import ArticleReader from '@/components/site/ArticleReader';
import { ArticleBreadcrumb } from '@/components/site/PixelBreadcrumb';
import { buildCanonicalArticlePath } from '@/lib/article-paths';
import ReadingProvider from '@/components/site/ReadingPreferences';
import { HomeActivity } from '@/components/site/Activity';
import ReaderLoading from '@/components/site/ReaderLoading';
import { MissingPage, ReaderBoundary } from '@/components/site/ReaderProblem';
import { needsFuzzySearch, searchMode, readerFonts, readerFontUrls } from '@/lib/reader';
import { readerLayout } from '@/lib/theme-pack';
import { readerBranding, readerStyles, seasonForMonth } from '@/lib/reader-appearance';
import type { FriendLinkSettings, SiteSettings } from '@/lib/types';
import { Client, RequestError, type Post, type Results } from './api';
import { boot, Failure, sanitizer } from './site';
import { Community, FriendApplication, ReaderAccount, Thread } from './community/reader';
import { Extensions, PluginPage, PostExtensions, type Extension } from './extensions';

const path = location.pathname === '/index.html' ? '/' : location.pathname.replace(/\/+$/, '') || '/';
if (location.pathname === '/index.html') history.replaceState(history.state,'','/'+location.search+location.hash);
const query = new URLSearchParams(location.search);

function canonicalUrl(api: Client, settings: SiteSettings, path: string) {
  return (settings.seo?.siteUrl || api.config.siteUrl).replace(/\/+$/, '') + path;
}

async function fuzzyResults(api: Client, q: string, sort: 'date' | 'relevance', size: number, page: number) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  window.addEventListener('pagehide', cancel);
  try {
    const { searchWithTypos, readSearchPages } = await import('@/lib/fuzzy-search');
    const posts = await readSearchPages<Post>(async n => {
      // Limit a stalled request, not the number of pages a large site can have.
      const timer = window.setTimeout(cancel, 15000);
      try {
        return await api.get<Results>('/api/public/search-index?page=' + n, controller.signal);
      } finally {
        window.clearTimeout(timer);
      }
    });
    const hits = searchWithTypos(posts, q, sort);
    const current = Math.min(page, Math.max(1, Math.ceil(hits.length / size)));
    return { items: hits.slice((current-1)*size, current*size), page: current, pageSize: size, total: hits.length };
  } finally {
    window.removeEventListener('pagehide', cancel);
  }
}

async function featuredPosts(api: Client) {
  const items: Post[] = [];
  for (let page=1;;page++) {
    const batch = await api.get<Results>('/api/public/articles?featured=true&pageSize=100&sort=date&page='+page);
    items.push(...batch.items.map(post=>({...post,imageUrl:api.media(post.imageUrl)})));
    if (items.length>=batch.total || !batch.items.length) return items;
  }
}

function resolveMediaLinks(settings: SiteSettings, api: Client) {
  function visit(items: SiteSettings['navigation']) {
    for (const item of items) {
      if (item.href) item.href = api.mediaLink(item.href);
      if (item.items) visit(item.items);
    }
  }
  visit(settings.navigation);
  const footer = settings.footer;
  if (footer.brandHref) footer.brandHref = api.mediaLink(footer.brandHref);
  if (footer.rssHref) footer.rssHref = api.mediaLink(footer.rssHref);
  visit(footer.socialLinks);
  visit(footer.legalLinks);
  for (const section of footer.linkSections) visit(section.links);
}

function meta(api:Client, settings:SiteSettings, title:string, canonical=path, description=settings.siteDescription, identity=readerIdentity(settings)) {
  if (document.getElementById('reader-fallback')) return;
  document.title = title===settings.siteTitle ? identity.title : title + ' | ' + identity.title;
  if (description === settings.siteDescription) description = identity.description;
  for (const [name, content] of [
    ['description', description],
    ['keywords', settings.seo?.keywords?.join(', ')],
    ['twitter:creator', settings.seo?.twitterHandle],
  ] as const) {
    if (!content) continue;
    const element = document.createElement('meta');
    element.name = name;
    element.content = content;
    document.head.append(element);
  }
  const link = document.createElement('link');
  link.rel='canonical';
  link.href=canonicalUrl(api, settings, canonical);
  document.head.append(link);
  if (path==='/account' || /^\/search(?:\/|$)/.test(path)) {
    const robots=document.createElement('meta');
    robots.name='robots';robots.content='noindex';document.head.append(robots);
  }
  if (settings.seo?.rss?.enabled !== false) {
    const feed = document.createElement('link');
    feed.rel='alternate';
    feed.type='application/rss+xml';
    feed.href=api.url('/rss.xml');
    document.head.append(feed);
  }
}

async function page(api: Client, settings: SiteSettings) {
  if (path==='/account') {
    meta(api,settings,defaultLocale(settings.i18n)==='en'?'Account':'读者账号');
    return <ReaderAccount/>;
  }
  const article = path.match(/^\/(posts?|pages)\/([^/]+)$/);
  if (article) {
    const standalone = article[1] === 'pages';
    const params = new URLSearchParams({prefix:article[1], key:decodeURIComponent(article[2])});
    const post = await api.get<Post>(standalone ? '/api/public/pages/' + article[2] : '/api/public/articles/resolve?' + params);
    post.imageUrl=api.media(post.imageUrl);
    const canonical=standalone ? '/pages/' + encodeURIComponent(post.slug) : buildCanonicalArticlePath(post.slug);
    const identity = readerIdentity(settings, articleLocale(settings.i18n, standalone ? undefined : post.slug));
    meta(api,settings,post.title,canonical,post.excerpt,identity);
    const schema = document.createElement('script');
    schema.type='application/ld+json';
    schema.textContent=JSON.stringify({'@context':'https://schema.org','@type':standalone?'WebPage':'BlogPosting',headline:post.title,
      datePublished:post.publishedAt,dateModified:effectiveModified(post),inLanguage:identity.language,mainEntityOfPage:canonicalUrl(api, settings, canonical),
      image:api.url('/share/images/'+(standalone?'pages/':'articles/')+encodeURIComponent(post.id)),author:{'@type':'Person',name:identity.author}});
    if (!document.getElementById('reader-fallback')) document.head.append(schema);
    return <>
      <PostHeader article={post}/>
      <div className="relative">
        {!standalone && <ArticleBreadcrumb article={post}/>}
        <ArticleReader article={post} metrics={<span id="qs-header-metrics" data-loading="" className="contents" />} identity={identity} author={settings.author} canonicalUrl={canonicalUrl(api, settings, canonical)}
          shareUrl={api.url((standalone ? '/share/pages/' : '/share/') + encodeURIComponent(post.id))} sanitize={sanitizer(api)}
          previous={post.previous} next={post.next} related={post.related} seriesLinks={post.seriesLinks}>
          {!standalone && <PostExtensions/>}
          <Thread kind={standalone ? 'page' : 'article'} id={post.id}/>
        </ArticleReader>
      </div>
    </>;
  }
  const missing = () => new RequestError('页面不存在或文章尚未发布。',404);
  const paging = path.match(/\/page\/(\d+)$/);
  const base = path.replace(/\/page\/\d+$/, '') || '/';
  const home = base==='/';
  const group=base.match(/^\/(category|tags)\/([^/]+)$/);
  const paginated = home || !!group || base === '/search';
  const requested = paginated ? paging?.[1] ?? query.get('page') : null;
  let current = requested && /^\d+$/.test(requested) ? Number(requested) : 1;
  if (!Number.isSafeInteger(current) || current<1 || current>4294967295) current=1;
  if (paging && (!paginated || current < 2) && base !== '/search') throw missing();
  const segment=decodeURIComponent(group?.[2] || '');
  const key=group?.[1]==='tags' ? tagLabel(segment, settings.tagAliases) : segment;
  let title=home ? settings.siteTitle : sectionTitle(settings.i18n, base);
  const params = new URLSearchParams({ page:String(current), pageSize:String(settings.pagination.postsPerPage) });
  if (!home) params.set('sort','date');
  const category = group?.[1] === 'category' ? settings.categories.find(c => c.id === key) : undefined;
  if (group?.[1]==='category') {
    if (!category) throw missing();
    title=categoryLabel(settings.i18n, category.id, category.name);
    params.set('category',key);
  } else if (group) {
    params.set('tag',key);
    title=(defaultLocale(settings.i18n) === 'en' ? 'Tag · ' : '标签 · ')+key;
  }
  if (!title) {
    const plugin=await api.get<Extension>('/api/public/plugins/page?path='+encodeURIComponent(decodeURI(path)));
    meta(api,settings,plugin.title,path,plugin.summary);
    return <PluginPage page={plugin} api={api}/>;
  }
  const canonicalBase = group?.[1] === 'tags' ? tagPath(key, settings.tagAliases) : base;
  const canonical = () => current === 1 || base === '/search' ? canonicalBase : canonicalBase.replace(/\/$/, '') + '/page/' + current;
  const show = (view: ReactNode) => {
    meta(api, settings, title, canonical());
    return view;
  };
  if (base === '/about') {
    const { content } = await api.get<{ content: string }>('/api/public/about');
    return show(<AboutView settings={settings} content={content} sanitize={sanitizer(api)} />);
  }
  if (base === '/archives') {
    const articles = await api.get<Array<Pick<Post, 'slug' | 'title' | 'publishedAt'> & { selectionKey?: string }>>('/api/public/archives?selection=1');
    return show(<ArchivesView settings={settings} articles={articles} load={loadChapter(api)} />);
  }
  if (base === '/friends') {
    const friends = await api.get<FriendLinkSettings>('/api/public/friends');
    const links = friends.links.map(link => ({ ...link, avatar: api.media(link.avatar)! }));
    return show(<FriendsView settings={settings} friendData={{ ...friends, links }}>
      <FriendApplication/>
    </FriendsView>);
  }

  type TagCount = { name: string; count: number };
  if (base === '/category' || base === '/tags') {
    const { total, categories, tags } = await api.get<{
      total: number;
      categories: Record<string, number>;
      tags: TagCount[];
    }>('/api/public/taxonomy');
    if (base === '/category') {
      const categoryCounts = settings.categories.map(group => ({
        ...group, count: typeof categories[group.id] === 'number' ? categories[group.id] : 0,
      }));
      return show(<CategoryOverview settings={settings} categoryCounts={categoryCounts} articleCount={total} />);
    }
    return show(<TagOverview settings={settings} sortedTags={tags.map(tag => [tag.name, tag.count])} articleCount={total} />);
  }

  const q = Array.from(query.get('q')?.trim() ?? '').slice(0,200).join('');
  const mode = searchMode(query.get('match'));
  const sort = query.get('sort') === 'date' ? 'date' : 'relevance';
  if (base === '/search') {
    if (!q) {
      if (requested !== null) {
        const fresh = new URLSearchParams(query);
        fresh.delete('page');
        history.replaceState(history.state, '', base + (fresh.size ? '?' + fresh : '') + location.hash);
      }
      return show(<SearchView settings={settings} query="" sort={sort} mode={mode} />);
    }
    params.set('q', q);
    params.set('sort', sort);
  }
  const loadList = async () => {
    if (base !== '/search') return api.get<Results>('/api/public/articles?'+params);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      return await api.get<Results>('/api/public/articles?'+params, controller.signal);
    } catch {
      return null;
    } finally {
      window.clearTimeout(timeout);
    }
  };
  const searchFailure = () => show(<SearchView settings={settings} query={q} sort={sort}
    mode={mode} failed onRetry={() => location.reload()}/>);
  const [initial, featured, updated]=await Promise.all([
    loadList(),
    home && current===1 && settings.featured?.enabled!==false
      ? featuredPosts(api).catch(() => []) : undefined,
    home && current===1 ? api.get<Results>('/api/public/articles?sort=updated&pageSize=5').catch(() => undefined) : undefined,
  ]);
  if (!initial) return searchFailure();
  let result = initial;
  let approximate = false;
  let approximateFailed = false;
  if (base === '/search' && needsFuzzySearch(q, mode, initial.total)) {
    approximate = true;
    try {
      result = await fuzzyResults(api, q, sort, initial.pageSize, current);
      current = result.page;
    } catch {
      // An older CMS may not have the paged index yet. Keep usable exact hits.
      approximateFailed = true;
    }
  }
  if (!result.items.length && current>1 && (!paging || base === '/search')) {
    current = base === '/search' ? Math.max(1, Math.ceil(result.total/result.pageSize)) : 1;
    params.set('page',String(current));
    const fallback = await loadList();
    if (!fallback) return searchFailure();
    result = fallback;
  }
  if (!result.items.length && (current>1 || group?.[1]==='tags')) throw missing();
  if (requested !== null && !approximateFailed) {
    const fresh = new URLSearchParams(query);
    fresh.delete('page');
    if (base === '/search' && current>1) fresh.set('page',String(current));
    history.replaceState(history.state, '', canonical() + (fresh.size ? '?' + fresh : '') + location.hash);
  }
  const href=(n:number) => {
    const rest = new URLSearchParams(query);
    rest.delete('page');
    return (n===1 ? base : base.replace(/\/$/,'')+'/page/'+n) + (rest.size?'?'+rest:'');
  };
  const articles = result.items.map(post => ({ ...post, imageUrl: api.media(post.imageUrl) }));
  const pagination = { current, total: result.total, pageSize: result.pageSize, href };
  if (base === '/search') {
    // Suggestions are optional. A failed lookup should not hide the search box.
    const suggestions = result.total || approximateFailed ? [] : await api.get<TagCount[]>('/api/public/tags').catch(() => []);
    const popularTags = suggestions.slice(0, 8).map(tag => tag.name);
    return show(<SearchView settings={settings} mode={mode} approximate={approximate} query={q} sort={sort} articles={articles}
      approximateFailed={approximateFailed} onRetry={() => location.reload()} popularTags={popularTags} {...pagination} />);
  }
  return show(<ArticleListView settings={settings} articles={articles} {...pagination}
    category={category} tag={group?.[1] === 'tags' ? key : undefined}
    activity={home && current===1 && settings.readerServices?.activity!==false
      ? <HomeActivity cms endpoint={api.url('/api/community/activity')}/> : undefined}
    relatedTags={result.relatedTags} featured={featured}
    updated={updated?.items.map(post=>({...post,imageUrl:api.media(post.imageUrl)}))} />);

}

function Reader({api}: {api:Client}) {
  const [view,set]=useState<ReactNode>();
  const [failure, setFailure] = useState<ReactNode>();
  useLayoutEffect(() => {
    if (view) document.getElementById('reader-fallback')?.remove();
  }, [view]);
  useEffect(()=>{
    let site: SiteSettings|undefined;
    (async()=>{
      const settings=await api.get<SiteSettings>('/api/public/settings');
      site=settings;
      resolveMediaLinks(settings, api);
      settings.author.avatarUrl=api.media(settings.author.avatarUrl)!;
      settings.header.avatarUrl=api.media(settings.header.avatarUrl)!;
      settings.header.heroImageUrl=api.media(settings.header.heroImageUrl)!;
      settings.branding = readerBranding(settings.branding, api.media);
      const icon = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]') || document.createElement('link');
      icon.rel = 'icon';
      icon.href = settings.branding.faviconUrl === '/favicon.ico'
        ? icon.dataset.defaultIcon || '/favicon.ico'
        : settings.branding.faviconUrl!;
      if (!icon.isConnected) document.head.append(icon);
      if (settings.theme.season === 'auto') {
        document.documentElement.dataset.qsSeason = seasonForMonth(new Date().getMonth() + 1);
      }
      const styles = readerStyles(settings.theme, api.media);
      if (styles) {
        const sheet = document.createElement('style');
        sheet.textContent = styles;
        document.head.append(sheet);
      }
      for (const href of readerFontUrls(settings.theme)) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        document.head.append(link);
      }
      const content = await page(api, settings);
      set(<ReaderLanguage tagAliases={settings.tagAliases} config={settings.i18n} title={settings.siteTitle} description={settings.siteDescription}>
        <ReadingProvider config={settings.readerServices}><Community api={api}><Extensions api={api} path={path}><div className="font-body antialiased min-h-screen bg-background" data-qs-layout={settings.theme.layout ?? 'classic'} style={{...readerFonts(settings.theme),...readerLayout(settings.theme)}}>
        <SiteHeader settings={settings} pathname={path} readerAccount />
        <main className="bg-background qs-main" id="reader-main" tabIndex={-1}><ReaderBoundary>{content}</ReaderBoundary></main>
        <SiteFooter settings={settings} media={api.media} rssUrl={api.url('/rss.xml')}/>
        <BackToTopButton showAfter={settings.backToTop?.showAfter ?? 400}/>
      </div></Extensions></Community></ReadingProvider></ReaderLanguage>);
    })().catch(error=>{
      if (error instanceof RequestError && error.status===404) {
        const meta=document.createElement('meta');
        meta.name='robots';meta.content='noindex';document.head.append(meta);
        set(<ReaderLanguage config={site?.i18n} title={site?.siteTitle||''} description={site?.siteDescription||''}>
          <MissingPage/>
        </ReaderLanguage>);
      } else setFailure(<Failure error={error}/>);
    });
  },[api]);
  return <>{view ?? failure ?? (!document.getElementById('reader-fallback')
    && (path === '/' || /^\/(?:page|category|tags)\//.test(path)
      ? <div className="container mx-auto px-4 py-28"><ArticlesSkeleton /></div>
      : <ReaderLoading />))}</>;
}
boot(api=><Reader api={api}/>);
