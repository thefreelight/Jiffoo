export const orderClassifications = ['NORMAL', 'GIFT', 'TEST', 'UNCLASSIFIED'] as const;
export type OrderClassificationFilter = typeof orderClassifications[number];
export type OrderClassification = Exclude<OrderClassificationFilter, 'UNCLASSIFIED'>;

const names = {
  en: { title: 'Order classification', NORMAL: 'Normal', GIFT: 'Gift', TEST: 'Test order', UNCLASSIFIED: 'Unclassified' },
  'zh-Hans': { title: '订单分类', NORMAL: '普通订单', GIFT: '赠礼订单', TEST: '测试订单', UNCLASSIFIED: '未分类' },
  'zh-Hant': { title: '訂單分類', NORMAL: '一般訂單', GIFT: '贈禮訂單', TEST: '測試訂單', UNCLASSIFIED: '未分類' },
};

export function classificationCopy(locale: string) {
  return names[locale as keyof typeof names] ?? names.en;
}

export function projectedClassification(order: object): OrderClassificationFilter | undefined {
  if (!('classification' in order)) return undefined;
  const value = order.classification;
  if (value === null) return 'UNCLASSIFIED';
  if (value === 'NORMAL' || value === 'GIFT' || value === 'TEST') return value;
  return undefined;
}
