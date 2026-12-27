import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { require: requireTs } = require('tsx/cjs/api');
const { notificationV3Methods } = requireTs('../packages/shared/src/extensions/contracts/notification-v3.ts', import.meta.url);
const { notificationReceiptOutputLimitError } = requireTs('../apps/api/src/core/extensions/runtime/notification-receipt-output.ts', import.meta.url);
const output = notificationV3Methods.verifyReceipt.output;

const receipt = {
  eventId: 'synthetic-event', providerMessageId: 'synthetic-message',
  notificationId: 'synthetic-notification', recipient: 'fixture@example.invalid',
  type: 'delivered', occurredAt: '2026-12-27T12:00:00.000Z',
};

test('verified receipt boundary accepts 100 events and still validates event contents', () => {
  assert.equal(notificationReceiptOutputLimitError({ outcome: 'verified', events: Array(100).fill(receipt) }), undefined);
  assert.equal(output.safeParse({ outcome: 'verified', events: Array(100).fill(receipt) }).success, true);
  assert.equal(output.safeParse({ outcome: 'verified', events: [{ ...receipt, recipient: 'invalid' }] }).success, false);
  for (const outcome of ['invalid', 'unavailable']) {
    const body = { outcome, code: 'SYNTHETIC' };
    assert.deepEqual(output.parse(body), body);
  }
});

test('an oversized verified batch raises the existing size issue without visiting any event', () => {
  const events = Array(101).fill(receipt);
  Object.defineProperty(events, 0, { get() { assert.fail('Oversized receipt visited an event'); } });
  const error = notificationReceiptOutputLimitError({ outcome: 'verified', events });
  const contract = output.safeParse({ outcome: 'verified', events: Array(101).fill(receipt) });
  assert.equal(contract.success, false);
  assert.deepEqual(error.issues, contract.error.issues);
});
