'use client';

import React from 'react';
import qrcodegen from '../../../../../packages/shared/src/domain/qrcode';
import { apiClient } from '@/lib/api';

export interface ScanPayment {
  orderId: string;
  url: string;
  amount?: string;
}

export function EasyPayQr({ payment, zh, navigate }: {
  payment: ScanPayment;
  zh: boolean;
  navigate: (path: string) => void;
}) {
  const { orderId, url, amount } = payment;
  const [message, setMessage] = React.useState('');
  const [closed, setClosed] = React.useState(false);
  const qr = React.useMemo(() => {
    const code = qrcodegen.QrCode.encodeText(url, qrcodegen.QrCode.Ecc.MEDIUM);
    let path = '';
    for (let y = 0; y < code.size; y++) {
      for (let x = 0; x < code.size; x++) {
        if (code.getModule(x, y)) path += `M${x} ${y}h1v1h-1z`;
      }
    }
    return { path, size: code.size + 8 };
  }, [url]);

  const check = React.useRef<() => void>(() => {});
  React.useEffect(() => {
    let active = true;
    let busy = false;
    let attempts = 0;
    const id = encodeURIComponent(orderId);
    const poll = async (manual = false) => {
      if (busy || !active) return;
      busy = true;
      try {
        const result = await apiClient.get<{ id: string; paymentStatus?: string; status?: string }>('/orders/' + id);
        if (!active) return;
        if (!result?.success || result.data?.id !== orderId) throw new Error();
        const order = result.data;
        if (['CANCELLED','EXPIRED','REFUNDED'].includes(order.status || '') || order.paymentStatus === 'REFUNDED') {
          active = false;
          clearInterval(timer);
          setClosed(true);
          return;
        }
        if (order.paymentStatus === 'PAID') {
          active = false;
          clearInterval(timer);
          navigate('/payment/success?orderId=' + id);
        } else if (manual) {
          setMessage(zh ? '尚未确认到账，如已付款请勿重复支付。' : 'Payment pending. Do not pay twice.');
        }
      } catch {
        if (active && manual) setMessage(zh ? '暂时无法查询，请在订单中核对。' : 'Check your orders for payment status.');
      } finally {
        busy = false;
      }
    };
    check.current = () => void poll(true);
    const timer = setInterval(() => {
      if (++attempts >= 180) clearInterval(timer);
      if (!document.hidden) void poll();
    }, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [orderId, navigate, zh]);

  return <main style={{ maxWidth: 440, margin: '40px auto', padding: 24, textAlign: 'center' }}>
    <h1 style={{ fontWeight: 700, fontSize: 24 }}>{closed ? (zh ? '订单已关闭' : 'Order closed') : (zh ? '支付宝扫码付款' : 'Scan with Alipay')}</h1>
    {!closed && <>
      {amount && <p style={{ fontSize: 32, fontWeight: 700 }}>¥{amount}</p>}
      <svg role="img" aria-label={zh ? '支付宝付款二维码' : 'Alipay payment QR code'} shapeRendering="crispEdges"
        style={{ width: '100%', maxWidth: 280, margin: '16px auto', display: 'block', background: '#fff' }}
        viewBox={`-4 -4 ${qr.size} ${qr.size}`}><path fill="#000" d={qr.path}/></svg>
      <p>{zh ? '用支付宝扫一扫。付款后请留在此页等待确认。' : 'Scan with Alipay and keep this page open.'}</p>
      <button type="button" style={{ background: 'var(--rc-ink, #164aff)', color: 'var(--rc-on-inverse, #fff)', padding: '12px 24px', borderRadius: 'var(--rc-pill, 12px)', margin: 16 }}
        onClick={() => check.current()}>{zh ? '我已付款，查询结果' : 'Check payment'}</button>
      <p role="status">{message}</p>
    </>}
    <button type="button" onClick={() => navigate('/orders')}>{zh ? '查看我的订单' : 'View orders'}</button>
  </main>;
}
