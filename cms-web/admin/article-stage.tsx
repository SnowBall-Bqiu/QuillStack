import { Component, createRef, type ReactNode } from 'react';
import { articleOrigin, transitionArticle } from './card-transition';

type Props = { edit?: string; fromLibrary: boolean; children: ReactNode };
type Snapshot =
  | { enter: NonNullable<ReturnType<typeof articleOrigin>> }
  | { leave: HTMLElement; id: string; scroll: number[] }
  | null;

// Capture the outgoing view before React hides the list or unmounts the
// editor. No delayed navigation, second draft, or extra history entries.
export class ArticleStage extends Component<Props, object, Snapshot> {
  private root = createRef<HTMLDivElement>();
  private stop?: () => void;
  private listScroll = 0;
  private release = () => { this.stop = undefined; };

  getSnapshotBeforeUpdate(previous: Props): Snapshot {
    if (previous.edit === this.props.edit) return null;
    this.stop?.();
    this.stop = undefined;
    const root = this.root.current!;
    if (previous.edit === undefined) this.listScroll = window.scrollY;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !root.animate) return null;
    if (this.props.edit !== undefined) {
      if (!this.props.fromLibrary) return null;
      const enter = articleOrigin(root, this.props.edit);
      return enter ? {enter} : null;
    }
    const editor = root.querySelector<HTMLElement>('.editor');
    if (!editor || previous.edit === undefined) return null;
    const box = editor.getBoundingClientRect();
    const scroll = Array.from(editor.querySelectorAll('.write textarea, .render'),node=>node.scrollTop);
    const leave = editor.cloneNode(true) as HTMLElement;
    leave.inert = true;
    leave.setAttribute('aria-hidden','true');
    leave.classList.add('article-exit');
    // Never mount a second active player, picker, form ID or embedded page.
    leave.querySelectorAll('iframe,video,audio,object,embed,.media-picker').forEach(node=>node.remove());
    leave.querySelectorAll('[id]').forEach(node=>node.removeAttribute('id'));
    Object.assign(leave.style,{left:box.left+'px',top:box.top+'px',width:box.width+'px'});
    return {leave, id:previous.edit, scroll};
  }

  componentDidUpdate(previous: Props, _state: object, snapshot?: Snapshot) {
    const root = this.root.current!;
    if (this.props.edit === undefined && previous.edit !== undefined) {
      window.scrollTo({top:this.listScroll,behavior:'instant'});
    }
    if (!snapshot) return;
    if ('enter' in snapshot) {
      const editor = root.querySelector<HTMLElement>('.editor');
      if (editor) this.stop = transitionArticle(snapshot.enter,editor,false,this.release);
      return;
    }
    const {leave,id} = snapshot;
    const origin = articleOrigin(root,id);
    const host = root.closest('.qs-admin');
    if (!host) return;
    host.append(leave);
    leave.querySelectorAll('.write textarea, .render').forEach((node,i)=>{node.scrollTop=snapshot.scroll[i];});
    if (origin) {
      this.stop = transitionArticle(origin,leave,true,this.release);
    } else {
      // After a direct link or deletion there may be no corresponding card.
      const fade = leave.animate([{opacity:1},{opacity:0,transform:'translateY(8px) scale(.98)'}],170);
      fade.onfinish = fade.oncancel = this.stop = () => { leave.remove(); this.release(); };
    }
  }

  componentWillUnmount() { this.stop?.(); }

  render() { return <div ref={this.root}>{this.props.children}</div>; }
}
