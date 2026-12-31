import { useEffect, useState } from 'react';
import { Languages as LanguageIcon, Link2, Plus, Trash2 } from 'lucide-react';
import type { Languages, NavigationItem, SiteSettings } from '@/lib/types';
import { errorText, type Client } from '../api';
import { AdminSelect } from './admin-select';

const fields = [
  ['siteTitle', '站点名称'], ['heroTitle', '首页标题'], ['author', '作者昵称'], ['footerName', '页脚品牌名称'],
  ['siteDescription', '站点描述'], ['bio', '个人简介'], ['footerDescription', '页脚品牌介绍'], ['footerText', '版权声明'],
] as const;

function flatten(items: NavigationItem[]): NavigationItem[] {
  return items.flatMap(item => [item, ...flatten(item.items || [])]);
}

type Article = {slug: string; title: string};

export function LanguageSettings({ api, active, value = {}, navigation, categories, onChange }: {
  api: Client; active: boolean; value?: Languages;
  navigation: NavigationItem[]; categories: SiteSettings['categories'];
  onChange: (value: Languages) => void;
}) {
  const [articles, list] = useState<Article[]>([]);
  const [error, fail] = useState('');
  const { en = {}, posts = [] } = value;
  const enabled = !!value.enabled;
  useEffect(() => {
    if (!active || !enabled) return;
    const controller = new AbortController();
    fail('');
    api.get<Article[]>('/api/public/archives', controller.signal).then(list).catch(err => {
      if (!controller.signal.aborted) fail(errorText(err));
    });
    return () => controller.abort();
  }, [active, enabled, api]);

  const groups = [
    ['navigation', '导航菜单', flatten(navigation)],
    ['categories', '文章分类', categories.map(item => ({id:item.id, label:item.name}))],
  ] as const;
  const used = new Set(posts.flatMap(pair => [pair.zh, pair.en]));
  const options = articles.map(a => ({
    value:a.slug, label:a.title + ' · ' + a.slug, disabled:used.has(a.slug),
  }));
  return <>
    <section>
      <h2><LanguageIcon size={17}/>读者语言</h2>
      <div className="pair">
        <label className="inline-field">
          <input type="checkbox" checked={enabled} data-jump="readerLanguages"
            onChange={e => onChange({...value, enabled:e.target.checked,
              ...(value.posts ? {posts:posts.filter(p => p.zh && p.en)} : {})})}/>
          在顶部导航中显示中英文切换
        </label>
        <label>首次访问时的语言
          <AdminSelect value={value.defaultLanguage || 'zh-CN'} aria-label="首次访问时的语言"
            options={[{value:'zh-CN',label:'简体中文'}, {value:'en',label:'English'}]}
            onValueChange={lang => onChange({...value, defaultLanguage:lang === 'en' ? 'en' : 'zh-CN'})}/>
        </label>
      </div>
      <small>读者切换后，浏览器会记住选择。关闭切换时显示原有中文站点，保留已填写的译文。</small>
    </section>
    {enabled && <>
      <section>
        <h2>英文站点文案</h2>
        <small>留空时沿用原文。正文和自定义文案需要自行翻译。</small>
        <div className="pair">
          {fields.map(([field, name]) => {
            const update = (text: string) => onChange({...value, en:{...en, [field]:text}});
            return <label key={field}>{name}（英文）
              {['bio','siteDescription','footerDescription','footerText'].includes(field)
                ? <textarea rows={2} value={en[field] || ''} onChange={e => update(e.target.value)}/>
                : <input value={en[field] || ''} onChange={e => update(e.target.value)}/>}
            </label>;
          })}
        </div>
      </section>
      {groups.map(([group, name, labels]) => labels.length > 0 && <section key={group}>
        <h2>{name} · 英文名称</h2>
        <div className="pair">
          {labels.map(({id, label}, index) => {
            const saved = en[group] || [];
            return <label key={id + '-' + index}>{label}
              <input value={saved.find(entry => entry.id === id)?.label || ''} placeholder={id}
                onChange={e => {
                  const entries = saved.filter(entry => entry.id !== id);
                  if (e.target.value) entries.push({id, label:e.target.value});
                  onChange({...value, en:{...en, [group]:entries}});
                }}/>
            </label>;
          })}
        </div>
      </section>)}
      <section>
        <h2><Link2 size={17}/>文章译文</h2>
        <small>先分别发布中文和英文文章，再关联两个版本。任一版本下架时，读者端会自动隐藏译文链接。</small>
        {error && <p role="alert">无法载入文章列表。{error}</p>}
        {posts.map((pair, index) => <div key={index} className="translation-row">
          <div className="pair">
            {(['zh', 'en'] as const).map(lang => {
              const label = lang === 'zh' ? '中文原文' : '英文译文';
              const selected = pair[lang];
              const choices = options.map(o => o.value === selected ? {...o,disabled:false} : o);
              if (selected && !choices.some(o => o.value === selected))
                choices.unshift({value:selected, label:'未收录 · ' + selected, disabled:false});
              return <label key={lang}>{label}
                <AdminSelect aria-label={label + ' ' + (index + 1)} value={selected}
                  options={[{value:'',label:'选择已发布的文章',disabled:true}, ...choices]}
                  onValueChange={slug => onChange({...value, posts:posts.map((row, i) =>
                    i === index ? {...row, [lang]:slug} : row)})}/>
              </label>;
            })}
          </div>
          <button type="button" className="icon" aria-label={'解除关联 ' + (index + 1)}
            onClick={() => onChange({...value, posts:posts.filter((_, i) => i !== index)})}><Trash2 size={15}/></button>
        </div>)}
        <div>
          <button type="button" disabled={!!error || articles.filter(a => !used.has(a.slug)).length < 2 || posts.some(p => !p.zh || !p.en)}
            onClick={() => onChange({...value, posts:[...posts, {zh:'',en:''}]})}><Plus size={15}/>关联译文</button>
        </div>
      </section>
    </>}
  </>;
}
