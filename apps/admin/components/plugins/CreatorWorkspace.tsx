'use client';

import { useAuthStore } from '@/lib/store';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient, unwrapApiResponse } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';

type Member = {
  id: string;
  owner_id: string;
  platform: string;
  handle: string;
  channel: string;
  contact: string;
  source: string;
  topic: string;
  stage: number;
  stopped: number;
  draft: string;
  revision: number;
  follow_up: string | null;
  partner_id: string | null;
  history: string;
};
type Workspace = {
  actor: string;
  plan?: string;
  plans: Array<{
    id: string;
    name: string;
    target: number;
    verified: number;
    total: number;
    autopilot_enabled?: number;
    daily_email_limit?: number;
    follow_up_days_1?: number;
    follow_up_days_2?: number;
    youtube_keywords?: string;
    feishu_webhook_url?: string;
    webhook_token?: string;
    email_template?: string;
    wechat_template?: string;
    sent_today?: number;
  }>;
  items: Member[];
};
const path = '/extensions/plugin/creator-crm/api/admin/workspace';
const stages = ['待联系', '待跟进', '已回复', '待注册', '已关联', '停止联系'];
const actions = ['已手动联系', '已收到回复', '已邀请注册', '核实推广者'];
const stage = (p: Member) => (p.stopped ? 5 : p.stage);
const titles: Record<string, string> = {
  plan: '新建招募计划',
  target: '修改注册目标',
  add: '添加达人',
  note: '添加沟通记录',
  follow: '安排跟进',
  advance: '确认已完成此操作',
  verify: '关联已注册的推广者',
  stop: '停止该联系人在全部计划中的邀约',
  save: '保存草稿',
  autopilot: '全自动拓展引擎（Auto-Pilot）',
};
const panel = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm';
const selectStyle = 'rounded-lg border border-slate-200 bg-white p-2 text-sm';
function suggestion(p: Member, plan: string) {
  return (
    [
      `你好，${p.topic ? '看到你的《' + p.topic + '》，' : ''}想和你聊聊「${plan}」合作，方便发一份介绍吗？`,
      '你好，想跟进一下之前的合作邀请，方便聊聊吗？',
      '感谢回复，方便分享合作方式和档期吗？',
      '请问注册链接可以打开吗？需要帮助请告诉我。',
    ][p.stage] ?? ''
  );
}
export function CreatorWorkspace() {
  const userId = useAuthStore((s) => s.user?.id);
  const client = useQueryClient();
  const [plan, setPlan] = useState(''),
    [page, setPage] = useState(0),
    [id, setId] = useState(''),
    [search, setSearch] = useState(''),
    [channel, setChannel] = useState(''),
    [dialog, setDialog] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const query = useQuery({
    gcTime: 0,
    queryKey: ['creator-crm', userId, plan],
    queryFn: async () =>
      unwrapApiResponse<Workspace>(await apiClient.get(path + '?plan=' + encodeURIComponent(plan))),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const save = useMutation({
    mutationFn: async (body: Record<string, unknown>) =>
      unwrapApiResponse<{ id?: string; plan?: string }>(await apiClient.post(path, body)),
    onSuccess: async (r, b) => {
      if (r.plan) setPlan(r.plan);
      if (r.id) {
        setId(r.id);
        if (['advance', 'verify', 'save', 'stop'].includes(String(b.op)))
          setDrafts((prev) => {
            const next = { ...prev };
            delete next[r.id!];
            return next;
          });
      }
      if (b.op === 'add' || b.op === 'verify') {
        setPage(1);
        setSearch('');
        setChannel('');
      }
      setDialog('');
      await client.invalidateQueries({ queryKey: ['creator-crm'] });
      toast.success('已保存');
    },
    onError: () => toast.error('保存失败，请核对权限、重复账号、停联状态或推广者编号，刷新后再试。'),
  });
  if (query.isLoading) return <p>加载达人管理…</p>;
  if (!query.data || query.isError)
    return (
      <div className={panel}>
        暂时无法访问，请检查插件是否已启用及管理权限。{' '}
        <Button variant="outline" onClick={() => query.refetch()}>
          重试
        </Button>
      </div>
    );
  const data = query.data,
    c = data.plans.find((x) => x.id === data.plan);
  const today = new Date(),
    date = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const rows = data.items.filter(
    (p) =>
      (page !== 0 || (p.owner_id === data.actor && stage(p) < 4 && (!p.follow_up || p.follow_up <= date))) &&
      (!channel || p.channel === channel) &&
      (p.handle + ' ' + p.platform).toLowerCase().includes(search.toLowerCase()),
  );
  const p = rows.find((x) => x.id === id) ?? rows[0];
  const draft = p ? drafts[p.id] ?? (p.draft || suggestion(p, c?.name ?? '')) : '';
  const update = { id: p?.id, revision: p?.revision, plan: data.plan };
  function tab(i: number) {
    setPage(i);
    setSearch('');
    setChannel('');
  }
  function copy(text: string) {
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(() => toast.success('已复制，未改变联系状态'))
      .catch(() => toast.error('请选中文本后手动复制'));
  }
  const field = (name: string, label: string, type = 'text', required = true) => (
    <label className="block text-sm">
      {label}
      <Input
        name={name}
        required={required}
        type={type}
        min={type === 'number' ? 1 : undefined}
        defaultValue={name === 'target' && dialog === 'target' ? c?.target : undefined}
      />
    </label>
  );
  return (
    <div className="space-y-4 text-sm text-slate-800">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-xl font-bold">达人管理</h2>
        {c && (
          <>
            <select
              aria-label="招募计划"
              className={selectStyle}
              value={c.id}
              onChange={(e) => {
                setPlan(e.target.value);
                tab(0);
              }}
            >
              {data.plans.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <Button variant="outline" onClick={() => setDialog('autopilot')}>
              {c.autopilot_enabled ? `全自动运行中 (${c.sent_today ?? 0}/${c.daily_email_limit ?? 20})` : '开启全自动拓展'}
            </Button>
            <Button variant="outline" onClick={() => query.refetch()}>
              刷新
            </Button>
            <Button className="bg-blue-600 text-white" onClick={() => setDialog('add')}>
              ＋ 添加达人
            </Button>
          </>
        )}
      </div>
      {!c ? (
        <section className={panel}>
          <p className="mb-4">创建首个计划，设定推广者注册目标。</p>
          <Button onClick={() => setDialog('plan')}>新建招募计划</Button>
        </section>
      ) : (
        <>
          <nav className="flex flex-wrap gap-5 border-b">
            {['今日工作台', '达人库', '合作看板', '招募计划'].map((s, i) => (
              <button
                key={s}
                className={
                  page === i ? 'border-b-2 border-blue-600 pb-2 font-semibold text-blue-600' : 'pb-2'
                }
                onClick={() => tab(i)}
              >
                {s}
              </button>
            ))}
          </nav>
          <div className={panel + ' flex flex-wrap items-center gap-6'}>
            <div className="min-w-44 flex-1">
              推广者注册目标 {c.verified} / {c.target} 人
              <progress className="mt-2 block h-2 w-full accent-blue-600" value={c.verified} max={c.target} />
            </div>
            {['候选达人', '待首次联系', '待跟进', '已回复'].map((label, i) => (
              <div key={label}>
                <span className="text-xs text-slate-500">{label}</span>
                <b className="block text-xl">
                  {i === 0 ? c.total : data.items.filter((x) => stage(x) === i - 1).length}
                </b>
              </div>
            ))}
          </div>
          {page === 3 ? (
            <div className={panel}>
              <p className="mb-4">
                距离目标还差 {Math.max(0, c.target - c.verified)} 人。仅统计已核对有效推广者编号的成员。
              </p>
              <Button variant="outline" onClick={() => setDialog('target')}>
                修改目标
              </Button>{' '}
              <Button onClick={() => setDialog('plan')}>新建招募计划</Button>
            </div>
          ) : page === 2 ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {stages.map((label, k) => (
                <section key={label} className={panel}>
                  <b>
                    {label} · {data.items.filter((x) => stage(x) === k).length}
                  </b>
                  {data.items
                    .filter((x) => stage(x) === k)
                    .map((x) => (
                      <button
                        className="mt-2 block w-full break-all rounded-lg border p-3 text-left hover:bg-blue-50"
                        key={x.id}
                        onClick={() => {
                          setId(x.id);
                          tab(1);
                        }}
                      >
                        {x.handle} · {x.platform}
                      </button>
                    ))}
                </section>
              ))}
            </div>
          ) : (
            <div className="grid items-start gap-4 xl:grid-cols-[1.4fr_1fr]">
              <section className={panel}>
                <div className="mb-3 flex gap-2">
                  <Input
                    placeholder="搜索达人或平台"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <select
                    aria-label="渠道"
                    className={selectStyle}
                    value={channel}
                    onChange={(e) => setChannel(e.target.value)}
                  >
                    <option value="">全部渠道</option>
                    <option value="email">邮件</option>
                    <option value="wechat">微信</option>
                  </select>
                </div>
                {!rows.length && (
                  <p className="py-5 text-center text-slate-500">
                    {page ? '没有匹配的达人' : '没有分配给我的到期任务'}
                  </p>
                )}
                {rows.map((x) => (
                  <button
                    key={x.id}
                    className={
                      'flex w-full items-center gap-3 break-all border-t p-3 text-left hover:bg-blue-50 ' +
                      (x.id === p?.id ? 'bg-blue-50' : '')
                    }
                    onClick={() => setId(x.id)}
                  >
                    <div className="mr-auto">
                      <b>{x.handle}</b>
                      <small className="block text-slate-500">
                        {x.platform} · {x.channel === 'email' ? '邮件' : '微信'}
                      </small>
                    </div>
                    <span>
                      {stages[stage(x)]}
                      <small className="block">{x.follow_up}</small>
                    </span>
                    <span className="text-blue-600">查看 ›</span>
                  </button>
                ))}
              </section>
              {p && (
                <aside className={panel + ' space-y-3 break-words'}>
                  <h3 className="text-lg font-semibold">{p.handle}</h3>
                  <div className="rounded-xl bg-slate-50 p-3">
                    视频标题 · {p.topic || '未提供'}
                    <p className="text-xs text-slate-500">商务来源 · {p.source}</p>
                  </div>
                  {p.stopped ? (
                    <p>已停止联系</p>
                  ) : (
                    <>
                      <p>
                        {p.contact}{' '}
                        <button className="text-blue-600" onClick={() => copy(p.contact)}>
                          复制
                        </button>
                      </p>
                      {p.stage < 4 && (
                        <>
                          <label>
                            {p.channel === 'email' ? '邮件草稿' : '微信话术'} · 手动发送
                            <textarea
                              className="mt-2 min-h-36 w-full rounded-xl border p-3"
                              maxLength={5000}
                              value={draft}
                              onChange={(e) => setDrafts({ ...drafts, [p.id]: e.target.value })}
                            />
                          </label>
                          <div className="flex flex-wrap gap-2">
                            <Button variant="outline" onClick={() => copy(draft)}>
                              复制话术
                            </Button>
                            <Button
                              variant="outline"
                              disabled={save.isPending}
                              onClick={() => save.mutate({ ...update, op: 'save', draft })}
                            >
                              保存草稿
                            </Button>
                            <Button variant="outline" onClick={() => setDialog('follow')}>
                              安排跟进
                            </Button>
                            <Button
                              className="bg-blue-600 text-white"
                              onClick={() => setDialog(p.stage === 3 ? 'verify' : 'advance')}
                            >
                              {actions[p.stage]}
                            </Button>
                          </div>
                        </>
                      )}
                      <button className="text-blue-600" onClick={() => setDialog('note')}>
                        添加备注
                      </button>
                      <button className="ml-3 text-red-700" onClick={() => setDialog('stop')}>
                        停止联系
                      </button>
                    </>
                  )}
                  {p.partner_id && <p>推广者编号 · {p.partner_id}</p>}
                  <details>
                    <summary>沟通记录</summary>
                    {JSON.parse(p.history)
                      .reverse()
                      .map((e: { at: string; op: string; note: string }, i: number) => (
                        <p className="mt-2 border-t py-2" key={i}>
                          {titles[e.op]} {e.note}
                          <small className="block text-slate-500">{new Date(e.at).toLocaleString()}</small>
                        </p>
                      ))}
                  </details>
                </aside>
              )}
            </div>
          )}
        </>
      )}
      <Dialog
        open={!!dialog}
        onOpenChange={(v) => {
          if (!v) setDialog('');
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-auto">
          <DialogHeader>
            <DialogTitle>{titles[dialog]}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const fields = Object.fromEntries(new FormData(e.currentTarget));
              save.mutate({
                ...update,
                ...fields,
                op: dialog,
                ...(fields.target ? { target: Number(fields.target) } : {}),
                ...(dialog === 'autopilot'
                  ? {
                      autopilot_enabled: fields.autopilot_enabled === 'on',
                      daily_email_limit: Number(fields.daily_email_limit || 20),
                      follow_up_days_1: Number(fields.follow_up_days_1 || 3),
                      follow_up_days_2: Number(fields.follow_up_days_2 || 7),
                    }
                  : {}),
              });
            }}
          >
            {dialog === 'plan' && field('name', '计划名称')}
            {['plan', 'target'].includes(dialog) && field('target', '目标注册人数', 'number')}
            {dialog === 'add' && (
              <>
                {field('platform', '平台')}
                {field('handle', '唯一账号标识')}
                <select className={selectStyle} name="channel" aria-label="联系方式">
                  <option value="email">邮件</option>
                  <option value="wechat">微信</option>
                </select>
                {field('contact', '商务联系方式')}
                {field('source', '公开商务或授权来源')}
                {field('topic', '视频标题（选填）', 'text', false)}
              </>
            )}
            {dialog === 'advance' && <p>仅记录已完成的手动操作，同时清除草稿和跟进日期。</p>}
            {dialog === 'verify' && (
              <>
                <p>请先独立确认达人身份。系统会核对该编号是否属于有效推广者。</p>
                {field('partner', '推广者编号')}
              </>
            )}
            {dialog === 'follow' && field('date', '跟进日期', 'date')}
            {dialog === 'autopilot' && c && (
              <div className="space-y-3">
                <label className="flex items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    name="autopilot_enabled"
                    defaultChecked={Boolean(c.autopilot_enabled)}
                  />
                  启用全自动拓展（自动发信、3/7天自动跟进、YouTube发现、飞书推送）
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <label className="block text-xs">
                    每日邮件上限
                    <Input
                      className="mt-1"
                      name="daily_email_limit"
                      type="number"
                      min={1}
                      max={200}
                      defaultValue={c.daily_email_limit ?? 20}
                    />
                  </label>
                  <label className="block text-xs">
                    首次跟进(天)
                    <Input
                      className="mt-1"
                      name="follow_up_days_1"
                      type="number"
                      min={1}
                      max={30}
                      defaultValue={c.follow_up_days_1 ?? 3}
                    />
                  </label>
                  <label className="block text-xs">
                    二次跟进(天)
                    <Input
                      className="mt-1"
                      name="follow_up_days_2"
                      type="number"
                      min={1}
                      max={60}
                      defaultValue={c.follow_up_days_2 ?? 7}
                    />
                  </label>
                </div>
                <label className="block text-xs">
                  YouTube 自动发现关键词（逗号分隔，每小时自动抓公开邮箱入库）
                  <Input
                    className="mt-1"
                    name="youtube_keywords"
                    defaultValue={c.youtube_keywords ?? ''}
                    placeholder="eSIM travel, digital nomad, Japan travel vlog"
                  />
                </label>
                <label className="block text-xs">
                  YouTube Data API Key（选填，留空则保留已存密钥或全局密钥）
                  <Input className="mt-1" name="youtube_api_key" type="password" placeholder="AIza..." />
                </label>
                <label className="block text-xs">
                  飞书机器人 Webhook URL（国内微信达人自动生成话术并推送待加清单）
                  <Input
                    className="mt-1"
                    name="feishu_webhook_url"
                    defaultValue={c.feishu_webhook_url ?? ''}
                    placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                  />
                </label>
                {c.webhook_token && (
                  <div className="rounded-lg bg-slate-50 p-3 text-xs">
                    <p className="font-semibold text-slate-700">外部采集器自动入库 Webhook</p>
                    <p className="mt-1 break-all font-mono text-slate-600">
                      POST /api/v1/extensions/plugin/creator-crm/api/webhook/ingest
                    </p>
                    <p className="mt-1 break-all font-mono text-slate-600">
                      Authorization: Bearer {c.webhook_token}
                    </p>
                  </div>
                )}
              </div>
            )}
            {['advance', 'verify', 'follow', 'note', 'stop'].includes(dialog) &&
              field('note', '沟通备注', 'text', dialog === 'note')}
            <Button disabled={save.isPending} type="submit">
              确认
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
