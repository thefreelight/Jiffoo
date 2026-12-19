import { describe, expect, it } from 'vitest';
import { parseChineseAddress } from '@/lib/smart-address-parse';

describe('parseChineseAddress', () => {
  it('parses space-separated WeChat address', () => {
    expect(parseChineseAddress('张三 13800138000 广东省深圳市南山区粤海街道白石路3818号')).toEqual({
      name: '张三',
      mobile: '13800138000',
      address: '广东省深圳市南山区粤海街道白石路3818号',
    });
  });

  it('parses multi-line labeled address with hyphenated phone', () => {
    const raw = `收件人：李四
手机：139-1234-5678
收货地址：北京市朝阳区建国路88号SOHO现代城A座1201`;
    expect(parseChineseAddress(raw)).toEqual({
      name: '李四',
      mobile: '13912345678',
      address: '北京市朝阳区建国路88号SOHO现代城A座1201',
    });
  });

  it('parses address-first comma-separated format', () => {
    expect(parseChineseAddress('上海市浦东新区陆家嘴环路1000号，王五，15812345678')).toEqual({
      name: '王五',
      mobile: '15812345678',
      address: '上海市浦东新区陆家嘴环路1000号',
    });
  });
});
