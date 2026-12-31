export type ReadingPreferences = {
  fontSize: number;
  lineHeight: number;
  color: string;
  mode: 'default' | 'paper' | 'contrast';
  code: 'default' | 'day' | 'night' | 'system';
  numbers: boolean;
  contents: 'bottom' | 'left';
};

export const readingDefaults: ReadingPreferences = {
  fontSize: 16,
  lineHeight: 1.75,
  color: '',
  mode: 'default',
  code: 'default',
  numbers: false,
  contents: 'bottom',
};

export const readingStorage = 'qs.reading.v1';
export const readingInputs = {
  fontSize: { min: 14, max: 26, step: 1 },
  lineHeight: { min: 1.4, max: 2.5, step: 0.05 },
};
const { fontSize, lineHeight } = readingInputs;
const lineSteps = 1 / lineHeight.step;

// A native fragment jump can happen before React starts. Restore only the
// two numeric values that affect text flow, using the same bounds as the UI.
export const readingLayoutScript = `try {
  const {fontSize:f,lineHeight:h}=JSON.parse(localStorage.getItem("${readingStorage}")||"{}");
  const css=document.documentElement.style;
  if(Number.isInteger(f)&&f>=${fontSize.min}&&f<=${fontSize.max})css.setProperty("--qs-font-size",f/16+"rem");
  if(typeof h==="number"&&h>=${lineHeight.min}&&h<=${lineHeight.max})css.setProperty("--qs-line-height",String(Math.round(h*${lineSteps})/${lineSteps}));
}catch{}`;

// Storage belongs to the reader. Never import arbitrary CSS or overwrite site data.
export function readPreferences(raw: string | null): ReadingPreferences {
  try {
    const value = JSON.parse(raw || '{}');
    const defaults = readingDefaults;
    return {
      fontSize:
        Number.isInteger(value.fontSize) &&
        value.fontSize >= fontSize.min &&
        value.fontSize <= fontSize.max
          ? value.fontSize
          : defaults.fontSize,
      lineHeight:
        typeof value.lineHeight === 'number' &&
        value.lineHeight >= lineHeight.min &&
        value.lineHeight <= lineHeight.max
          ? Math.round(value.lineHeight * lineSteps) / lineSteps
          : defaults.lineHeight,
      color:
        typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color) ? value.color : '',
      mode: value.mode === 'contrast' || value.mode === 'paper' ? value.mode : defaults.mode,
      code: ['day', 'night', 'system'].includes(value.code) ? value.code : defaults.code,
      numbers: value.numbers === true,
      contents: value.contents === 'left' ? 'left' : defaults.contents,
    };
  } catch {
    return readingDefaults;
  }
}

export function lineNumbers(text: string) {
  const lines = text.split('\n').length - Number(text.endsWith('\n'));
  return Array.from({ length: lines }, (_, i) => i + 1).join('\n');
}
