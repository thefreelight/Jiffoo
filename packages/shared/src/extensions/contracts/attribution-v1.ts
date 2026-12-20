import { z } from 'zod';

export const attributionV1Methods = {
  describe: { input: z.object({}).strict(), output: z.object({ ready: z.boolean() }).strict() },
  resolve: {
    input: z.object({ code: z.string().min(1).max(128), customerId: z.string().min(1).nullable(), previousReference: z.string().min(1).max(512).nullable() }).strict(),
    output: z.discriminatedUnion('outcome', [
      z.object({ outcome: z.literal('attributed'), reference: z.string().min(1).max(512), expiresAt: z.string().datetime() }).strict(),
      z.object({ outcome: z.literal('ignored') }).strict(),
      z.object({ outcome: z.literal('unavailable') }).strict(),
    ]),
  },
} as const;
export type AttributionV1Method = keyof typeof attributionV1Methods;
export type AttributionV1Input<M extends AttributionV1Method> = z.infer<(typeof attributionV1Methods)[M]['input']>;
export type AttributionV1Output<M extends AttributionV1Method> = z.infer<(typeof attributionV1Methods)[M]['output']>;

