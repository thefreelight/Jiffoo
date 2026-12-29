'use client';

import { AddressBookPanel } from './address-book-panel';
import { addressBookPort, type AddressBook } from '@/lib/address-book';
import { availabilityFetch } from '@/lib/client-availability';
import { storefrontMessages } from '@/lib/storefront-messages';
import type { ShopLocale } from '@/lib/locale';
import Link from 'next/link';

export function CustomerAddresses({ initial, locale, countries }: { initial: AddressBook; locale: ShopLocale; countries: { code: string; name: string }[] }) {
  const t = storefrontMessages(locale);
  const copy = ({
    en: { title: 'Address book', empty: 'No saved addresses', add: 'Add address', edit: 'Edit address', remove: 'Remove', confirmRemove: 'Confirm removal', makeDefault: 'Make default', default: 'Default', label: 'Address label', save: 'Save', cancel: 'Cancel', changed: 'The address book changed. Review it and try again.', recover: 'Find a guest order' },
    'zh-Hans': { title: '地址簿', empty: '暂无已保存地址', add: '新增地址', edit: '编辑地址', remove: '删除', confirmRemove: '确认删除', makeDefault: '设为默认', default: '默认', label: '地址标签', save: '保存', cancel: '取消', changed: '地址簿已变更。请核对后重试。', recover: '找回游客订单' },
    'zh-Hant': { title: '地址簿', empty: '沒有已儲存的地址', add: '新增地址', edit: '編輯地址', remove: '刪除', confirmRemove: '確認刪除', makeDefault: '設為預設', default: '預設', label: '地址標籤', save: '儲存', cancel: '取消', changed: '地址簿已變更。請核對後再試。', recover: '找回訪客訂單' },
  })[locale];
  return <div className="mb-6 space-y-3"><h2 className="text-lg font-semibold">{copy.title}</h2>
    <AddressBookPanel initial={initial} port={addressBookPort(availabilityFetch)} countries={countries}
      copy={{ ...t.checkout, ...copy, failed: t.shop.error }} />
    <Link href={`/${locale}/guest-order`}>{copy.recover}</Link></div>;
}
