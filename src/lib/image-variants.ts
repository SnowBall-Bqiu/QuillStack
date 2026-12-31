import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Article } from './types';

export type ImageVariants = NonNullable<Article['imageVariants']>;
export interface ArticleImages {
  cover?: ImageVariants[string];
  inline?: ImageVariants;
}

export const imageManifestPath = () => path.join(process.cwd(), '_qs', 'images.json');

export async function readImageManifest(): Promise<Record<string, ArticleImages>> {
  // Runtime images are generated from the current source. A previous static
  // manifest could otherwise refer to replaced files or removed variants.
  if (process.env.QS_NEXT_MODE === 'isr') return {};
  try {
    return JSON.parse(await readFile(imageManifestPath(), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

export function coverFields(cover: ArticleImages['cover']) {
  return cover
    ? { imageSrcSet: cover.srcSet, imageWidth: cover.width, imageHeight: cover.height }
    : {};
}
