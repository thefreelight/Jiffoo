/**
 * Browser thermal waybill print helper.
 * Opens a clean print sheet sized to the configured thermal paper dimensions
 * (default 76x130mm for 3-inch single-part e-waybill printers like KuaiMai E31G)
 * so any USB/Bluetooth/system printer can print Kuaidi100 IMAGE labels directly.
 */
export function openWaybillPrintWindow(
  imagesBase64: string[],
  labelUrl: string | null | undefined,
  options: { widthMm?: number; heightMm?: number; title?: string } = {},
): boolean {
  if (typeof window === 'undefined') return false;
  const widthMm = options.widthMm && options.widthMm > 0 ? Math.round(options.widthMm) : 76;
  const heightMm = options.heightMm && options.heightMm > 0 ? Math.round(options.heightMm) : 130;
  const title = (options.title || 'Shipping Waybill').replace(/[<>&"]/g, '');

  const sources: string[] = [];
  for (const img of imagesBase64) {
    const trimmed = img.trim();
    if (!trimmed) continue;
    sources.push(
      /^data:image\//i.test(trimmed) || /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `data:image/png;base64,${trimmed.replace(/\s+/g, '')}`,
    );
  }
  if (sources.length === 0 && labelUrl && /^https?:\/\//i.test(labelUrl)) {
    sources.push(labelUrl);
  }
  if (sources.length === 0) return false;

  const popup = window.open('', '_blank', 'width=480,height=720');
  if (!popup) return false;

  const imgTags = sources
    .map((src) => `<div class="page"><img src="${src.replace(/"/g, '&quot;')}" alt="Waybill" /></div>`)
    .join('');

  popup.document.open();
  popup.document.write(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  @page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }
  html, body { margin: 0; padding: 0; background: #f8fafc; font-family: system-ui, sans-serif; }
  .toolbar { display: flex; gap: 8px; align-items: center; justify-content: center; padding: 12px; background: #fff; border-bottom: 1px solid #e2e8f0; }
  .toolbar button { padding: 8px 16px; border-radius: 8px; border: 0; background: #2563eb; color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; }
  .toolbar span { font-size: 12px; color: #64748b; }
  .page { width: ${widthMm}mm; height: ${heightMm}mm; margin: 12px auto; background: #fff; box-shadow: 0 2px 10px rgba(15,23,42,.08); page-break-after: always; display: flex; align-items: center; justify-content: center; overflow: hidden; }
  .page img { width: 100%; height: 100%; object-fit: contain; display: block; }
  @media print {
    html, body { background: #fff; }
    .toolbar { display: none; }
    .page { margin: 0; box-shadow: none; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">打印面单 / Print</button>
    <span>${widthMm}×${heightMm}mm</span>
  </div>
  ${imgTags}
  <script>
    window.addEventListener('load', function () {
      setTimeout(function () { window.print(); }, 250);
    });
  </script>
</body>
</html>`);
  popup.document.close();
  return true;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch] ?? ch));
}

function maskMobile(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 11) return `${digits.slice(0, 3)}****${digits.slice(7)}`;
  if (digits.length >= 7) return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  return raw;
}

export function openPickupLabelPrintWindow(
  label: {
    orderId: string;
    carrierName: string;
    trackingNumber: string;
    bulkpen?: string | null;
    destName?: string | null;
    recipientName: string;
    recipientMobile: string;
    recipientAddress: string;
    senderName: string;
    senderMobile: string;
    senderAddress: string;
    cargo: string;
    remark?: string | null;
    payMode?: 'online' | 'offline';
  },
  options: { widthMm?: number; heightMm?: number } = {},
): boolean {
  if (typeof window === 'undefined') return false;
  const widthMm = options.widthMm && options.widthMm > 0 ? Math.round(options.widthMm) : 76;
  const heightMm = options.heightMm && options.heightMm > 0 ? Math.round(options.heightMm) : 130;
  const popup = window.open('', '_blank', 'width=480,height=720');
  if (!popup) return false;
  const routing = label.bulkpen || label.destName || label.recipientAddress.slice(0, 14);
  popup.document.open();
  popup.document.write(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(label.trackingNumber || label.orderId)}</title>
<style>
  @page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }
  html, body { margin: 0; padding: 0; background: #f8fafc; font-family: system-ui, -apple-system, sans-serif; color: #0f172a; }
  .toolbar { display: flex; gap: 8px; align-items: center; justify-content: center; padding: 12px; background: #fff; border-bottom: 1px solid #e2e8f0; }
  .toolbar button { padding: 8px 16px; border-radius: 8px; border: 0; background: #2563eb; color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; }
  .sheet { width: ${widthMm}mm; min-height: ${heightMm}mm; box-sizing: border-box; margin: 12px auto; padding: 3mm; background: #fff; border: 1px solid #0f172a; display: flex; flex-direction: column; gap: 2.5mm; }
  .row { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #0f172a; padding-bottom: 2mm; }
  .carrier { font-size: 14px; font-weight: 800; }
  .tag { font-size: 10px; border: 1px solid #0f172a; padding: 1px 4px; }
  .routing { font-size: 20px; font-weight: 900; text-align: center; border-bottom: 1px solid #0f172a; padding: 2mm 0; letter-spacing: 0.5px; }
  .tracking { font-family: monospace; font-size: 14px; font-weight: 700; text-align: center; border-bottom: 1px solid #0f172a; padding-bottom: 2mm; }
  .block { border-bottom: 1px dashed #64748b; padding-bottom: 2mm; font-size: 11px; line-height: 1.45; }
  .block strong { font-size: 12px; }
  .meta { font-size: 10px; line-height: 1.45; color: #334155; }
  @media print {
    html, body { background: #fff; }
    .toolbar { display: none; }
    .sheet { margin: 0; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">打印面单 / Print</button>
    <span>${widthMm}×${heightMm}mm</span>
  </div>
  <div class="sheet">
    <div class="row">
      <span class="carrier">${escapeHtml(label.carrierName)}</span>
      <span class="tag">${label.payMode === 'offline' ? '线下付' : '聚合寄件'}</span>
    </div>
    <div class="routing">${escapeHtml(routing)}</div>
    <div class="tracking">${escapeHtml(label.trackingNumber || '待分配单号')}</div>
    <div class="block">
      <div><strong>收：${escapeHtml(label.recipientName)} ${escapeHtml(maskMobile(label.recipientMobile))}</strong></div>
      <div>${escapeHtml(label.recipientAddress)}</div>
    </div>
    <div class="block">
      <div>寄：${escapeHtml(label.senderName)} ${escapeHtml(maskMobile(label.senderMobile))}</div>
      <div>${escapeHtml(label.senderAddress)}</div>
    </div>
    <div class="meta">
      <div>品名：${escapeHtml(label.cargo)}</div>
      <div>订单：${escapeHtml(label.orderId)}</div>
      ${label.remark ? `<div>备注：${escapeHtml(label.remark)}</div>` : ''}
    </div>
  </div>
  <script>
    window.addEventListener('load', function () {
      setTimeout(function () { window.print(); }, 250);
    });
  </script>
</body>
</html>`);
  popup.document.close();
  return true;
}
