/**
 * Theme System Type Definitions
 * Defines theme packages, theme configuration, and page component Props interfaces
 */

import type { Product, ProductCategory } from './product';
import type { Cart, CartItem } from './cart';
import type { ShopOrderListItemDTO, ShopOrderDetailDTO } from './dto/order-dto';
import type { Locale, TranslationFunction } from '../i18n/types';

// ============================================================================
// Theme Metadata Types (for registry and dynamic loading)
// ============================================================================

/**
 * Theme Target Platform
 */
export type ThemeTarget = 'shop' | 'admin';

/**
 * Page metadata a theme declares for a marketing route the host renders for it.
 * `{brand}` is replaced with the storefront brand name.
 */
export interface ThemePageSeo {
  title: string;
  description: string;
}

/**
 * Page metadata a theme declares for one target (a marketing route the host renders
 * for it, or the default for pages without their own), keyed by storefront locale.
 * `en` is the source: the Store Localization (i18n) plugin overrides it by English
 * source string, and a locale the theme does not declare falls back to it.
 */
export type ThemeSeoLocaleEntries = Partial<Record<string, ThemePageSeo>>;

/**
 * Page metadata a theme ships, keyed by target. `default` is the copy for pages that
 * set no metadata of their own; every other key is a marketing route.
 */
export type ThemeSeoPages = Record<string, ThemeSeoLocaleEntries>;

/**
 * Detail pages a theme renders from its own data feed instead of the product
 * catalog — a game catalog, say. The host lists them in the sitemap and gives
 * each its own title and description, so thousands of pages need no per-page
 * code. Declared in the pack's `theme.json` under `x-jiffoo-seo.dynamicPages`.
 */
export interface ThemeDynamicPage {
  /** Path shape, `:name` for a segment read from an item: `/games/:id`. */
  path: string;
  /** JSON documents holding the items. */
  sources: string[];
  /** Dot path to the item array inside a document; the document itself when omitted. */
  items?: string;
  /** Item field holding the value used in the URL. */
  idField: string;
  /** Item fields the page title, description and social image are read from (title and description default to those names). */
  titleField?: string;
  descriptionField?: string;
  /** Item field holding the image shown with the page when it is shared. */
  imageField?: string;
  changeFrequency?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  priority?: number;
}

/**
 * The business behind the storefront, for the home page's Organization structured
 * data. Only real profiles and a real support address belong here: an empty
 * `sameAs` says the store is on no network, so it is left out when unset.
 */
export interface ThemeOrganizationSeo {
  /** Storefront path or absolute URL of the logo. */
  logo?: string;
  /** Profiles the store keeps up. */
  sameAs?: string[];
  /** Customer support address. */
  email?: string;
}

/** What a theme pack declares under `x-jiffoo-seo`. */
export interface ThemeSeoDeclaration {
  default?: ThemeSeoLocaleEntries;
  pages?: ThemeSeoPages;
  dynamicPages?: ThemeDynamicPage[];
  organization?: ThemeOrganizationSeo;
}

/**
 * A page a theme pack owns. Declared in the pack's `theme.json` under
 * `x-jiffoo-pages`: `path` is the storefront path it answers (`/community`,
 * or `/essays/:slug` with `:name` for a segment the page reads), and
 * `component` names the entry of the pack's runtime that renders it. The
 * storefront serves each declared path with that component; a path no theme
 * declares is not found, as before.
 */
export interface ThemePageRoute {
  /** Path shape, `:name` for a segment passed to the page: `/community`, `/essays/:slug`. */
  path: string;
  /** Key of the runtime's `components` that renders the page. */
  component: string;
}

/** What the storefront passes a theme-owned page: its settings, the language, the router and the path's segments. */
export interface ThemeOwnedPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  onNavigate?: (path: string) => void;
  /** The `:name` segments of the declared path, decoded. */
  params?: Record<string, string>;
}

/**
 * Theme Metadata (for registry)
 */
export interface ThemeMeta {
  /** Theme unique identifier */
  slug: string;
  /** Theme display name */
  name: string;
  /** Theme version */
  version: string;
  /** Theme description */
  description: string;
  /** Theme category */
  category?: string;
  /** Theme author */
  author?: string;
  /** Author website */
  authorUrl?: string;
  /** Preview image */
  thumbnail?: string;
  /** Screenshot list */
  screenshots?: string[];
  /** Tags */
  tags?: string[];
  /** Target platform */
  target: ThemeTarget;
  /** Page metadata the theme declares for host-rendered marketing routes */
  seo?: ThemeSeoPages;
}

/**
 * Theme Registry Entry
 */
export interface ThemeRegistryEntry {
  /** Theme metadata */
  meta: ThemeMeta;
  /** Dynamic load function */
  load: () => Promise<ThemePackage>;
}

/**
 * Theme Registry Type
 */
export type ThemeRegistry = Record<string, ThemeRegistryEntry>;

/**
 * Theme Context Value
 */
export interface ThemeContextValue {
  /** Current theme slug */
  currentTheme: string;
  /** Current theme package */
  themePackage: ThemePackage | null;
  /** Theme configuration */
  config: ThemeConfig;
  /** Is loading */
  isLoading: boolean;
  /** Load error */
  error: Error | null;
  /** Switch theme */
  setTheme: (slug: string) => Promise<void>;
  /** Update configuration */
  updateConfig: (config: Partial<ThemeConfig>) => void;
}

/**
 * Theme i18n Props
 * All theme components can receive these i18n-related props
 */
export interface ThemeI18nProps {
  /** Current locale */
  locale?: Locale;
  /** Translation function - t('key') or t('key', { param: value }) */
  t?: TranslationFunction;
}

/**
 * Theme Package Interface
 * Each theme must implement this interface
 */
export interface ThemePackage {
  /** Theme places the host-owned credential control inside its login flow. */
  inlinePasskey?: boolean;
  // Page and block component dictionary
  components: {
    // Required page components
    HomePage: React.ComponentType<HomePageProps>;
    ProductsPage: React.ComponentType<ProductsPageProps>;
    ProductDetailPage: React.ComponentType<ProductDetailPageProps>;
    CartPage: React.ComponentType<CartPageProps>;
    CheckoutPage: React.ComponentType<CheckoutPageProps>;
    NotFound: React.ComponentType<NotFoundProps>;
    // Product list variant pages
    BestsellersPage?: React.ComponentType<BestsellersPageProps>;
    NewArrivalsPage?: React.ComponentType<NewArrivalsPageProps>;
    CategoriesPage?: React.ComponentType<CategoriesPageProps>;
    SearchPage?: React.ComponentType<SearchPageProps>;
    // Order-related pages
    OrdersPage: React.ComponentType<OrdersPageProps>;
    OrderDetailPage: React.ComponentType<OrderDetailPageProps>;
    OrderSuccessPage: React.ComponentType<OrderSuccessPageProps>;
    OrderCancelledPage: React.ComponentType<OrderCancelledPageProps>;
    // User center pages
    ProfilePage: React.ComponentType<ProfilePageProps>;
    ProfileSettingsPage?: React.ComponentType<ProfileSettingsPageProps>;
    AffiliatePage?: React.ComponentType<AffiliatePageProps>;
    // Content pages
    ContactPage: React.ComponentType<ContactPageProps>;
    HelpPage: React.ComponentType<HelpPageProps>;
    HowItWorksPage?: React.ComponentType<HowItWorksPageProps>;
    /** A catalogue of items the theme feeds itself (games, articles), at `/games`. */
    GamesPage?: React.ComponentType<GamesPageProps>;
    /** One item of that catalogue, at `/games/[id]`. */
    GameDetailPage?: React.ComponentType<GameDetailPageProps>;
    /** An article catalogue the theme feeds itself, at `/articles`. */
    ArticlesPage?: React.ComponentType<ArticlesPageProps>;
    /** One article of that catalogue, at `/articles/[id]`. */
    ArticleDetailPage?: React.ComponentType<ArticleDetailPageProps>;
    /** Acknowledgements page at `/credits` (sources, licences, thanks). */
    CreditsPage?: React.ComponentType<CreditsPageProps>;
    PrivacyPage: React.ComponentType<PrivacyPageProps>;
    TermsPage: React.ComponentType<TermsPageProps>;
    DownloadAppPage?: React.ComponentType<DownloadAppPageProps>;
    // Special pages
    DealsPage?: React.ComponentType<DealsPageProps>;
    // Auth pages
    LoginPage: React.ComponentType<LoginPageProps>;
    RegisterPage: React.ComponentType<RegisterPageProps>;
    AuthCallbackPage: React.ComponentType<AuthCallbackPageProps>;
    AuthIdentityFinishPage?: React.ComponentType<AuthIdentityFinishPageProps>;
    ForgotPasswordPage?: React.ComponentType<ForgotPasswordPageProps>;
    // Layout components
    Header: React.ComponentType<HeaderProps>;
    Footer: React.ComponentType<FooterProps>;
  };

  // Optional: Theme tokens (CSS variables)
  tokensCSS?: string | (() => Promise<string>);

  // Optional: Default configuration
  defaultConfig?: ThemeConfig;
}

/**
 * Theme Configuration Interface
 * Tenants can customize these configurations to brand the theme
 */
export interface ThemeConfig {
  brand?: {
    logoUrl?: string;
    name?: string;
    primaryColor?: string;
    secondaryColor?: string;
    fontFamily?: string;
  };
  layout?: {
    headerSticky?: boolean;
    showFooterLinks?: boolean;
    maxWidth?: string;
  };
  features?: {
    showWishlist?: boolean;
    showRatings?: boolean;
    enableQuickView?: boolean;
  };
  /** i18n configuration */
  i18n?: {
    /** Current locale */
    locale?: Locale;
  };
  site?: {
    archetype?: 'storefront' | 'app-download' | 'product-site';
    eyebrow?: string;
    headline?: string;
    subheadline?: string;
    primaryCtaLabel?: string;
    primaryCtaHref?: string;
    secondaryCtaLabel?: string;
    secondaryCtaHref?: string;
    installCommand?: string;
    docsHref?: string;
    demoHref?: string;
    supportEmail?: string;
    appVersion?: string;
    androidDownloadUrl?: string;
    downloadChecksum?: string;
    downloadQrUrl?: string;
    appScreenshotUrl?: string;
    /** Poster of the home page promo film; "none" turns the film off */
    promoPoster?: string;
    /** Promo film without sound, looped on wide screens */
    promoMutedVideo?: string;
    /** Promo film without sound, looped on narrow screens */
    promoMutedVideoSmall?: string;
    /** Promo film with its narration, loaded on request */
    promoSoundVideo?: string;
    /** What the catalog page lists: physical cards, data plans, or both */
    catalogProducts?: 'cards' | 'plans' | 'all';
  };
}

/**
 * Home Page Component Props
 */
export interface HomePageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  onNavigate?: (path: string) => void;
  /** Adds the product to the cart and resolves when the store has moved on to checkout (optional: an older store does not hand it over). */
  onAddToCart?: (productId: string) => Promise<void>;
}

/**
 * Products Page Component Props
 */
export interface ProductsPageProps extends ThemeI18nProps {
  products: Product[];
  isLoading: boolean;
  totalProducts: number;
  currentPage: number;
  totalPages: number;
  sortBy: string;
  viewMode: 'grid' | 'list';
  config?: ThemeConfig;
  onSortChange: (sortBy: string) => void;
  onViewModeChange: (mode: 'grid' | 'list') => void;
  onPageChange: (page: number) => void;
  onAddToCart: (productId: string) => Promise<void>;
  onProductClick: (productId: string) => void;
  onSearch?: (query: string) => void;
}

/**
 * Product Detail Page Component Props
 */
export interface ProductDetailPageProps extends ThemeI18nProps {
  product: Product | null;
  isLoading: boolean;
  selectedVariant?: string;
  quantity: number;
  config?: ThemeConfig;
  onVariantChange: (variantId: string) => void;
  onQuantityChange: (quantity: number) => void;
  onAddToCart: () => Promise<void>;
  onBack: () => void;
  /** Navigates to checkout after a successful add-to-cart (Buy Now flow). */
  onNavigateToCheckout?: () => void;
}

/**
 * Cart Page Component Props
 */
export interface CartPageProps extends ThemeI18nProps {
  cart: Cart;
  isLoading: boolean;
  config?: ThemeConfig;
  selectedItemIds?: string[];
  selectedItemCount?: number;
  onToggleItemSelection?: (itemId: string) => void;
  onSelectAllItems?: () => void;
  onDeselectAllItems?: () => void;
  onCheckoutSelected?: (itemIds: string[]) => void;
  onUpdateQuantity: (itemId: string, quantity: number) => Promise<void>;
  onRemoveItem: (itemId: string) => Promise<void>;
  onCheckout: () => void;
  onContinueShopping: () => void;
}

/**
 * Checkout Form Data
 * ✅ Aligned with backend OrderService.createOrder shippingAddress schema
 */
export interface CheckoutFormData {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  addressLine1: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  paymentMethod: string;
  promoCode?: string;
  /** ICCID chosen at checkout (eSIM reuse); empty = provision a new eSIM. */
  esimIccid?: string;
}

/**
 * Checkout Page Component Props
 */
export interface CheckoutPageProps extends ThemeI18nProps {
  cart: Cart;
  isLoading: boolean;
  isProcessing: boolean;
  config?: ThemeConfig;
  requireShippingAddress?: boolean;
  countriesRequireStatePostal?: string[];
  currentUserEmail?: string;
  availablePaymentMethods?: Array<{
    name: string;
    displayName: string;
    icon?: string;
  }>;
  savedAddresses?: SavedAddress[];
  onPickSavedAddress?: (address: SavedAddress) => void;
  savedAddress?: {
    email?: string;
    firstName?: string;
    lastName?: string;
    phone?: string;
    addressLine1?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
  } | null;
  onSubmit: (data: CheckoutFormData) => Promise<void>;
  onBack: () => void;
}

/**
 * 404 Page Component Props
 */
export interface NotFoundProps extends ThemeI18nProps {
  route?: string;
  message?: string;
  config?: ThemeConfig;
  onGoHome: () => void;
}

/**
 * Bestsellers Page Component Props
 */
export interface BestsellersPageProps extends ThemeI18nProps {
  products: Product[];
  isLoading: boolean;
  totalProducts: number;
  currentPage: number;
  totalPages: number;
  sortBy: string;
  config?: ThemeConfig;
  onSortChange: (sortBy: string) => void;
  onPageChange: (page: number) => void;
  onAddToCart: (productId: string) => Promise<void>;
  onProductClick: (productId: string) => void;
}

/**
 * New Arrivals Page Component Props
 */
export interface NewArrivalsPageProps extends ThemeI18nProps {
  products: Product[];
  isLoading: boolean;
  totalProducts: number;
  currentPage: number;
  totalPages: number;
  sortBy: string;
  config?: ThemeConfig;
  onSortChange: (sortBy: string) => void;
  onPageChange: (page: number) => void;
  onAddToCart: (productId: string) => Promise<void>;
  onProductClick: (productId: string) => void;
}

/**
 * Categories Page Component Props
 */
export interface CategoriesPageProps extends ThemeI18nProps {
  categories: Array<{
    id: string;
    name: string;
    description: string;
    image: string;
    productCount: number;
    featured?: boolean;
  }>;
  isLoading: boolean;
  error?: string | null;
  config?: ThemeConfig;
  onCategoryClick: (categoryId: string) => void;
  onNavigateToHome?: () => void;
}

/**
 * Search Page Component Props
 */
export interface SearchPageProps extends ThemeI18nProps {
  products: Product[];
  isLoading: boolean;
  searchQuery: string;
  sortBy: string;
  viewMode: 'grid' | 'list';
  filters: {
    category: string;
    priceRange: string;
    brand: string;
    rating: string;
    inStock: boolean;
  };
  config?: ThemeConfig;
  onSortChange: (sortBy: string) => void;
  onViewModeChange: (mode: 'grid' | 'list') => void;
  onFilterChange: (filters: any) => void;
  onAddToCart: (productId: string) => Promise<void>;
  onProductClick: (productId: string) => void;
}

/**
 * Orders Page Component Props
 */
export interface OrdersPageProps extends ThemeI18nProps {
  onFilterChange?: (statusGroup: string, search: string) => void;
  onResumePayment?: (orderId: string) => void;
  onNavigate?: (path: string) => void;
  orders: ShopOrderListItemDTO[];
  isLoading: boolean;
  error?: string | null;
  currentPage: number;
  totalPages: number;
  config?: ThemeConfig;
  onPageChange: (page: number) => void;
  onOrderClick: (orderId: string) => void;
  onCancelOrder: (orderId: string) => Promise<void>;
}

/**
 * Order Detail Page Component Props
 */
export interface OrderDetailPageProps extends ThemeI18nProps {
  order: ShopOrderDetailDTO | null;
  isLoading: boolean;
  config?: ThemeConfig;
  onBack?: () => void;
  onBackToOrders?: () => void;
  onCancelOrder?: () => Promise<void>;
}

/**
 * Order Success Page Component Props
 */
export interface OrderSuccessPageProps extends ThemeI18nProps {
  orderNumber: string;
  order?: { id?: string; items?: Array<{ productKind?: string; productName?: string; fulfillmentStatus?: string | null; fulfillmentData?: Record<string, unknown> | null }> } | null;
  isVerifying?: boolean;
  config?: ThemeConfig;
  onContinueShopping: () => void;
  onViewOrders: () => void;
}

/**
 * Order Cancelled Page Component Props
 */
export interface OrderCancelledPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  onReturnToCart: () => void;
  onContinueShopping: () => void;
  onContactSupport?: () => void;
}

/**
 * Profile Page Component Props
 */
export interface SavedAddress {
  id: string;
  label?: string;
  name: string;
  phone: string;
  line1: string;
  line2?: string | null;
  state?: string | null;
  city: string;
  postalCode?: string | null;
  country: string;
  isDefault: boolean;
}

export interface AddressBookInput {
  name: string;
  phone: string;
  line1: string;
  line2?: string;
  state?: string;
  city: string;
  postalCode?: string;
  country: string;
  isDefault?: boolean;
}

export interface ProfilePageProps extends ThemeI18nProps {
  user: {
    id: string;
    email: string;
    name: string;
    avatar?: string;
    createdAt: string;
  } | null;
  addresses?: SavedAddress[];
  isLoadingAddresses?: boolean;
  onAddAddress?: (input: AddressBookInput) => Promise<void>;
  onDeleteAddress?: (addressId: string) => Promise<void>;
  onSetDefaultAddress?: (addressId: string) => Promise<void>;
  isLoading: boolean;
  isAuthenticated: boolean;
  config?: ThemeConfig;
  onNavigate?: (path: string) => void;
  onNavigateToSettings: () => void;
  onNavigateToOrders: () => void;
  onNavigateToLogin: () => void;
}

/**
 * Profile Settings Page Component Props
 */
export interface ProfileSettingsPageProps extends ThemeI18nProps {
  user: {
    id: string;
    email: string;
    name: string;
    avatar?: string;
    phone?: string;
    dateOfBirth?: string;
    gender?: 'MALE' | 'FEMALE' | 'OTHER';
    preferredLanguage?: string;
    timezone?: string;
  } | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  config?: ThemeConfig;
  // False when the account was created through social sign-in only (identity
  // login, password_set = 0): the password section becomes "Set password"
  // with no current-password field.
  passwordSet?: boolean;
  // Social sign-in connections (native identity links). All fields optional —
  // themes without the section simply ignore them.
  connectedAccounts?: Array<{
    id: string;
    providerSlug: string;
    label: string;
    createdAt: string;
  }>;
  linkableProviders?: Array<{
    providerSlug: string;
    label: string;
  }>;
  onSaveProfile: (data: {
    name?: string;
    phone?: string;
    dateOfBirth?: string;
    gender?: 'MALE' | 'FEMALE' | 'OTHER';
    preferredLanguage?: string;
    timezone?: string;
  }) => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onLinkProvider?: (providerSlug: string) => Promise<void>;
  onUnlinkIdentity?: (identityId: string) => Promise<void>;
  onNavigateBack: () => void;
  onNavigateToLogin: () => void;
}

export interface AffiliatePageProps extends ThemeI18nProps {
  isLoading: boolean;
  isAuthenticated: boolean;
  config?: ThemeConfig;
  onNavigateBack: () => void;
  onNavigateToLogin: () => void;
}

/**
 * Contact Page Component Props
 */
export interface ContactPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  onSubmitForm: (data: {
    name: string;
    email: string;
    subject: string;
    message: string;
  }) => Promise<void>;
}

/**
 * Help Page Component Props
 */
/**
 * A catalogue the theme feeds from its own data (see `ThemeDynamicPage`). The
 * host passes only the route; the theme reads its feed itself.
 */
export interface GamesPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  onNavigate?: (path: string) => void;
}

/** One item of the theme's own catalogue; `gameId` is the `id` segment of `/games/[id]`. */
export interface GameDetailPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  gameId?: string;
  onNavigate?: (path: string) => void;
}

/** An article catalogue the theme feeds from its own data; the host passes only the route. */
export interface ArticlesPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  onNavigate?: (path: string) => void;
}

/** One article of the theme's own catalogue; `articleId` is the `id` segment of `/articles/[id]`. */
export interface ArticleDetailPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  articleId?: string;
  onNavigate?: (path: string) => void;
}

/** Acknowledgements: where the theme's content comes from and under what terms. */
export interface CreditsPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  onNavigate?: (path: string) => void;
}

export interface HelpPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
  onNavigateToCategory?: (categoryId: string) => void;
  onNavigateToContact?: () => void;
}

/**
 * How It Works Page Component Props
 */
export interface HowItWorksPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
}

/**
 * Download App Page Component Props
 */
export interface DownloadAppPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
}

/**
 * Privacy Page Component Props
 */
export interface PrivacyPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
}

/**
 * Terms Page Component Props
 */
export interface TermsPageProps extends ThemeI18nProps {
  config?: ThemeConfig;
}

/**
 * Deals Page Component Props
 */
export interface DealsPageProps extends ThemeI18nProps {
  products: Product[];
  isLoading: boolean;
  error?: string | null;
  config?: ThemeConfig;
  onAddToCart: (productId: string) => Promise<void>;
  onProductClick: (productId: string) => void;
}

/**
 * Login Page Component Props
 */
export interface SocialAuthStatus {
  google?: boolean;
  apple?: boolean;
  facebook?: boolean;
  isLoading?: boolean;
}

export interface LoginPageProps extends ThemeI18nProps {
  passkeyControl?: React.ReactNode;
  isLoading: boolean;
  error?: string | null;
  config?: ThemeConfig;
  socialAuthStatus?: SocialAuthStatus;
  onSubmit: (email: string, password: string) => Promise<void>;
  onOAuthClick: (provider: 'google') => Promise<void>;
  /** Optional Apple Sign-In entry point (themes render the button only when provided) */
  onAppleOAuthClick?: () => Promise<void>;
  /** Optional Facebook Login entry point (themes render the button only when provided) */
  onFacebookOAuthClick?: () => Promise<void>;
  onNavigateToRegister: () => void;
  onNavigateToForgotPassword: () => void;
}

/**
 * Forgot Password Page Component Props
 * Optional theme component: a branded two-step reset (request code, then set a
 * new password). The shop app renders its built-in page when the theme does
 * not provide one.
 */
export interface ForgotPasswordPageProps extends ThemeI18nProps {
  isLoading: boolean;
  error?: string | null;
  config?: ThemeConfig;
  /** Preset from /auth/forgot-password?email=… deep links (e.g. after an email change). */
  initialEmail?: string;
  /** Requests the six-digit reset code. Rejects with a user-facing message on failure. */
  onRequestCode: (email: string) => Promise<void>;
  /** Completes the reset. Rejects with a user-facing message on failure. */
  onResetPassword: (input: { email: string; code: string; password: string }) => Promise<void>;
  onNavigateToLogin: () => void;
}

/**
 * Register Page Component Props
 */
export interface RegisterPageProps extends ThemeI18nProps {
  isLoading: boolean;
  error?: string | null;
  config?: ThemeConfig;
  socialAuthStatus?: SocialAuthStatus;
  onSubmit: (data: {
    email: string;
    /** Stable account name used for greeting and username login. */
    username?: string;
    password: string;
    confirmPassword: string;
    firstName: string;
    lastName: string;
  }) => Promise<void>;
  onOAuthClick: (provider: 'google') => Promise<void>;
  /** Optional Apple Sign-In entry point (themes render the button only when provided) */
  onAppleOAuthClick?: () => Promise<void>;
  /** Optional Facebook Login entry point (themes render the button only when provided) */
  onFacebookOAuthClick?: () => Promise<void>;
  onNavigateToLogin: () => void;
}

/**
 * Auth Callback Page Component Props
 */
export interface AuthCallbackPageProps extends ThemeI18nProps {
  provider: string;
  isLoading: boolean;
  error?: string | null;
  config?: ThemeConfig;
  onRetry: () => void;
  onNavigateToHome: () => void;
}

/**
 * Identity Finish Page Component Props
 *
 * Rendered at /{locale}/auth/identity/finish while the app shell exchanges
 * the one-time handoff code (60 seconds, fragment-only) for a shop session.
 * Themes render a branded working/error card; the shell falls back to its
 * built-in card when the theme does not implement the component.
 */
export interface AuthIdentityFinishPageProps extends ThemeI18nProps {
  isLoading: boolean;
  error?: string | null;
  config?: ThemeConfig;
  onRetry: () => void;
  onNavigateToHome: () => void;
}

/**
 * Header Layout Component Props
 */
export interface HeaderProps extends ThemeI18nProps {
  isAuthenticated: boolean;
  user?: {
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
  };
  cartItemCount: number;
  config?: ThemeConfig;
  onSearch: (query: string) => void;
  onNavigate?: (path: string) => void;
  onLogout: () => void;
  onLogin?: () => void;
  // Navigation callbacks
  onNavigateToCart: () => void;
  onNavigateToProfile: () => void;
  onNavigateToLogin: () => void;
  onNavigateToRegister: () => void;
  onNavigateToHome: () => void;
  onNavigateToProducts: () => void;
  onNavigateToCategories: () => void;
  onNavigateToDeals: () => void;
}

/**
 * Footer Layout Component Props
 */
export interface FooterProps extends ThemeI18nProps {
  config?: ThemeConfig;
  platformBranding?: {
    mode?: 'oss' | 'managed';
    showPoweredByJiffoo?: boolean;
    poweredByHref?: string | null;
    poweredByLabel?: string | null;
  };
  onNavigate?: (path: string) => void;
  // Navigation callbacks
  onNavigateToProducts: () => void;
  onNavigateToCategories: () => void;
  onNavigateToDeals: () => void;
  onNavigateToNewArrivals: () => void;
  onNavigateToBestsellers: () => void;
  onNavigateToHelp: () => void;
  onNavigateToContact: () => void;
  onNavigateToPrivacy: () => void;
  onNavigateToTerms: () => void;
}
