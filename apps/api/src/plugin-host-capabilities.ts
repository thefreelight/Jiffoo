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

/** Wire public domain projections at the process composition root. */
export function initializePluginHostCapabilities(): void {
  initializePhase4CoreCapabilities();
  registerPromotionQualification((slug, input) => callContract(slug, 'promotion', PLUGIN_CONTRACT_VERSIONS.promotion, 'qualify', input));
  registerHostCapabilityAdapters({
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
