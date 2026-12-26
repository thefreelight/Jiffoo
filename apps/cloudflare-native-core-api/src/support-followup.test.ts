import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { tryNativeSupportHub } from './support-hub';

vi.mock('./plugin-enabled', () => ({ isNativePluginEnabled: async () => true }));

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(
    'CREATE TABLE runtime_metadata(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE native_plugin_instances(plugin_slug TEXT,instance_key TEXT,config_json TEXT);'
  );
  for (const name of [
    '0016_native_email_outbox',
    '0075_support_hub_chat',
    '0076_support_hub_agent',
    '0096_support_followup',
  ]) {
    sql.exec(readFileSync(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8'));
  }
  sql
    .prepare("INSERT INTO native_plugin_instances VALUES('support-hub','default',?)")
    .run(
      JSON.stringify({
        enabled: true,
        chatEnabled: true,
        aiEnabled: false,
        httpsChatEnabled: true,
        httpsChatUrl: 'https://test.invalid',
      })
    );
  const token = 'visitor_test_010';
  const db = {
    prepare: (query: string) => ({
      first: async () => sql.prepare(query).get(),
      bind: (...args: string[]) => {
        const st = sql.prepare(query);
        const params = Object.fromEntries(args.map((arg, i) => [String(i + 1), arg]));
        return {
          first: async () => st.get(params),
          all: async () => ({ results: st.all(params) }),
          run: async () => ({ meta: st.run(params) }),
        };
      },
    }),
  };
  const post = async (data: object, route = 'follow-up') => {
    const r = await tryNativeSupportHub(
      new Request('https://test.invalid/api/v1/plugins/support-hub/store/chat/' + route, {
        method: 'POST',
        body: JSON.stringify({ visitorToken: token, locale: 'zh-Hans', ...data }),
      }),
      { DB: db } as never
    );
    return r!.json() as Promise<{
      success: boolean;
      data: { conversationId: string; reply: { content: string; actions?: unknown[] }; handoff: boolean };
    }>;
  };
  const agent = (id: string, c: string) =>
    sql
      .prepare(
        "INSERT INTO native_support_hub_messages(id,conversation_id,installation_id,role,sender,content,created_at) VALUES(?,?,'default','assistant','agent','private code',?)"
      )
      .run(id, c, new Date().toISOString());
  const pending = () => sql.prepare("SELECT * FROM native_email_outbox WHERE status='PENDING'").all();
  return { post, agent, pending, sql };
}
const consent = { action: 'subscribe', email: 'visitor@example.test', consent: true };
it('requires the owner and explicit consent, suppresses looping links and localizes handoff', async () => {
  const { post, agent, pending } = fixture();
  const { data } = await post({ message: '测试' }, 'messages');
  expect(data.reply.content).toContain('人工客服');
  expect(data.reply.actions?.length || 0).toBe(0);
  const { conversationId } = data;
  expect((await post({ ...consent, conversationId, visitorToken: 'unrelated_visitor' })).success).toBe(false);
  expect((await post({ ...consent, conversationId, consent: false })).success).toBe(false);
  expect((await post({ ...consent, conversationId, email: 'a@b.co\nBcc:test@example.test' })).success).toBe(false);
  agent('message_001', conversationId);
  expect(pending()).toHaveLength(0);
  expect((await post({ ...consent, conversationId })).success).toBe(true);
  expect(pending()).toHaveLength(1);
  await post({ action: 'unsubscribe', conversationId });
  expect(pending()).toHaveLength(0);
});
it('debounces three replies, rejects stale reads and cancels unread mail when seen', async () => {
  const { post, agent, pending, sql } = fixture();
  const {
    data: { conversationId },
  } = await post({ message: 'test' }, 'messages');
  await post({ ...consent, conversationId });
  for (const id of ['message_001', 'message_002', 'message_003']) agent(id, conversationId);
  expect(pending()).toHaveLength(1);
  expect(Date.parse(String(pending()[0].next_attempt_at)) - Date.parse(String(pending()[0].created_at))).toBe(180000);
  expect(pending()[0].text_body).not.toContain('private code');
  await post({ action: 'read', messageId: 'message_002', conversationId });
  expect(pending()).toHaveLength(1);
  await post({ action: 'read', messageId: 'message_003', conversationId });
  expect(pending()).toHaveLength(0);
  sql.exec("UPDATE native_support_hub_conversations SET notify_until='2020-01-01'");
  agent('message_004', conversationId);
  expect(pending()).toHaveLength(0);
});
