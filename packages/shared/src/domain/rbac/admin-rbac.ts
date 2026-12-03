/**
 * Admin RBAC policy & access resolution (Single Source of Truth).
 *
 * Pure, runtime-neutral TypeScript shared directly by:
 *  - `apps/api` (Node/Fastify)
 *  - `apps/cloudflare-native-core-api` (Cloudflare Workers)
 *  - `apps/admin` (Next.js Admin UI via `shared` / `@shared/security`)
 */

export const ADMIN_ROLES = {
  OWNER: 'OWNER',
  ADMIN: 'ADMIN',
  CATALOG_MANAGER: 'CATALOG_MANAGER',
  OPERATIONS_MANAGER: 'OPERATIONS_MANAGER',
  SUPPORT_AGENT: 'SUPPORT_AGENT',
  ANALYST: 'ANALYST',
} as const;

export type AdminRole = typeof ADMIN_ROLES[keyof typeof ADMIN_ROLES];

export const ADMIN_PERMISSIONS = {
  DASHBOARD_READ: 'dashboard.read',
  CUSTOMERS_READ: 'customers.read',
  CUSTOMERS_WRITE: 'customers.write',
  CUSTOMERS_CREDENTIALS_RESET: 'customers.credentials.reset',
  STAFF_READ: 'staff.read',
  STAFF_WRITE: 'staff.write',
  PRODUCTS_READ: 'products.read',
  PRODUCTS_WRITE: 'products.write',
  PRODUCTS_SOURCE_ACK: 'products.source.ack',
  ORDERS_READ: 'orders.read',
  ORDERS_WRITE: 'orders.write',
  ORDERS_REFUND: 'orders.refund',
  INVENTORY_READ: 'inventory.read',
  INVENTORY_WRITE: 'inventory.write',
  INVENTORY_FORECAST: 'inventory.forecast',
  THEMES_READ: 'themes.read',
  THEMES_WRITE: 'themes.write',
  PLUGINS_READ: 'plugins.read',
  PLUGINS_WRITE: 'plugins.write',
  MARKET_READ: 'market.read',
  MARKET_INSTALL: 'market.install',
  PLATFORM_CONNECTION_READ: 'platformConnection.read',
  PLATFORM_CONNECTION_WRITE: 'platformConnection.write',
  STORE_READ: 'store.read',
  STORE_WRITE: 'store.write',
  SETTINGS_READ: 'settings.read',
  SETTINGS_WRITE: 'settings.write',
  HEALTH_READ: 'health.read',
  WEBHOOKS_READ: 'webhooks.read',
  WEBHOOKS_WRITE: 'webhooks.write',
  CATALOG_IMPORT_RUN: 'catalogImport.run',
  SUPPORT_READ: 'support.read',
  SUPPORT_WRITE: 'support.write',
} as const;

export type AdminPermission = typeof ADMIN_PERMISSIONS[keyof typeof ADMIN_PERMISSIONS];

export const ADMIN_PERMISSION_GROUPS = {
  DASHBOARD: [ADMIN_PERMISSIONS.DASHBOARD_READ],
  CUSTOMERS: [
    ADMIN_PERMISSIONS.CUSTOMERS_READ,
    ADMIN_PERMISSIONS.CUSTOMERS_WRITE,
    ADMIN_PERMISSIONS.CUSTOMERS_CREDENTIALS_RESET,
  ],
  STAFF: [
    ADMIN_PERMISSIONS.STAFF_READ,
    ADMIN_PERMISSIONS.STAFF_WRITE,
  ],
  PRODUCTS: [
    ADMIN_PERMISSIONS.PRODUCTS_READ,
    ADMIN_PERMISSIONS.PRODUCTS_WRITE,
    ADMIN_PERMISSIONS.PRODUCTS_SOURCE_ACK,
  ],
  ORDERS: [
    ADMIN_PERMISSIONS.ORDERS_READ,
    ADMIN_PERMISSIONS.ORDERS_WRITE,
    ADMIN_PERMISSIONS.ORDERS_REFUND,
  ],
  INVENTORY: [
    ADMIN_PERMISSIONS.INVENTORY_READ,
    ADMIN_PERMISSIONS.INVENTORY_WRITE,
    ADMIN_PERMISSIONS.INVENTORY_FORECAST,
  ],
  THEMES: [
    ADMIN_PERMISSIONS.THEMES_READ,
    ADMIN_PERMISSIONS.THEMES_WRITE,
  ],
  PLUGINS: [
    ADMIN_PERMISSIONS.PLUGINS_READ,
    ADMIN_PERMISSIONS.PLUGINS_WRITE,
  ],
  MARKET: [
    ADMIN_PERMISSIONS.MARKET_READ,
    ADMIN_PERMISSIONS.MARKET_INSTALL,
  ],
  PLATFORM_CONNECTION: [
    ADMIN_PERMISSIONS.PLATFORM_CONNECTION_READ,
    ADMIN_PERMISSIONS.PLATFORM_CONNECTION_WRITE,
  ],
  STORE: [
    ADMIN_PERMISSIONS.STORE_READ,
    ADMIN_PERMISSIONS.STORE_WRITE,
  ],
  SETTINGS: [
    ADMIN_PERMISSIONS.SETTINGS_READ,
    ADMIN_PERMISSIONS.SETTINGS_WRITE,
  ],
  HEALTH: [ADMIN_PERMISSIONS.HEALTH_READ],
  WEBHOOKS: [
    ADMIN_PERMISSIONS.WEBHOOKS_READ,
    ADMIN_PERMISSIONS.WEBHOOKS_WRITE,
  ],
  CATALOG_IMPORT: [ADMIN_PERMISSIONS.CATALOG_IMPORT_RUN],
  SUPPORT: [
    ADMIN_PERMISSIONS.SUPPORT_READ,
    ADMIN_PERMISSIONS.SUPPORT_WRITE,
  ],
} as const satisfies Record<string, readonly AdminPermission[]>;

const ALL_ADMIN_PERMISSIONS = Object.values(ADMIN_PERMISSIONS) as AdminPermission[];

export const DEFAULT_ADMIN_ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  OWNER: ALL_ADMIN_PERMISSIONS,
  // ADMIN holds staff permissions too; owner-only actions (granting owner or
  // staff-management access) are enforced by the staff-management service.
  ADMIN: ALL_ADMIN_PERMISSIONS,
  CATALOG_MANAGER: [
    ADMIN_PERMISSIONS.DASHBOARD_READ,
    ADMIN_PERMISSIONS.PRODUCTS_READ,
    ADMIN_PERMISSIONS.PRODUCTS_WRITE,
    ADMIN_PERMISSIONS.PRODUCTS_SOURCE_ACK,
    ADMIN_PERMISSIONS.INVENTORY_READ,
    ADMIN_PERMISSIONS.THEMES_READ,
    ADMIN_PERMISSIONS.THEMES_WRITE,
    ADMIN_PERMISSIONS.MARKET_READ,
  ],
  OPERATIONS_MANAGER: [
    ADMIN_PERMISSIONS.DASHBOARD_READ,
    ADMIN_PERMISSIONS.CUSTOMERS_READ,
    ADMIN_PERMISSIONS.CUSTOMERS_WRITE,
    ADMIN_PERMISSIONS.ORDERS_READ,
    ADMIN_PERMISSIONS.ORDERS_WRITE,
    ADMIN_PERMISSIONS.ORDERS_REFUND,
    ADMIN_PERMISSIONS.INVENTORY_READ,
    ADMIN_PERMISSIONS.INVENTORY_WRITE,
    ADMIN_PERMISSIONS.INVENTORY_FORECAST,
    ADMIN_PERMISSIONS.HEALTH_READ,
  ],
  // Support agents answer storefront customer conversations. They see the
  // dashboard shell plus the support inbox only — customers, orders,
  // products and settings stay out of the role defaults; grant them via
  // extra_permissions if a specific operator needs more.
  SUPPORT_AGENT: [
    ADMIN_PERMISSIONS.DASHBOARD_READ,
    ADMIN_PERMISSIONS.SUPPORT_READ,
    ADMIN_PERMISSIONS.SUPPORT_WRITE,
  ],
  ANALYST: [
    ADMIN_PERMISSIONS.DASHBOARD_READ,
    ADMIN_PERMISSIONS.CUSTOMERS_READ,
    ADMIN_PERMISSIONS.PRODUCTS_READ,
    ADMIN_PERMISSIONS.ORDERS_READ,
    ADMIN_PERMISSIONS.INVENTORY_READ,
    ADMIN_PERMISSIONS.THEMES_READ,
    ADMIN_PERMISSIONS.PLUGINS_READ,
    ADMIN_PERMISSIONS.MARKET_READ,
    ADMIN_PERMISSIONS.HEALTH_READ,
  ],
};

const LEGACY_ADMIN_ROLE_ALIASES: Record<string, AdminRole> = {
  SUPER_ADMIN: ADMIN_ROLES.OWNER,
  TENANT_ADMIN: ADMIN_ROLES.ADMIN,
};

const ADMIN_ROLE_SET = new Set<string>(Object.values(ADMIN_ROLES));
const KNOWN_ADMIN_PERMISSION_SET = new Set<string>(ALL_ADMIN_PERMISSIONS);

export interface AdminAccessProfile {
  role: AdminRole;
  permissions: readonly AdminPermission[];
  isOwner?: boolean;
  status?: 'ACTIVE' | 'SUSPENDED';
}

export interface ResolvedAdminAccess {
  role: AdminRole;
  status: 'ACTIVE' | 'SUSPENDED';
  isOwner: boolean;
  permissions: AdminPermission[];
  extraPermissions: string[];
  revokedPermissions: string[];
}

export function getDefaultPermissionsForAdminRole(role: AdminRole): readonly AdminPermission[] {
  return DEFAULT_ADMIN_ROLE_PERMISSIONS[role];
}

export function hasAdminPermission(
  grantedPermissions: readonly string[] | undefined,
  requiredPermission: AdminPermission,
): boolean {
  if (!grantedPermissions || grantedPermissions.length === 0) {
    return false;
  }
  const granted = new Set(grantedPermissions);
  return granted.has('*') || granted.has(requiredPermission);
}

export function hasAnyAdminPermission(
  grantedPermissions: readonly string[] | undefined,
  requiredPermissions: readonly AdminPermission[],
): boolean {
  if (!grantedPermissions || grantedPermissions.length === 0) {
    return false;
  }
  return requiredPermissions.some((permission) =>
    hasAdminPermission(grantedPermissions, permission),
  );
}

export function hasAllAdminPermissions(
  grantedPermissions: readonly string[] | undefined,
  requiredPermissions: readonly AdminPermission[],
): boolean {
  if (!grantedPermissions || grantedPermissions.length === 0) {
    return false;
  }
  return requiredPermissions.every((permission) =>
    hasAdminPermission(grantedPermissions, permission),
  );
}

export function resolveAdminRole(role?: string | null): AdminRole | null {
  if (!role) return null;
  if (role in LEGACY_ADMIN_ROLE_ALIASES) {
    return LEGACY_ADMIN_ROLE_ALIASES[role];
  }
  return ADMIN_ROLE_SET.has(role) ? (role as AdminRole) : null;
}

export function hasAdminAccessRole(role?: string | null): boolean {
  return resolveAdminRole(role) !== null;
}

export function isOwnerAdminRole(role?: string | null): boolean {
  return resolveAdminRole(role) === ADMIN_ROLES.OWNER;
}

export function resolveAdminPermissionsForRole(role?: string | null): AdminPermission[] {
  const adminRole = resolveAdminRole(role);
  return adminRole ? [...getDefaultPermissionsForAdminRole(adminRole)] : [];
}

export function normalizeAdminStatus(status?: string | null): 'ACTIVE' | 'SUSPENDED' {
  return status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
}

export function normalizePermissionList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && KNOWN_ADMIN_PERMISSION_SET.has(item)),
    ),
  );
}

export function resolveAdminAccess(input: {
  role?: string | null;
  status?: string | null;
  isOwner?: boolean | null;
  extraPermissions?: unknown;
  revokedPermissions?: unknown;
}): ResolvedAdminAccess | null {
  const adminRole = resolveAdminRole(input.role);
  if (!adminRole) return null;

  const basePermissions = new Set<string>(getDefaultPermissionsForAdminRole(adminRole));
  const extraPermissions = normalizePermissionList(input.extraPermissions);
  const revokedPermissions = normalizePermissionList(input.revokedPermissions);
  for (const permission of extraPermissions) basePermissions.add(permission);
  for (const permission of revokedPermissions) basePermissions.delete(permission);

  return {
    role: adminRole,
    status: normalizeAdminStatus(input.status),
    isOwner: Boolean(input.isOwner) || adminRole === ADMIN_ROLES.OWNER,
    permissions: Array.from(basePermissions) as AdminPermission[],
    extraPermissions,
    revokedPermissions,
  };
}

export function titleCaseFromKey(value: string): string {
  return value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[._-]/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}
