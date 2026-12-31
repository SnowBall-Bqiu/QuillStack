import { useEffect, useState } from 'react';
import { type Client, errorText } from '../api';
import type { ReaderMetric } from '@/lib/reader-metrics';
import {
  editReaderServiceForm,
  needsRepository,
  readerServicesSchema,
  type ReaderServiceForm,
  type ReaderServices,
} from '@/lib/reader-service-settings';
import { cloudScript } from '@/lib/umami-config';
import { readUmamiCode } from './umami-code';
import { AdminSelect } from './admin-select';

export default function ReaderServiceSettings({
  api,
  value = {},
  onChange,
}: {
  api: Client;
  value?: ReaderServiceForm;
  onChange: (next: ReaderServiceForm) => void;
}) {
  const change = (patch: ReaderServices) => onChange(editReaderServiceForm(value, patch));
  const [importMessage, setImportMessage] = useState('');
  const umami = value.umamiEnabled ?? !!value.umamiWebsiteId;
  const checked = readerServicesSchema.safeParse(value);
  const issues = checked.success ? undefined : checked.error.flatten().fieldErrors;
  function field(key: keyof ReaderServices) {
    const message =
      issues?.[key]?.[0] ??
      (key === 'umamiEnabled' && value.umamiRepair === 'pending'
        ? '请核对原有 Umami 配置，修正字段或选择按当前值修复并保持停用。'
        : '');
    return {
      name: key === 'repository' ? 'githubRepository' : key,
      'aria-invalid': !!message,
      ref: (input: HTMLInputElement | null) => input?.setCustomValidity(message),
    };
  }
  return (
    <>
      <section>
        <h2>互动与 GitHub</h2>
        <label className="inline-field">
          <input
            type="checkbox"
            checked={value.activity !== false}
            onChange={(e) => change({ activity: e.target.checked })}
          />
          首页显示热门文章和最新评论
        </label>
        <small>仅统计已发布文章、允许展示的计数和已通过审核的评论。没有记录时自动隐藏。</small>
        <label>
          静态版评论
          <AdminSelect
            aria-label="静态版评论"
            value={value.comments ?? 'off'}
            onValueChange={(comments) =>
              change({ comments: comments as ReaderServices['comments'] })
            }
            options={[
              { value: 'off', label: '关闭' },
              { value: 'giscus', label: 'Giscus · Discussions' },
              { value: 'utterances', label: 'Utterances · Issues' },
            ]}
          />
        </label>
        <label className="inline-field">
          <input
            type="checkbox"
            checked={!!value.friendIssues}
            onChange={(e) => change({ friendIssues: e.target.checked })}
          />
          显示 GitHub 友链申请入口
        </label>
        {needsRepository(value) && (
          <label>
            GitHub 公开仓库
            <input
              {...field('repository')}
              required
              placeholder="owner/repository"
              value={value.repository ?? ''}
              onChange={(e) => change({ repository: e.target.value.trim() })}
            />
          </label>
        )}
        {value.comments === 'giscus' && (
          <>
            <label>
              仓库 ID
              <input
                {...field('repoId')}
                required
                value={value.repoId ?? ''}
                onChange={(e) => change({ repoId: e.target.value.trim() })}
              />
            </label>
            <div className="pair">
              <label>
                讨论分类
                <input
                  {...field('category')}
                  required
                  value={value.category ?? ''}
                  maxLength={100}
                  onChange={(e) => change({ category: e.target.value })}
                />
              </label>
              <label>
                分类 ID
                <input
                  {...field('categoryId')}
                  required
                  value={value.categoryId ?? ''}
                  onChange={(e) => change({ categoryId: e.target.value.trim() })}
                />
              </label>
            </div>
          </>
        )}
        <label>
          静态版互动服务地址
          <input
            {...field('communityUrl')}
            type="url"
            placeholder="https://cms.example.org"
            value={value.communityUrl ?? ''}
            onChange={(e) => change({ communityUrl: e.target.value.trim() })}
          />
        </label>
        <small>
          留空可纯静态运行。填写后会连接同一批文章的
          CMS，读取热门文章、评论摘要和点赞数，并上报阅读。CMS
          继续使用本站互动。以上字段均会公开，请勿填写密钥。
        </small>
        <label>
          静态版邮件订阅页
          <input
            {...field('newsletterUrl')}
            type="url"
            placeholder="https://cms.example.org/account"
            value={value.newsletterUrl ?? ''}
            onChange={(e) => change({ newsletterUrl: e.target.value.trim() })}
          />
        </label>
        <small>
          填写后静态页脚显示「邮件订阅」。可指向已开启邮件的 CMS 读者账号页，或连接本博客 RSS
          的订阅服务。请勿填写个人确认或退订链接。
        </small>
      </section>
      <section>
        <h2>访问统计与监控</h2>
        <label>
          Google Analytics 衡量 ID
          <input
            {...field('analyticsId')}
            placeholder="G-XXXXXXXXXX"
            value={value.analyticsId ?? ''}
            onChange={(e) => change({ analyticsId: e.target.value.trim().toUpperCase() })}
          />
        </label>
        <small>留空关闭。开启后需读者同意才加载统计脚本。</small>
        <label className="inline-field">
          <input
            type="checkbox"
            {...field('umamiEnabled')}
            checked={umami}
            onChange={(e) => {
              setImportMessage('');
              change({ umamiEnabled: e.target.checked });
            }}
          />
          启用 Umami 访问统计
        </label>
        {value.umamiRepair && (
          <small role="alert">
            原有 Umami
            配置无效，统计已暂停。无法识别的字段已留空，请核对脚本地址、接收地址和域名限制后再保存。
            {value.umamiRepair === 'pending' && (
              <button type="button" onClick={() => change({ umamiEnabled: false })}>
                按当前值修复并保持停用
              </button>
            )}
          </small>
        )}
        {(umami || value.umamiRepair) && (
          <>
            <label>
              Umami 网站 ID
              <input
                {...field('umamiWebsiteId')}
                required={umami}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                value={value.umamiWebsiteId ?? ''}
                onPaste={(event) => {
                  const text = event.clipboardData.getData('text/plain');
                  if (!text.trim().startsWith('<')) return;
                  event.preventDefault();
                  const parsed = readUmamiCode(text);
                  if (!parsed) {
                    setImportMessage('未识别跟踪代码。请粘贴完整的空 script 标签，或手动填写。');
                    return;
                  }
                  change(parsed);
                  setImportMessage(
                    value.umamiDomains && parsed.umamiDomains === undefined
                      ? '已提取配置，并保留原有域名限制。请核对脚本来源和域名后保存。'
                      : '已提取配置，请核对脚本来源后保存。',
                  );
                }}
                onChange={(e) => {
                  setImportMessage('');
                  change({ umamiWebsiteId: e.target.value.trim() });
                }}
              />
            </label>
            <small>
              使用 Umami Cloud 只需填写网站 ID。也可在此粘贴跟踪代码，提取网站
              ID、脚本地址、接收地址、域名和标签。其余属性不导入。
            </small>
            {importMessage && <small role="status">{importMessage}</small>}
            <label>
              Umami 脚本地址
              <input
                {...field('umamiScriptUrl')}
                value={value.umamiScriptUrl ?? ''}
                placeholder={cloudScript}
                onChange={(e) => change({ umamiScriptUrl: e.target.value.trim() })}
              />
            </label>
            <small>
              留空使用云版。自托管填完整脚本地址，例如
              https://stats.example.org/script.js，或同源路径。仅使用可信脚本。
            </small>
            <label>
              Umami 接收地址
              <input
                {...field('umamiHostUrl')}
                placeholder="默认由脚本决定"
                value={value.umamiHostUrl ?? ''}
                onChange={(e) => change({ umamiHostUrl: e.target.value.trim() })}
              />
            </label>
            <small>
              仅需单独指定接收服务时填写根地址或代理前缀，例如 /stats。请勿附加 /api/send。
            </small>
            <label>
              允许统计的域名
              <input
                {...field('umamiDomains')}
                placeholder="example.org,www.example.org"
                value={value.umamiDomains ?? ''}
                onChange={(e) => {
                  setImportMessage('');
                  change({ umamiDomains: e.target.value });
                }}
              />
            </label>
            <small>用英文逗号分隔，留空允许全部域名。建议只填正式站点，排除预览流量。</small>
            <label>
              Umami 标签
              <input
                {...field('umamiTag')}
                value={value.umamiTag ?? ''}
                placeholder="例如 blog"
                maxLength={50}
                onChange={(e) => change({ umamiTag: e.target.value.trim() })}
              />
            </label>
            <label className="inline-field">
              <input
                type="checkbox"
                checked={!!value.umamiEvents}
                onChange={(e) => change({ umamiEvents: e.target.checked })}
              />
              同时统计复制、分享、导出和音视频播放操作
            </label>
            <small>
              统计仅在读者同意后启用。操作只记录类型，不发送复制内容。配置会随站点公开，请勿填写令牌、密码或管理
              API 密钥。
            </small>
          </>
        )}
        <label>
          性能与错误监控
          <AdminSelect
            aria-label="性能与错误监控"
            value={value.monitor ?? 'off'}
            onValueChange={(monitor) =>
              change({
                monitor: monitor as ReaderServices['monitor'],
                ...(monitor === 'report' && !value.reportPath
                  ? { reportPath: '/api/metrics' }
                  : {}),
              })
            }
            options={[
              { value: 'off', label: '关闭' },
              { value: 'local', label: '仅在浏览器记录' },
              { value: 'report', label: '上报到同源接收端' },
            ]}
          />
        </label>
        {value.monitor === 'report' && (
          <label>
            接收路径
            <input
              {...field('reportPath')}
              required
              placeholder="/api/metrics"
              value={value.reportPath ?? ''}
              onChange={(e) => change({ reportPath: e.target.value.trim() })}
            />
          </label>
        )}
        {value.monitor === 'report' && (
          <>
            <small>
              仅在读者同意后发送。CMS 同域部署可用
              /api/metrics，纯静态托管需将接收路径转发至自有服务。
            </small>
            {value.reportPath === '/api/metrics' && <Diagnostics api={api} />}
          </>
        )}
      </section>
    </>
  );
}

type Report = ReaderMetric & { at: number };
const names: Record<ReaderMetric['name'], string> = {
  load_ms: '页面加载',
  ttfb_ms: '首字节',
  lcp_ms: '最大内容绘制',
  cls_milli: '布局偏移',
  interaction_ms: '最长交互',
  error: '脚本错误',
  resource_error: '资源加载失败',
  rejection: '未处理的异步错误',
};

function Diagnostics({ api }: { api: Client }) {
  const [open, setOpen] = useState(false);
  const [samples, setSamples] = useState<Report[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const data = await api.get<Report[]>('/api/admin/metrics', controller.signal);
        if (!controller.signal.aborted) {
          setSamples(data);
          setError('');
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(errorText(error));
      }
    }
    void refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, open]);

  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>近期性能与错误</summary>
      <small>
        仅保留当前服务进程最近 256 条记录，展开后每 10 秒刷新。读者端上报的数据仅供参考。
      </small>
      {error ? (
        <p role="alert">{error}</p>
      ) : !samples ? (
        <p role="status">正在加载记录…</p>
      ) : !samples.length ? (
        <p>暂无样本。请先保存监控设置。</p>
      ) : (
        <div style={{ overflow: 'auto', maxHeight: 320 }}>
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>页面类型</th>
                <th>指标</th>
                <th>数值</th>
              </tr>
            </thead>
            <tbody>
              {samples.map((sample, i) => (
                <tr key={i}>
                  <td>{new Date(sample.at * 1000).toLocaleString()}</td>
                  <td>{sample.page}</td>
                  <td>{names[sample.name]}</td>
                  <td>
                    {sample.name === 'cls_milli'
                      ? (sample.value / 1000).toFixed(3)
                      : sample.name.endsWith('_ms')
                        ? sample.value + ' ms'
                        : sample.value + ' 次'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
