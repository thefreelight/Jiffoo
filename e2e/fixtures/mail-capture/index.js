const { appendFile } = require('node:fs/promises');
const { isAbsolute } = require('node:path');

const targets = new Map([
  ['owner@e2e.example', { subject: 'Reset your password', url: new URL('http://127.0.0.1:3002/en/auth/reset-password') }],
  ['shop-register@e2e.example', { subject: '验证邮箱', url: new URL('http://127.0.0.1:3003/zh-Hans/verify-email') }],
]);

function selectLink(target, text) {
  if (typeof text !== 'string') return null;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/g)) {
    try {
      const url = new URL(match[0]);
      if (url.origin === target.origin && url.pathname === target.pathname
        && !url.username && !url.password && !url.hash
        && [...url.searchParams.keys()].join(',') === 'token' && url.searchParams.get('token')) {
        return { path: target.pathname, url: url.href };
      }
    } catch {
      // Ignore malformed links without logging mail content.
    }
  }
  return null;
}

module.exports = { register(ctx) {
  const mailbox = process.env.JIFFOO_E2E_MAILBOX;
  if (process.env.EXTENSION_TEST_SIGNING_MODE !== 'true' || !mailbox || !isAbsolute(mailbox)) {
    throw new Error('E2E notification capture is unavailable');
  }
  ctx.contracts.implement('notification', 3, {
    async send(input) {
      const target = targets.get(input.to);
      if (target && typeof input.subject === 'string' && input.subject.endsWith(': ' + target.subject)) {
        const link = selectLink(target.url, input.text);
        if (!link) return { outcome: 'rejected', code: 'E2E_MAIL_LINK_INVALID' };
        try {
          await appendFile(mailbox, JSON.stringify(link) + '\n', { mode: 0o600 });
        } catch {
          // Delivery must not report success when its private recipient sink failed.
          return { outcome: 'retryable', code: 'E2E_MAILBOX_UNAVAILABLE' };
        }
      }
      return { outcome: 'accepted', providerMessageId: `e2e-capture_${input.idempotencyKey}` };
    },
    verifyReceipt: () => ({ outcome: 'unavailable', code: 'RECEIPTS_UNSUPPORTED' }),
  });
} };
