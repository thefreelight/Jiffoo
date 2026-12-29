import { z } from 'zod';

const line = z.object({
  lineId: z.string().min(1).max(128),
  productId: z.string().min(1).max(128),
  variantId: z.string().min(1).max(128),
  quantity: z.number().int().positive().safe(),
  unitPriceMinor: z.number().int().nonnegative().safe(),
}).strict();

export const promotionV1Methods = {
  qualify: {
    input: z.object({
      campaignRef: z.string().min(1).max(256),
      eligibilityRevision: z.string().min(1).max(256),
      currency: z.string().regex(/^[A-Z]{3}$/),
      audience: z.enum(['guest', 'account', 'verified-account']),
      customerId: z.string().min(1).max(128).optional(),
      lines: z.array(line).min(1).max(250),
    }).strict(),
    output: z.object({
      eligibleLineIds: z.array(z.string().min(1).max(128)).max(250),
      eligibilityRevision: z.string().min(1).max(256),
    }).strict(),
  },
  qualifyScoped: {
    input: z.object({
      campaignRef: z.string().min(1).max(256),
      eligibilityRevision: z.string().min(1).max(256),
      currency: z.string().regex(/^[A-Z]{3}$/),
      audience: z.enum(['guest', 'account', 'verified-account']),
      customerId: z.string().optional(),
      scope: z.enum(['ORDER', 'ORDER_ITEM', 'FULFILLMENT_UNIT']),
      lines: z.array(line.extend({ categoryId: z.string().nullable(), spuCode: z.string(), skuCode: z.string() })).min(1).max(250),
    }).strict(),
    output: z.object({
      eligibilityRevision: z.string().min(1).max(256),
      eligibleLineIds: z.array(z.string()).max(250),
      selectedUnits: z.array(z.object({ lineId: z.string(), ordinal: z.number().int().positive() }).strict()),
      maxEligibleQuantityBySku: z.record(z.number().int().positive().safe()),
    }).strict(),
  },
} as const;

export type PromotionV1Input = z.infer<typeof promotionV1Methods.qualify.input>;
export type PromotionV1Output = z.infer<typeof promotionV1Methods.qualify.output>;

const positiveMinor = z.number().int().positive().safe();
const nonnegativeMinor = z.number().int().nonnegative().safe();

/** A campaign projection; Core uses these terms but does not own campaign operations. */
export const promotionPublicationSchema = z.object({
  campaignRef: z.string().trim().min(1).max(256),
  eligibilityRevision: z.string().trim().min(1).max(256),
  code: z.string().trim().min(1).max(128).transform(value => value.toUpperCase()),
  expectedVersion: z.string().regex(/^[1-9][0-9]{0,18}$/).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  enabled: z.boolean(),
  scope: z.enum(['ORDER', 'ORDER_ITEM', 'FULFILLMENT_UNIT']).default('ORDER_ITEM'),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime().nullable(),
  discount: z.discriminatedUnion('type', [
    z.object({ type: z.literal('FIXED'), amountMinor: positiveMinor }).strict(),
    z.object({ type: z.literal('PERCENT'), rateBps: z.number().int().min(1).max(10000) }).strict(),
  ]),
  minEligibleSubtotalMinor: nonnegativeMinor.default(0),
  priority: z.number().int().min(-2147483648).max(2147483647).default(0),
  stackable: z.boolean().default(false),
  totalLimit: z.number().int().min(1).max(2147483647).nullable().default(null),
  perCustomerLimit: z.number().int().min(1).max(2147483647).nullable().default(null),
}).strict().refine(value => value.endsAt === null || Date.parse(value.endsAt) > Date.parse(value.startsAt), {
  path: ['endsAt'], message: 'The end must follow the start',
});

export type PromotionPublication = z.input<typeof promotionPublicationSchema>;
