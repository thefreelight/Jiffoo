import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/config/database';
import { CartService } from '@/core/cart/service';
import type { CreateOrderRequest, OrderPlacementBinding, OrderPlacementBuyer, Phase4CoreCapabilities } from '@/phase4-core-capabilities';
import { ApiError } from '@/utils/api-errors';
import { confirmationDigest } from '@/core/shared/confirmation-digest';
import { phase4Core } from '@/core/shared/phase4-boundaries';
import { lockOrder } from '@/core/shared/locks';

const revision = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
const identifier = z.string().trim().min(1).max(200);
const optional = (max: number) => z.string().trim().max(max).nullish();
const inlineAddress = z.object({
  label: optional(80), firstName: identifier, lastName: identifier, phone: optional(40),
  addressLine1: identifier, addressLine2: optional(180), city: identifier, state: optional(120),
  postalCode: optional(30), country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
}).strict();

export const purchaseQuoteInput = z.object({
  source: z.discriminatedUnion('type', [
    z.object({ type: z.literal('CART'), cartId: identifier, revision }).strict(),
    z.object({ type: z.literal('ITEMS'), items: z.array(z.object({
      productId: identifier, variantId: identifier, quantity: z.number().int().min(1).max(1_000_000),
      fulfillmentInput: z.record(z.unknown()).optional(),
    }).strict()).min(1).max(100) }).strict(),
  ]),
  shippingAddress: z.discriminatedUnion('type', [
    z.object({ type: z.literal('SAVED'), id: identifier, version: revision }).strict(),
    z.object({ type: z.literal('INLINE'), address: inlineAddress }).strict(),
  ]).optional(),
  taxAddress: z.object({ country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/), state: identifier.optional(),
    city: identifier.optional(), postalCode: identifier.optional(), addressLine1: identifier.optional(), addressLine2: identifier.optional() }).strict().optional(),
  shippingOptionId: identifier.optional(),
  paymentMethod: identifier,
  customerEmail: z.string().trim().email().max(254).optional(),
  promotionCodes: z.array(identifier).max(12).optional(),
  pluginPurchaseOriginId: z.string().uuid().optional(),
  attributionToken: z.string().trim().min(1).max(4096).optional(),
}).strict();

export const adminPurchaseQuoteInput = purchaseQuoteInput.extend({
  customerId: identifier, classification: z.enum(['NORMAL', 'GIFT', 'TEST']),
});

export const purchaseConfirmation = z.object({
  quoteId: z.string().uuid(), confirmationDigest: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

type QuoteInput = z.infer<typeof purchaseQuoteInput>;
type Preview = Awaited<ReturnType<Phase4CoreCapabilities['previewOrderPlacement']>>;
type QuoteAttribution = Awaited<ReturnType<Phase4CoreCapabilities['quoteAttribution']>>;
type StoredQuote = { input: QuoteInput; classification: OrderPlacementBuyer['classification']; preview: Preview; authority: string; attribution: QuoteAttribution };
type Principal = Omit<OrderPlacementBuyer, 'classification' | 'promotionCodes'>;
const quoteInclude = { payload: true, order: { select: { id: true, userId: true, idempotencyKey: true, idempotencyFingerprint: true } } } as const;
type QuoteRow = Prisma.CheckoutQuoteGetPayload<{ include: typeof quoteInclude }>;
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

function owner(principal: Principal) {
  if (principal.userId) return principal.userId;
  if (principal.guestPrincipalId) return { guestPrincipalId: principal.guestPrincipalId };
  throw new ApiError('UNAUTHORIZED');
}

function owns(row: QuoteRow, principal: Principal) {
  if (principal.staffId) return row.createdByStaffId === principal.staffId;
  return !row.createdByStaffId && (principal.userId ? row.customerId === principal.userId : row.guestPrincipalId === principal.guestPrincipalId);
}

async function clock(tx: Tx) {
  return (await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0].now;
}

async function pricingAuthority(tx: Pick<Tx, 'systemSettings'>) {
  const system = await tx.systemSettings.findUnique({ where: { id: 'system' },
    select: { pluginRegistryVersion: true, settings: true } });
  const values = system?.settings as Record<string, unknown> | null | undefined;
  return confirmationDigest({ registry: system?.pluginRegistryVersion ?? 0, currency: values?.['localization.currency'] ?? 'USD' });
}

function projection(row: QuoteRow, preview: Preview) {
  const { digest: _digest, total: _decimalTotal, ...review } = preview;
  return { quoteId: row.id, confirmationDigest: Buffer.from(row.confirmationDigest).toString('hex'),
    expiresAt: row.expiresAt.toISOString(), cartRevision: row.cartRevision?.toString() ?? null,
    status: row.order ? 'CONSUMED' : 'ACTIVE', ...review };
}

function snapshot(row: QuoteRow): StoredQuote {
  if (!row.payload) throw new ApiError(row.order ? 'QUOTE_CONSUMED' : 'QUOTE_EXPIRED');
  return row.payload.snapshot as unknown as StoredQuote;
}

async function checkBuyer(tx: Tx, buyer: Principal) {
  await CartService.lockCartPrincipal(tx, owner(buyer));
  if (buyer.userId) {
    const customer = await tx.user.findUnique({ where: { id: buyer.userId }, select: { role: true } });
    if (customer?.role !== 'USER') throw new ApiError('FORBIDDEN');
  } else {
    const settings = await tx.systemSettings.findUnique({ where: { id: 'system' }, select: { guestCheckoutEnabled: true } });
    if (!settings?.guestCheckoutEnabled) throw new ApiError('FORBIDDEN');
  }
  if (buyer.staffId) {
    await tx.$queryRaw`SELECT id FROM public.users WHERE id = ${buyer.staffId} FOR SHARE`;
    const staff = await tx.user.findUnique({ where: { id: buyer.staffId }, select: { role: true, isActive: true, removedAt: true } });
    if (staff?.role !== 'ADMIN' || !staff.isActive || staff.removedAt) throw new ApiError('FORBIDDEN');
  }
}

async function draft(tx: Tx, principal: Principal, input: QuoteInput, expectedTotal: string, idempotencyKey: string): Promise<CreateOrderRequest> {
  const items: unknown[] = input.source.type === 'CART'
    ? (await CartService.checkoutSnapshot(tx, owner(principal), input.source.cartId, input.source.revision))
      .map(({ productId, variantId, quantity, fulfillmentData }) => ({ productId, variantId, quantity, fulfillmentData: fulfillmentData ?? undefined }))
    : input.source.items.map(({ fulfillmentInput, ...row }) => ({ ...row, fulfillmentData: fulfillmentInput }));
  let shippingAddress: Record<string, unknown> | undefined;
  if (input.shippingAddress?.type === 'SAVED') {
    if (!principal.userId) throw new ApiError('FORBIDDEN');
    shippingAddress = await phase4Core().resolveForQuote(tx, principal.userId, input.shippingAddress.id, input.shippingAddress.version);
  } else if (input.shippingAddress?.type === 'INLINE') {
    const { label: _label, ...fields } = input.shippingAddress.address;
    shippingAddress = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
  }
  if (shippingAddress && !shippingAddress.phone) shippingAddress.phone = 'N/A';
  if (principal.guestPrincipalId && (!input.customerEmail || input.pluginPurchaseOriginId)) throw new ApiError('VALIDATION_ERROR');
  return phase4Core().CreateOrderSchema.parse({ items, shippingAddress, taxAddress: input.taxAddress,
    shippingOptionId: input.shippingOptionId ?? 'none', paymentMethod: input.paymentMethod, customerEmail: input.customerEmail,
    expectedTotal, idempotencyKey, pluginPurchaseOriginId: input.pluginPurchaseOriginId });
}

function placement(principal: Principal, classification: OrderPlacementBuyer['classification'], input: QuoteInput) {
  return { ...principal, classification, promotionCodes: input.promotionCodes,
    cart: input.source.type === 'CART' ? { id: input.source.cartId, revision: input.source.revision } : undefined };
}

export async function createPurchaseQuote(principal: Principal, input: QuoteInput, classification: OrderPlacementBuyer['classification'] = 'NORMAL') {
  if (!principal.staffId && classification !== 'NORMAL') throw new ApiError('FORBIDDEN');
  const { attributionToken, ...quotedInput } = input;
  const binding = placement(principal, classification, quotedInput);
  const { request, authority, attribution } = await prisma.$transaction(async tx => {
    await checkBuyer(tx, principal);
    const prepared = await draft(tx, principal, input, '0', 'quote-preview');
    if (input.pluginPurchaseOriginId) {
      if (!principal.userId) throw new ApiError('FORBIDDEN');
      await phase4Core().validatePurchaseOrigin(tx, input.pluginPurchaseOriginId, principal.userId,
        prepared.items.map(item => ({ productId: item.productId!, variantId: item.variantId!, quantity: item.quantity! })));
    }
    return { request: prepared, authority: await pricingAuthority(tx),
      attribution: await phase4Core().quoteAttribution(attributionToken, tx) };
  });
  const preview = await phase4Core().previewOrderPlacement(request, { ...binding, attribution });
  const row = await prisma.$transaction(async tx => {
    await checkBuyer(tx, principal);
    const latest = await draft(tx, principal, input, '0', 'quote-preview');
    if (confirmationDigest(latest) !== confirmationDigest(request) || await pricingAuthority(tx) !== authority) throw new ApiError('QUOTE_CHANGED');
    const now = await clock(tx);
    return tx.checkoutQuote.create({
      data: { customerId: principal.userId, guestPrincipalId: principal.guestPrincipalId, createdByStaffId: principal.staffId,
        source: input.source.type, cartId: binding.cart?.id, cartRevision: binding.cart ? BigInt(binding.cart.revision) : undefined,
        purchaseOriginId: input.pluginPurchaseOriginId, confirmationDigest: Buffer.from(preview.digest, 'hex'),
        expiresAt: new Date(now.getTime() + 10 * 60_000),
        payload: { create: { snapshot: JSON.parse(JSON.stringify({ input: quotedInput, classification, preview, authority, attribution })) } } },
      include: quoteInclude,
    });
  });
  return projection(row, preview);
}

export async function getPurchaseQuote(principal: Principal, id: string) {
  const row = await prisma.checkoutQuote.findUnique({ where: { id }, include: quoteInclude });
  if (!row || !owns(row, principal)) throw new ApiError('NOT_FOUND');
  if (row.invalidatedAt || row.expiresAt.getTime() <= Date.now()) throw new ApiError('QUOTE_EXPIRED');
  return projection(row, snapshot(row).preview);
}

export async function confirmPurchaseQuote(principal: Principal, input: z.infer<typeof purchaseConfirmation>, rawKey: unknown) {
  const idempotencyKey = phase4Core().normalizeOrderIdempotencyKey(rawKey);
  if (!idempotencyKey) throw new ApiError('VALIDATION_ERROR');
  const row = await prisma.checkoutQuote.findUnique({ where: { id: input.quoteId }, include: quoteInclude });
  if (!row || !owns(row, principal)) throw new ApiError('NOT_FOUND');
  if (Buffer.from(row.confirmationDigest).toString('hex') !== input.confirmationDigest) throw new ApiError('QUOTE_CHANGED');
  const buyer = { ...principal, userId: row.customerId ?? undefined };
  const fingerprint = confirmationDigest(input);
  async function replay(placed: NonNullable<QuoteRow['order']>) {
    if (placed.idempotencyKey !== idempotencyKey) throw new ApiError('QUOTE_CONSUMED');
    if (placed.idempotencyFingerprint !== fingerprint) throw new ApiError('ORDER_IDEMPOTENCY_CONFLICT');
    if (row!.guestPrincipalId && placed.userId) throw new ApiError('NOT_FOUND');
    const order = await prisma.$transaction(async tx => {
      await lockOrder(tx, placed.id);
      const scoped = await tx.order.findUnique({ where: { id: placed.id },
        select: { userId: true, guestPrincipalId: true } });
      if (!scoped || (principal.guestPrincipalId
        ? scoped.userId !== null || scoped.guestPrincipalId !== principal.guestPrincipalId
        : scoped.userId !== buyer.userId)) throw new ApiError('NOT_FOUND');
      return phase4Core().getOrderById(placed.id, scoped.userId ?? undefined, tx);
    });
    if (!order) throw new ApiError('NOT_FOUND');
    return { order, replayed: true };
  }
  if (row.order) return replay(row.order);
  if (row.invalidatedAt || row.expiresAt.getTime() <= Date.now()) throw new ApiError('QUOTE_EXPIRED');
  const stored = snapshot(row);
  if (await pricingAuthority(prisma) !== stored.authority) throw new ApiError('QUOTE_CHANGED');
  const request = await prisma.$transaction(tx => draft(tx, buyer, stored.input, stored.preview.total, idempotencyKey));
  try {
    return await phase4Core().placeConfirmedOrder(request, {
    ...placement(buyer, stored.classification, stored.input), quoteId: row.id,
    transactionDigest: input.confirmationDigest,
    attribution: stored.attribution,
    beforeWrite: async tx => {
      await checkBuyer(tx, buyer);
    },
    validateWrite: async tx => {
      const fresh = await draft(tx, buyer, stored.input, stored.preview.total, idempotencyKey);
      if (confirmationDigest(request) !== confirmationDigest(fresh) || await pricingAuthority(tx) !== stored.authority) throw new ApiError('QUOTE_CHANGED');
    },
    fencePricingAuthority: async tx => {
      await tx.$queryRaw`SELECT id FROM public.system_settings WHERE id = 'system' FOR SHARE`;
      if (await pricingAuthority(tx) !== stored.authority) throw new ApiError('QUOTE_CHANGED');
    },
    });
  } catch (error) {
    const current = await prisma.checkoutQuote.findUnique({ where: { id: row.id }, include: quoteInclude });
    if (current?.order) return replay(current.order);
    throw error;
  }
}
