import type { Phase4CoreCapabilities } from '@/phase4-core-capabilities';

let capabilities: Readonly<Phase4CoreCapabilities> | undefined;

export function registerPhase4Core(value: Phase4CoreCapabilities) {
  capabilities = Object.freeze({ ...value });
}

export function phase4Core(): Readonly<Phase4CoreCapabilities> {
  if (!capabilities) throw new Error('Phase 4 Core capabilities are not initialized');
  return capabilities;
}
