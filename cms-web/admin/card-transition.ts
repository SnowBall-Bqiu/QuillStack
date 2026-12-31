import { liquidJoin } from './liquid-join';
import './card-transition.css';

const reducedMotion = '(prefers-reduced-motion: reduce)';
const svgNS = 'http://www.w3.org/2000/svg';
const ease = 'cubic-bezier(.2,.76,.24,1)';

// The empty ID is the write button. A saved article is identified by ID,
// not by the position it happened to occupy before the list was refreshed.
export function articleOrigin(root: HTMLElement, id: string) {
  const library = root.querySelector<HTMLElement>('.library');
  if (!library) return;
  const card = id ? Array.from(library.querySelectorAll('article')).find(row=>row.dataset.article===id)
    : library.querySelector<HTMLButtonElement>('.title-row > .primary');
  if (!card) return;
  const gridItems = card.closest('.cards,.rows');
  gridItems?.getAnimations().forEach(a=>{
    if ('animationName' in a && a.animationName === 'qs-in') a.cancel();
  });
  const box = card.getBoundingClientRect();
  if (!box.width || box.bottom <= 0 || box.top >= window.innerHeight) return;
  const source = {card,library,box,grid:library.getBoundingClientRect()};
  if (!id) return {...source,kind:'create' as const,marker:card.querySelector('svg')!.getBoundingClientRect()};
  const heading = card.querySelector('.copy strong')?.getBoundingClientRect();
  const thumb = card.querySelector('.thumb')?.getBoundingClientRect();
  if (!heading || !thumb) return;
  return {
    ...source, kind:gridItems?.classList.contains('rows') ? 'row' as const : 'card' as const, cover: thumb.height,
    insetX:heading.left - box.left, insetY:heading.top - box.top - thumb.height,
    titleHeight:heading.height, titleWidth:heading.width, thumbWidth:thumb.width,
    thumbX:thumb.left - box.left, thumbY:thumb.top - box.top,
  };
}

type Origin = NonNullable<ReturnType<typeof articleOrigin>>;
type Play = (node: Element, keys: Keyframe[], delay: number, length: number, easing?: string) => Animation;
const rect = (r: DOMRect) => ({
  left:r.left+'px', top:r.top+'px', width:r.width+'px', height:r.height+'px',
});

function unfoldButton(origin: Extract<Origin,{kind:'create'}>, paper: HTMLElement, target: DOMRect, titleBox: DOMRect, play: Play) {
  const {box} = origin;
  // Gather the button around its plus, then open a blank page in two
  // directions. On return the page rolls back up into the blue button.
  const label = document.createElement('span');
  label.textContent = paper.textContent;
  const plus = paper.querySelector('svg')!;
  paper.replaceChildren(plus,label);
  const bead = Math.min(52,box.height+8);
  const cx = box.left+box.width/2, cy = box.top+box.height/2;
  const accent = 'var(--qs-accent)';
  play(paper,[
    {...rect(box),borderRadius:'var(--qs-control-radius)',backgroundColor:accent},
    {left:cx-bead/2+'px',top:cy-bead/2+'px',width:bead+'px',height:bead+'px',
      borderRadius:'50px',backgroundColor:accent,offset:.21},
    {left:target.left+target.width*.27+'px',top:target.top+'px',width:target.width*.68+'px',
      height:'86px',borderRadius:'48px',backgroundColor:'var(--qs-selected)',offset:.55},
    {...rect(target),borderRadius:'var(--radius)',backgroundColor:'var(--qs-paper)'},
  ],0,360,'cubic-bezier(.47,.03,.22,1)');
  play(label,[{opacity:1,maxWidth:'72px'},{opacity:0,maxWidth:'0px'}],0,83);
  // Carry the plus across the page to the start of the new title.
  const marker = origin.marker;
  Object.assign(label.style,{position:'absolute',left:marker.right-box.left+'px'});
  const markX = titleBox.left-target.left+2;
  const markY = titleBox.top-target.top+(titleBox.height-marker.height)/2;
  play(plus,[
    {left:marker.left-box.left+'px',top:marker.top-box.top+'px',transform:'none',opacity:1},
    {left:'calc(50% - 8px)',top:'calc(50% - 8px)',transform:'rotate(90deg) scale(1.45)',opacity:1,offset:.33},
    {left:'47%',top:markY+'px',color:'var(--qs-active)',transform:'rotate(135deg) scale(1.7)',opacity:1,offset:.55},
    {left:markX+'px',top:markY+'px',color:'var(--qs-active)',transform:'rotate(180deg) scale(1.3)',opacity:1,offset:.88},
    {left:markX+'px',top:markY+'px',color:'var(--qs-active)',transform:'rotate(180deg) scale(.3,1.6)',opacity:0},
  ].map(key=>({...key,position:'absolute'})),0,350,'linear');
  play(paper,[{opacity:1},{opacity:0}],318,65,'linear');
}

function unfoldArticle(origin: Exclude<Origin,{kind:'create'}>, paper: HTMLElement, target: DOMRect, title: HTMLElement, play: Play) {
  const {box} = origin;
  const titleBox = title.getBoundingClientRect();
  const {fontSize, fontWeight, letterSpacing, lineHeight} = getComputedStyle(title);
  const expand = (end:DOMRect) => [
    {...rect(box),borderRadius:'var(--radius)'},
    {borderRadius:'26px',boxShadow:'0 12px 36px rgb(24 51 94 / .13)',offset:0.48},
    {...rect(end),borderRadius:'var(--radius)',boxShadow:'var(--qs-shadow)'},
  ];
  const {cover, insetX, insetY, titleHeight} = origin;
  const flight = play(paper,expand(target),0,290,'cubic-bezier(.35,.04,.17,1)');
  play(paper,[{opacity:1},{opacity:0}],270,48,'linear');
  const thumb = paper.querySelector<HTMLElement>('.thumb')!;
  const row = origin.kind==='row';
  if (row) {
    Object.assign(thumb.style,{position:'absolute',left:origin.thumbX+'px',top:origin.thumbY+'px',width:origin.thumbWidth+'px'});
    const copy = paper.querySelector<HTMLElement>('.copy')!;
    Object.assign(copy.style,{position:'absolute',left:insetX+'px',top:insetY+cover+'px',width:origin.titleWidth+'px'});
    play(thumb,[{opacity:1},{opacity:0}],0,80);
  } else {
    play(thumb,[
      {height:cover+'px',opacity:1}, {height:cover*1.12+'px',opacity:.85,offset:0.36},
      {height:'0px',opacity:0},
    ],0,253,'cubic-bezier(.48,0,.28,1)');
  }
  // Match the two baselines and font metrics before swapping the title.
  const x = titleBox.left - target.left - insetX;
  const y = titleBox.top - target.top + (titleBox.height - parseFloat(lineHeight))/2 - insetY - (row ? cover : 0);
  const headline = paper.querySelector('.copy strong')!;
  play(headline,[
    {fontSize:row?'14px':'16px',fontWeight:'600',letterSpacing:'0px',lineHeight:row?'21px':'24px',height:titleHeight+'px',transform:'none'},
    {fontSize,fontWeight,letterSpacing,lineHeight,height:lineHeight,transform:`translate(${x}px,${y}px)`},
  ],60,205);
  play(headline, [
    {whiteSpace:row?'nowrap':'normal',width:'100%'},
    {whiteSpace:'nowrap',width:titleBox.width+'px'},
  ],row?20:170,row?226:76);
  paper.querySelectorAll('.copy small, .category, time, .status, .edit').forEach(node=>
    play(node,[{opacity:1},{opacity:0}],0,95));
  return (next: DOMRect) => (flight.effect as KeyframeEffect).setKeyframes(expand(next));
}

export function transitionArticle(origin: Origin, editor: HTMLElement, exiting: boolean, release: () => void) {
  const {card, library, grid} = origin;
  const creating = origin.kind === 'create';
  const host = library.closest('.qs-admin');
  const sheet = editor.querySelector<HTMLElement>('.editor-document');
  if (!host || !sheet) {
    if (exiting) editor.remove();
    return;
  }

  // Measure the finished layout, with neither the generic entrance nor the
  // list's previous scroll offset applied. Nothing here changes navigation.
  editor.getAnimations().forEach(a=>{
    if ('animationName' in a && a.animationName === 'qs-in') a.cancel();
  });
  if (!exiting) window.scrollTo({top:0, left:0, behavior:'instant'});
  const target = sheet.getBoundingClientRect();
  const title = editor.querySelector<HTMLElement>('.title-input')!;
  const layer = document.createElement('div');
  layer.className = 'library card-flight';
  layer.inert = true;
  layer.setAttribute('aria-hidden','true');
  const cards = document.createElement('div');
  cards.className = creating ? 'new-paper' : origin.kind === 'row' ? 'rows' : 'cards';
  const paper = card.cloneNode(true) as HTMLElement;
  cards.append(paper);
  const svg = document.createElementNS(svgNS, 'svg');
  svg.classList.add('card-joins');
  layer.append(cards, svg);
  host.append(layer);

  // Only the detached copy changes size. The live document and controls
  // animate with transforms and opacity, retaining normal text rendering.
  const animations: Animation[] = [];
  const events = new AbortController();
  let frame = 0;
  const speed = exiting ? 0.68 : 1;
  const duration = creating ? 770 : 700;
  const offset = creating ? 70 : 0;
  let delayOffset = 0;
  function finish() {
    if (events.signal.aborted) return;
    events.abort();
    cancelAnimationFrame(frame);
    animations.splice(0).forEach(animation=>animation.cancel());
    layer.replaceChildren();
    layer.remove();
    if (exiting) editor.remove();
    library.removeAttribute('data-departing');
    library.inert = false;
    release();
  }
  function play(node: Element, keys: Keyframe[], delay: number, length: number, easing = ease) {
    const start = delay + delayOffset;
    const animation = node.animate(keys, {
      delay: (exiting ? duration - start - length : start) * speed,
      duration: length * speed, direction: exiting ? 'reverse' : 'normal', easing, fill:'both',
    });
    animations.push(animation);
    return animation;
  }
  function reveal(node: Element, delay: number, transform: string, duration = 200) {
    play(node, [{opacity:0,transform},{opacity:1,transform:'none'}],delay,duration);
  }

  try {
    library.inert = true;
    if (!exiting) library.setAttribute('data-departing','');
    // A second click on the departing card must not hit a hidden publish button.
    const clock = play(editor, [
      {pointerEvents:'none'}, {pointerEvents:'none',offset:.42},
      {pointerEvents:'auto',offset:.42}, {pointerEvents:'auto'},
    ],0,duration,'linear');
    play(library, [{...rect(grid),opacity:1},{...rect(grid),opacity:0}],0,190,'ease-in-out');
    play(card,[{opacity:0},{opacity:0}],0,170);
    const retarget = origin.kind === 'create'
      ? unfoldButton(origin,paper,target,title.getBoundingClientRect(),play)
      : unfoldArticle(origin,paper,target,title,play);

    // The card hands off to the actual title first. The other surfaces then
    // separate from the page, with a short overshoot before coming to rest.
    delayOffset = offset;
    play(sheet,[{opacity:0},{opacity:1}],206,62);
    if (creating) reveal(title,268,'translateX(26px)',255);
    reveal(sheet.querySelector('.editor-path')!,245,'translateY(-8px)');
    const heading = editor.querySelector('.editor-name')!;
    reveal(heading,260,'translateY(30px) scale(.96)',280);
    // An asynchronously fetched revision can insert a banner above the title.
    let hasBanner = !!editor.querySelector('.revision, .editor-alert');
    if (hasBanner) reveal(editor.querySelector('.revision, .editor-alert')!,265,'translateY(12px)',160);
    const banner = new MutationObserver(()=>{
      const notice = editor.querySelector('.revision, .editor-alert');
      hasBanner = !!notice;
      if (!notice) return;
      const elapsed = Number(clock.currentTime);
      if (retarget && elapsed < 290) retarget(sheet.getBoundingClientRect());
      reveal(notice, Math.max(0,265-elapsed), 'translateY(12px)', 160);
    });
    if (!exiting && !creating) banner.observe(editor,{childList:true});
    events.signal.addEventListener('abort',()=>banner.disconnect());
    const options = editor.querySelector('.editor-options')!;
    const left = editor.querySelector('.write')!;
    const right = editor.querySelector('.preview')!;
    const twin = !!right.getBoundingClientRect().width;
    const joins: Array<(t:number)=>void> = [];

    // Track only the short joins, never filter a full-size editor or its text.
    function join(a: Element, b: Element, start: number, width: number, horizontal = false) {
      const path = document.createElementNS(svgNS,'path');
      svg.append(path);
      joins.push(t=>{
        const phase = (t-start)/210;
        if (phase <= 0 || phase >= 1 || (b===sheet && hasBanner)) {
          if (path.hasAttribute('d')) path.removeAttribute('d');
          return;
        }
        const from = a.getBoundingClientRect(), to = b.getBoundingClientRect();
        const gap = horizontal ? to.left-from.right : to.top-from.bottom;
        const x = horizontal ? from.right : from.left + from.width/2;
        const y = horizontal ? from.top + from.height*0.36 : from.bottom;
        path.setAttribute('transform',`translate(${x} ${y})${horizontal?' rotate(-90)':''}`);
        path.setAttribute('d',liquidJoin(width, gap, phase));
        path.setAttribute('opacity',String(Math.min(1,phase*6,(1-phase)*4)));
      });
    }
    if (heading.getBoundingClientRect().width < target.width*0.7) join(heading,sheet,270,44);
    editor.querySelectorAll('.editor-actions button').forEach((button,i)=>{
      const start = 265 + (creating ? 1-i : i)*36;
      play(button,[
        {opacity:0,transform:'translateY(38px) scale(.72)',borderRadius:'24px'},
        {opacity:1,transform:'translateY(-9px) scale(1.02)',offset:0.57},
        {opacity:1,transform:'none',borderRadius:'var(--qs-control-radius)'},
      ],start,340,'cubic-bezier(.3,.05,.24,1)');
      join(button,sheet,start+36,40);
    });
    if (twin) {
      const split = sheet.querySelector('.split')!;
      const gapColor = 'color-mix(in srgb,var(--qs-desk) 90%,var(--qs-accent))';
      play(split,[
        {backgroundColor:'transparent'}, {backgroundColor:gapColor,offset:.44}, {backgroundColor:'transparent'},
      ],278,350,'linear');
      for (const [panel,x] of [[left,-1],[right,1]] as const) {
        const origin = x < 0 ? 'left' : 'right';
        const corners = x < 0 ? '0 24px 24px 0' : '24px 0 0 24px';
        const squeeze = 1 - 34 / target.width;
        play(panel,[
          {transform:'none',transformOrigin:origin,clipPath:'inset(0 round 0px)'},
          {transform:`scaleX(${squeeze})`,transformOrigin:origin,clipPath:`inset(0 round ${corners})`,offset:0.45},
          {transform:'none',transformOrigin:origin,clipPath:'inset(0 round 0px)'},
        ],278,350,'cubic-bezier(.36,0,.28,1)');
      }
      join(left,right,288,68,true);
    }
    sheet.querySelectorAll('.write, .preview, .mobile-tabs, .editor-foot').forEach(node=>
      play(node,[{opacity:0},{opacity:1}],245,115));
    sheet.querySelectorAll('.write .format > :is(button,label)').forEach((button,i)=>{
      play(button,[
        {opacity:0,transform:'translateY(-13px) scale(.65)',backgroundColor:'var(--qs-selected)',borderRadius:'50%'},
        {opacity:1,transform:'translateY(2px) scale(1.04)',backgroundColor:'var(--qs-selected)',offset:.46},
        {opacity:1,transform:'none',backgroundColor:'transparent',borderRadius:'var(--qs-small-radius)'},
      ],290+i*12,235);
    });
    reveal(sheet.querySelector('.write textarea')!,284,'translateY(-14px)',300);
    reveal(sheet.querySelector('.render')!,314,'translateY(-14px)',290);
    play(options, [
      {opacity:0,transform:'translateY(-46px) scaleX(.95)',borderRadius:'32px'},
      {opacity:1,transform:'translateY(12px) scaleX(.995)',offset:0.55},
      {opacity:1,transform:'none',borderRadius:'var(--radius)'},
    ],302,380,'cubic-bezier(.3,.05,.22,1)');
    join(sheet,options,348,Math.min(86,target.width*0.24));
    editor.querySelectorAll('.editor-properties > *, .destructive').forEach((node,i)=>
      reveal(node,395+i*23,'translateY(-12px)',230));

    function tick() {
      const elapsed = Number(clock.currentTime)/speed;
      if (elapsed >= duration || !editor.isConnected) return finish();
      const time = (exiting ? duration-elapsed : elapsed)-offset;
      for (const draw of joins) draw(time);
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    const signal = events.signal;
    for (const event of ['resize','wheel','keydown','pointerdown','pagehide','popstate']) {
      window.addEventListener(event,finish,{signal,capture:true,passive:true});
    }
    document.addEventListener('visibilitychange',finish,{signal});
    matchMedia(reducedMotion).addEventListener('change',finish,{signal});
    const timeout = window.setTimeout(finish,duration*speed+200);
    signal.addEventListener('abort',()=>clearTimeout(timeout));
  } catch {
    // A browser missing an animation primitive should still open the editor.
    finish();
    return;
  }
  return finish;
}
