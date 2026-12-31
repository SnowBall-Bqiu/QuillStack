'use client';

import { type ReactNode, useState } from 'react';
import Image from 'next/image';
import { ImageRenderer, OriginalImage, type CoverProps } from './CoverImage';

function RuntimeImage(props: CoverProps) {
  const [failed, setFailed] = useState('');
  const { src, alt, priority, className, sizes } = props;
  const remote = /^https:\/\/(?:placehold\.co|images\.unsplash\.com|picsum\.photos)\//i;
  const local = /^\/(?!\/|_next\/)[^\\?#]+\.(?:png|jpe?g|webp|avif)$/i;
  if (failed === src || !(local.test(src) || remote.test(src))) return <OriginalImage {...props} />;
  return (
    <Image
      src={src}
      alt={alt}
      fill
      priority={priority}
      className={className}
      sizes={sizes}
      data-ai-hint={props.hint}
      onError={() => setFailed(src)}
    />
  );
}

export default function NextPictures({ children }: { children: ReactNode }) {
  return <ImageRenderer.Provider value={RuntimeImage}>{children}</ImageRenderer.Provider>;
}
