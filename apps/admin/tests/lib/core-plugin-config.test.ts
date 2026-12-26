import { describe, expect, it } from 'vitest';
import { corePluginConfigFields } from '@/lib/core-plugin-config';

describe('Core settings field contract', () => {
  it('maps declared settings, masks sensitive fields and keeps validation bounds and defaults', () => {
    const fields = corePluginConfigFields({
      type: 'object',
      required: ['token'],
      properties: {
        token: { type: 'string', sensitive: true, minLength: 8 },
        instructions: { type: 'string', title: 'Instructions', default: 'Pay manually.' },
        hours: { type: 'integer', minimum: 1, maximum: 720 },
      },
    });
    expect(Object.keys(fields ?? {})).toEqual(['token', 'instructions', 'hours']);
    expect(fields?.token).toMatchObject({ type: 'secret', required: true, minLength: 8 });
    expect(fields?.token?.placeholder).toBeUndefined();
    expect(fields?.instructions).toMatchObject({ type: 'string', label: 'Instructions', placeholder: 'Pay manually.' });
    expect(fields?.hours).toMatchObject({ type: 'integer', minimum: 1, maximum: 720 });
  });
});
