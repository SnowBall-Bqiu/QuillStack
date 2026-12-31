'use client';

import {
  createContext,
  startTransition,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { PrivacyOptions, TelemetryProvider } from './Telemetry';
import type { ReaderServices } from '@/lib/types';
import { SlidersHorizontal } from 'lucide-react';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { accentRules } from '@/lib/reader-appearance';
import {
  readPreferences,
  readingDefaults,
  readingInputs,
  readingStorage as key,
  type ReadingPreferences,
} from '@/lib/reading-preferences';
import { useReaderLanguage } from './ReaderLanguage';

const useReaderLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function applyAppearance(value: ReadingPreferences) {
  const root = document.documentElement;
  root.dataset.qsReading = value.mode;
  root.dataset.qsCode = value.code;
  root.toggleAttribute('data-qs-lines', value.numbers);
  root.style.setProperty('--qs-font-size', value.fontSize / 16 + 'rem');
  root.style.setProperty('--qs-line-height', String(value.lineHeight));
}

const Preferences = createContext<{
  value: ReadingPreferences;
  show: (trigger?: HTMLElement) => void;
}>({
  value: readingDefaults,
  show: () => {},
});
export const useReadingPreferences = () => useContext(Preferences);

export function ReadingOptions() {
  const { show } = useReadingPreferences();
  const { english } = useReaderLanguage();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="gap-2 px-2 print:hidden"
      aria-haspopup="dialog"
      data-requires-script=""
      onClick={(event) => show(event.currentTarget)}
    >
      <SlidersHorizontal size={15} aria-hidden />
      {english ? 'Reading settings' : '阅读设置'}
    </Button>
  );
}

export default function ReadingProvider({
  children,
  config,
}: {
  children: ReactNode;
  config?: ReaderServices;
}) {
  const [value, setValue] = useState(readingDefaults);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const { english } = useReaderLanguage();
  const label = (zh: string, en: string) => (english ? en : zh);

  useReaderLayoutEffect(() => {
    const root = document.documentElement;
    let initial = readingDefaults;
    try {
      initial = readPreferences(localStorage.getItem(key));
    } catch {
      /* Private window */
    }
    // CMS content can arrive after the native fragment jump. Apply the saved
    // layout before MarkdownBody's effect locates the destination heading.
    applyAppearance(initial);
    startTransition(() => setValue(initial));
    function sync(event: StorageEvent) {
      if (event.key !== key && event.key !== null) return;
      const next = readPreferences(event.newValue);
      applyAppearance(next);
      setValue(next);
    }
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('storage', sync);
      delete root.dataset.qsReading;
      delete root.dataset.qsCode;
      root.removeAttribute('data-qs-lines');
      root.style.removeProperty('--qs-font-size');
      root.style.removeProperty('--qs-line-height');
    };
  }, []);

  function change(patch: Partial<ReadingPreferences>) {
    const next = { ...value, ...patch };
    applyAppearance(next);
    setValue(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Keep in memory */
    }
  }

  return (
    <TelemetryProvider config={config}>
      <Preferences.Provider
        value={{
          value,
          show: (element) => {
            trigger.current = element ?? document.querySelector<HTMLElement>('[data-theme-switch]');
            setOpen(true);
          },
        }}
      >
        {value.color && <style>{accentRules(value.color)}</style>}
        {children}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent
            closeLabel={label('关闭', 'Close')}
            aria-describedby={undefined}
            className="reading-settings w-full overflow-y-auto sm:max-w-sm"
            onCloseAutoFocus={(event) => {
              if (trigger.current?.isConnected) {
                event.preventDefault();
                trigger.current.focus();
              }
            }}
          >
            <SheetTitle>{label('阅读设置', 'Reading settings')}</SheetTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {label('偏好仅保存在此浏览器。', 'Saved in this browser only.')}
            </p>
            <div className="mt-7 space-y-5 text-sm">
              <label>
                {label('正文字号', 'Font size')} <span aria-hidden="true">{value.fontSize} px</span>
                <input
                  type="range"
                  {...readingInputs.fontSize}
                  value={value.fontSize}
                  aria-valuetext={value.fontSize + ' px'}
                  onChange={(e) => change({ fontSize: e.target.valueAsNumber })}
                />
              </label>
              <label>
                {label('行距', 'Line height')}{' '}
                <span aria-hidden="true">{value.lineHeight.toFixed(2)}</span>
                <input
                  type="range"
                  {...readingInputs.lineHeight}
                  value={value.lineHeight}
                  onChange={(e) => change({ lineHeight: e.target.valueAsNumber })}
                />
              </label>
              <label>
                {label('阅读模式', 'Reading mode')}
                <select
                  value={value.mode}
                  onChange={(e) => change({ mode: e.target.value as ReadingPreferences['mode'] })}
                >
                  <option value="default">{label('默认', 'Default')}</option>
                  <option value="paper">{label('护眼暖色', 'Warm paper')}</option>
                  <option value="contrast">{label('高对比度', 'High contrast')}</option>
                </select>
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label>
                  {label('强调色', 'Accent')}
                  <input
                    type="color"
                    value={value.color || '#f6b055'}
                    onChange={(e) => change({ color: e.target.value })}
                  />
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => change({ color: '' })}
                  disabled={!value.color}
                >
                  {label('使用站点配色', 'Site color')}
                </Button>
              </div>
              <label>
                {label('代码主题', 'Code theme')}
                <select
                  value={value.code}
                  onChange={(e) => change({ code: e.target.value as ReadingPreferences['code'] })}
                >
                  <option value="default">{label('经典', 'Classic')}</option>
                  <option value="system">{label('跟随明暗主题', 'Match appearance')}</option>
                  <option value="day">{label('白昼', 'Daylight')}</option>
                  <option value="night">{label('夜幕', 'Midnight')}</option>
                </select>
              </label>
              <label>
                {label('显示代码行号', 'Show line numbers')}
                <input
                  type="checkbox"
                  checked={value.numbers}
                  onChange={(e) => change({ numbers: e.target.checked })}
                />
              </label>
              <label>
                {label('移动端目录', 'Mobile contents')}
                <select
                  value={value.contents}
                  onChange={(e) =>
                    change({ contents: e.target.value as ReadingPreferences['contents'] })
                  }
                >
                  <option value="bottom">{label('底部弹出', 'Bottom sheet')}</option>
                  <option value="left">{label('左侧展开', 'Side panel')}</option>
                </select>
              </label>
              <PrivacyOptions />
              <Button variant="outline" className="w-full" onClick={() => change(readingDefaults)}>
                {label('恢复默认设置', 'Reset to defaults')}
              </Button>
            </div>
          </SheetContent>
        </Sheet>
      </Preferences.Provider>
    </TelemetryProvider>
  );
}
