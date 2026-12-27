import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { register } = require('../apps/api/builtin-plugins/console-email/index.js');

test('the console provider keeps v3 acceptance, retry identity and receipt semantics without logging message data', () => {
  let handlers;
  const messages = [];
  register({
    contracts: { implement(name, version, value) {
      assert.deepEqual([name, version], ['notification', 3]);
      handlers = value;
    } },
    logger: { info(...args) { messages.push(args); } },
  });
  const input = {
    channel: 'email', to: 'fixture@example.invalid', locale: 'en',
    createdAt: '2026-12-27T12:00:00.000Z', idempotencyKey: 'fixture-private-message-key',
    subject: 'Fixture private subject', html: '<p>Fixture private HTML</p>',
    text: 'Fixture private body\nFixture synthetic token',
  };
  const accepted = { outcome: 'accepted', providerMessageId: 'console_fixture-private-message-key' };
  assert.deepEqual(handlers.send(input), accepted);
  assert.deepEqual(handlers.send(input), accepted);
  assert.deepEqual(handlers.verifyReceipt({ rawBody: '{}', headers: {} }), { outcome: 'unavailable', code: 'RECEIPTS_UNSUPPORTED' });
  assert.deepEqual(messages, [['Console email accepted'], ['Console email accepted']]);
});
