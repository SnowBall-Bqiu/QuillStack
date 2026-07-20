'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

type LightboxImage = {
  src: string;
  alt: string;
};

type ArticleImageLightboxProps = {
  children: ReactNode;
};

type PendingTouchTap = {
  image: HTMLImageElement;
  tappedAt: number;
  navigationTimer: number;
};

const IMAGE_FRAME_RESIZE_DURATION_MS = 320;
const TOUCH_DOUBLE_TAP_DELAY_MS = 360;

export default function ArticleImageLightbox({ children }: ArticleImageLightboxProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const pendingTouchTapRef = useRef<PendingTouchTap | null>(null);
  const [image, setImage] = useState<LightboxImage | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  const clearPendingTouchTap = () => {
    const pendingTap = pendingTouchTapRef.current;

    if (pendingTap) {
      window.clearTimeout(pendingTap.navigationTimer);
      pendingTouchTapRef.current = null;
    }
  };

  const openLightbox = (img: HTMLImageElement) => {
    clearPendingTouchTap();
    setImage({
      src: img.currentSrc || img.src,
      alt: img.alt || '',
    });
    window.requestAnimationFrame(() => setIsOpen(true));
  };

  const closeLightbox = () => {
    setIsOpen(false);
    window.setTimeout(() => setImage(null), 180);
  };

  useEffect(() => {
    const content = contentRef.current;

    if (!content) {
      return;
    }

    const removeListeners: Array<() => void> = [];

    content.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      let frame = img.closest<HTMLElement>('.article-image-frame');
      let status = frame?.querySelector<HTMLElement>('.article-image-status') ?? null;

      if (!frame || !status) {
        frame = document.createElement('span');
        status = document.createElement('span');

        const parent = img.parentElement;
        const framedElement =
          parent instanceof HTMLAnchorElement && parent.childElementCount === 1 ? parent : img;

        frame.className = 'article-image-frame';
        frame.dataset.state = 'loading';
        frame.setAttribute('aria-busy', 'true');

        status.className = 'article-image-status';
        status.setAttribute('role', 'status');
        status.textContent = '图片加载中';

        framedElement.parentNode?.insertBefore(frame, framedElement);
        frame.append(framedElement, status);
      }

      img.dataset.articleImageEnhanced = 'true';
      img.classList.add('article-image-media');
      img.decoding = 'async';

      if (!img.hasAttribute('loading')) {
        img.loading = 'lazy';
      }

      const width = Number(img.getAttribute('width'));
      const height = Number(img.getAttribute('height'));

      if (width > 0 && height > 0) {
        frame.style.setProperty('--article-image-aspect-ratio', `${width} / ${height}`);
      }

      if (width > 0) {
        frame.style.setProperty('--article-image-rendered-width', `${width}px`);
      }

      let firstAnimationFrame: number | null = null;
      let secondAnimationFrame: number | null = null;
      let revealTimer: number | null = null;

      const clearRevealTransition = () => {
        if (firstAnimationFrame !== null) {
          window.cancelAnimationFrame(firstAnimationFrame);
          firstAnimationFrame = null;
        }

        if (secondAnimationFrame !== null) {
          window.cancelAnimationFrame(secondAnimationFrame);
          secondAnimationFrame = null;
        }

        if (revealTimer !== null) {
          window.clearTimeout(revealTimer);
          revealTimer = null;
        }
      };

      const applyLoadedDimensions = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          frame.style.setProperty(
            '--article-image-aspect-ratio',
            `${img.naturalWidth} / ${img.naturalHeight}`
          );
          frame.style.setProperty(
            '--article-image-rendered-width',
            `${width > 0 ? width : img.naturalWidth}px`
          );
        }
      };

      const finishReveal = () => {
        frame.dataset.state = 'loaded';
        frame.setAttribute('aria-busy', 'false');
        status.textContent = '';
        revealTimer = null;
      };

      const handleLoad = () => {
        clearRevealTransition();

        if (frame.dataset.state === 'loaded') {
          applyLoadedDimensions();
          return;
        }

        const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        if (prefersReducedMotion) {
          applyLoadedDimensions();
          finishReveal();
          return;
        }

        frame.dataset.state = 'loading';
        frame.setAttribute('aria-busy', 'true');
        status.textContent = '图片加载中';
        firstAnimationFrame = window.requestAnimationFrame(() => {
          firstAnimationFrame = null;
          secondAnimationFrame = window.requestAnimationFrame(() => {
            secondAnimationFrame = null;
            applyLoadedDimensions();
            frame.dataset.state = 'sizing';
            revealTimer = window.setTimeout(finishReveal, IMAGE_FRAME_RESIZE_DURATION_MS);
          });
        });
      };

      const handleError = () => {
        clearRevealTransition();
        frame.dataset.state = 'error';
        frame.setAttribute('aria-busy', 'false');
        status.textContent = '图片加载失败';
      };

      img.addEventListener('load', handleLoad);
      img.addEventListener('error', handleError);
      removeListeners.push(() => {
        clearRevealTransition();
        img.removeEventListener('load', handleLoad);
        img.removeEventListener('error', handleError);
      });

      if (img.complete) {
        if (img.naturalWidth > 0) {
          handleLoad();
        } else {
          handleError();
        }
      }
    });

    return () => removeListeners.forEach((removeListener) => removeListener());
  }, []);

  useEffect(() => {
    return () => clearPendingTouchTap();
  }, []);

  useEffect(() => {
    if (!image) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeLightbox();
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [image]);

  const handleImageClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;

    if (!(target instanceof Element)) {
      return;
    }

    const img = target.closest<HTMLImageElement>('img');

    if (!img || !event.currentTarget.contains(img)) {
      return;
    }

    const usesTouchGesture = window.matchMedia('(hover: none), (pointer: coarse)').matches;

    if (!usesTouchGesture) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
        return;
      }

      event.preventDefault();
      openLightbox(img);
      return;
    }

    event.preventDefault();

    const tappedAt = window.performance.now();
    const pendingTap = pendingTouchTapRef.current;

    if (
      pendingTap &&
      pendingTap.image === img &&
      tappedAt - pendingTap.tappedAt <= TOUCH_DOUBLE_TAP_DELAY_MS
    ) {
      openLightbox(img);
      return;
    }

    clearPendingTouchTap();

    const imageLink = img.closest<HTMLAnchorElement>('a[href]');
    let navigationTimer = 0;
    navigationTimer = window.setTimeout(() => {
      if (pendingTouchTapRef.current?.navigationTimer !== navigationTimer) {
        return;
      }

      pendingTouchTapRef.current = null;

      if (!imageLink) {
        return;
      }

      if (imageLink.target && imageLink.target !== '_self') {
        window.open(imageLink.href, imageLink.target, 'noopener,noreferrer');
      } else {
        window.location.assign(imageLink.href);
      }
    }, TOUCH_DOUBLE_TAP_DELAY_MS);

    pendingTouchTapRef.current = {
      image: img,
      tappedAt,
      navigationTimer,
    };
  };

  return (
    <>
      <div
        ref={contentRef}
        className="article-content-images [&_img]:cursor-zoom-in [&_img]:touch-manipulation"
        onClick={handleImageClick}
      >
        {children}
      </div>

      {image && (
        <div
          className={cn(
            'fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm transition-opacity duration-200 ease-out',
            isOpen ? 'opacity-100' : 'opacity-0'
          )}
          role="dialog"
          aria-modal="true"
          onClick={closeLightbox}
        >
          <button
            type="button"
            className={cn(
              'absolute right-4 top-4 z-[62] inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white transition-all duration-200 hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-white/70',
              isOpen ? 'scale-100 opacity-100' : 'scale-95 opacity-0'
            )}
            onClick={closeLightbox}
          >
            <X className="h-5 w-5" />
            <span className="sr-only">关闭图片预览</span>
          </button>

          <img
            src={image.src}
            alt={image.alt}
            className={cn(
              'relative z-[61] max-h-[90vh] max-w-[94vw] rounded-lg object-contain shadow-2xl transition-all duration-200 ease-out',
              isOpen ? 'scale-100 opacity-100' : 'scale-95 opacity-0'
            )}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={closeLightbox}
          />
        </div>
      )}
    </>
  );
}
