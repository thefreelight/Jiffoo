import { registerHostCapabilityAdapters } from './core/extensions/host-capabilities/service';
import { CatalogReadService } from './core/product';
import { AuthIdentityService } from './core/auth/identity-service';
import { requirePluginAction } from './core/auth/plugin-action-authorization';
import { AuditService } from './core/audit/service';
import { assertTaskOperation, requireTaskPrincipal, validateTaskPrincipal } from './core/plugins/tasks';
import { publishPromotion } from './core/promotion/catalogue';
import { registerPromotionQualification } from './core/promotion/qualification';
import { callContract } from './core/extensions/runtime/plugin-runtime';
import { PLUGIN_CONTRACT_VERSIONS } from '@jiffoo/shared';
import { proposePurchaseOrigin } from './core/plugin-pages/service';
import { initializePhase4CoreCapabilities } from './phase4-core-capabilities';
import { invalidateFulfillmentOrder, startUnitFulfillment, observeUnitFulfillment } from './core/order/fulfillment';
import { fulfillmentObservationEvidence, orderEntityId } from '@jiffoo/shared';
import { z } from 'zod';

/** Wire public domain projections at the process composition root. */
export function initializePluginHostCapabilities(): void {
  initializePhase4CoreCapabilities();
  registerPromotionQualification((slug, input) => callContract(slug, 'promotion', PLUGIN_CONTRACT_VERSIONS.promotion, 'qualify', input),
    (slug, input) => callContract(slug, 'promotion', PLUGIN_CONTRACT_VERSIONS.promotion, 'qualifyScoped', input));
  registerHostCapabilityAdapters({
    invalidateFulfillmentOrder,
    startFulfillment: async (tx, executor, input) => {
      const request = z.object({ orderId: orderEntityId, unitId: orderEntityId, idempotencyKey: orderEntityId }).strict().parse(input);
      const { id, requestKey, status } = await startUnitFulfillment(request.orderId, request.unitId, request.idempotencyKey, executor, tx);
      return { id, requestKey, status };
    },
    observeFulfillment: async (tx, executor, input) => {
      const request = z.object({ orderId: orderEntityId, executionId: orderEntityId, observation: fulfillmentObservationEvidence }).strict().parse(input);
      const { id, disposition } = await observeUnitFulfillment(request.orderId, request.executionId, request.observation, executor, tx);
      return { id, disposition };
    },
    requirePluginAction,
    proposePurchase: proposePurchaseOrigin,
    publishPromotion,
    catalogue: (ids, locale) => CatalogReadService.purchasableVariants(ids, locale),
    assertOperation: assertTaskOperation,
    principal: requireTaskPrincipal,
    validatePrincipal: validateTaskPrincipal,
    customers: (tx, input) => AuthIdentityService.customerDirectory(tx, input),
    audit: AuditService.write,
  });
}
