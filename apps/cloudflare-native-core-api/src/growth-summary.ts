import type { NativeAuthEnv } from './auth';
import { readTrafficReport } from './traffic';
import { parseTrafficReportQuery, trafficDayKey } from './traffic-core';

type Metric = { id: string; value: number };

/** Only aggregate counts leave the worker. The period is today in the viewer's zone. */
export async function growthSummary(
  env: NativeAuthEnv,
  paid: ReadonlySet<string>,
  trafficEnabled: boolean,
  offset: string | null,
): Promise<Metric[]> {
  const tz = Math.max(-840, Math.min(840, Math.trunc(Number(offset) || 0)));
  const today = String(trafficDayKey(Date.now(), tz));
  const query = parseTrafficReportQuery(new URLSearchParams({ from: today, to: today, tz: String(tz) }));
  if (!query) return [];
  const [start, end] = query.range.map(ms => new Date(ms).toISOString());
  const jobs: Promise<Metric[]>[] = [];
  async function count(id: string, sql: string): Promise<Metric[]> {
    const row = await env.DB.prepare(sql).bind(start, end).first<{ n: number }>();
    return row && Number.isSafeInteger(row.n) && row.n >= 0 ? [{ id, value: row.n }] : [];
  }

  if (paid.has('affiliate')) {
    jobs.push(count('affiliate', `SELECT COUNT(DISTINCT order_id) AS n FROM native_affiliate_commissions
      WHERE status IN ('pending','paid') AND julianday(created_at) >= julianday(?1) AND julianday(created_at) < julianday(?2)`));
  }
  if (paid.has('support-hub')) {
    jobs.push(count('support', `SELECT COUNT(*) AS n FROM native_support_hub_conversations
      WHERE installation_id = 'default' AND message_count > 0 AND created_at >= ?1 AND created_at < ?2`));
  }
  if (paid.has('creator-crm')) {
    jobs.push(count('creator', `SELECT COUNT(DISTINCT contact_key) AS n FROM native_creator_members
      WHERE channel = 'email' AND last_outreach_at >= ?1 AND last_outreach_at < ?2`));
  }
  // Referrals are measured by Traffic Analytics, not ranking or AI citation counts.
  if (trafficEnabled && (paid.has('programmatic-seo') || paid.has('aeo-booster'))) {
    jobs.push(readTrafficReport(env, query).then(report => {
      if (report.collection !== 'on') return [];
      const rows: Metric[] = [{ id: 'visits', value: report.summary.visits }];
      for (const { channel, visits } of report.channels) {
        if ((channel === 'search' && paid.has('programmatic-seo')) ||
            (channel === 'ai' && paid.has('aeo-booster'))) rows.push({ id: channel, value: visits });
      }
      return rows;
    }));
  }
  const results = await Promise.allSettled(jobs);
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}
