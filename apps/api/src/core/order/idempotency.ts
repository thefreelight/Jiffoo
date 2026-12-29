const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

export function normalizeOrderIdempotencyKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= MAX_IDEMPOTENCY_KEY_LENGTH ? trimmed : null;
}
