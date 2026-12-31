import type { InteractionRule } from '../api';
import { access, inherit } from './rules';
import { AdminSelect } from '../admin/admin-select';

const features = { likes: '点赞', comments: '评论', stats: '访问统计' };

export function InteractionFields({ value, onChange }: {
  value?: InteractionRule | null;
  onChange: (value: InteractionRule) => void;
}) {
  const current = { ...inherit, ...value };
  return <div className="my-3">
    <p className="muted mb-3 text-sm">点赞和评论共用登录要求。选择继承时，规则将随全站设置更新。</p>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <label className="col-span-2 lg:col-span-1">共同登录要求
        <AdminSelect aria-label="共同登录要求" value={current.access}
          onValueChange={next => onChange({ ...current, access: next as InteractionRule['access'] })}
          options={[{value:'inherit',label:'继承全站'},{value:'guest',label:access.guest},{value:'member',label:access.member}]}/>
      </label>
      {(Object.keys(features) as (keyof typeof features)[]).map(feature =>
        <label key={feature}>{features[feature]}
          <AdminSelect aria-label={features[feature]} value={current[feature]}
            onValueChange={next => onChange({ ...current, [feature]: next })}
            options={[{value:'inherit',label:'继承全站'},{value:'on',label:'开启'},{value:'off',label:'关闭'}]}/>
        </label>)}
    </div>
    <button type="button" className="outline mt-3" disabled={Object.values(current).every(value => value === 'inherit')}
      onClick={() => onChange({ ...inherit })}>全部恢复继承</button>
  </div>;
}
