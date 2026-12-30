import { z } from 'zod';
import { orderEntityId } from '../../advanced-orders';

export const digitalDeliveryOperations = ['prepare', 'release'] as const;
export type DigitalDeliveryOperation = typeof digitalDeliveryOperations[number];
export const digitalDeliveryByteLimit = 32 * 1024;

const grant = <M extends DigitalDeliveryOperation>(capability: M) => z.object({
  installationId: z.string().min(1),
  orderId: orderEntityId,
  unitId: orderEntityId,
  capability: z.literal(capability),
  requestId: z.string().uuid(),
  expiresAt: z.string().datetime(),
  subject: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('GUEST') }).strict(),
    z.object({ kind: z.literal('ACCOUNT'), customerId: orderEntityId }).strict(),
  ]),
  ownershipRevision: z.string().min(1),
  claimedAt: z.string().datetime().nullable(),
}).strict();

const payload = z.record(z.string(), z.unknown());
const method = <M extends DigitalDeliveryOperation>(capability: M) => ({
  input: z.object({ authorization: grant(capability), payload }).strict(),
  output: z.object({ payload }).strict(),
});

/** The payload belongs to the provider. It must contain inline JSON, never a public object URL. */
export const digitalDeliveryV1Methods = { prepare: method('prepare'), release: method('release') };
export type DigitalDeliveryV1Input<M extends DigitalDeliveryOperation> = z.infer<typeof digitalDeliveryV1Methods[M]['input']>;
export type DigitalDeliveryV1Output = z.infer<typeof digitalDeliveryV1Methods.release.output>;
