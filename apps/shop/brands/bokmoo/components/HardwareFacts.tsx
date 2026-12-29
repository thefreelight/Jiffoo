import Link from 'next/link';
import { localePath, type ShopLocale } from '@/lib/locale';
import { pickCopy } from '../site';
import { hardwareKind } from './HardwareSection';

export function HardwareFacts({ slug, locale }: { slug: string; locale: ShopLocale }) {
  const kind = hardwareKind(slug);
  if (!kind) return null;
  const bluetooth = kind === 'bluetooth';
  return (
    <section className="bm-hardware-facts" aria-labelledby="bokmoo-hardware-facts">
      <div>
        <h2 id="bokmoo-hardware-facts">{pickCopy(locale, { en: 'Hardware at a glance', hans: '硬件一览', hant: '硬體一覽' })}</h2>
        <dl>
          <div>
            <dt>{pickCopy(locale, { en: 'Type', hans: '类型', hant: '類型' })}</dt>
            <dd>{bluetooth
              ? pickCopy(locale, { en: 'Physical eSIM card', hans: 'eSIM 实体卡', hant: 'eSIM 實體卡' })
              : pickCopy(locale, { en: 'Physical card', hans: '实体卡', hant: '實體卡' })}</dd>
          </div>
          {bluetooth && <div>
            <dt>{pickCopy(locale, { en: 'Connection', hans: '连接', hant: '連線' })}</dt>
            <dd>{pickCopy(locale, { en: 'Bluetooth', hans: '蓝牙', hant: '藍牙' })}</dd>
          </div>}
        </dl>
      </div>
      <div className="bm-hardware-links">
        <Link href={localePath(locale, '/download/app')}>{pickCopy(locale, { en: 'Download the BOKMOO app', hans: '下载 BOKMOO App', hant: '下載 BOKMOO App' })}</Link>
        <Link href={localePath(locale, '/help')}>{pickCopy(locale, { en: 'Help and compatibility', hans: '帮助与兼容性', hant: '支援與相容性' })}</Link>
      </div>
    </section>
  );
}
