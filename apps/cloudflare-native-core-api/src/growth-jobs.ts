import { getNativePluginConfig, type PluginSettingsEnv } from './plugin-settings';
import { NATIVE_PLUGIN_MODULES } from './native-plugin-modules/registry';

type Input = Record<string, string>;
type Outcome = {
  state: 'done' | 'pending' | 'manual' | 'suppressed' | 'empty';
  summary: string; receipt?: string; values?: Record<string, number>;
};
export interface GrowthProvider {
  label: string;
  daily?: boolean;
  fields: readonly { key: string; label: string; max?: number; options?: readonly string[]; multiple?: boolean; optional?: boolean }[];
  normalize?(input: Input): Input;
  validate?(input: Input): void;
  run(context: {
    id: string; input: Input; config: Record<string, unknown>; now: number; receipt?: string;
    request(url: string, init: RequestInit): Promise<unknown>;
    latest(source: string, field: string, value: string): Promise<Input | null>;
    enqueue(target: string, input: Input): Promise<void>;
  }): Promise<Outcome>;
}
type Job = {
  id: string; payload: string; state: string; due: number; repeat: number;
  receipt: string | null; polls: number; summary: string; updated: number;
};
export function growthProviders() {
  const providers = new Map<string, GrowthProvider>();
  for (const module of NATIVE_PLUGIN_MODULES) {
    if (module.growth && /^[a-z][a-z0-9-]{0,63}$/.test(module.id)) providers.set(module.id, module.growth);
  }
  return providers;
}

async function storage(db: D1Database, slug: string) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(slug)) throw Error('invalid slug');
  const table = slug.replaceAll('-', '_') + '_growth_jobs_v1';
  await db.prepare(`CREATE TABLE IF NOT EXISTS ${table} (
    id TEXT PRIMARY KEY, payload TEXT NOT NULL, due INTEGER NOT NULL, repeat INTEGER NOT NULL,
    state TEXT NOT NULL, receipt TEXT, summary TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL,
    polls INTEGER NOT NULL DEFAULT 0, figures TEXT, UNIQUE(payload,due))`).run();
  return table;
}

function normalize(provider: GrowthProvider, raw: unknown) {
  const data = raw as Input;
  const input: Input = {};
  for (const field of provider.fields) {
    const text = data?.[field.key] ?? '';
    if (typeof text !== 'string' || (!text.trim() && !field.optional) ||
        text.length > (field.max ?? 256) || (field.options && !field.options.includes(text))) throw Error('invalid field');
    input[field.key] = text.trim();
  }
  const result = provider.normalize?.(input) ?? input;
  provider.validate?.(result);
  return result;
}

export async function queueGrowthJob(db: D1Database, slug: string, provider: GrowthProvider,
  raw: unknown, due: number, daily: boolean, now = Date.now()) {
  if (!Number.isSafeInteger(due) || due < now - 300000 || due > now + 366 * 86400000 ||
    (daily && !provider.daily)) throw Error('invalid schedule');
  // Expand a deliberate multi-channel selection only after validating every destination.
  const multi = provider.fields.find(field => field.multiple && field.options);
  const selected = multi && (raw as Record<string, unknown>)?.[multi.key];
  const inputs = multi && Array.isArray(selected)
    ? [...new Set(selected)].map(option => ({ ...(raw as Input), [multi.key]: option }))
    : [raw];
  if (!inputs.length || inputs.length > 12) throw Error('invalid selection');
  const payloads = inputs.map(item => JSON.stringify(normalize(provider, item)));
  const table = await storage(db, slug);
  const statements = payloads.map(payload => db.prepare(`INSERT INTO ${table}(id,payload,due,repeat,state,updated)
    VALUES(?,?,?,?, 'queued',?) ON CONFLICT(payload,due) DO NOTHING`)
    .bind(crypto.randomUUID(), payload, due, Number(daily), now));
  if (statements.length === 1) return (await statements[0].run()).meta.changes === 1;
  return (await db.batch(statements)).some(result => result.meta.changes === 1);
}

export async function growthWorkspace(env: PluginSettingsEnv, paid: Map<string, GrowthProvider>, request: Request) {
  if (request.method === 'POST') {
    const body = await request.json() as { slug: string; id?: string; action?: string; claim?: string; receipt?: string; input?: unknown; due?: number; daily?: boolean };
    const provider = paid.get(body.slug);
    if (!provider) throw Error('unavailable');
    if (body.id) {
      const table = await storage(env.DB, body.slug);
      if (body.action === 'claim') {
        const claim = crypto.randomUUID();
        const row = await env.DB.prepare(`UPDATE ${table} SET state='browser',receipt=?,updated=?
          WHERE id=? AND state='manual' RETURNING payload`).bind(claim, Date.now(), body.id).first<{payload: string}>();
        if (!row) throw Error('already claimed');
        return { claim, input: JSON.parse(row.payload) };
      }
      if (body.action === 'report') {
        if (typeof body.claim !== 'string' || typeof body.receipt !== 'string' ||
          !/^[A-Za-z0-9._:-]{1,200}$/.test(body.receipt)) throw Error('invalid receipt');
        // A browser-reported identifier is not an independently verified server receipt.
        const result = await env.DB.prepare(`UPDATE ${table} SET state='reported',receipt=?,summary='',updated=?
          WHERE id=? AND state='browser' AND receipt=?`).bind(body.receipt, Date.now(), body.id, body.claim).run();
        if (!result.meta.changes) throw Error('claim mismatch');
        return { saved: true };
      }
      const result = await env.DB.prepare(`UPDATE ${table} SET state='cancelled',updated=?
        WHERE id=? AND state='queued'`).bind(Date.now(), body.id).run();
      if (!result.meta.changes) throw Error('not queued');
    } else {
      if (body.slug === 'playbook-runtime' && (!paid.has('hubspot-sync') ||
        ((body.input as Input)?.action === 'crm-and-email' && !paid.has('email-campaigns')))) throw Error('missing dependency');
      await queueGrowthJob(env.DB, body.slug, provider, body.input, Number(body.due), body.daily === true);
    }
    return { saved: true };
  }
  const now = Date.now();
  const offset = Math.max(-840, Math.min(840, Number(new URL(request.url).searchParams.get('tz')) || 0));
  const start = Math.floor((now + offset * 60000) / 86400000) * 86400000 - offset * 60000;
  const groups = await Promise.allSettled([...paid].map(async ([slug, provider]) => {
    const table = await storage(env.DB, slug);
    const rows = await env.DB.prepare(`SELECT id,payload,due,repeat,state,CASE WHEN state='browser' THEN NULL ELSE receipt END AS receipt,summary,updated FROM ${table}
      ORDER BY updated DESC,rowid DESC LIMIT 40`).all<Job>();
    const counts = await env.DB.prepare(`SELECT SUM(CASE WHEN state='reported' THEN 1 ELSE 0 END) AS reported, COUNT(*) FILTER (WHERE state='done') AS completed,
      COUNT(DISTINCT json_extract(payload,'$.video')) FILTER (WHERE state='done') AS assets,
      SUM(json_extract(figures,'$.mentions')) AS mentions, SUM(json_extract(figures,'$.citations')) AS citations
      FROM ${table} WHERE updated>=? AND state IN ('done','reported')`).bind(start).first();
    const channels = slug === 'social-publisher' ? (await env.DB.prepare(
      `SELECT json_extract(payload,'$.platform') AS platform, COUNT(*) AS total FROM ${table}
       WHERE updated>=? AND state='done' GROUP BY platform ORDER BY total DESC`).bind(start).all()).results : undefined;
    return { slug, channels, label: provider.label, daily: !!provider.daily, fields: provider.fields, counts,
      jobs: rows.results.map(({ payload, ...job }) => ({ ...job, input: JSON.parse(payload) })) };
  }));
  return groups.flatMap(group => group.status === 'fulfilled' ? [group.value] : []);
}

async function providerRequest(url: string, init: RequestInit) {
  if (new URL(url).protocol !== 'https:') throw Error('invalid protocol');
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error('provider rejected');
  return response.json();
}

export async function runGrowthQueue(env: PluginSettingsEnv, paid: Map<string, GrowthProvider>, now = Date.now()) {
  const db = env.DB;
  const tables = new Map<string, string>();
  for (const slug of paid.keys()) tables.set(slug, await storage(db, slug));
  let processed = 0;
  for (const [slug, provider] of paid) {
    const table = tables.get(slug)!;
    // Never replay an interrupted submission: the supplier may already have accepted it.
    await db.prepare(`UPDATE ${table} SET state='review',receipt=CASE WHEN state='browser' THEN NULL ELSE receipt END WHERE state IN ('running','browser') AND updated<?`).bind(now - 600000).run();
    const jobs = await db.prepare(`SELECT * FROM ${table} WHERE (state='queued' AND due<=?) OR
      (state='pending' AND updated<=?) ORDER BY due,rowid LIMIT 4`).bind(now, now - 60000).all<Job>();
    if (!jobs.results.length) continue;
    const settings = await getNativePluginConfig(env, slug);
    if (!settings?.enabled) continue;
    for (const job of jobs.results) {
      const lock = await db.prepare(`UPDATE ${table} SET state='running',updated=?
        WHERE id=? AND state=? AND updated=?`).bind(now, job.id, job.state, job.updated).run();
      if (!lock.meta.changes) continue;
      processed++;
      try {
        const input = JSON.parse(job.payload);
        if (slug === 'playbook-runtime' && input.action === 'crm-and-email' && !paid.has('email-campaigns'))
          throw Error('missing dependency');
        const outcome = await provider.run({
          input, config: settings.config, now, id: job.id,
          receipt: job.receipt ?? undefined, request: providerRequest,
          async latest(source, field, value) {
            const sourceTable = tables.get(source);
            if (!sourceTable || field !== 'email' || source !== 'lead-capture' ||
              !['playbook-runtime', 'email-campaigns', 'hubspot-sync'].includes(slug)) return null;
            // A pending opt-out already blocks sending. An opt-in requires completed registration.
            const row = await db.prepare(`SELECT payload,state FROM ${sourceTable}
              WHERE json_extract(payload,'$.email')=? AND state!='cancelled' AND due<=?
              ORDER BY due DESC,rowid DESC LIMIT 1`).bind(value, now).first<Job>();
            return row?.state === 'done' ? JSON.parse(row.payload) : null;
          },
          async enqueue(target, input) {
            const child = paid.get(target);
            if (!child || slug !== 'playbook-runtime' || !['email-campaigns','hubspot-sync'].includes(target))
              throw Error('missing dependency');
            await queueGrowthJob(db, target, child, input, now, false, now);
          },
        });
        if (outcome.state === 'pending' && (!outcome.receipt || job.polls >= 96)) throw Error('review');
        const update = db.prepare(`UPDATE ${table} SET state=?,summary=?,receipt=?,figures=?,polls=polls+1,updated=?
          WHERE id=? AND state='running'`).bind(outcome.state, outcome.summary.slice(0, 512),
            outcome.receipt ?? null, JSON.stringify(outcome.values ?? {}), now, job.id);
        if (job.repeat && ['done','empty'].includes(outcome.state)) {
          const next = job.due + (1 + Math.floor((now - job.due) / 86400000)) * 86400000;
          await db.batch([update, db.prepare(`INSERT INTO ${table}(id,payload,due,repeat,state,updated)
            VALUES(?,?,?,1,'queued',?) ON CONFLICT(payload,due) DO NOTHING`)
            .bind(crypto.randomUUID(), job.payload, next, now)]);
        } else await update.run();
      } catch {
        await db.prepare(`UPDATE ${table} SET state='review',updated=? WHERE id=? AND state='running'`)
          .bind(now, job.id).run();
      }
    }
  }
  return { processed };
}
