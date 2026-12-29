import { z } from 'zod';
import { paymentAccountSchema, paymentWebhookInputSchema } from './payment-v2';

const id = z.string().min(1).max(255);
const money = z.string().regex(/^[1-9][0-9]{0,15}$/).refine(value => Number.isSafeInteger(Number(value)));
const request = z.object({
  account: paymentAccountSchema,
  providerPaymentId: id,
  providerRequestKey: id,
  amount: money,
  currency: z.string().regex(/^[A-Z]{3}$/),
}).strict();

export const refundProviderFactSchema = request.extend({
  providerRefundId: id.nullable(),
  status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'NOT_FOUND']),
  observedAt: z.string().datetime(),
  providerEventId: id.optional(),
  requestClosed: z.boolean(),
}).strict().superRefine((fact, ctx) => {
  if (fact.status === 'SUCCEEDED' && (!fact.providerRefundId || !fact.requestClosed)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Completed refund requires stable provider identity and a closed request' });
  }
});

export const observedRefundFactSchema = refundProviderFactSchema.innerType().extend({
  providerRequestKey: id.nullable(),
  providerRefundId: id,
}).strict().superRefine((fact, ctx) => {
  if (fact.status === 'SUCCEEDED' && !fact.requestClosed) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Completed refund requires a closed provider request' });
  }
});
export const refundWebhookOutcomeSchema = z.discriminatedUnion('verification', [
  z.object({ verification: z.literal('verified'), events: z.array(observedRefundFactSchema).max(20) }).strict(),
  z.object({ verification: z.literal('rejected') }).strict(),
]);

export const refundV1Methods = {
  describe: { input: z.object({ account: paymentAccountSchema }).strict(), output: z.object({ account: paymentAccountSchema, idempotentSubmission: z.literal(true), queryByRequestKey: z.literal(true) }).strict() },
  request: { input: request, output: refundProviderFactSchema },
  queryByRequestKey: { input: request, output: refundProviderFactSchema },
  handleWebhook: { input: paymentWebhookInputSchema, output: refundWebhookOutcomeSchema },
} as const;
export type RefundProviderRequest = z.infer<typeof request>;
export type RefundProviderFact = z.infer<typeof refundProviderFactSchema>;
export type ObservedRefundFact = z.infer<typeof observedRefundFactSchema>;
type Methods = { [M in keyof typeof refundV1Methods]: (input: z.infer<(typeof refundV1Methods)[M]['input']>) =>
  z.infer<(typeof refundV1Methods)[M]['output']> | Promise<z.infer<(typeof refundV1Methods)[M]['output']>> };
export type RefundAdapterV1 = Omit<Methods, 'handleWebhook'> & Partial<Pick<Methods, 'handleWebhook'>>;
