import { useRef, useState } from 'react';
import { fontNamePattern, readerFontGroups } from '@/lib/reader';
import { AdminSelect } from './admin-select';

const descriptions: Record<string, string> = {
  'Noto Sans SC': '简体黑体', 'Noto Serif SC': '简体宋体',
  'ZCOOL XiaoWei': '站酷小薇体', 'Ma Shan Zheng': '马善政楷书',
  'system-ui': '系统默认', 'sans-serif': '系统无衬线', serif: '系统衬线', monospace: '系统等宽',
};

function validateFamily(input: HTMLInputElement | null) {
  if (!input) return;
  input.setCustomValidity(fontNamePattern.test(input.value.trim()) ? '' : '请填写字体名称，可使用文字、数字、空格、点、短横线和下划线');
}

export function FontSelect({ name, value, onChange }: {
  name: 'body' | 'headline'; value: string; onChange: (family: string) => void;
}) {
  const label = name === 'body' ? '正文字体' : '标题字体';
  const defaultFamily = name === 'body' ? 'PT Sans' : 'Space Grotesk';
  const families = Object.entries(readerFontGroups).flatMap(([group, fonts]) =>
    Object.keys(fonts).map(family => {
      const detail = family === defaultFamily ? '默认' : descriptions[family];
      return { group, value: family, label: detail ? family + '（' + detail + '）' : family };
    }));
  const [custom, setCustom] = useState(() => !Object.values(readerFontGroups).some(group => Object.hasOwn(group, value)));
  const lastCustom = useRef(custom ? value : '');
  return <div className="font-select">
    <label>{label}
      <AdminSelect aria-label={label} name={custom ? undefined : name} data-jump={name} required={!custom}
        value={custom ? '' : value} options={[...families, { value: '', label: '自定义字体…' }]}
        onValueChange={family => {
          setCustom(!family);
          onChange(family || lastCustom.current);
        }}/>
    </label>
    {custom && <label>自定义{label}
      <input name={name} required maxLength={80} defaultValue={lastCustom.current} spellCheck={false}
        placeholder="输入字体名称，如 Open Sans"
        ref={validateFamily}
        onChange={e => {
          lastCustom.current = e.currentTarget.value;
          validateFamily(e.currentTarget);
        }}
        onBlur={() => {
          if (lastCustom.current.trim() !== value) onChange(lastCustom.current.trim());
        }}/>
    </label>}
  </div>;
}
