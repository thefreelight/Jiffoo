import { describe, expect, it } from 'vitest';
import vectors from '../../../scripts/fixtures/frontend-auth-rejection.json';
import { coreAuthRejection } from '../lib/core-errors';

describe('Shop Core authentication error adapter', () => {
  it.each(vectors.cases)('preserves Shop behavior for $id', async ({ status, code, shopCore }) => {
    const response = Response.json({ error: { code } }, { status });
    expect(await coreAuthRejection(response)).toBe(shopCore);
    expect(response.bodyUsed).toBe(false);
  });
});
