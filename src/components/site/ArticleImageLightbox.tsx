'use client';

import { useReaderLanguage } from './ReaderLanguage';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, X, ZoomIn } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

type LightboxImage = {
  src: string;
  alt: string;
};

type ArticleImageLightboxProps = {
  children: ReactNode;
};

type LinkedImageAction = {
  image: HTMLImageElement;
  link: HTMLAnchorElement;
};

const IMAGE_FRAME_RESIZE_DURATION_MS = 320;

export default function ArticleImageLightbox({ children }: ArticleImageLightboxProps) {
  const {english} = useReaderLanguage();
  const contentRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [zoomButtons, setZoomButtons] = useState<HTMLButtonElement[]>([]);
  const [image, setImage] = useState<LightboxImage | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [linkedImageAction, setLinkedImageAction] = useState<LinkedImageAction | null>(null);

  const openLightbox = (img: HTMLImageElement) => {
    setImage({
      src: img.src || img.currentSrc,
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
    const buttons: HTMLButtonElement[] = [];

    content.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      let frame = img.closest<HTMLElement>('.article-image-frame');
      let status = frame?.querySelector<HTMLElement>('.article-image-status') ?? null;
      const imageLink = img.closest<HTMLAnchorElement>('a[href]');

      if (!frame || !status) {
        frame = document.createElement('span');
        status = document.createElement('span');

        const media = img.closest('picture') ?? img;
        const parent = media.parentElement;
        const framedElement =
          parent instanceof HTMLAnchorElement && parent.childElementCount === 1 ? parent : media;

        frame.className = 'article-image-frame';
        frame.dataset.state = 'loading';
        frame.setAttribute('aria-busy', 'true');

        status.className = 'article-image-status';
        status.setAttribute('role', 'status');
        status.textContent = english ? 'Loading image' : '图片加载中';

        framedElement.parentNode?.insertBefore(frame, framedElement);
        frame.append(framedElement, status);
      }

      frame.dataset.hasLink = imageLink ? 'true' : 'false';
      img.dataset.articleImageEnhanced = 'true';
      img.classList.add('article-image-media');
      img.decoding = 'async';

      if (imageLink && !frame.querySelector('[data-article-image-zoom]')) {
        const zoomButton = document.createElement('button');
        zoomButton.type = 'button';
        zoomButton.className = 'article-image-zoom-control';
        zoomButton.dataset.articleImageZoom = 'true';
        zoomButton.setAttribute('aria-label', english ? 'Zoom image' : '放大图片');
        buttons.push(zoomButton);

        const handleZoomButtonClick = (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          openLightbox(img);
        };

        zoomButton.addEventListener('click', handleZoomButtonClick);
        frame.append(zoomButton);
        removeListeners.push(() => {
          zoomButton.removeEventListener('click', handleZoomButtonClick);
          zoomButton.remove();
        });
      }

      if (!imageLink) {
        img.setAttribute('role', 'button');
        img.setAttribute('aria-label', (english ? 'Zoom image' : '放大图片') + (img.alt ? ' ' + img.alt : ''));
        img.tabIndex = 0;
        const zoomFromKeyboard = (event: KeyboardEvent) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          openLightbox(img);
        };
        img.addEventListener('keydown', zoomFromKeyboard);
        removeListeners.push(() => img.removeEventListener('keydown', zoomFromKeyboard));
      }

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
        status.textContent = english ? 'Loading image' : '图片加载中';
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
        status.textContent = english ? 'Unable to load image' : '图片加载失败';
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

    if (buttons.length) setZoomButtons(buttons);
    return () => removeListeners.forEach((removeListener) => removeListener());
  }, [english]);

  useEffect(() => {
    if (!image) {
      return;
    }

    const previousFocus = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeLightbox();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        closeRef.current?.focus({ preventScroll: true });
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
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

    const imageLink = img.closest<HTMLAnchorElement>('a[href]');
    const usesTouchGesture = window.matchMedia('(hover: none), (pointer: coarse)').matches;

    if (imageLink) {
      if (usesTouchGesture) {
        event.preventDefault();
        setLinkedImageAction({ image: img, link: imageLink });
      }

      return;
    }

    event.preventDefault();
    openLightbox(img);
  };

  const closeLinkedImageMenu = () => setLinkedImageAction(null);

  const openLinkedImage = () => {
    const action = linkedImageAction;

    closeLinkedImageMenu();
    action?.link.click();
  };

  const zoomLinkedImage = () => {
    const action = linkedImageAction;

    closeLinkedImageMenu();

    if (action) {
      openLightbox(action.image);
    }
  };

  return (
    <>
      <div
        ref={contentRef}
        className="article-content-images [&_img]:touch-manipulation"
        onClick={handleImageClick}
      >
        {children}
      </div>
      {zoomButtons.map((button, index) => createPortal(
        <ZoomIn className="h-4 w-4" aria-hidden="true" />, button, String(index)
      ))}

      <Sheet
        open={Boolean(linkedImageAction)}
        onOpenChange={(open) => {
          if (!open) {
            closeLinkedImageMenu();
          }
        }}
      >
        {linkedImageAction && (
          <SheetContent
            side="bottom"
            closeLabel={english ? 'Close' : '关闭'}
            className="rounded-t-lg pb-[calc(1.5rem+env(safe-area-inset-bottom))]"
          >
            <SheetHeader className="text-left">
              <SheetTitle>{english ? 'Image actions' : '图片操作'}</SheetTitle>
              <SheetDescription>{english ? 'Choose an action' : '请选择要执行的操作'}</SheetDescription>
            </SheetHeader>
            <div className="grid gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-12 w-full justify-start"
                onClick={openLinkedImage}
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                {english ? 'Open link' : '打开链接'}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-12 w-full justify-start"
                onClick={zoomLinkedImage}
              >
                <ZoomIn className="h-4 w-4" aria-hidden="true" />
                {english ? 'Zoom image' : '放大图片'}
              </Button>
            </div>
            <SheetFooter>
              <Button type="button" variant="ghost" onClick={closeLinkedImageMenu}>
                {english ? 'Cancel' : '取消'}
              </Button>
            </SheetFooter>
          </SheetContent>
        )}
      </Sheet>

      {image && createPortal(
        <div
          className={cn(
            'fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm transition-opacity duration-200 ease-out',
            isOpen ? 'opacity-100' : 'opacity-0'
          )}
          role="dialog"
          aria-modal="true"
          aria-label={image.alt || (english ? 'Image preview' : '图片预览')}
          onClick={closeLightbox}
        >
          <button
            ref={closeRef}
            type="button"
            className={cn(
              'absolute right-4 top-4 z-[62] inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white transition-all duration-200 hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-white/70',
              isOpen ? 'scale-100 opacity-100' : 'scale-95 opacity-0'
            )}
          >
            <X className="h-5 w-5" />
            <span className="sr-only">{english ? 'Close image preview' : '关闭图片预览'}</span>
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
        </div>,
        document.body
      )}
    </>
  );
}
