'use client';

import { ReaderText, englishText, useReaderLanguage } from './ReaderLanguage';
import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { useReadingPreferences } from './ReadingPreferences';
import { Check, Monitor, Moon, SlidersHorizontal, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

const options = [
  { value: 'system', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
];

export function useThemeOptions() {
  const [ready, setReady] = useState(false);
  const { theme, setTheme } = useTheme();
  useEffect(() => setReady(true), []);
  const active = options.find(o => ready && o.value === theme) ?? options[0];
  return { active, options, setTheme };
}

export default function ThemeSwitcher({ className }: { className?: string }) {
  const { active, options, setTheme } = useThemeOptions();
  const { show } = useReadingPreferences();
  const { english } = useReaderLanguage();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button data-theme-switch="" variant="ghost" size="icon" className={className} aria-label={english ? 'Change theme, current theme ' + englishText(active.label) : '切换主题，当前' + active.label}>
          <active.icon className="h-5 w-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {options.map(({ value, label, icon: Icon }) => (
          <DropdownMenuItem key={value} onSelect={() => setTheme(value)}>
            <Icon className="mr-2 h-4 w-4" /><ReaderText>{label}</ReaderText>
            {active.value === value && <Check className="ml-auto h-4 w-4" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={() => requestAnimationFrame(() => show())} className="mt-1 border-t">
          <SlidersHorizontal className="mr-2 h-4 w-4"/>{english ? 'Reading settings' : '阅读设置'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
