import { useLayoutEffect, useRef, useState } from 'react';
import { Download, LayoutTemplate, Upload } from 'lucide-react';
import { applyThemePack, makeThemePack } from '@/lib/theme-pack';
import type { ThemeSettings } from '@/lib/types';

const options = [
  ['classic', '经典', '横向图文，保留原版布局'],
  ['journal', '杂志', '双栏封面，突出图片和标题'],
  ['compact', '紧凑', '小图列表，适合快速浏览'],
] as const;
const controls = [
  ['readingWidth', '阅读栏宽度', 560, 1120],
  ['cardRadius', '卡片圆角', 0, 28],
  ['cardGap', '列表间距', 8, 48],
] as const;

export function LayoutSettings({
  theme,
  onChange,
}: {
  theme: ThemeSettings;
  onChange: (theme: ThemeSettings) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const readId = useRef(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  // A late file read must not replace a newer selection or edits to the
  // theme, including season settings which the imported file doesn't own.
  useLayoutEffect(() => {
    readId.current++;
  }, [theme]);
  function feedback(value: string) {
    setMessage(value);
    setError('');
  }
  function download() {
    try {
      const file = new Blob([JSON.stringify(makeThemePack(theme), null, 2) + '\n'], {
        type: 'application/json',
      });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = 'quillstack-' + (theme.layout || 'classic') + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      feedback('已生成当前外观的主题包。');
    } catch {
      setError('请先检查字体、强调色和尺寸。');
    }
  }
  async function upload(file?: File) {
    if (!file) return;
    const id = ++readId.current;
    const current = () =>
      id === readId.current && input.current && !input.current.matches(':disabled');
    try {
      if (file.size > 16384) throw Error('文件过大');
      const source = await file.text();
      if (!current()) return;
      const next = applyThemePack(theme, JSON.parse(source));
      onChange(next);
      feedback('主题已读入，保存站点设置后生效。');
    } catch {
      if (!current()) return;
      setError('无法导入。请选择有效的 QuillStack JSON 主题包，检查版本、字体、颜色与尺寸。');
    }
  }
  return (
    <section className="layout-settings">
      <h2>
        <LayoutTemplate size={17} />
        页面布局
      </h2>
      <div className="layout-options" role="group" aria-label="外观模板">
        {options.map(([value, title, description]) => (
          <button
            key={value}
            type="button"
            aria-pressed={(theme.layout ?? 'classic') === value}
            onClick={() => onChange({ ...theme, layout: value })}
          >
            <span aria-hidden="true" className={'layout-sample layout-' + value}>
              <i />
              <i />
              <i />
              <i />
            </span>
            <strong>{title}</strong>
            <small>{description}</small>
          </button>
        ))}
      </div>
      <div className="layout-sizes">
        {controls.map(([key, label, min, max]) => (
          <label key={key}>
            {label}（px）
            <input
              type="number"
              value={theme[key] ?? ''}
              min={min}
              max={max}
              step={1}
              placeholder={min + '–' + max}
              onChange={(e) =>
                onChange({
                  ...theme,
                  [key]: e.target.value === '' ? undefined : e.target.valueAsNumber,
                })
              }
            />
          </label>
        ))}
      </div>
      <div className="layout-actions">
        <input
          ref={input}
          type="file"
          hidden
          accept=".json,application/json"
          aria-label="主题文件"
          onChange={(e) => {
            e.stopPropagation();
            void upload(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <button type="button" className="outline" onClick={() => input.current?.click()}>
          <Upload size={15} />
          导入主题
        </button>
        <button type="button" className="outline" onClick={download}>
          <Download size={15} />
          导出主题
        </button>
      </div>
      <small>
        尺寸留空使用模板默认值。主题包只包含布局、字体、强调色和尺寸，保留本站的标识与四季设置。
      </small>
      {error ? <p role="alert">{error}</p> : message && <p role="status">{message}</p>}
    </section>
  );
}
