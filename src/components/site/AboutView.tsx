import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import type { SiteSettings } from '@/lib/types';
import { readerIdentity } from '@/lib/reader-locale';
import SiteHero from './SiteHero';

interface Props {
  settings: SiteSettings;
  content: string;
  sanitize?: (html: string) => string;
}

export default function AboutView({ settings, content, sanitize }: Props) {
  const english = readerIdentity(settings, 'en');
  const fallback = [settings.header.bio, settings.siteDescription].filter(Boolean).join('\n\n');
  return (
    <>
      <SiteHero settings={settings} title={'关于 ' + settings.author.name} description={settings.siteTitle}
        englishTitle={'About ' + english.author} englishDescription={english.title} size="medium" />
      <article className="relative mx-auto max-w-3xl px-4">
        <div className="rounded-xl border bg-card p-6 shadow-lg md:p-10">
          <MarkdownRenderer content={content || fallback} sanitize={sanitize} />
        </div>
      </article>
    </>
  );
}
