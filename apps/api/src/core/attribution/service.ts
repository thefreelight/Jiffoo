import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { env } from '@/config/env';
import type { AttributionProviderPort, AttributionProviderSnapshot, AttributionTransaction } from '@/types/attribution-provider';

const payload = z.object({ installationId: z.string(), pluginSlug: z.string(), generation: z.string(), reference: z.string().min(1).max(512), capturedAt: z.string().datetime(), expiresAt: z.string().datetime() }).strict();
type AttributionPayload = AttributionProviderSnapshot & { reference: string; capturedAt: string; expiresAt: string };
export type AttributionSnapshot = Pick<AttributionPayload, 'installationId' | 'pluginSlug' | 'reference' | 'capturedAt'>;
function isAttributionPayload(value: unknown): value is AttributionPayload {
  return typeof value === 'object' && value !== null &&
    ['installationId', 'pluginSlug', 'generation', 'reference', 'capturedAt', 'expiresAt']
      .every(field => typeof (value as Record<string, unknown>)[field] === 'string');
}
const mac = (text: string) => createHmac('sha256', env.JWT_SECRET).update('jiffoo:attribution:v1:' + text).digest();
function read(token: string | undefined): AttributionPayload | null {
  try {
    if (!token || token.length > 4096) return null;
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra) return null;
    const actual = Buffer.from(signature, 'base64url'), expected = mac(body);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const value: unknown = payload.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    if (!isAttributionPayload(value)) return null;
    return Date.parse(value.expiresAt) > Date.now() ? value : null;
  } catch { return null; }
}
export function createAttributionService(port: AttributionProviderPort) {
async function captureAttribution(slug: string, code: string, previousToken?: string, customerId: string | null = null) {
  const before = (await port.snapshot()).find(row => row.pluginSlug === slug);
  if (!before) return null;
  const previous = read(previousToken);
  try {
    const result = await port.invoke(slug, 'resolve', { code, customerId, previousReference: previous?.installationId === before.installationId ? previous.reference : null });
    if (result.outcome !== 'attributed') return null;
    const after = (await port.snapshot()).find(row => row.installationId === before.installationId && row.generation === before.generation);
    const expires = Date.parse(result.expiresAt);
    if (!after || expires <= Date.now() || expires > Date.now() + 366 * 86400000) return null;
    const value = { ...before, reference: result.reference, capturedAt: new Date().toISOString(), expiresAt: result.expiresAt };
    const body = Buffer.from(JSON.stringify(value)).toString('base64url');
    return { token: body + '.' + mac(body).toString('base64url'), expiresAt: result.expiresAt };
  } catch { return null; }
}
/** Invalid, expired or unavailable referrals never block order creation. */
async function orderAttribution(token: string | undefined, tx: AttributionTransaction): Promise<AttributionSnapshot | null> {
  const value = read(token);
  if (!value) return null;
  try {
    const current = await port.lock(tx, value);
    return current ? { installationId: value.installationId, pluginSlug: value.pluginSlug, reference: value.reference, capturedAt: value.capturedAt } : null;
  } catch { return null; }
}
return { captureAttribution, orderAttribution };
}
