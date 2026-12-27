export interface ParsedChineseAddress {
  name: string;
  mobile: string;
  address: string;
}

const INLINE_LABEL_RE = /(?:收件人|收货人|发件人|寄件人|联系人|姓名|名字|手机号码|手机号|手机|联系电话|联系方式|电话|收货地址|收件地址|寄件地址|发件地址|详细地址|所在地区|地址)\s*[:：]/g;

const LABEL_PREFIX_RE = /^(?:收件人|收货人|发件人|寄件人|联系人|姓名|名字|手机号码|手机号|手机|联系方式|联系电话|电话|收货地址|收件地址|寄件地址|发件地址|详细地址|所在地区|地址)\s*[:：]\s*/;

const ADDRESS_KEYWORDS_RE = /(?:省|市|区|县|镇|乡|街道|路|街|巷|弄|号|栋|幢|单元|室|层|楼|大厦|广场|花园|小区|园区|科技园|中心|村|组|公寓|写字楼)/;

/**
 * Parse a free-form Chinese shipping address pasted from WeChat/SMS/email
 * into structured { name, mobile, address }.
 */
export function parseChineseAddress(raw: string): ParsedChineseAddress {
  const input = raw.trim();
  if (!input) return { name: '', mobile: '', address: '' };

  let working = input
    .replace(/\r\n?/g, '\n')
    .replace(/[，,；;｜|]+/g, '\n')
    .replace(INLINE_LABEL_RE, '\n$&');

  // 1. Extract mobile (11-digit China mainland, allowing spaces/hyphens) or landline
  let mobile = '';
  const mobileMatch = working.match(/(?<!\d)(?:\+?86[-\s]?)?(1[3-9]\d[-\s]?\d{4}[-\s]?\d{4})(?!\d)/);
  if (mobileMatch) {
    mobile = mobileMatch[1]!.replace(/[-\s]/g, '');
    working = working.replace(mobileMatch[0], '\n');
  } else {
    const landlineMatch = working.match(/(?<!\d)(0\d{2,3}[-\s]?\d{7,8})(?!\d)/);
    if (landlineMatch) {
      mobile = landlineMatch[1]!.replace(/\s+/g, '');
      working = working.replace(landlineMatch[0], '\n');
    }
  }

  // 2. Check explicit labeled lines first (e.g. "收件人：张三", "地址：广东省...")
  let name = '';
  let address = '';
  const leftoverSegments: string[] = [];

  for (const rawLine of working.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    const nameLabel = line.match(/^(?:收件人|收货人|发件人|寄件人|联系人|姓名|名字)\s*[:：]\s*(.+)$/);
    if (nameLabel && !name) {
      name = nameLabel[1]!.trim();
      continue;
    }
    const addrLabel = line.match(/^(?:收货地址|收件地址|寄件地址|发件地址|详细地址|所在地区|地址)\s*[:：]\s*(.+)$/);
    if (addrLabel) {
      address = address ? `${address}${addrLabel[1]!.trim()}` : addrLabel[1]!.trim();
      continue;
    }
    const phoneLabel = line.match(/^(?:电话|手机号码|手机号|手机|联系方式|联系电话)\s*[:：]\s*(.*)$/);
    if (phoneLabel) {
      const rest = phoneLabel[1]!.trim();
      if (rest) leftoverSegments.push(rest);
      continue;
    }

    // Split whitespace-separated tokens on unlabeled lines so "张三 广东省深圳市..." splits cleanly
    const stripped = line.replace(LABEL_PREFIX_RE, '').trim();
    if (!stripped) continue;
    for (const part of stripped.split(/\s+/)) {
      if (part.trim()) leftoverSegments.push(part.trim());
    }
  }

  // 3. Classify remaining segments into name vs address
  const addressParts: string[] = address ? [address] : [];
  for (const seg of leftoverSegments) {
    const looksLikeAddress = seg.length >= 6 || ADDRESS_KEYWORDS_RE.test(seg) || /\d/.test(seg);
    if (!name && !looksLikeAddress && seg.length >= 2 && seg.length <= 8) {
      name = seg;
    } else if (!name && seg.length >= 2 && seg.length <= 4 && !ADDRESS_KEYWORDS_RE.test(seg)) {
      name = seg;
    } else {
      addressParts.push(seg);
    }
  }

  // Fallback: if name is still empty and we have multiple parts, pick the shortest non-address part
  if (!name && addressParts.length > 1) {
    const idx = addressParts.findIndex((p) => p.length <= 6 && !ADDRESS_KEYWORDS_RE.test(p));
    if (idx >= 0) {
      name = addressParts.splice(idx, 1)[0]!;
    }
  }

  return {
    name: name.trim(),
    mobile: mobile.trim(),
    address: addressParts.join('').trim(),
  };
}
