import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { growthWorkspace, queueGrowthJob, runGrowthQueue, type GrowthProvider } from './growth-jobs';
import type { PluginSettingsEnv } from './plugin-settings';

const settings = vi.hoisted(() => vi.fn());
vi.mock('./plugin-settings', () => ({ getNativePluginConfig: settings }));
const now = Date.UTC(2026, 11, 28, 6);
const day = 86400000;
let sql: DatabaseSync;
let env: PluginSettingsEnv;
const endpoint = 'https://example.org/api/v1/admin/market/growth/jobs';
function provider(run: GrowthProvider['run']): GrowthProvider {
  return { label: 'Test', fields: [{ key: 'topic', label: 'Topic', max: 12 }], run };
}
const input = { topic: 'example' };
const success = async () => ({ state: 'done', summary: 'ok' } as const);

beforeEach(() => {
  settings.mockReset().mockResolvedValue({ enabled: true, config: {} });
  sql = new DatabaseSync(':memory:');
  function prepare(query: string, values: (number | string | null)[] = []) {
    return {
      bind: (...args: typeof values) => prepare(query, args),
      first: async () => sql.prepare(query).get(...values),
      all: async () => ({ results: sql.prepare(query).all(...values) }),
      run: async () => ({ meta: { changes: sql.prepare(query).run(...values).changes } }),
    };
  }
  env = { DB: { prepare, batch: async (actions: ReturnType<typeof prepare>[]) => {
    sql.exec('BEGIN');
    try {
      const results = [];
      for (const action of actions) results.push(await action.run());
      sql.exec('COMMIT');
      return results;
    } catch (e) { sql.exec('ROLLBACK'); throw e; }
  } } } as unknown as PluginSettingsEnv;
});
afterEach(() => { sql.close(); vi.restoreAllMocks(); });

describe('licensed growth work', () => {
  it('validates fields and rejects unauthorized scheduling and repeats', async () => {
    const p = provider(success);
    await expect(queueGrowthJob(env.DB, 'test', p, {}, now, false, now)).rejects.toThrow();
    await expect(queueGrowthJob(env.DB, 'test', p, input, now, true, now)).rejects.toThrow();
    await expect(growthWorkspace(env, new Map(), new Request(endpoint, {
      method: 'POST', body: JSON.stringify({ slug: 'test', due: now, input }),
    }))).rejects.toThrow();
  });
  it('deduplicates across submissions, isolates disabled providers and claims each job once', async () => {
    const run = vi.fn(success);
    const p = provider(run);
    const paid = new Map([['test', p]]);
    expect(await queueGrowthJob(env.DB, 'test', p, input, now, false, now)).toBe(true);
    expect(await queueGrowthJob(env.DB, 'test', p, input, now, false, now)).toBe(false);
    await runGrowthQueue(env, paid, now - 1);
    await runGrowthQueue(env, new Map(), now);
    settings.mockResolvedValueOnce({ enabled: false });
    await runGrowthQueue(env, paid, now);
    expect(run).not.toHaveBeenCalled();
    await Promise.all([runGrowthQueue(env, paid, now), runGrowthQueue(env, paid, now)]);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('validates the whole selection before inserting one job per distinct platform', async () => {
    const p = { ...provider(success), fields: [{ key: 'topic', label: 'Topic', options: ['a', 'b'], multiple: true }] };
    const queue = (topic: string[]) => queueGrowthJob(env.DB, 'test', p, { topic }, now, false, now);
    await expect(queue([])).rejects.toThrow();
    await expect(queue(['a', 'c'])).rejects.toThrow();
    expect(await queue(['a', 'b', 'a'])).toBe(true);
    expect(await queue(['b', 'a'])).toBe(false);
    expect(sql.prepare('SELECT COUNT(*) AS n FROM test_growth_jobs_v1').get()?.n).toBe(2);
  });
  it('polls by receipt, never counts pending, and does not auto-replay uncertain sends', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const p = provider(async ({ receipt }) => receipt ? success() :
      { state: 'pending', receipt: 'remote', summary: 'pending' });
    const bad = provider(async () => { throw Error('redacted'); });
    const paid = new Map([['test', p], ['bad', bad]]);
    for (const [slug, item] of paid) await queueGrowthJob(env.DB, slug, item, input, now, false, now);
    await runGrowthQueue(env, paid, now);
    const first = await growthWorkspace(env, paid, new Request(endpoint));
    expect(first).toMatchObject([{ counts: { completed: 0 }, jobs: [{ receipt: 'remote', state: 'pending' }] },
      { jobs: [{ state: 'review', summary: '' }] }]);
    expect((await runGrowthQueue(env, paid, now + 60000)).processed).toBe(1);
    expect(await growthWorkspace(env, paid, new Request(endpoint))).toMatchObject([
      { counts: { completed: 1 } }, { counts: { completed: 0 } },
    ]);
  });
  it('schedules the next future day once, supports cancellation and stores citation evidence', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const p = { ...provider(async () => ({ ...await success(), values: { mentions: 1, citations: 0 } })), daily: true };
    const paid = new Map([['test', p]]);
    await queueGrowthJob(env.DB, 'test', p, input, now, true, now);
    await runGrowthQueue(env, paid, now + 2 * day);
    const queued = sql.prepare("SELECT * FROM test_growth_jobs_v1 WHERE state='queued'").get()!;
    expect(queued.due).toBe(now + 3 * day);
    await growthWorkspace(env, paid, new Request(endpoint, { method: 'POST', body: JSON.stringify({ slug: 'test', id: queued.id }) }));
    expect((await runGrowthQueue(env, paid, now + 4 * day)).processed).toBe(0);
    expect(sql.prepare("SELECT figures FROM test_growth_jobs_v1 WHERE state='done'").get()?.figures)
      .toBe('{"mentions":1,"citations":0}');
  });
  it('denies a scheduled email after withdrawal even before the withdrawal is processed', async () => {
    const lead: GrowthProvider = { label: 'Lead', fields: [{ key: 'email', label: 'Email' }], run: success };
    const send = vi.fn();
    const email = provider(async ctx => {
      if (await ctx.latest('lead-capture', 'email', 'a@example.org')) send();
      return success();
    });
    const paid = new Map([['email-campaigns', email], ['lead-capture', lead]]);
    await queueGrowthJob(env.DB, 'lead-capture', lead, { email: 'a@example.org' }, now, false, now);
    await runGrowthQueue(env, paid, now);
    await queueGrowthJob(env.DB, 'lead-capture', lead, { email: 'a@example.org' }, now + 1, false, now);
    await queueGrowthJob(env.DB, 'email-campaigns', email, input, now + 1, false, now);
    await runGrowthQueue(env, paid, now + 1);
    expect(send).not.toHaveBeenCalled();
  });
});

it('claims a handoff once and separates browser reports from server-confirmed posts', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const p = provider(async () => ({ state: 'manual', summary: 'manual' }));
  const paid = new Map([['test', p]]);
  await queueGrowthJob(env.DB, 'test', p, input, now, false, now);
  await runGrowthQueue(env, paid, now);
  const id = sql.prepare('SELECT id FROM test_growth_jobs_v1').get()!.id;
  const post = (action: string, claim?: string) => growthWorkspace(env, paid, new Request(endpoint, {
    method: 'POST', body: JSON.stringify({ id, slug: 'test', action, claim, receipt: 'video-1' }),
  }));
  const { claim } = await post('claim') as { claim: string };
  await expect(post('claim')).rejects.toThrow();
  await expect(post('report', 'wrong')).rejects.toThrow();
  expect(JSON.stringify(await growthWorkspace(env, paid, new Request(endpoint)))).not.toContain(claim);
  await post('report', claim);
  await expect(post('report', claim)).rejects.toThrow();
  expect(await growthWorkspace(env, paid, new Request(endpoint))).toMatchObject([
    { counts: { completed: 0, reported: 1 }, jobs: [{ state: 'reported', receipt: 'video-1' }] },
  ]);
});
