import type { NativeSmtpEnv } from './auth';
import { isNativePluginEnabled } from './plugin-enabled';
import type { sendSmtpEmail } from './smtp';

export interface CreatorAutopilotEnv extends NativeSmtpEnv {
  DB: D1Database;
  JWT_SECRET: SecretsStoreSecret;
  YOUTUBE_API_KEY?: string;
}

export interface AutopilotPlanRow {
  id: string;
  name: string;
  target: number;
  autopilot_enabled: number;
  daily_email_limit: number;
  follow_up_days_1: number;
  follow_up_days_2: number;
  youtube_keywords: string;
  youtube_api_key: string;
  feishu_webhook_url: string;
  webhook_token: string;
  email_template: string;
  wechat_template: string;
  last_discovery_at: string | null;
}

export interface AutopilotMemberRow {
  id: string;
  plan_id: string;
  platform: string;
  handle: string;
  channel: string;
  contact: string;
  topic: string;
  stage: number;
  stopped: number;
  follow_up: string | null;
  draft: string;
  outreach_count: number;
  last_outreach_at: string | null;
  feishu_notified_at: string | null;
}

export interface AutopilotRunResult {
  plansScanned: number;
  emailsSent: number;
  emailsFailed: number;
  feishuNotified: number;
  youtubeDiscovered: number;
}

const normalizeKey = (value: string) => value.normalize('NFKC').toLowerCase().trim();

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function addDays(baseIsoDate: string, days: number): string {
  const ms = Date.parse(`${baseIsoDate}T00:00:00Z`) + days * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function renderCreatorOutreachEmail(
  member: Pick<AutopilotMemberRow, 'handle' | 'platform' | 'topic' | 'draft' | 'outreach_count'>,
  plan: Pick<AutopilotPlanRow, 'name' | 'email_template'>,
): { subject: string; text: string; html: string } {
  const round = member.outreach_count;
  const topicText = member.topic?.trim() || '';
  const interpolate = (tpl: string) =>
    tpl
      .replaceAll('{handle}', member.handle)
      .replaceAll('{platform}', member.platform)
      .replaceAll('{topic}', topicText || 'your recent content')
      .replaceAll('{plan}', plan.name);

  let subject: string;
  let body: string;

  if (round === 0 && member.draft?.trim()) {
    subject = `Collaboration Invitation: ${plan.name}`;
    body = member.draft.trim();
  } else if (round === 0 && plan.email_template?.trim()) {
    subject = `Collaboration Invitation: ${plan.name}`;
    body = interpolate(plan.email_template.trim());
  } else if (round === 0) {
    subject = `Collaboration with ${plan.name} — loved your ${member.platform} content`;
    body = [
      `Hi ${member.handle},`,
      '',
      topicText
        ? `I came across your ${member.platform} content on "${topicText}" and really enjoyed your style.`
        : `I came across your ${member.platform} channel and really enjoyed your content.`,
      `We are currently inviting creators to join "${plan.name}" with flexible collaboration and affiliate commission.`,
      '',
      'Would you be open to a quick collaboration? Just reply to this email and I will send over the details.',
      '',
      'Best regards,',
      `${plan.name} Partnerships Team`,
    ].join('\n');
  } else if (round === 1) {
    subject = `Quick follow-up: ${plan.name} collaboration`;
    body = [
      `Hi ${member.handle},`,
      '',
      `Just following up on my previous note about collaborating on "${plan.name}".`,
      'Let me know if you would like me to share our creator brief and commission details.',
      '',
      'Best regards,',
      `${plan.name} Partnerships Team`,
    ].join('\n');
  } else {
    subject = `Last check-in: ${plan.name} creator partnership`;
    body = [
      `Hi ${member.handle},`,
      '',
      `Sending one last quick check-in regarding "${plan.name}".`,
      'If now is not the right time, no worries at all — feel free to reach out whenever you are open to collaborating.',
      '',
      'Best regards,',
      `${plan.name} Partnerships Team`,
    ].join('\n');
  }

  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.6;color:#1e293b;">${body
    .split('\n')
    .map((line) => (line.trim() ? `<p style="margin:0 0 12px;">${escapeHtml(line)}</p>` : ''))
    .join('')}</div>`;

  return { subject, text: body, html };
}

export function renderWechatIcebreaker(
  member: Pick<AutopilotMemberRow, 'handle' | 'platform' | 'topic'>,
  plan: Pick<AutopilotPlanRow, 'name' | 'wechat_template'>,
): string {
  if (plan.wechat_template?.trim()) {
    return plan.wechat_template
      .trim()
      .replaceAll('{handle}', member.handle)
      .replaceAll('{platform}', member.platform)
      .replaceAll('{topic}', member.topic?.trim() || '你的近期内容')
      .replaceAll('{plan}', plan.name);
  }
  const topicPart = member.topic?.trim() ? `看到你在${member.platform}发的《${member.topic.trim()}》，` : `在${member.platform}关注到你，`;
  return `你好 ${member.handle}，${topicPart}想邀请你聊聊「${plan.name}」的推广合作，方便通过一下发你详情吗？`;
}

export function extractBusinessEmailFromText(text: string): string | null {
  const matches = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
  if (!matches) return null;
  for (const candidate of matches) {
    const lower = candidate.toLowerCase();
    if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.includes('example.com')) continue;
    return lower;
  }
  return null;
}

export async function insertDiscoveredCreator(
  db: D1Database,
  planId: string,
  actor: string,
  input: {
    platform: string;
    handle: string;
    channel: 'email' | 'wechat';
    contact: string;
    source: string;
    topic?: string;
    draft?: string;
  },
): Promise<{ inserted: boolean; id?: string }> {
  const platform = input.platform.trim().slice(0, 60);
  const handle = input.handle.trim().slice(0, 128);
  const contact = input.contact.trim().slice(0, 254);
  const source = input.source.trim().slice(0, 500);
  const topic = (input.topic ?? '').trim().slice(0, 300);
  const draft = (input.draft ?? '').trim().slice(0, 5000);
  if (!platform || !handle || !contact || !source) return { inserted: false };
  if (
    input.channel === 'email'
      ? !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)
      : /\s/.test(contact)
  ) {
    return { inserted: false };
  }
  const id = crypto.randomUUID();
  const identity = JSON.stringify([normalizeKey(platform), normalizeKey(handle)]);
  const address = `${input.channel}:${normalizeKey(contact)}`;
  const event = JSON.stringify({
    actor,
    op: 'auto_ingest',
    note: `Auto-ingested from ${source}`,
    at: new Date().toISOString(),
  });
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO native_creator_members
       (id,plan_id,owner_id,platform,handle,identity_key,channel,contact,contact_key,source,topic,draft,history)
       SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,json_array(json(?13))
       WHERE NOT EXISTS (
         SELECT 1 FROM native_creator_members
         WHERE (identity_key=?6 AND (stopped=1 OR contact_key<>?9))
            OR (contact_key=?9 AND (stopped=1 OR identity_key<>?6))
       )`,
    )
    .bind(id, planId, actor, platform, handle, identity, input.channel, contact, address, source, topic, draft, event)
    .run();
  return res.meta.changes ? { inserted: true, id } : { inserted: false };
}

async function discoverYoutubeCreatorsForPlan(
  env: CreatorAutopilotEnv,
  plan: AutopilotPlanRow,
  fetchFn: typeof fetch,
): Promise<number> {
  const apiKey = plan.youtube_api_key?.trim() || env.YOUTUBE_API_KEY?.trim() || '';
  const keywords = plan.youtube_keywords
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!apiKey || keywords.length === 0) return 0;

  let discovered = 0;
  const keyword = keywords[new Date().getUTCHours() % keywords.length]!;
  const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=channel&maxResults=10&q=${encodeURIComponent(keyword)}&key=${encodeURIComponent(apiKey)}`;
  const searchRes = await fetchFn(searchUrl);
  if (!searchRes.ok) return 0;
  const searchData = (await searchRes.json()) as {
    items?: Array<{ id?: { channelId?: string }; snippet?: { title?: string; description?: string } }>;
  };
  const channelIds = (searchData.items ?? [])
    .map((item) => item.id?.channelId)
    .filter((id): id is string => Boolean(id));
  if (channelIds.length === 0) return 0;

  const detailUrl = `https://www.googleapis.com/youtube/v3/channels?part=snippet&id=${encodeURIComponent(channelIds.join(','))}&key=${encodeURIComponent(apiKey)}`;
  const detailRes = await fetchFn(detailUrl);
  if (!detailRes.ok) return 0;
  const detailData = (await detailRes.json()) as {
    items?: Array<{ id?: string; snippet?: { title?: string; customUrl?: string; description?: string } }>;
  };

  for (const ch of detailData.items ?? []) {
    const desc = ch.snippet?.description ?? '';
    const email = extractBusinessEmailFromText(desc);
    if (!email) continue;
    const handle = ch.snippet?.customUrl || ch.snippet?.title || ch.id || '';
    if (!handle) continue;
    const res = await insertDiscoveredCreator(env.DB, plan.id, 'autopilot:youtube', {
      platform: 'YouTube',
      handle,
      channel: 'email',
      contact: email,
      source: `youtube:search:${keyword}`,
      topic: ch.snippet?.title || keyword,
    });
    if (res.inserted) discovered += 1;
  }

  await env.DB.prepare('UPDATE native_creator_plans SET last_discovery_at=?1 WHERE id=?2')
    .bind(new Date().toISOString(), plan.id)
    .run();

  return discovered;
}

async function pushFeishuWechatDigestForPlan(
  env: CreatorAutopilotEnv,
  plan: AutopilotPlanRow,
  fetchFn: typeof fetch,
): Promise<number> {
  const webhookUrl = plan.feishu_webhook_url?.trim();
  if (!webhookUrl) return 0;

  const pending = (
    await env.DB.prepare(
      `SELECT id,plan_id,platform,handle,channel,contact,topic,stage,stopped,follow_up,draft,outreach_count,last_outreach_at,feishu_notified_at
       FROM native_creator_members
       WHERE plan_id=?1 AND channel='wechat' AND stopped=0 AND partner_id IS NULL AND feishu_notified_at IS NULL
       ORDER BY id LIMIT 10`,
    )
      .bind(plan.id)
      .all<AutopilotMemberRow>()
  ).results;

  if (pending.length === 0) return 0;

  const lines = pending.map((m, idx) => {
    const icebreaker = m.draft?.trim() || renderWechatIcebreaker(m, plan);
    return `${idx + 1}. [${m.platform}] ${m.handle} | 微信：${m.contact}\n   破冰话术：${icebreaker}`;
  });
  const text = `【Creator CRM 待加微信清单 · ${plan.name}】\n共 ${pending.length} 位新达人：\n\n${lines.join('\n\n')}`;

  const res = await fetchFn(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ msg_type: 'text', content: { text } }),
  });
  if (!res.ok) return 0;

  const now = new Date().toISOString();
  for (const m of pending) {
    const icebreaker = m.draft?.trim() || renderWechatIcebreaker(m, plan);
    await env.DB.prepare(
      `UPDATE native_creator_members SET feishu_notified_at=?1, draft=?2 WHERE id=?3`,
    )
      .bind(now, icebreaker, m.id)
      .run();
  }
  return pending.length;
}

export async function processNativeCreatorCrmAutopilot(
  env: CreatorAutopilotEnv,
  options?: {
    now?: Date;
    sendEmail?: typeof sendSmtpEmail;
    fetchFn?: typeof fetch;
    maxEmailsPerTick?: number;
  },
): Promise<AutopilotRunResult> {
  const summary: AutopilotRunResult = {
    plansScanned: 0,
    emailsSent: 0,
    emailsFailed: 0,
    feishuNotified: 0,
    youtubeDiscovered: 0,
  };

  if (!(await isNativePluginEnabled(env, 'creator-crm'))) return summary;

  const now = options?.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const todayStart = `${today}T00:00:00.000Z`;
  const sendEmail = options?.sendEmail ?? (await import('./smtp')).sendSmtpEmail;
  const fetchFn = options?.fetchFn ?? fetch;
  const maxPerTick = options?.maxEmailsPerTick ?? 2;

  const plans = (
    await env.DB.prepare(
      `SELECT id,name,target,autopilot_enabled,daily_email_limit,follow_up_days_1,follow_up_days_2,
              youtube_keywords,youtube_api_key,feishu_webhook_url,webhook_token,email_template,wechat_template,last_discovery_at
       FROM native_creator_plans WHERE autopilot_enabled=1`,
    ).all<AutopilotPlanRow>()
  ).results;

  summary.plansScanned = plans.length;

  for (const plan of plans) {
    // 1. Hourly YouTube auto-discovery when keywords & API key are configured
    const lastDisc = plan.last_discovery_at ? Date.parse(plan.last_discovery_at) : 0;
    if (plan.youtube_keywords.trim() && now.getTime() - lastDisc >= 3600000) {
      try {
        summary.youtubeDiscovered += await discoverYoutubeCreatorsForPlan(env, plan, fetchFn);
      } catch {
        // Non-fatal: continue email & Feishu automation
      }
    }

    // 2. Push new domestic WeChat creators + icebreakers to Feishu webhook
    if (plan.feishu_webhook_url.trim()) {
      try {
        summary.feishuNotified += await pushFeishuWechatDigestForPlan(env, plan, fetchFn);
      } catch {
        // Non-fatal
      }
    }

    // 3. Automated email outreach & 3/7-day follow-up with daily cap
    const dailyLimit = Math.max(1, Math.min(200, plan.daily_email_limit || 20));
    const sentTodayRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM native_creator_members
       WHERE plan_id=?1 AND channel='email' AND last_outreach_at >= ?2`,
    )
      .bind(plan.id, todayStart)
      .first<{ cnt: number }>();
    const remainingToday = dailyLimit - Number(sentTodayRow?.cnt ?? 0);
    if (remainingToday <= 0) continue;

    const batchLimit = Math.min(remainingToday, maxPerTick);
    const candidates = (
      await env.DB.prepare(
        `SELECT id,plan_id,platform,handle,channel,contact,topic,stage,stopped,follow_up,draft,outreach_count,last_outreach_at,feishu_notified_at
         FROM native_creator_members
         WHERE plan_id=?1 AND channel='email' AND stopped=0 AND partner_id IS NULL
           AND (
             (stage=0 AND outreach_count=0)
             OR (stage=1 AND outreach_count IN (1,2) AND follow_up IS NOT NULL AND follow_up <= ?2)
           )
         ORDER BY outreach_count ASC, follow_up ASC, id ASC
         LIMIT ?3`,
      )
        .bind(plan.id, today, batchLimit)
        .all<AutopilotMemberRow>()
    ).results;

    for (const member of candidates) {
      const mail = renderCreatorOutreachEmail(member, plan);
      try {
        await sendEmail(env, {
          to: member.contact,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
        });
        const nextCount = member.outreach_count + 1;
        const nextFollowUp =
          nextCount === 1
            ? addDays(today, plan.follow_up_days_1 || 3)
            : nextCount === 2
              ? addDays(today, plan.follow_up_days_2 || 7)
              : null;
        const event = JSON.stringify({
          actor: 'autopilot',
          op: nextCount === 1 ? 'auto_email_initial' : `auto_email_followup_${nextCount - 1}`,
          note: `Auto-sent email: ${mail.subject}`,
          at: now.toISOString(),
        });
        await env.DB.prepare(
          `UPDATE native_creator_members
           SET stage=1, outreach_count=?1, last_outreach_at=?2, follow_up=?3, draft='',
               revision=revision+1, history=json_insert(history,'$[#]',json(?4))
           WHERE id=?5 AND stopped=0`,
        )
          .bind(nextCount, now.toISOString(), nextFollowUp, event, member.id)
          .run();
        summary.emailsSent += 1;
      } catch {
        summary.emailsFailed += 1;
      }
    }
  }

  return summary;
}
