/**
 * Unified shared package exports
 * Provides consistent APIs and tools for all applications
 */
export { formatStoreDate, isStoreTimezone, storeTimezones, storeLocalToUtc } from './src/store-time';
export { PRODUCT_CODE_GENERATION } from './src/product-codes';

// Environment configuration
export {
  envConfig,
  getApiServiceUrl,
  getApiServiceBaseUrl,
  getShopUrl,
  getApiUrl,
  isDevelopment,
  isProduction,
  isServer,
  isClient,
} from './config/env';

// API client
export {
  ApiClient,
  type ApiResponse,
  type PaginatedResponse,
  type LoginCredentials,
  type RegisterData,
  type UserProfile,

  type ApiClientConfig,
} from './api/client';


// Auth client
export {
  AuthClient,
  authClient,
} from './api/auth-client';

// API client factory
export {
  createApiClient,
  createShopClient,

  createAdminClient,
  getShopClient,

  getAdminClient,
  useApiClient,
  ApiClientManager,
  type AppType,
  type CreateClientOptions,
} from './api/create-client';

// Storage adapters
export {
  StorageAdapterFactory,
  type StorageAdapter,
} from './api/storage-adapters';

// Extension and marketplace contracts



// Constants
export {
  API_ENDPOINTS,
  USER_ROLES,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PRODUCT_VARIANT_TYPES,
  CURRENCIES,
  STORE_CURRENCIES,
  LANGUAGES,
  PAGINATION,
  FILE_UPLOAD,
  VALIDATION,
  CACHE_KEYS,
  CACHE_TTL,
} from './src/utils/constants';

// Validation Schemas
export {
  loginSchema,
  registerSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  updateProfileSchema,
  type LoginFormData,
  type RegisterFormData,
  type ForgotPasswordFormData,
  type ResetPasswordFormData,
  type ChangePasswordFormData,
  type UpdateProfileFormData,
} from './src/schemas/auth';

// Inventory Schemas
export {
  inventoryAdjustmentTypeSchema,
  inventoryAdjustmentSchema,
  createInventoryAdjustmentSchema,
  type InventoryAdjustmentSchema,
  type CreateInventoryAdjustmentFormData,
} from './src/schemas/inventory';


export * from './src/events/registry';
export * from './src/advanced-orders';

// Types and Utilities from src
export * from './src/index';

// DTO Types - Strictly aligned with actual backend response structure
export type {
  // Product DTOs
  ShopProductListItemDTO,
  ShopProductDetailDTO,
  AdminProductListItemDTO,
  AdminProductDetailDTO,
  ProductVariantDTO,
  ProductSpecificationDTO,
  ProductCategoryDTO,
  // Order DTOs
  ShopOrderListItemDTO,
  ShopOrderDetailDTO,
  AdminOrderListItemDTO,
  AdminOrderDetailDTO,
  OrderItemDTO,
  AdminOrderItemDTO,
  OrderAddressDTO,
  OrderStatus,
  PaymentStatus,
  // Cart DTOs
  CartDTO,
  CartItemDTO,
  AddToCartRequestDTO,
  UpdateCartItemRequestDTO,
} from './src/types/dto';


// Inventory Types
export type {
  InventoryAdjustment,
  InventoryAdjustmentType,
  CreateInventoryAdjustmentRequest,
} from './src/types/inventory';

