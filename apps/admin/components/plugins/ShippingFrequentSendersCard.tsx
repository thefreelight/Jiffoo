'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { parseChineseAddress } from '@/lib/smart-address-parse';

export const FREQUENT_SENDERS_STORAGE_KEY = 'jiffoo_shipping_warehouses_v1';

export interface FrequentSenderItem {
  id: string;
  label: string;
  name: string;
  mobile: string;
  address: string;
}

interface ShippingFrequentSendersCardProps {
  defaultSender: { name: string; mobile: string; address: string };
  defaultCargo: string;
  onUpdateDefaultCargo: (cargo: string) => void;
  onApplyDefault: (sender: { name: string; mobile: string; address: string }) => void;
}

export function ShippingFrequentSendersCard({
  defaultSender,
  defaultCargo,
  onUpdateDefaultCargo,
  onApplyDefault,
}: ShippingFrequentSendersCardProps) {
  const [senders, setSenders] = useState<FrequentSenderItem[]>([]);
  const [adding, setAdding] = useState(false);
  const [smartText, setSmartText] = useState('');
  const [label, setLabel] = useState('');
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [address, setAddress] = useState('');

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(FREQUENT_SENDERS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setSenders(parsed);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const persist = (next: FrequentSenderItem[]) => {
    setSenders(next);
    try {
      window.localStorage.setItem(FREQUENT_SENDERS_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent('jiffoo:shipping-senders-updated'));
    } catch {
      // ignore storage errors
    }
  };

  const applySmartParse = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      toast.error('请先粘贴发件人地址信息');
      return;
    }
    const parsed = parseChineseAddress(trimmed);
    if (!parsed.name && !parsed.mobile && !parsed.address) {
      toast.error('未能识别出姓名、手机号或地址，请检查粘贴内容');
      return;
    }
    if (parsed.name) setName(parsed.name);
    if (parsed.mobile) setMobile(parsed.mobile);
    if (parsed.address) setAddress(parsed.address);
    if (!label.trim() && parsed.name) setLabel(parsed.name);
    toast.success('已智能识别并填充发件人信息');
  };

  const addSender = () => {
    const trimmedName = name.trim();
    const trimmedMobile = mobile.trim();
    const trimmedAddr = address.trim();
    const trimmedLabel = label.trim() || trimmedName;
    if (!trimmedName || !trimmedMobile || !trimmedAddr) {
      toast.error('请填写发件人姓名、手机号和完整地址');
      return;
    }
    const next: FrequentSenderItem[] = [
      ...senders,
      { id: `wh_${Date.now()}`, label: trimmedLabel, name: trimmedName, mobile: trimmedMobile, address: trimmedAddr },
    ];
    persist(next);
    setSmartText('');
    setLabel('');
    setName('');
    setMobile('');
    setAddress('');
    setAdding(false);
    toast.success(`已添加常用发件人：${trimmedLabel}`);
  };

  const removeSender = (id: string) => {
    persist(senders.filter((item) => item.id !== id));
    toast.success('已删除常用发件人');
  };

  const isDefaultSender = (item: { name: string; mobile: string; address: string }) =>
    Boolean(defaultSender.name && defaultSender.mobile && defaultSender.address) &&
    item.name.trim() === defaultSender.name.trim() &&
    item.mobile.trim() === defaultSender.mobile.trim() &&
    item.address.trim() === defaultSender.address.trim();

  const hasDefaultInList = senders.some((item) => isDefaultSender(item));

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">1. 发件人地址簿与默认托寄物</h3>
          <p className="text-xs text-slate-500">管理所有常用发件地址，一键设为默认发件人（点击右上角「保存更改」生效），快速寄件页可直接切换。</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 rounded-lg px-3 text-xs"
          onClick={() => setAdding((prev) => !prev)}
        >
          {adding ? '取消' : '+ 新增常用发件人'}
        </Button>
      </div>

      {defaultSender.name && defaultSender.address && !hasDefaultInList ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/40 px-3.5 py-2.5 text-xs">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">当前默认</span>
              <span className="font-semibold text-slate-900">{defaultSender.name}</span>
              <span className="font-mono text-slate-500">{defaultSender.mobile}</span>
            </div>
            <p className="truncate text-slate-600">{defaultSender.address}</p>
          </div>
        </div>
      ) : null}

      {adding ? (
        <div className="space-y-2.5 rounded-xl border border-blue-200/80 bg-blue-50/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={smartText}
              onChange={(e) => setSmartText(e.target.value)}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text');
                if (pasted.trim()) {
                  window.setTimeout(() => applySmartParse(pasted), 0);
                }
              }}
              placeholder="粘贴一整段发件地址（姓名 手机号 省市区详细地址），自动识别填充"
              className="h-8 flex-1 min-w-[220px] bg-white text-xs"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 shrink-0 border-blue-200 bg-white px-2.5 text-xs text-blue-700 hover:bg-blue-50"
              onClick={() => applySmartParse(smartText)}
            >
              智能识别
            </Button>
          </div>
          <div className="grid gap-2 md:grid-cols-4">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="备注标签（如：深圳南山办公室）" className="h-8 bg-white text-xs" />
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="发件人姓名" className="h-8 bg-white text-xs" />
            <Input value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="发件人手机号" className="h-8 bg-white text-xs" />
            <div className="flex gap-1.5">
              <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="发件完整地址" className="h-8 bg-white text-xs" />
              <Button type="button" size="sm" className="h-8 shrink-0 bg-blue-600 px-3 text-xs text-white hover:bg-blue-700" onClick={addSender}>
                保存
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {senders.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 px-3.5 py-3 text-xs text-slate-400">
          暂无常用发件人，点击右上角「+ 新增常用发件人」即可通过地址智能识别快速添加。
        </p>
      ) : (
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200/80">
          {senders.map((item) => {
            const isDef = isDefaultSender(item);
            return (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  {isDef ? (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">默认</span>
                  ) : null}
                  <span className="font-semibold text-slate-900">{item.label}</span>
                  <span className="text-slate-600">{item.name}</span>
                  <span className="font-mono text-slate-500">{item.mobile}</span>
                </div>
                <p className="truncate text-slate-500">{item.address}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {!isDef ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      onApplyDefault({ name: item.name, mobile: item.mobile, address: item.address });
                      toast.success(`已设为默认发件人「${item.label}」，请点击右上角「保存更改」生效`);
                    }}
                  >
                    设为默认
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-red-500 hover:text-red-600"
                  onClick={() => removeSender(item.id)}
                >
                  删除
                </Button>
              </div>
            </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <div className="text-xs">
          <span className="font-medium text-slate-700">默认托寄物名称</span>
          <span className="ml-2 text-slate-400">订单无商品摘要时使用（如：芯片 / 蓝牙卡）</span>
        </div>
        <Input
          value={defaultCargo}
          onChange={(e) => onUpdateDefaultCargo(e.target.value)}
          placeholder="例如：芯片"
          className="h-8 w-52 bg-white text-xs"
        />
      </div>
    </div>
  );
}
