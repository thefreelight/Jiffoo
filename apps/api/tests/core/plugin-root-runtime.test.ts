import { describe, expect, it } from 'vitest';
import { pluginSigningError } from '@/core/extensions/runtime/plugin-signing-policy';

const legacy = {
  trustLevel: 'signed' as const,
  signingRoot: 'official',
  signingRootFingerprint: null,
  zipHash: 'a'.repeat(64),
};

describe('installed plugin root admission', () => {
  it('allows a legacy official install while the original root remains active', () => {
    expect(pluginSigningError(legacy)).toBeNull();
  });

  it.each([null, 'unknown'])('requires reinstall for a signed row with root %s', signingRoot => {
    expect(pluginSigningError({ ...legacy, signingRoot })).toMatchObject({
      code: 'PLUGIN_REINSTALL_REQUIRED', statusCode: 503,
    });
  });

  it.each(['official', 'test'])('does not treat an unknown %s fingerprint as a legacy row', signingRoot => {
    expect(pluginSigningError({ ...legacy, signingRoot, signingRootFingerprint: 'b'.repeat(64) }))
      .toMatchObject({ code: 'PLUGIN_REINSTALL_REQUIRED', statusCode: 503 });
  });
});
