import { z } from 'zod';
import type { CSSProperties } from 'react';
import type { ThemeSettings } from './types';
import { fontNamePattern } from './reader';

export const pageTemplates = ['article', 'docs', 'product'] as const;
export type PageTemplate = (typeof pageTemplates)[number];
export const layoutFields = {
  layout: z.enum(['classic', 'journal', 'compact']).optional(),
  readingWidth: z.number().int().min(560).max(1120).optional(),
  cardRadius: z.number().int().min(0).max(28).optional(),
  cardGap: z.number().int().min(8).max(48).optional(),
};
export const themePackSchema = z
  .object({
    format: z.literal('quillstack-theme'),
    version: z.literal(1),
    layout: layoutFields.layout.unwrap(),
    readingWidth: layoutFields.readingWidth,
    cardRadius: layoutFields.cardRadius,
    cardGap: layoutFields.cardGap,
    bodyFont: z.string().trim().regex(fontNamePattern),
    headlineFont: z.string().trim().regex(fontNamePattern),
    primaryColor: z
      .string()
      .regex(/^#[\da-f]{6}$/i)
      .optional(),
  })
  .strict();
export type ThemePack = z.infer<typeof themePackSchema>;

export function makeThemePack(theme: ThemeSettings): ThemePack {
  const {
    layout = 'classic',
    primaryColor,
    bodyFont,
    headlineFont,
    readingWidth,
    cardRadius,
    cardGap,
  } = theme;
  return themePackSchema.parse({
    format: 'quillstack-theme',
    version: 1,
    layout,
    primaryColor: primaryColor || undefined,
    bodyFont,
    headlineFont,
    readingWidth,
    cardRadius,
    cardGap,
  });
}

export function applyThemePack(previous: ThemeSettings, input: unknown): ThemeSettings {
  const pack = themePackSchema.safeParse(input);
  if (!pack.success) throw new Error('主题包无效，请检查版本、布局、字体名称、颜色和尺寸范围');
  const { layout, bodyFont, headlineFont, primaryColor, readingWidth, cardRadius, cardGap } =
    pack.data;
  const result = {
    ...previous,
    layout,
    bodyFont,
    headlineFont,
    primaryColor,
    readingWidth,
    cardRadius,
    cardGap,
  };
  for (const key of ['primaryColor', 'readingWidth', 'cardRadius', 'cardGap'] as const) {
    if (result[key] === undefined) delete result[key];
  }
  return result;
}

export function readerLayout(theme: ThemeSettings): CSSProperties {
  const px = (value: unknown, min: number, max: number) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
      ? value + 'px'
      : undefined;
  return {
    '--qs-reading-width': px(theme.readingWidth, 560, 1120),
    '--qs-card-radius': px(theme.cardRadius, 0, 28),
    '--qs-card-gap': px(theme.cardGap, 8, 48),
  } as CSSProperties;
}
