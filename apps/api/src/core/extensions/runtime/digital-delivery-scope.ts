import { AsyncLocalStorage } from 'node:async_hooks';
import {
  digitalDeliveryV1Methods,
  type DigitalDeliveryOperation, type DigitalDeliveryV1Input,
} from '@jiffoo/shared';
import { ContractCallError } from './contract-errors';

export type DigitalDeliveryAdmission = {
  authorization: DigitalDeliveryV1Input<DigitalDeliveryOperation>['authorization'];
  payload: Record<string, unknown>;
};
type Invocation = {
  input: DigitalDeliveryAdmission;
  generation: bigint;
  consumed: boolean;
  open: boolean;
  signal?: AbortSignal;
};
const scope = new AsyncLocalStorage<Invocation>();
const invoked = new WeakSet<object>();

export function reserveDigitalDelivery(input: DigitalDeliveryAdmission, generation: bigint): Invocation {
  const parsed = digitalDeliveryV1Methods[input.authorization.capability].input.safeParse(input);
  if (!parsed.success || invoked.has(input.authorization) || Date.parse(input.authorization.expiresAt) <= Date.now()) {
    throw new ContractCallError('CONTRACT_CALL_FAILED', 'Digital delivery admission rejected');
  }
  invoked.add(input.authorization);
  return { input: parsed.data, generation, consumed: false, open: true };
}

export async function withDigitalDeliveryInvocation<T>(invocation: Invocation, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  invocation.signal = signal;
  try { return await scope.run(invocation, run); }
  finally { invocation.open = false; }
}

export function isDigitalDeliveryInvocation() { return scope.getStore() !== undefined; }

export function consumeDigitalDelivery(installationId: string, generation: bigint, method: string) {
  const invocation = scope.getStore();
  if (!invocation?.open || invocation.consumed || invocation.signal?.aborted || invocation.generation !== generation) return;
  const { authorization } = invocation.input;
  if (authorization.installationId !== installationId || authorization.capability !== method ||
    Date.parse(authorization.expiresAt) <= Date.now()) return;
  invocation.consumed = true;
  Object.freeze(authorization.subject);
  Object.freeze(authorization);
  return invocation.input;
}
