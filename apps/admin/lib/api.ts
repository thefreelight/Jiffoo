/**
 * Admin API Client — Barrel Entrypoint
 *
 * Domain implementations live under `./api/*` so each domain can evolve
 * independently without merge conflicts.
 */

export * from './api/client';
export * from './api/commerce';
export * from './api/extensions';
export * from './api/analytics';
export * from './api/growth';
export * from './api/system';
export { apiClient as default } from './api/client';
