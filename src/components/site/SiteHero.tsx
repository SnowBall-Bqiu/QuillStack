'use client';

import { ReaderText, useReaderLanguage } from './ReaderLanguage';
import type { SiteSettings } from '@/lib/types';
import { cn } from '@/lib/utils';
import { highImagePriority } from './ImagePriority';

type SiteHeroProps = {
  settings?: SiteSettings;
  title?: string;
  englishTitle?: string;
  englishDescription?: string;
  description?: string;
  size?: 'large' | 'medium';
  headingAs?: 'h1' | 'p';
};

export default function SiteHero({ settings, title, description, englishTitle, englishDescription, size = 'large', headingAs: Heading = 'h1' }: SiteHeroProps) {
  const { english } = useReaderLanguage();
  const header = settings?.header;
  const season = settings?.theme.season;
  const covers = settings?.theme.seasons;
  const seasonalCover = season === 'auto'
    ? Object.values(covers ?? {}).some(value => value?.heroImageUrl)
    : season && season !== 'default' && covers?.[season]?.heroImageUrl;
  const hero = header?.heroImageUrl || 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?w=1200&auto=format&fit=crop';
  
  const displayTitle = title || header?.title || '';
  const displayDescription = description || header?.bio || '';

  const sizeClasses = {
    large: {
      container: 'h-[80vh]',
      avatar: 'h-32 w-32',
      title: 'text-4xl md:text-5xl',
      bio: 'text-lg',
    },
    medium: {
      container: 'h-[40vh] xl:py-[52px]',
      avatar: 'h-24 w-24',
      title: 'text-3xl md:text-4xl',
      bio: 'text-base',
    },
  };
  const currentSize = sizeClasses[size];

  return (
      <div data-site-hero={size} className={cn("relative w-full min-h-fit flex items-center justify-center text-center text-white bg-card -mb-12 py-16", currentSize.container)}>
        {seasonalCover ? <div role="img" aria-label={header?.heroImageHint || (english ? 'Cover' : '封面')}
          className="absolute inset-0 bg-cover bg-center"
          style={{ backgroundImage: 'var(--reader-hero, url(' + JSON.stringify(hero) + '))' }}
        /> : <img
          src={hero}
          alt={header?.heroImageHint || 'Hero Image'}
          data-ai-hint={header?.heroImageHint}
          className="absolute inset-0 size-full object-cover"
          sizes="100vw"
          {...highImagePriority}
        />}
        <div className="absolute inset-0 bg-black/50" />
        
        <div className="relative z-10 flex min-w-0 max-w-full flex-col items-center px-4 [overflow-wrap:anywhere]">
            <div className={cn("relative rounded-full border-4 border-background bg-background shrink-0 overflow-hidden shadow-lg mb-4", currentSize.avatar)}>
                <img
                    src={header?.avatarUrl || 'https://api.dicebear.com/7.x/shapes/svg?seed=default&backgroundColor=b6e3f4'}
                    alt={header?.avatarHint || 'Avatar'}
                    data-ai-hint={header?.avatarHint}
                    sizes="128px"
                    className="absolute inset-0 size-full object-cover"
                />
            </div>
            <Heading className={cn("font-headline font-bold tracking-tight", currentSize.title)} suppressHydrationWarning>
              <ReaderText en={englishTitle} field={title ? undefined : "heroTitle"}>{displayTitle}</ReaderText>
            </Heading>
            <p className={cn("mt-2 text-white/80 max-w-xl", currentSize.bio)} suppressHydrationWarning><ReaderText en={englishDescription} field={description ? undefined : "bio"}>{displayDescription}</ReaderText></p>
        </div>
      </div>
  );
}
