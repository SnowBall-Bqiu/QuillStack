import { useReaderCopy } from './reader-text';
import ReaderLoading from '@/components/site/ReaderLoading';
import { useReaderLanguage } from '@/components/site/ReaderLanguage';
import { useEffect, useRef, useState } from 'react';
import { capResources, providers, type PublicChallenge, type Scene } from './rules';

type Proof = string | { lot_number: string; captcha_output: string; pass_token: string; gen_time: string };
type GeeTest = {
  appendTo(element: HTMLElement): void;
  onSuccess(fn: () => void): void;
  onReady(fn: () => void): void;
  onError(fn: () => void): void;
  onFail(fn: () => void): void;
  getValidate(): Proof | false;
  destroy(): void;
};
declare global {
  interface Window {
    CAP_CUSTOM_WASM_URL?: string;
    CAP_CUSTOM_HASHWX_URL?: string;
    turnstile?: {
      render(element: HTMLElement, options: Record<string, unknown>): string;
      remove(id: string): void;
    };
    initGeetest4?: (config: Record<string, unknown>, callback: (widget: GeeTest) => void) => void;
  }
}

const libraries = new Map<string, Promise<void>>();
function load(src: string) {
  let promise = libraries.get(src);
  if (promise) return promise;
  promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      window.clearTimeout(timeout);
      libraries.delete(src);
      script.remove();
      reject(new Error('验证组件未能加载'));
    };
    const timeout = window.setTimeout(fail, 20000);
    script.src = src;
    script.async = true;
    script.onload = () => { window.clearTimeout(timeout); resolve(); };
    script.onerror = fail;
    document.head.appendChild(script);
  });
  libraries.set(src, promise);
  return promise;
}

// Custom elements are registered once per document. Never switch an active widget's WASM origin.
let capScript = '';
function Challenge({ config, scene, setProof, retry }: {
  config: PublicChallenge; scene: Scene;
  setProof: (value?: Proof) => void; retry: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const t = useReaderCopy();
  const { english } = useReaderLanguage();
  const [state, setState] = useState<'loading' | 'ready' | 'expired' | 'error' | 'changed'>('loading');
  const name = config.provider === 'off' ? '' : providers[config.provider];

  useEffect(() => {
    const target = container.current!;
    let active = true;
    let destroy: (() => void) | undefined;
    const ready = () => { if (active) { window.clearTimeout(timeout); setState('ready'); } };
    const fail = (state: 'expired' | 'error' | 'changed' = 'error') => {
      if (!active) return;
      window.clearTimeout(timeout);
      setProof(undefined);
      setState(state);
      active = false;
    };
    const timeout = window.setTimeout(() => fail(), 30000);
    const solved = (proof: Proof | false) => {
      if (!proof) { fail(); return; }
      if (active) { ready(); setProof(proof); }
    };
    async function mount() {
      const siteKey = config.siteKey?.trim();
      if (!siteKey) return fail();
      if (config.provider === 'cap') {
        const assets = capResources(config);
        if (capScript && capScript !== assets.script) return fail('changed');
        capScript = assets.script;
        if (assets.wasm) {
          window.CAP_CUSTOM_WASM_URL = assets.wasm;
          window.CAP_CUSTOM_HASHWX_URL = assets.hash;
        } else {
          delete window.CAP_CUSTOM_WASM_URL;
          delete window.CAP_CUSTOM_HASHWX_URL;
        }
        await load(assets.script);
        if (!active) return;
        if (!customElements.get('cap-widget')) return fail();
        const element = document.createElement('cap-widget');
        element.setAttribute('data-cap-api-endpoint', assets.api);
        element.addEventListener('solve', e => solved((e as CustomEvent).detail?.token));
        element.addEventListener('error', () => fail());
        element.addEventListener('reset', () => { if (active) setProof(undefined); });
        target.appendChild(element);
        ready();
      } else if (config.provider === 'turnstile') {
        await load('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
        if (!active) return;
        if (!window.turnstile) return fail();
        const id = window.turnstile.render(target, {
          sitekey: siteKey, action: scene, callback: solved, retry: 'never',
          size: target.clientWidth < 300 ? 'compact' : 'flexible',
          'error-callback': () => fail(), 'timeout-callback': () => fail('expired'),
          'expired-callback': () => fail('expired'), 'unsupported-callback': () => fail(),
        });
        destroy = () => window.turnstile?.remove(id);
        ready();
      } else if (config.provider === 'geetest') {
        await load('https://static.geetest.com/v4/gt4.js');
        if (!active) return;
        if (!window.initGeetest4) return fail();
        window.initGeetest4({
          captchaId: siteKey, product: 'popup', language: 'zho', protocol: 'https://',
          nativeButton: { width: '100%' }, onError: () => fail(), offlineCb: () => fail(),
        }, widget => {
          if (!active) { widget.destroy(); return; }
          destroy = () => widget.destroy();
          widget.onReady(ready);
          widget.onSuccess(() => solved(widget.getValidate()));
          widget.onError(() => fail());
          widget.onFail(() => { if (active) setProof(undefined); });
          widget.appendTo(target);
        });
      } else fail();
    }
    mount().catch(() => fail());
    return () => {
      active = false;
      window.clearTimeout(timeout);
      destroy?.();
      target.replaceChildren();
    };
  }, [config, scene, setProof]);
  const failed = state !== 'loading' && state !== 'ready';
  return <div className="min-w-0 text-sm" aria-label={name + (english?' verification':' 人机验证')}>
    <div ref={container} hidden={failed} />
    {state === 'loading' && <ReaderLoading compact label={'正在载入 ' + name + '…'} en={'Loading ' + name + '…'}/>}
    {failed && <p role="alert">{name} {state === 'changed' ? t('配置已更新，请刷新页面。') :
      <>{state === 'expired' ? t('验证已过期。') : t('暂时无法验证。')}
        <button type="button" className="underline" onClick={retry}>{t("重新验证")}</button></>}</p>}
  </div>;
}

export function useChallenge(config: PublicChallenge | undefined, scene: Scene, show = true) {
  const [proof, setProof] = useState<Proof>();
  const [attempt, setAttempt] = useState(0);
  const reset = () => { setProof(undefined); setAttempt(n => n + 1); };
  const required = config && config.provider !== 'off';
  useEffect(() => { setProof(undefined); }, [config, scene, show]);
  return {
    proof: required && show ? proof : undefined,
    ready: !required || (show && Boolean(proof)),
    widget: required && show ? <Challenge key={scene + attempt} scene={scene} config={config}
      setProof={setProof} retry={reset} /> : null,
    reset,
  };
}
