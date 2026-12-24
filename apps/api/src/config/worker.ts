export function paymentReconciliationSchedule() {
  if (process.env.ENABLE_PAYMENT_RECONCILIATION_JOB === 'false') return null;
  return {
    intervalMs: Number(process.env.PAYMENT_RECONCILIATION_INTERVAL_MS) || 600_000,
    limit: Number(process.env.PAYMENT_RECONCILIATION_LIMIT) || 100,
    minAgeMinutes: Number(process.env.PAYMENT_RECONCILIATION_MIN_AGE_MINUTES) || 2,
  };
}
