import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TRAFFIC_RULES, classifyTraffic } from 'shared/domain/traffic';

describe('traffic domain single source of truth', () => {
  const sharedDomain = path.resolve(__dirname, '../../../../packages/shared/src/domain/traffic');
  const nativeSource = path.resolve(__dirname, '../../../cloudflare-native-core-api/src');
  const nodeSource = path.resolve(__dirname, '../../src/core/traffic');

  it.each(['traffic-core.ts', 'traffic-default-rules.ts'])(
    'keeps %s solely in packages/shared/src/domain/traffic with no per-backend duplicates',
    (file) => {
      expect(existsSync(path.join(sharedDomain, file))).toBe(true);
      expect(existsSync(path.join(nodeSource, file))).toBe(false);
      expect(existsSync(path.join(nativeSource, file))).toBe(false);
    },
  );

  it('resolves canonical traffic helpers from shared/domain/traffic', () => {
    expect(DEFAULT_TRAFFIC_RULES.version).toBeGreaterThan(0);
    expect(
      classifyTraffic(
        {
          utmSource: null,
          utmMedium: null,
          utmCampaign: null,
          referrerHost: 'google.com',
          clickIds: [],
          hasAffiliate: false,
        },
        DEFAULT_TRAFFIC_RULES,
      ),
    ).toBe('search');
  });
});
