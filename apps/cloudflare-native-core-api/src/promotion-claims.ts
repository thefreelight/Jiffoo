import { authenticateNativeUser } from './auth';
import type { BokmooPromotionsEnv, PromotionRow } from './bokmoo-promotions';

// Reserved campaign slug prefix. Existing automatic sales keep their behavior.
export function requiresClaim(
  row: Pick<PromotionRow, 'slug' | 'per_user_limit'>
) {
  return row.slug.startsWith('claim-') && row.per_user_limit === 1;
}

export async function claimState(
  env: BokmooPromotionsEnv,
  id: string,
  userId: string
) {
  const row = await env.DB.prepare(
    `SELECT u.order_id, h.order_id AS held_order FROM native_promotion_claims c LEFT JOIN native_promotion_uses u
     ON u.promotion_id=c.promotion_id AND u.user_id=c.user_id
     LEFT JOIN native_promotion_holds h ON h.promotion_id=c.promotion_id AND h.user_id=c.user_id AND h.state='held'
     WHERE c.promotion_id=?1 AND c.user_id=?2`
  )
    .bind(id, userId)
    .first<{ order_id: string | null; held_order: string | null }>();
  if (!row) return 'available';
  if (row.order_id) return 'used';
  return row.held_order ? 'locked' : 'claimed';
}

export async function promotionClaim(
  request: Request,
  env: BokmooPromotionsEnv,
  id: string
) {
  const headers = { 'Cache-Control': 'private, no-store' };
  const reject = (status: number, code: string) =>
    Response.json(
      { success: false, error: { code, message: code } },
      { status, headers }
    );
  if (request.method !== 'GET' && request.method !== 'POST')
    return reject(405, 'METHOD_NOT_ALLOWED');
  const user = await authenticateNativeUser(request, env);
  if (!user || user.email?.endsWith('@guest.bokmoo.invalid'))
    return reject(401, 'UNAUTHORIZED');
  const now = new Date().toISOString();
  const row = await env.DB.prepare(
    "SELECT slug, per_user_limit FROM native_promotions WHERE id=?1 AND status='active' AND starts_at<=?2 AND ends_at>=?2"
  )
    .bind(id, now)
    .first<PromotionRow>();
  if (!row || !requiresClaim(row)) return reject(404, 'OFFER_UNAVAILABLE');
  if (request.method === 'POST') {
    if (
      request.headers.get('content-type')?.split(';')[0] !== 'application/json'
    )
      return reject(415, 'JSON_REQUIRED');
    await env.DB.prepare(
      'INSERT INTO native_promotion_claims (promotion_id,user_id,claimed_at) VALUES (?1,?2,?3) ON CONFLICT DO NOTHING'
    )
      .bind(id, user.id, now)
      .run();
  }
  return Response.json(
    { success: true, data: { state: await claimState(env, id, user.id) } },
    { headers }
  );
}
