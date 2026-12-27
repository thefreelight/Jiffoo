import type { NativeAuthEnv } from './auth';
import { requireAdminPermission } from './admin-access';
import { ADMIN_PERMISSIONS } from '../../../packages/shared/src/domain/rbac';
import { isNativePluginEnabled } from './plugin-enabled';
import { insertDiscoveredCreator, renderWechatIcebreaker } from './creator-crm-autopilot';

function result(data: unknown, status = 200) {
  return Response.json(
    status === 200 ? { success: true, data } : { success: false, error: { code: data, message: data } },
    { status, headers: { 'cache-control': 'no-store' } },
  );
}
class InvalidInput extends Error {}
const key = (value: string) => value.normalize('NFKC').toLowerCase().trim();

export async function tryCreatorCrm(request: Request, env: NativeAuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === '/api/v1/extensions/plugin/creator-crm/api/webhook/ingest') {
    if (request.method !== 'POST') return result('METHOD_NOT_ALLOWED', 405);
    if (!(await isNativePluginEnabled(env, 'creator-crm'))) return result('PLUGIN_NOT_ENABLED', 404);
    const auth = request.headers.get('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) return result('UNAUTHORIZED', 401);
    const planRow = await env.DB.prepare(
      `SELECT id,name,wechat_template FROM native_creator_plans WHERE webhook_token=?1 AND webhook_token<>''`,
    )
      .bind(token)
      .first<{ id: string; name: string; wechat_template: string }>();
    if (!planRow) return result('UNAUTHORIZED', 401);
    const payload = await request.json<Record<string, unknown>>().catch(() => null);
    if (!payload || typeof payload !== 'object') return result('INVALID', 400);
    const rawItems = Array.isArray(payload.items) ? payload.items : [payload];
    let inserted = 0;
    let skipped = 0;
    for (const raw of rawItems.slice(0, 100)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        skipped += 1;
        continue;
      }
      const item = raw as Record<string, unknown>;
      const channel = item.channel === 'wechat' ? 'wechat' : 'email';
      const platform = typeof item.platform === 'string' ? item.platform : '';
      const handle = typeof item.handle === 'string' ? item.handle : '';
      const contact = typeof item.contact === 'string' ? item.contact : '';
      const source = typeof item.source === 'string' && item.source.trim() ? item.source : 'webhook';
      const topic = typeof item.topic === 'string' ? item.topic : '';
      const draft =
        typeof item.draft === 'string' && item.draft.trim()
          ? item.draft
          : channel === 'wechat' && handle && platform
            ? renderWechatIcebreaker({ handle, platform, topic }, planRow)
            : '';
      const res = await insertDiscoveredCreator(env.DB, planRow.id, 'autopilot:webhook', {
        platform,
        handle,
        channel,
        contact,
        source,
        topic,
        draft,
      });
      if (res.inserted) inserted += 1;
      else skipped += 1;
    }
    return result({ plan: planRow.id, inserted, skipped });
  }
  if (url.pathname !== '/api/v1/extensions/plugin/creator-crm/api/admin/workspace') return null;
  if (!['GET', 'POST'].includes(request.method)) return result('METHOD_NOT_ALLOWED', 405);
  // Reading a roster reveals business contact details. Require management access even on reads.
  const gate = await requireAdminPermission(request, env, ADMIN_PERMISSIONS.PLUGINS_WRITE);
  if (!gate.ok) return gate.response;
  if (!(await isNativePluginEnabled(env, 'creator-crm'))) return result('PLUGIN_NOT_ENABLED', 404);
  const db = env.DB,
    actor = gate.admin.id;
  if (request.method === 'GET') {
    const todayStart = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
    const plans = (
      await db
        .prepare(
          `SELECT p.id,p.name,p.target,p.autopilot_enabled,p.daily_email_limit,p.follow_up_days_1,p.follow_up_days_2,
                  p.youtube_keywords,p.feishu_webhook_url,p.webhook_token,p.email_template,p.wechat_template,
                  COUNT(m.id) AS total,COUNT(m.partner_id) AS verified,
                  SUM(CASE WHEN m.channel='email' AND m.last_outreach_at >= ?1 THEN 1 ELSE 0 END) AS sent_today
 FROM native_creator_plans p LEFT JOIN native_creator_members m ON m.plan_id=p.id
 GROUP BY p.id ORDER BY p.created_at DESC,p.id`,
        )
        .bind(todayStart)
        .all<{ id: string }>()
    ).results;
    const plan = plans.find((x) => x.id === url.searchParams.get('plan'))?.id ?? plans[0]?.id;
    const items = plan
      ? (
          await db
            .prepare(
              `SELECT id,owner_id,platform,handle,channel,contact,source,topic,stage,stopped,follow_up,draft,partner_id,revision,history,outreach_count,last_outreach_at,feishu_notified_at
 FROM native_creator_members WHERE plan_id=? ORDER BY follow_up IS NULL,follow_up,id`,
            )
            .bind(plan)
            .all()
        ).results
      : [];
    return result({ plans, plan, items, actor });
  }
  const body = await request.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return result('INVALID', 400);
  function field(k: string, max = 128, optional = false) {
    const value = body?.[k] ?? '';
    if (
      typeof value !== 'string' ||
      value.length > max ||
      value.includes('\0') ||
      (!optional && !value.trim())
    )
      throw new InvalidInput();
    return value.trim();
  }
  try {
    const op = field('op');
    if (op === 'autopilot') {
      const planId = field('plan');
      const enabled = body.autopilot_enabled ? 1 : 0;
      const dailyLimit =
        typeof body.daily_email_limit === 'number' && Number.isInteger(body.daily_email_limit)
          ? Math.max(1, Math.min(200, body.daily_email_limit))
          : 20;
      const follow1 =
        typeof body.follow_up_days_1 === 'number' && Number.isInteger(body.follow_up_days_1)
          ? Math.max(1, Math.min(30, body.follow_up_days_1))
          : 3;
      const follow2 =
        typeof body.follow_up_days_2 === 'number' && Number.isInteger(body.follow_up_days_2)
          ? Math.max(1, Math.min(60, body.follow_up_days_2))
          : 7;
      const youtubeKeywords = field('youtube_keywords', 500, true);
      const youtubeApiKey = field('youtube_api_key', 256, true);
      const feishuWebhook = field('feishu_webhook_url', 500, true);
      if (feishuWebhook && !/^https:\/\//.test(feishuWebhook)) return result('INVALID', 400);
      const emailTemplate = field('email_template', 4000, true);
      const wechatTemplate = field('wechat_template', 2000, true);
      const existing = await db
        .prepare('SELECT webhook_token,youtube_api_key FROM native_creator_plans WHERE id=?1')
        .bind(planId)
        .first<{ webhook_token: string; youtube_api_key: string }>();
      if (!existing) return result('MISSING', 404);
      const nextToken =
        body.rotate_token || !existing.webhook_token
          ? `ccrm_${crypto.randomUUID().replaceAll('-', '')}`
          : existing.webhook_token;
      const nextYtKey = youtubeApiKey || existing.youtube_api_key;
      await db
        .prepare(
          `UPDATE native_creator_plans
           SET autopilot_enabled=?1, daily_email_limit=?2, follow_up_days_1=?3, follow_up_days_2=?4,
               youtube_keywords=?5, youtube_api_key=?6, feishu_webhook_url=?7, webhook_token=?8,
               email_template=?9, wechat_template=?10
           WHERE id=?11`,
        )
        .bind(
          enabled,
          dailyLimit,
          follow1,
          follow2,
          youtubeKeywords,
          nextYtKey,
          feishuWebhook,
          nextToken,
          emailTemplate,
          wechatTemplate,
          planId,
        )
        .run();
      return result({ plan: planId, webhook_token: nextToken });
    }
    if (op === 'plan' || op === 'target') {
      const target = body.target;
      if (typeof target !== 'number' || !Number.isInteger(target) || target < 1 || target > 1000000)
        return result('INVALID', 400);
      const plan = op === 'plan' ? crypto.randomUUID() : field('plan');
      const response =
        op === 'plan'
          ? await db
              .prepare('INSERT INTO native_creator_plans(id,name,target) VALUES(?,?,?)')
              .bind(plan, field('name'), target)
              .run()
          : await db.prepare('UPDATE native_creator_plans SET target=? WHERE id=?').bind(target, plan).run();
      return response.meta.changes ? result({ plan }) : result('MISSING', 404);
    }
    const event = JSON.stringify({
      actor,
      op,
      note: field('note', 1000, true),
      at: new Date().toISOString(),
    });
    if (op === 'add') {
      const id = crypto.randomUUID(),
        platform = field('platform', 60),
        handle = field('handle'),
        contact = field('contact', 254),
        channel = field('channel');
      if (
        channel === 'email'
          ? !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)
          : channel !== 'wechat' || /\s/.test(contact)
      )
        return result('INVALID', 400);
      const identity = JSON.stringify([key(platform), key(handle)]),
        address = channel + ':' + key(contact);
      const insert = await db
        .prepare(
          `INSERT INTO native_creator_members
 (id,plan_id,owner_id,platform,handle,identity_key,channel,contact,contact_key,source,topic,history)
 SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,json_array(json(?12))
 WHERE NOT EXISTS (SELECT 1 FROM native_creator_members WHERE
 (identity_key=?6 AND (stopped=1 OR contact_key<>?9)) OR (contact_key=?9 AND (stopped=1 OR identity_key<>?6)))`,
        )
        .bind(
          id,
          field('plan'),
          actor,
          platform,
          handle,
          identity,
          channel,
          contact,
          address,
          field('source', 500),
          field('topic', 300, true),
          event,
        )
        .run();
      return insert.meta.changes ? result({ id }) : result('CONTACT_CONFLICT', 409);
    }
    const id = field('id'),
      rev = body.revision;
    if (typeof rev !== 'number' || !Number.isSafeInteger(rev)) return result('INVALID', 400);
    const log = "history=json_insert(history,'$[#]',json(?1)),revision=revision+1";
    const guard = 'id=?2 AND revision=?3 AND stopped=0';
    const params = [event, id, rev];
    let statement: D1PreparedStatement;
    if (op === 'stop') {
      statement = db
        .prepare(
          `UPDATE native_creator_members SET stopped=1,draft='',follow_up=NULL,${log}
 WHERE contact_key=(SELECT contact_key FROM native_creator_members WHERE ${guard})`,
        )
        .bind(...params);
    } else if (op === 'save') {
      statement = db
        .prepare(`UPDATE native_creator_members SET draft=?4,${log} WHERE ${guard} AND stage<4`)
        .bind(...params, field('draft', 5000, true));
    } else if (op === 'follow') {
      const day = field('date');
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0, 10) !== day
      )
        return result('INVALID', 400);
      statement = db
        .prepare(`UPDATE native_creator_members SET follow_up=?4,${log} WHERE ${guard} AND stage<4`)
        .bind(...params, day);
    } else if (op === 'advance') {
      statement = db
        .prepare(
          `UPDATE native_creator_members SET stage=stage+1,draft='',follow_up=NULL,${log} WHERE ${guard} AND stage<3`,
        )
        .bind(...params);
    } else if (op === 'verify') {
      if (!(await isNativePluginEnabled(env, 'affiliate'))) return result('AFFILIATE_DISABLED', 409);
      statement = db
        .prepare(
          `UPDATE native_creator_members SET stage=4,partner_id=?4,follow_up=NULL,draft='',${log}
 WHERE ${guard} AND stage=3 AND EXISTS(SELECT 1 FROM native_affiliate_partners WHERE id=?4 AND status='active')`,
        )
        .bind(...params, field('partner'));
    } else if (op === 'note' && field('note', 1000)) {
      statement = db.prepare(`UPDATE native_creator_members SET ${log} WHERE ${guard}`).bind(...params);
    } else return result('INVALID', 400);
    return (await statement.run()).meta.changes ? result({ id }) : result('CHECK_RECORD', 409);
  } catch (error) {
    if (error instanceof InvalidInput) return result('INVALID', 400);
    if (
      error instanceof Error &&
      /UNIQUE constraint failed|FOREIGN KEY constraint failed/.test(error.message)
    )
      return result('DUPLICATE_OR_MISSING', 409);
    throw error;
  }
}
