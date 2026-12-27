import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  extractBusinessEmailFromText,
  processNativeCreatorCrmAutopilot,
  renderCreatorOutreachEmail,
  renderWechatIcebreaker,
} from './creator-crm-autopilot';
import { tryCreatorCrm } from './creator-crm';

const migration0098 = readFileSync(new URL('../migrations/0098_native_creator_crm.sql', import.meta.url), 'utf8');
const migration0099 = readFileSync(new URL('../migrations/0099_native_creator_crm_autopilot.sql', import.meta.url), 'utf8');

function setupDb() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`
    CREATE TABLE runtime_metadata (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE native_plugin_instances (plugin_slug TEXT, instance_key TEXT, enabled INTEGER);
    INSERT INTO native_plugin_instances VALUES ('creator-crm', 'default', 1);
  `);
  sql.exec(migration0098);
  sql.exec(migration0099);
  const db = {
    exec: (q: string) => sql.exec(q),
    prepare(query: string) {
      const s = sql.prepare(query);
      const methods = (args: unknown[]) => ({
        first: async () => s.get(...(args as any[])),
        all: async () => ({ results: s.all(...(args as any[])) }),
        run: async () => ({ meta: { changes: Number(s.run(...(args as any[])).changes) } }),
      });
      return { ...methods([]), bind: (...args: unknown[]) => methods(args) };
    },
  };
  return db as any;
}

describe('creator-crm autopilot', () => {
  it('extracts business email and renders personalized email & wechat copy', () => {
    expect(extractBusinessEmailFromText('Contact: hello@creator.io for collabs')).toBe('hello@creator.io');
    expect(extractBusinessEmailFromText('No email here, ignore logo@2x.png')).toBeNull();

    const mail = renderCreatorOutreachEmail(
      { handle: '@nomad', platform: 'YouTube', topic: 'Japan eSIM Review', draft: '', outreach_count: 0 },
      { name: 'Bokmoo Q1', email_template: '' },
    );
    expect(mail.subject).toContain('Bokmoo Q1');
    expect(mail.text).toContain('Japan eSIM Review');

    const wechat = renderWechatIcebreaker(
      { handle: '旅行达人小王', platform: '小红书', topic: '日本自由行攻略' },
      { name: 'Bokmoo Q1', wechat_template: '' },
    );
    expect(wechat).toContain('旅行达人小王');
    expect(wechat).toContain('日本自由行攻略');
  });

  it('ingests creators via authenticated webhook and runs autopilot email + feishu + youtube', async () => {
    const db = setupDb();
    db.exec(`
      INSERT INTO native_creator_plans (id, name, target, autopilot_enabled, daily_email_limit, follow_up_days_1, follow_up_days_2, youtube_keywords, youtube_api_key, feishu_webhook_url, webhook_token)
      VALUES ('plan-1', 'Bokmoo Launch', 50, 1, 20, 3, 7, 'esim travel', 'yt-key-1', 'https://open.feishu.cn/open-apis/bot/v2/hook/test', 'ccrm_secret_123');
    `);

    const env = { DB: db, JWT_SECRET: { get: async () => 'secret' } } as any;

    // 1. Unauthorized webhook is rejected
    const badRes = await tryCreatorCrm(
      new Request('https://api.bokmoo.com/api/v1/extensions/plugin/creator-crm/api/webhook/ingest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platform: 'YouTube', handle: 'a', channel: 'email', contact: 'a@b.com' }),
      }),
      env,
    );
    expect(badRes?.status).toBe(401);

    // 2. Authorized webhook ingests email + wechat creators
    const okRes = await tryCreatorCrm(
      new Request('https://api.bokmoo.com/api/v1/extensions/plugin/creator-crm/api/webhook/ingest', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ccrm_secret_123',
        },
        body: JSON.stringify({
          items: [
            { platform: 'YouTube', handle: '@alice', channel: 'email', contact: 'alice@example.org', topic: 'Tokyo Vlog' },
            { platform: '小红书', handle: '小美', channel: 'wechat', contact: 'xiaomei_wx', topic: '出境上网' },
          ],
        }),
      }),
      env,
    );
    expect(okRes?.status).toBe(200);
    const ingestJson = (await okRes!.json()) as { data: { inserted: number } };
    expect(ingestJson.data.inserted).toBe(2);

    // 3. Run autopilot: sends email, pushes Feishu digest, discovers YouTube creator
    const sentEmails: Array<{ to: string; subject: string }> = [];
    const feishuPayloads: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('youtube/v3/search')) {
        return new Response(JSON.stringify({ items: [{ id: { channelId: 'ch-1' } }] }), { status: 200 });
      }
      if (url.includes('youtube/v3/channels')) {
        return new Response(
          JSON.stringify({
            items: [{ id: 'ch-1', snippet: { title: 'Nomad Bob', customUrl: '@nomadbob', description: 'Biz: bob@nomad.io' } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('open.feishu.cn')) {
        feishuPayloads.push(String(init?.body ?? ''));
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const result1 = await processNativeCreatorCrmAutopilot(env, {
      now: new Date('2026-12-27T10:00:00Z'),
      sendEmail: async (_e, msg) => {
        sentEmails.push({ to: msg.to, subject: msg.subject });
        return '<msg-1>';
      },
      fetchFn: mockFetch,
      maxEmailsPerTick: 5,
    });

    expect(result1.plansScanned).toBe(1);
    expect(result1.youtubeDiscovered).toBe(1);
    expect(result1.feishuNotified).toBe(1);
    expect(result1.emailsSent).toBe(2); // @alice + discovered @nomadbob
    expect(feishuPayloads[0]).toContain('xiaomei_wx');

    // 4. 3 days later: automatic follow-up fires for both email creators, Feishu does not duplicate
    const result2 = await processNativeCreatorCrmAutopilot(env, {
      now: new Date('2026-12-30T10:00:00Z'),
      sendEmail: async (_e, msg) => {
        sentEmails.push({ to: msg.to, subject: msg.subject });
        return '<msg-2>';
      },
      fetchFn: mockFetch,
      maxEmailsPerTick: 5,
    });
    expect(result2.feishuNotified).toBe(0);
    expect(result2.emailsSent).toBe(2);
    expect(sentEmails[2]?.subject).toContain('follow-up');
  });
});
