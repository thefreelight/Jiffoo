export interface NamedScheduledJob<Env> {
  readonly name: string;
  readonly run: (env: Env) => Promise<unknown>;
}

/**
 * Executes a list of named scheduled jobs concurrently with error isolation.
 *
 * Each result is keyed directly by `job.name` rather than positional array
 * destructuring, preventing silent log-label drift when jobs are added,
 * removed, or reordered.
 */
export async function runNamedScheduledJobs<Env>(
  jobs: readonly NamedScheduledJob<Env>[],
  env: Env,
): Promise<Record<string, unknown>> {
  const seen = new Set<string>();
  for (const job of jobs) {
    if (seen.has(job.name)) {
      throw new Error(`Duplicate scheduled job name: ${job.name}`);
    }
    seen.add(job.name);
  }

  const settled = await Promise.allSettled(jobs.map((job) => job.run(env)));
  const report: Record<string, unknown> = {};
  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i];
    const outcome = settled[i];
    report[job.name] =
      outcome.status === 'fulfilled'
        ? outcome.value
        : { error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) };
  }
  return report;
}
