import { deliverCoreEvent } from '@/infra/events/core-subscribers';
import { EventDeliveryEngine } from '@/infra/events/delivery';

export function createWorkerEventDelivery(workerId: string, options?: ConstructorParameters<typeof EventDeliveryEngine>[2]): EventDeliveryEngine {
  return new EventDeliveryEngine(workerId, deliverCoreEvent, options);
}
