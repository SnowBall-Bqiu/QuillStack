import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, Copyright, Eye, Images, Link2, ListTree, PanelBottom, Plus, X } from 'lucide-react';
import SiteFooter from '@/components/site/SiteFooter';
import { isFooterHref, isFooterImage } from '@/lib/footer';
import { readerFonts } from '@/lib/reader';
import type { FooterSettings, SiteSettings } from '@/lib/types';
import type { Client } from '../api';
import { AdminSelect } from './admin-select';
import { Media, Sequence, useMediaPreview } from './manage';
import './footer-editor.css';

type Links = FooterSettings['socialLinks'];
type Groups = FooterSettings['linkSections'];
const logos = [['Code', '代码'], ['Feather', '羽毛'], ['Anchor', '船锚'], ['', '不显示']];

function nextId(items: {id:string}[]) {
  const base = 'footer-' + Date.now();
  let id = base, n = 0;
  while (items.some(item => item.id === id)) id = base + '-' + ++n;
  return id;
}

function Address({ value, set, image, ...props }: {
  value: string; set: (next:string)=>void; image?: boolean; required?:boolean;
  placeholder: string; 'aria-label'?: string; 'data-jump'?: string;
}) {
  const message = image ? '请填写以 / 开头的站内图片路径或完整的 HTTP(S) 图片地址。'
    : '请填写站内路径、HTTP(S) 网址、mailto 或 tel 链接。';
  const valid = !value.trim() ? !props.required : image ? isFooterImage(value) : isFooterHref(value);
  return <input {...props} spellCheck={false} value={value} onBlur={()=>{if(value!==value.trim()) set(value.trim());}}
    ref={node=>node?.setCustomValidity(valid ? '' : message)} onChange={e=>set(e.target.value)}/>;
}

function LinkList({ title, items, saved, set }: {
  title: string; items: Links; saved?: Links; set: (next:Links)=>void;
}) {
  function edit(index:number, patch:Partial<Links[number]>) {
    set(items.map((link,i)=>i===index ? {...link,...patch} : link));
  }
  return <div className="footer-links">
    {items.map((link,index)=>{
      const name = title + ' ' + (index+1);
      // Older YAML may contain blank placeholders. Only require both fields once edited.
      const required = !saved?.includes(link);
      return <div className="footer-link" key={link.id}>
        <input aria-label={name+'名称'} placeholder="显示文字" required={required} pattern={required ? '.*\\S.*' : undefined}
          value={link.label} onChange={e=>edit(index,{label:e.target.value})}/>
        <Address aria-label={name+'地址'} placeholder="网址或站内路径" value={link.href} required={required}
          set={href=>edit(index,{href})}/>
        <Sequence name={name} items={items} index={index} set={set}/>
      </div>;
    })}
    <button type="button" className="outline" onClick={()=>set([...items,{id:nextId(items),label:'',href:''}])}>
      <Plus size={15}/>添加{title}
    </button>
  </div>;
}

function LinkGroups({ items, saved, set }: {items: Groups; saved: Groups; set: (next:Groups)=>void}) {
  function edit(index:number, patch:Partial<Groups[number]>) {
    set(items.map((group,i)=>i===index ? {...group,...patch} : group));
  }
  return <div className="footer-groups">
    {items.map((group,index)=>{
      const name = '分组 ' + (index+1);
      const original = saved.find(item=>item.id===group.id);
      return <div className="footer-group" key={group.id}>
        <details open={!original}>
          <summary><ChevronRight size={16}/><span>{group.title.trim() || '无标题分组'}</span>
            <small>{group.links.length} 条链接</small>
          </summary>
          <div className="footer-group-body">
            <label>分组标题<input placeholder="留空不显示标题" value={group.title} onChange={e=>edit(index,{title:e.target.value})}/></label>
            <LinkList title="链接" items={group.links} saved={original?.links} set={links=>edit(index,{links})}/>
          </div>
        </details>
        <Sequence name={name} items={items} index={index} set={set}
          removePrompt={group.links.length ? '移除「'+(group.title || name)+'」及其中的 '+group.links.length+' 条链接？' : undefined}/>
      </div>;
    })}
    <button type="button" className="outline" onClick={()=>set([...items,{id:nextId(items),title:'',links:[]}])}>
      <Plus size={15}/>添加分组
    </button>
  </div>;
}

export function FooterEditor({ api, site, value, rss, onChange }: {
  api: Client; site: SiteSettings; value: FooterSettings; rss: boolean; onChange: (next:FooterSettings)=>void;
}) {
  const logo = value.logoIcon ?? 'Code';
  const [custom, setCustom] = useState(()=>isFooterImage(logo));
  const lastImage = useRef(custom ? logo : '');
  const [modal, setModal] = useState<'preview'|'media'>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [previewLogo] = useMediaPreview(api, modal==='preview' && value.enabled!==false && logo.startsWith('/') && isFooterImage(logo)
    ? logo.split(/[?#]/,1)[0] : undefined);
  useLayoutEffect(()=>{
    if (modal) dialog.current?.showModal();
  },[modal]);
  function update(patch:Partial<FooterSettings>) {
    onChange({...value,...patch});
  }
  function image(logoIcon:string) {
    lastImage.current = logoIcon;
    update({logoIcon});
  }
  return <>
    <section>
      <div className="footer-heading">
        <h2><PanelBottom size={17}/>页脚设置</h2>
        <button type="button" className="outline" onClick={()=>setModal('preview')}><Eye size={16}/>预览页脚</button>
      </div>
      <div className="preference-checks">
        <label className="inline-field"><input data-jump="footerEnabled" type="checkbox" checked={value.enabled!==false}
          onChange={e=>update({enabled:e.target.checked})}/>显示页脚</label>
        <label className="inline-field"><input data-jump="footerHalo" type="checkbox" checked={value.showHalo!==false}
          onChange={e=>update({showHalo:e.target.checked})}/>显示背景光晕</label>
      </div>
      <div className="pair">
        <label>品牌名称<input name="brand" value={value.brandName} onChange={e=>update({brandName:e.target.value})}/></label>
        <label>品牌链接<Address data-jump="brandHref" placeholder="留空不跳转" value={value.brandHref??'/'} set={brandHref=>update({brandHref})}/></label>
      </div>
      <label>品牌介绍<textarea name="intro" rows={2} value={value.brandDescription} onChange={e=>update({brandDescription:e.target.value})}/></label>
      <div className="footer-logo">
        <label>品牌图标<AdminSelect aria-label="品牌图标" data-jump="footerLogo" value={custom?'image':logo} onValueChange={next=>{
          const useImage = next==='image';
          setCustom(useImage);
          update({logoIcon:useImage ? lastImage.current : next});
        }} options={[{value:'image',label:'自定义图片'}, ...logos.map(([value,label])=>({value,label})),
          ...(!custom && !logos.some(([id])=>id===logo) ? [{value:logo,label:logo+'（旧图标）'}] : [])]}/></label>
        {custom && <>
          <label>图片地址<Address image required value={logo} placeholder="/images/logo.png" set={image}/></label>
          <button type="button" className="outline" onClick={()=>setModal('media')}><Images size={16}/>媒体库</button>
        </>}
      </div>
    </section>
    <section>
      <h2 tabIndex={-1} data-jump="footerSocial"><Link2 size={17}/>社交链接</h2>
      <LinkList title="社交链接" items={value.socialLinks} saved={site.footer.socialLinks} set={socialLinks=>update({socialLinks})}/>
      <label className="inline-field"><input type="checkbox" data-jump="footerRss" checked={value.showRss!==false}
        onChange={e=>update({showRss:e.target.checked})}/>显示 RSS 按钮</label>
      <div className="pair">
        <label>订阅按钮提示<input data-jump="rssLabel" placeholder="订阅 RSS" value={value.rssLabel??''} onChange={e=>update({rssLabel:e.target.value})}/></label>
        <label>自定义 RSS 链接<Address data-jump="rssHref" value={value.rssHref??''} placeholder="默认使用本站 /rss.xml" set={rssHref=>update({rssHref})}/></label>
      </div>
      <small>{!rss && !value.rssHref?.trim() ? '本站未启用 RSS。填写外部订阅地址，或在「文章与订阅」启用 RSS 后，才能显示按钮。'
        : '隐藏按钮不会关闭订阅源。'}</small>
    </section>
    <section>
      <h2 tabIndex={-1} data-jump="footerSections"><ListTree size={17}/>链接分组</h2>
      <small>每组显示为一列。标题可留空，没有链接的分组会自动隐藏。</small>
      <LinkGroups items={value.linkSections} saved={site.footer.linkSections} set={linkSections=>update({linkSections})}/>
    </section>
    <section>
      <h2><Copyright size={17}/>版权与署名</h2>
      <div className="pair">
        <label>版权声明<input name="copyright" value={value.text} onChange={e=>update({text:e.target.value})}/></label>
        <label>附加署名<input data-jump="madeIn" value={value.madeIn} onChange={e=>update({madeIn:e.target.value})}/></label>
      </div>
      <h3 data-jump="footerLegal" tabIndex={-1}>底部链接</h3>
      <LinkList title="底部链接" items={value.legalLinks} saved={site.footer.legalLinks} set={legalLinks=>update({legalLinks})}/>
    </section>
    {modal && <dialog className="footer-dialog" aria-labelledby="footer-dialog-title" ref={dialog}
      onClose={()=>setModal(undefined)} onClick={e=>{if(e.target===e.currentTarget) e.currentTarget.close();}}
      onChange={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key==='Enter' && e.target instanceof HTMLInputElement) e.preventDefault();}}>
      <header>
        <h2 id="footer-dialog-title">{modal==='preview' ? '页脚预览' : '选择品牌图标'}</h2>
        <button type="button" className="icon" aria-label="关闭" onClick={()=>dialog.current?.close()}><X size={18}/></button>
      </header>
      {modal==='media' ? <div className="footer-picker"><Media api={api} imagesOnly pickLabel="用作图标" pick={url=>{
        image(url);
        dialog.current?.close();
      }}/></div> : <div className="footer-preview font-body antialiased" style={readerFonts(site.theme)} ref={node=>{if(node) node.inert=true;}}>
        <SiteFooter settings={{siteTitle:site.siteTitle, footer:value, seo:site.seo && {...site.seo,rss:{enabled:rss}}}}
          media={path=>previewLogo || api.media(path)} rssUrl={rss ? api.url('/rss.xml') : ''}/>
        <p>{value.enabled===false ? '页脚已隐藏，已填写的内容会保留。' : '暂无可显示的页脚内容。'}</p>
      </div>}
    </dialog>}
  </>;
}
