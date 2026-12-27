/** @param {import('@jiffoo/shared').PluginContext} ctx */
function register(ctx) {
  ctx.contracts.implement('notification', 3, { send: (input) => {
    const request = /** @type {{ idempotencyKey?: unknown }} */ (input);
    ctx.logger.info('Console email accepted');
    return { outcome: 'accepted', providerMessageId: `console_${String(request.idempotencyKey)}` };
  }, verifyReceipt: () => ({ outcome: 'unavailable', code: 'RECEIPTS_UNSUPPORTED' }) });
}
module.exports = { register };
