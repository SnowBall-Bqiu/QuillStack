import { readerIdentity, sectionTitle } from '@/lib/reader-locale';
import FriendsView from '@/components/site/FriendsView';
import type { Metadata } from 'next';
import { getFriendLinks, getSiteSettings } from '@/lib/data';
import { getSiteUrl, buildUrl, pageAlternates, truncateDescription } from '@/lib/seo';
import type { FriendLinkSettings } from '@/lib/types';

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSiteSettings();
  const siteUrl = getSiteUrl(settings);
  const friendData: FriendLinkSettings = await getFriendLinks();

  const identity = readerIdentity(settings);
  const label = sectionTitle(settings.i18n, '/friends')!;
  const title = label + ' | ' + identity.title;
  const description = truncateDescription(friendData.description);

  return {
    title: label,
    description,
    keywords: [...(settings.seo?.keywords || []), ...(identity.language === 'en' ? ['Friends', 'Partners'] : ['友链', '友情链接', '合作伙伴'])],
    alternates: pageAlternates(settings, '/friends'),
    openGraph: {
      title,
      description,
      url: buildUrl(siteUrl, '/friends'),
      type: 'website',
      images: [
        {
          url: `${siteUrl}/og/home.jpg`,
          width: 1200,
          height: 630,
          alt: label,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [`${siteUrl}/og/home.jpg`],
      creator: settings.seo?.twitterHandle,
    },
  };
}

export default async function FriendsPage() {
  const settings = await getSiteSettings();
  const friendData: FriendLinkSettings = await getFriendLinks();

  return <FriendsView settings={settings} friendData={friendData} />;
}
