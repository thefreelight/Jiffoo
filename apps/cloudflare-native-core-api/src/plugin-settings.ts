import { authenticateNativeAdmin, getNativeJwtSecret, type NativeAuthEnv } from './auth';
import { ADMIN_PERMISSIONS } from '../../../packages/shared/src/domain/rbac';
import { adminHasPermission, resolveNativeAdminAccess } from './admin-access';
import { nativeModuleSettings, nativeModulesWithSettings } from './native-plugin-modules/settings';

type ConfigValue = string | number | boolean | null | ConfigValue[] | { [key: string]: ConfigValue };
type PluginConfig = Record<string, ConfigValue>;

type Descriptor = {
  type: 'string' | 'number' | 'boolean' | 'secret';
  label: string;
  description?: string;
  placeholder?: string;
  pattern?: string;
  patternMessage?: string;
  required?: boolean;
  sensitive?: boolean;
  enum?: string[];
};

type PluginDefinition = {
  slug: string;
  name: string;
  version: string;
  description: string;
  category: string;
  configSchema: Record<string, Descriptor>;
};

export interface PluginSettingsEnv extends NativeAuthEnv { DB: D1Database; PLUGIN_CONFIG_KEY?: SecretsStoreSecret }

interface StoredInstance {
  id: string;
  plugin_slug: string;
  instance_key: string;
  enabled: number;
  config_json: string;
  encrypted_secrets_json: string;
  created_at: string;
  updated_at: string;
}

type EncryptedValue = { iv: string; ciphertext: string };

const definitions: Record<string, PluginDefinition> = {
  shipping: {
    slug: 'shipping', name: 'Shipping', version: '1.1.7', category: 'shipping',
    description: 'Native shipment tracking, Odoo fulfillment, Kuaidi100 e-waybill (browser IMAGE print, KuaiMai IoT E31G, Kuaidi100 cloud), and 4PX carrier operations.',
    configSchema: {
      mode: { type: 'string', label: 'Provider environment', enum: ['test', 'live'], description: 'Use test endpoints where the carrier provides them.' },
      kuaidi100Enabled: { type: 'boolean', label: 'Enable Kuaidi100' },
      kuaidi100Key: { type: 'string', label: 'Kuaidi100 Key' },
      kuaidi100Customer: { type: 'string', label: 'Kuaidi100 Customer ID' },
      kuaidi100Secret: { type: 'secret', sensitive: true, label: 'Kuaidi100 Secret' },
      kuaidi100CallbackSalt: { type: 'secret', sensitive: true, label: 'Kuaidi100 Callback Salt' },
      kuaidi100ApiBaseUrl: { type: 'string', label: 'Kuaidi100 API Base URL', description: 'Override for https://api.kuaidi100.com (label orders), e.g. a CN-egress relay.' },
      kuaidi100PollBaseUrl: { type: 'string', label: 'Kuaidi100 Poll Base URL', description: 'Override for https://poll.kuaidi100.com (query/subscribe/pickup), e.g. a CN-egress relay.' },
      kuaidi100CallbackUrl: { type: 'string', label: 'Kuaidi100 Callback URL', description: 'Public webhook endpoint that receives Kuaidi100 tracking pushes (e.g. https://api.example.com/api/v1/extensions/plugin/shipping/api/admin/webhooks/kuaidi100).' },
      kuaidi100PrintMode: { type: 'string', label: 'Default Waybill Print Mode', enum: ['browser', 'kuaimai', 'kuaidi100_cloud'], description: 'Choose browser print preview (works with any USB/Bluetooth printer), KuaiMai IoT cloud printer (e.g. E31G), or Kuaidi100 cloud hardware (siid).' },
      kuaidi100PickupPayMode: { type: 'string', label: 'Aggregated Pickup Payment Mode', enum: ['online', 'offline'], description: 'Used by Kuaidi100 aggregated pickup (bOrder, no carrier partnerId required): online = prepaid Kuaidi100 freight balance; offline = pay courier on pickup.' },
      kuaidi100PrinterSiid: { type: 'string', label: 'Cloud Printer Device ID (siid)', description: 'Hardware device ID of a Kuaidi100 cloud printer or cloud box (YH100/KX100L).' },
      kuaidi100DefaultCarrier: { type: 'string', label: 'Default E-Waybill Carrier', enum: ['sf', 'zto', 'yto', 'sto', 'yunda', 'jd', 'jt', 'ems', 'deppon'], description: 'Default domestic carrier used when printing an electronic waybill.' },
      kuaidi100PartnerId: { type: 'string', label: 'E-Waybill Partner ID', description: 'Monthly account or branch partner ID from your carrier.' },
      kuaidi100PartnerKey: { type: 'secret', sensitive: true, label: 'E-Waybill Partner Key', description: 'Optional partner password/key required by some carriers.' },
      kuaidi100PartnerSecret: { type: 'secret', sensitive: true, label: 'E-Waybill Partner Secret', description: 'Optional extra secret required by some carriers.' },
      kuaidi100Net: { type: 'string', label: 'Branch Network Code (net)', description: 'Optional carrier branch name or code (e.g. ZTO/STO/YTO).' },
      kuaidi100TempId: { type: 'string', label: 'Label Template ID (tempId)', description: 'Electronic waybill template ID from the Kuaidi100 console (use 76x130mm for 3-inch printers like E31G).' },
      kuaidi100PayType: { type: 'string', label: 'E-Waybill Payment Type', enum: ['SHIPPER', 'CONSIGNEE', 'MONTHLY', 'THIRDPARTY'], description: 'Freight payment mode sent to the carrier.' },
      kuaidi100ExpType: { type: 'string', label: 'Carrier Service Type (expType)', description: 'Express service name (default: 标准快递).' },
      kuaidi100SenderName: { type: 'string', label: 'Default Sender Name' },
      kuaidi100SenderMobile: { type: 'string', label: 'Default Sender Mobile' },
      kuaidi100SenderAddress: { type: 'string', label: 'Default Sender Address', description: 'Full sender address including province, city, district, and street.' },
      kuaidi100DefaultCargo: { type: 'string', label: 'Default Cargo Description', description: 'Fallback goods description when an order has no item summary.' },
      kuaidi100CarrierAccountsJson: { type: 'secret', sensitive: true, label: 'Multi-Carrier E-Waybill Accounts (JSON)', description: 'Optional JSON map keyed by carrier code (sf, yunda, jd, zto, yto, sto, jt, ems, deppon), e.g. {"sf":{"partnerId":"...","payType":"MONTHLY"},"yunda":{"partnerId":"...","partnerKey":"..."},"jd":{"partnerId":"...","partnerKey":"..."}}. Built-in 76x130mm template IDs are auto-filled when tempId is omitted.' },
      kuaimaiEnabled: { type: 'boolean', label: 'Enable KuaiMai Cloud Printer', description: 'Push Kuaidi100 e-waybill images directly to a KuaiMai 4G/WiFi cloud printer (e.g. E31G).' },
      kuaimaiAppId: { type: 'string', label: 'KuaiMai App ID', description: 'From admin.iot.kuaimai.com → System Integration.' },
      kuaimaiAppSecret: { type: 'secret', sensitive: true, label: 'KuaiMai App Secret', description: 'From admin.iot.kuaimai.com → System Integration.' },
      kuaimaiDeviceSn: { type: 'string', label: 'KuaiMai Printer Serial Number (SN)', description: 'Serial number printed on the bottom sticker of your KuaiMai E31G printer.' },
      kuaimaiDeviceKey: { type: 'secret', sensitive: true, label: 'KuaiMai Device Key', description: 'Device key from the bottom sticker, used for one-click printer binding.' },
      kuaimaiLabelWidthMm: { type: 'number', label: 'KuaiMai Label Width (mm)', description: 'Paper width in mm (default 76 for 3-inch E31G).' },
      kuaimaiLabelHeightMm: { type: 'number', label: 'KuaiMai Label Height (mm)', description: 'Paper height in mm (default 130 for 76x130mm single-part e-waybill).' },
      kuaimaiTemplateId: { type: 'string', label: 'KuaiMai Template ID (Optional)', description: 'Template ID from admin.iot.kuaimai.com → Template Management. When set, prints via tsplTemplatePrint instead of built-in XML.' },
      kuaimaiTemplateTableName: { type: 'string', label: 'KuaiMai Template Table Name', description: 'Field table name bound in your KuaiMai template (default: waybill). Available keys: carrierName, trackingNumber, bulkpen, pkgName, destName, recipientName, recipientMobile, recipientAddress, senderName, senderMobile, senderAddress, cargo, orderId, remark, payMode, printTime.' },
      kuaimaiApiBaseUrl: { type: 'string', label: 'KuaiMai API Base URL', description: 'Optional override for https://cloud.kuaimai.com (e.g. a CN-egress relay).' },
      yunyangEnabled: { type: 'boolean', label: 'Enable Yunyang Aggregated Shipping', description: 'Enable Yunyang Open Platform (open.yunyangwl.com) for aggregated SF/JD/Yunda/YTO/ZTO/STO/J&T/Deppon quotes and orders.' },
      yunyangAppId: { type: 'string', label: 'Yunyang APPID', description: '32-char APPID from open.yunyangwl.com → 账号信息.' },
      yunyangAppKey: { type: 'secret', sensitive: true, label: 'Yunyang APPKEY', description: '36-char APPKEY (secretKey) from open.yunyangwl.com → 账号信息.' },
      yunyangApiBaseUrl: { type: 'string', label: 'Yunyang API Base URL', description: 'Optional override for https://api.yunyangwl.com.' },
      fourpxEnabled: { type: 'boolean', label: 'Enable 4PX' },
      fourpxAppKey: { type: 'string', label: '4PX App Key' },
      fourpxAppSecret: { type: 'secret', sensitive: true, label: '4PX App Secret' },
      fourpxAccessToken: { type: 'secret', sensitive: true, label: '4PX Access Token' },
      fourpxLanguage: { type: 'string', label: '4PX Response Language', enum: ['cn', 'en'] },
    },
  },
  'smtp-email': {
    slug: 'smtp-email', name: 'SMTP Email', version: '0.0.6', category: 'email',
    description: 'SMTP transport for verification and transactional email.',
    configSchema: {
      smtpHost: { type: 'string', required: true, label: 'SMTP Host' },
      smtpPort: { type: 'number', required: true, label: 'SMTP Port' },
      smtpSecure: { type: 'boolean', required: true, label: 'Use implicit TLS' },
      smtpUser: { type: 'string', required: true, label: 'SMTP Username' },
      smtpPass: { type: 'secret', required: true, sensitive: true, label: 'SMTP Password' },
      fromEmail: { type: 'string', required: true, label: 'From Email' },
      fromName: { type: 'string', label: 'From Name' },
      replyTo: { type: 'string', label: 'Reply-To' },
      smtpTestSubject: { type: 'string', label: 'Test email subject template' },
      smtpTestText: { type: 'string', label: 'Test email text template' },
      smtpTestHtml: { type: 'string', label: 'Test email HTML template' },
    },
  },
  'google-auth': {
    slug: 'google-auth', name: 'Google Identity Login', version: '0.2.0', category: 'social',
    description: 'Customer sign-in and account linking with Google (OAuth 2.0 / OpenID Connect, PKCE). Enable and fill the OAuth client credentials from Google Cloud Console; register the storefront callback path as an authorized redirect URI. Android/iOS client IDs are optional and only used to verify native app tokens.',
    configSchema: {
      clientId: { type: 'string', required: true, label: 'Google OAuth Client ID', placeholder: '...apps.googleusercontent.com' },
      clientSecret: { type: 'secret', required: true, sensitive: true, label: 'Google OAuth Client Secret', placeholder: 'GOCSPX-...' },
      androidClientId: { type: 'string', required: false, label: 'Android Client ID (app token verification)', placeholder: '...apps.googleusercontent.com' },
      iosClientId: { type: 'string', required: false, label: 'iOS Client ID (app token verification)', placeholder: '...apps.googleusercontent.com' },
    },
  },
  'facebook-auth': {
    slug: 'facebook-auth', name: 'Facebook Identity Login', version: '0.1.0', category: 'social',
    description: 'Customer sign-in and account linking with Facebook (Facebook Login in OIDC mode). Enable and fill the app credentials from Meta for Developers; register the storefront callback path under Valid OAuth Redirect URIs.',
    configSchema: {
      appId: { type: 'string', required: true, label: 'Facebook App ID', placeholder: '1234567890123456' },
      appSecret: { type: 'secret', required: true, sensitive: true, label: 'Facebook App Secret', placeholder: 'Meta app secret' },
    },
  },
  'apple-auth': {
    slug: 'apple-auth', name: 'Apple Identity Login', version: '0.1.0', category: 'social',
    description: 'Customer sign-in and account linking with Sign in with Apple (Services ID for web; the ES256 client secret is minted from your .p8 key at request time). Register the storefront callback path in the Apple developer console. The bundle ID is optional and only used to verify native app tokens.',
    configSchema: {
      servicesId: { type: 'string', required: true, label: 'Services ID (web client)', placeholder: 'com.example.store.web' },
      teamId: { type: 'string', required: true, label: 'Apple Developer Team ID', placeholder: '10-char team id' },
      keyId: { type: 'string', required: true, label: 'Key ID (.p8 key)', placeholder: '10-char key id' },
      privateKey: { type: 'secret', required: true, sensitive: true, label: 'Private Key (.p8 contents)', placeholder: '-----BEGIN PRIVATE KEY-----' },
      bundleId: { type: 'string', required: false, label: 'App Bundle ID (app token verification)', placeholder: 'com.example.store' },
    },
  },
  stripe: {
    slug: 'stripe', name: 'Stripe Payment Gateway', version: '1.0.5', category: 'payment',
    description: 'Stripe checkout, webhooks, and refunds.',
    configSchema: {
      mode: { type: 'string', label: 'Active Stripe mode', enum: ['test', 'live'], description: 'Use test mode for sandbox payments; live mode creates real charges.' },
      secretKey: {
        type: 'secret', sensitive: true, label: 'Stripe Secret Key',
        placeholder: 'sk_live_... or rk_live_...',
        pattern: '^(sk|rk)_(live|test)_.+$',
        patternMessage: 'Use a Stripe secret or restricted key beginning with sk_live_, sk_test_, rk_live_, or rk_test_.',
        description: 'Server-side credential. Paste a standard secret key (sk_...) or a least-privilege restricted key (rk_...). Never place this value in the Publishable Key field.',
      },
      testSecretKey: { type: 'secret', sensitive: true, label: 'Test Secret Key', placeholder: 'sk_test_...' },
      testPublishableKey: { type: 'string', label: 'Test Publishable Key', placeholder: 'pk_test_...' },
      testWebhookSecret: { type: 'secret', sensitive: true, label: 'Test Webhook Signing Secret', placeholder: 'whsec_...' },
      liveSecretKey: { type: 'secret', sensitive: true, label: 'Live Secret Key', placeholder: 'sk_live_...' },
      livePublishableKey: { type: 'string', label: 'Live Publishable Key', placeholder: 'pk_live_...' },
      liveWebhookSecret: { type: 'secret', sensitive: true, label: 'Live Webhook Signing Secret', placeholder: 'whsec_...' },
      publishableKey: {
        type: 'string', label: 'Stripe Publishable Key',
        placeholder: 'pk_live_... or pk_test_...',
        pattern: '^pk_(live|test)_.+$',
        patternMessage: 'Use a Stripe publishable key beginning with pk_live_ or pk_test_.',
        description: 'Browser-safe key from Stripe Dashboard > Developers > API keys. It always begins with pk_; do not paste an sk_ or rk_ key here.',
      },
      webhookSecret: {
        type: 'secret', sensitive: true, label: 'Webhook Signing Secret',
        placeholder: 'whsec_...',
        pattern: '^whsec_.+$',
        patternMessage: 'Use the endpoint signing secret beginning with whsec_.',
        description: 'Signing secret for this Jiffoo instance webhook endpoint. Copy it from Stripe Dashboard > Developers > Webhooks > select the endpoint > Signing secret; it is not an API key.',
      },
    },
  },
  odoo: {
    slug: 'odoo', name: 'Odoo', version: '0.1.0', category: 'integration',
    description: 'Odoo product, inventory, order, and fulfillment integration.',
    configSchema: {
      baseUrl: { type: 'string', required: true, label: 'Odoo Base URL' },
      database: { type: 'string', required: true, label: 'Database' },
      username: { type: 'string', required: true, label: 'Username' },
      apiKey: { type: 'secret', required: true, sensitive: true, label: 'API Key' },
      webhookSecret: { type: 'secret', sensitive: true, label: 'Fulfillment Webhook Secret' },
    },
  },
  wallet: {
    slug: 'wallet', name: 'Virtual Wallet', version: '0.2.0', category: 'billing',
    description: 'Native credits wallet and transaction ledger.', configSchema: {},
  },
  subscription: {
    slug: 'subscription', name: 'Subscription & Membership', version: '0.1.10', category: 'billing',
    description: 'Native subscription and membership status.', configSchema: {},
  },
  'bokmoo-connect': {
    slug: 'bokmoo-connect', name: 'BOKMOO Connect', version: '0.1.2', category: 'integration',
    description: 'Native BOKMOO physical card claim capability: printed-MID claim sessions, Android/reader EID/ICCID verification, account card binding, and controlled card inventory import.',
    configSchema: {},
  },
  affiliate: {
    slug: 'affiliate', name: 'Affiliate Marketing', version: '0.1.6', category: 'marketing',
    description: 'Native affiliate partners, referral attributions, and commission ledger with storefront self-service enrollment.',
    configSchema: {},
  },
  'support-hub': {
    slug: 'support-hub', name: 'Support Hub', version: '0.0.10', category: 'social',
    description: 'Contact launcher plus AI customer-service chat: OpenAI-compatible AI replies, handoff to human channels, persisted conversations, and an optional bot webhook.',
    configSchema: {
      enabled: { type: 'boolean', label: 'Enable Support Hub' },
      telegramEnabled: { type: 'boolean', label: 'Enable Telegram' },
      telegramLink: { type: 'string', label: 'Telegram link' },
      whatsappEnabled: { type: 'boolean', label: 'Enable WhatsApp' },
      whatsappLink: { type: 'string', label: 'WhatsApp link' },
      feishuEnabled: { type: 'boolean', label: 'Enable Feishu/Lark' },
      feishuLink: { type: 'string', label: 'Feishu/Lark link' },
      httpsChatEnabled: { type: 'boolean', label: 'Enable HTTPS chat' },
      httpsChatUrl: { type: 'string', label: 'HTTPS chat URL' },
      retentionDays: { type: 'number', label: 'Retention days' },
      autoAssign: { type: 'boolean', label: 'Auto assign' },
      defaultQueue: { type: 'string', label: 'Default queue' },
      chatEnabled: { type: 'boolean', label: 'Enable support chat' },
      aiEnabled: { type: 'boolean', label: 'Enable AI replies' },
      aiProvider: { type: 'string', label: 'AI provider', enum: ['glm', 'zai', 'deepseek', 'moonshot', 'qwen', 'openai', 'custom'] },
      aiBaseUrl: { type: 'string', label: 'AI API base URL' },
      aiApiKey: { type: 'string', label: 'AI API key' },
      aiFallbackModel: { type: 'string', label: 'Fallback model (same provider)' },
      aiModel: { type: 'string', label: 'AI model' },
      aiSystemPrompt: { type: 'string', label: 'AI system prompt' },
      aiWelcomeMessage: { type: 'string', label: 'Chat welcome message' },
      aiHandoffMessage: { type: 'string', label: 'Handoff message' },
      botWebhookEnabled: { type: 'boolean', label: 'Enable bot webhook' },
      botWebhookUrl: { type: 'string', label: 'Bot webhook URL' },
    },
  },
  'imager-ai': {
    slug: 'imager-ai', name: 'Imager AI', version: '0.2.2', category: 'ai',
    description: 'Native AI image generation with wallet credit billing.',
    configSchema: {
      baseUrl: { type: 'string', required: true, label: 'Provider base URL', placeholder: 'https://api.openai.com/v1' },
      model: { type: 'string', label: 'Model', placeholder: 'gpt-image-1' },
      apiKey: { type: 'secret', required: true, sensitive: true, label: 'Provider API Key' },
      creditCost: { type: 'number', label: 'Credits per generation' },
    },
  },
  seo: {
    slug: 'seo', name: 'SEO Manager', version: '0.0.2', category: 'seo',
    description: 'Storefront SEO manager: redirects with hit counts and 404 conversion. Storefront robots.txt, sitemap.xml, canonical/hreflang metadata, and product JSON-LD are built into the framework and always active.',
    configSchema: {},
  },
  'game-stats': {
    slug: 'game-stats', name: 'Game Stats', version: '0.0.1', category: 'analytics',
    description: 'Anonymous play counts for game portals: who is playing now, plus sessions, players and play time per game per day. Stores no personal data.',
    configSchema: {
      heartbeatWindowSeconds: { type: 'number', label: 'Heartbeat window (seconds)', description: 'A player counts as playing while their last heartbeat is younger than this.', placeholder: '90' },
      retentionDays: { type: 'number', label: 'Raw data retention (days)', description: 'Sessions and player keys are kept this long; daily totals are kept.', placeholder: '90' },
      timezoneOffsetMinutes: { type: 'number', label: 'Timezone offset (minutes)', description: 'Minutes east of UTC used as the day boundary for the daily totals.', placeholder: '0' },
      allowedOrigins: { type: 'string', label: 'Allowed origins', description: 'Comma-separated site origins allowed to report plays from a browser.', placeholder: 'https://games.example.com' },
    },
  },
  'traffic-analytics': {
    slug: 'traffic-analytics', name: 'Traffic Analytics', version: '0.0.1', category: 'analytics',
    description: 'Storefront traffic sources: visitors, visits, views and the channel each visit came from (search, AI assistants, social, e-mail, direct). Collects no personal data: no cookies, no addresses, no device identifiers.',
    configSchema: {},
  },
};

/** A compiled-in module's settings form, in the shape the Admin reads. */
function moduleDefinition(slug: string): PluginDefinition | undefined {
  const settings = nativeModuleSettings(slug);
  if (!settings) return undefined;
  return {
    slug, name: settings.name, version: settings.version, category: settings.category ?? 'other', description: settings.description,
    configSchema: Object.fromEntries(settings.fields.map((field) => [field.key, {
      type: field.type, label: field.label, description: field.description, placeholder: field.placeholder,
      required: field.required, sensitive: field.type === 'secret', enum: [...(field.enum ?? [])],
      pattern: field.pattern, patternMessage: field.patternMessage,
    }])),
  };
}

/** The settings definition of a plugin: written into the core, or compiled in as a module. */
function definitionFor(slug: string): PluginDefinition | undefined {
  return definitions[slug] ?? moduleDefinition(slug);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

async function encryptionKey(env: PluginSettingsEnv): Promise<CryptoKey> {
  const rootSecret = env.PLUGIN_CONFIG_KEY ? await env.PLUGIN_CONFIG_KEY.get() : await getNativeJwtSecret(env);
  const root = await crypto.subtle.importKey('raw', encoder.encode(rootSecret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('jiffoo-native-plugin-settings-v1'), info: encoder.encode('plugin-config') },
    root,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encrypt(env: PluginSettingsEnv, value: string): Promise<EncryptedValue> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encryptionKey(env), encoder.encode(value));
  return { iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) };
}

export async function encryptNativeUserSecret(env: PluginSettingsEnv, value: string): Promise<EncryptedValue> {
  return encrypt(env, value);
}

export async function decryptNativeUserSecret(env: PluginSettingsEnv, value: EncryptedValue): Promise<string> {
  return decrypt(env, value);
}

async function decrypt(env: PluginSettingsEnv, value: EncryptedValue): Promise<string> {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(value.iv) },
    await encryptionKey(env),
    base64ToBytes(value.ciphertext),
  );
  return decoder.decode(plaintext);
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function parseObject(value: string): Record<string, unknown> {
  try { return object(JSON.parse(value)); } catch { return {}; }
}

async function findInstance(env: PluginSettingsEnv, slug: string): Promise<StoredInstance | null> {
  return env.DB.prepare(
    "SELECT * FROM native_plugin_instances WHERE plugin_slug = ?1 AND instance_key = 'default'",
  ).bind(slug).first<StoredInstance>();
}

function secretFields(definition: PluginDefinition): string[] {
  return Object.entries(definition.configSchema)
    .filter(([, descriptor]) => descriptor.type === 'secret' || descriptor.sensitive)
    .map(([field]) => field);
}

async function adminInstance(row: StoredInstance, definition: PluginDefinition) {
  const config = parseObject(row.config_json);
  const secrets = parseObject(row.encrypted_secrets_json);
  const secretMeta: Record<string, { configured: boolean }> = {};
  for (const field of secretFields(definition)) {
    config[field] = '';
    secretMeta[field] = { configured: Boolean(secrets[field]) };
  }
  return {
    installationId: row.id, pluginSlug: row.plugin_slug, instanceKey: row.instance_key,
    enabled: row.enabled === 1, config, configMeta: { secretFields: secretMeta },
    grantedPermissions: [], createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

async function saveInstance(
  env: PluginSettingsEnv,
  definition: PluginDefinition,
  input: { enabled?: unknown; config?: unknown },
): Promise<StoredInstance> {
  const existing = await findInstance(env, definition.slug);
  const incoming = object(input.config);
  const config = existing ? parseObject(existing.config_json) : {};
  const secrets = existing ? parseObject(existing.encrypted_secrets_json) : {};
  for (const [field, descriptor] of Object.entries(definition.configSchema)) {
    if (!(field in incoming)) continue;
    const value = incoming[field];
    if (descriptor.type === 'secret' || descriptor.sensitive) {
      if (value === null) delete secrets[field];
      else if (typeof value === 'string' && value.trim()) {
        const normalized = value.trim();
        if (descriptor.pattern && !new RegExp(descriptor.pattern).test(normalized)) {
          throw new Error(descriptor.patternMessage ?? `${field} is not in the expected form`);
        }
        if (definition.slug === 'stripe' && (field.endsWith('SecretKey') || field === 'secretKey')) {
          if (!/^(sk|rk)_(test|live)_/.test(normalized)) throw new Error('Stripe secret key must start with sk_test_, sk_live_, rk_test_, or rk_live_');
        }
        if (definition.slug === 'stripe' && (field.endsWith('WebhookSecret') || field === 'webhookSecret') && !normalized.startsWith('whsec_')) throw new Error('Stripe webhook secret must start with whsec_');
        secrets[field] = await encrypt(env, normalized);
      }
      continue;
    }
    // A field that declares a form is refused when the administrator's value is not in it.
    if (typeof value === 'string' && value && descriptor.pattern && !new RegExp(descriptor.pattern).test(value)) {
      throw new Error(descriptor.patternMessage ?? `${field} is not in the expected form`);
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) config[field] = value;
  }
  const id = existing?.id ?? crypto.randomUUID();
  const now = new Date().toISOString();
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled === 1;
  if (enabled) {
    const missing = Object.entries(definition.configSchema).flatMap(([field, descriptor]) => {
      if (!descriptor.required) return [];
      const value = descriptor.type === 'secret' ? secrets[field] : config[field];
      return value === undefined || value === null || value === '' ? [field] : [];
    });
    if (missing.length > 0) throw new Error(`Required plugin configuration is missing: ${missing.join(', ')}`);
  }
  validateConfig(definition.slug, config, secrets);
  nativeModuleSettings(definition.slug)?.validate?.(config);
  await env.DB.prepare(
    `INSERT INTO native_plugin_instances
      (id, plugin_slug, instance_key, enabled, config_json, encrypted_secrets_json, created_at, updated_at)
     VALUES (?1, ?2, 'default', ?3, ?4, ?5, ?6, ?6)
     ON CONFLICT(plugin_slug, instance_key) DO UPDATE SET enabled = excluded.enabled,
       config_json = excluded.config_json, encrypted_secrets_json = excluded.encrypted_secrets_json,
       updated_at = excluded.updated_at`,
  ).bind(id, definition.slug, enabled ? 1 : 0, JSON.stringify(config), JSON.stringify(secrets), now).run();
  return (await findInstance(env, definition.slug))!;
}

function validateConfig(slug: string, config: Record<string, unknown>, secrets: Record<string, unknown>): void {
  if (slug === 'shipping') {
    if (config.mode !== undefined && config.mode !== 'test' && config.mode !== 'live') throw new Error('Shipping provider mode must be test or live');
    if (config.fourpxLanguage !== undefined && config.fourpxLanguage !== 'cn' && config.fourpxLanguage !== 'en') throw new Error('4PX language must be cn or en');
    if (config.kuaidi100Enabled === true && (!config.kuaidi100Key || !secrets.kuaidi100Secret)) throw new Error('Kuaidi100 key and secret are required when enabled');
    if (config.fourpxEnabled === true && (!config.fourpxAppKey || !secrets.fourpxAppSecret)) throw new Error('4PX app key and secret are required when enabled');
  }
  if (slug === 'smtp-email') {
    const port = config.smtpPort;
    if (port !== undefined && (!Number.isInteger(port) || Number(port) < 1 || Number(port) > 65535)) throw new Error('SMTP port must be between 1 and 65535');
    for (const field of ['fromEmail', 'replyTo']) {
      const value = config[field];
      if (typeof value === 'string' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error(`${field} must be a valid email address`);
    }
  }
  if (slug === 'game-stats') {
    // Same bounds the plugin clamps to at read time; rejecting here keeps the stored value the one in use.
    for (const [field, min, max] of [['heartbeatWindowSeconds', 30, 600], ['retentionDays', 7, 3650], ['timezoneOffsetMinutes', -840, 840]] as const) {
      const value = config[field];
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)) {
        throw new Error(`${field} must be between ${min} and ${max}`);
      }
    }
  }
  if (slug === 'stripe') {
    if (config.mode !== undefined && config.mode !== 'test' && config.mode !== 'live') throw new Error('Stripe mode must be test or live');
    const publishableKey = config.publishableKey;
    if (typeof publishableKey === 'string' && publishableKey && !/^pk_(test|live)_/.test(publishableKey)) throw new Error('Stripe publishable key must start with pk_test_ or pk_live_');
    for (const [field, prefix] of [['testPublishableKey', 'pk_test_'], ['livePublishableKey', 'pk_live_'] as const]) {
      const value = config[field];
      if (typeof value === 'string' && value && !value.startsWith(prefix)) throw new Error(`Stripe ${field} must start with ${prefix}`);
    }
    const legacyPublishable = typeof config.publishableKey === 'string' ? config.publishableKey : '';
    const mode = config.mode === 'live' || config.mode === 'test'
      ? config.mode
      : legacyPublishable.startsWith('pk_live_') ? 'live' : 'test';
    const publishable = config[`${mode}PublishableKey`] ?? config.publishableKey;
    const secret = secrets[`${mode}SecretKey`] ?? secrets.secretKey;
    const webhook = secrets[`${mode}WebhookSecret`] ?? secrets.webhookSecret;
    if (!publishable || !secret || !webhook) throw new Error(`Stripe ${mode} mode configuration is incomplete`);
  }
  if (slug === 'odoo') {
    const baseUrl = config.baseUrl;
    if (typeof baseUrl === 'string' && baseUrl) {
      let parsed: URL;
      try { parsed = new URL(baseUrl); } catch { throw new Error('Odoo base URL is invalid'); }
      if (parsed.protocol !== 'https:') throw new Error('Odoo base URL must use HTTPS');
    }
  }
  void secrets;
}

function response(data: unknown, status = 200): Response {
  return Response.json({ success: status < 400, ...(status < 400 ? { data } : { error: data }) }, {
    status,
    headers: { 'cache-control': 'no-store', 'x-jiffoo-runtime': 'cloudflare-native-d1-plugin-settings' },
  });
}

export async function getNativePluginConfig(
  env: PluginSettingsEnv,
  slug: string,
): Promise<{ enabled: boolean; config: Record<string, unknown> } | null> {
  const definition = definitionFor(slug);
  if (!definition) return null;
  const row = await findInstance(env, slug);
  if (!row) return { enabled: false, config: {} };
  const config = parseObject(row.config_json);
  const encrypted = parseObject(row.encrypted_secrets_json);
  for (const field of secretFields(definition)) {
    const value = encrypted[field];
    if (value && typeof value === 'object' && !Array.isArray(value)) config[field] = await decrypt(env, value as EncryptedValue);
  }
  return { enabled: row.enabled === 1, config };
}

export async function getNativePluginSecret(
  env: PluginSettingsEnv,
  slug: string,
  field: string,
  fallback?: SecretsStoreSecret | string,
): Promise<string> {
  const stored = await getNativePluginConfig(env, slug);
  const value = stored?.enabled ? stored.config[field] : undefined;
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (!fallback) return '';
  return typeof fallback === 'string' ? fallback : fallback.get();
}

export async function getNativeStripeSecret(
  env: PluginSettingsEnv,
  field: 'secretKey' | 'webhookSecret',
  fallback?: SecretsStoreSecret | string,
): Promise<{ mode: 'test' | 'live'; value: string }> {
  const stored = await getNativePluginConfig(env, 'stripe');
  const legacySecret = stored?.config.secretKey;
  const mode = stored?.config.mode === 'live' || stored?.config.mode === 'test'
    ? stored.config.mode
    : typeof legacySecret === 'string' && /_(?:live)_/.test(legacySecret) ? 'live' : 'test';
  const profileField = `${mode}${field[0].toUpperCase()}${field.slice(1)}`;
  const value = stored?.enabled ? stored.config[profileField] : undefined;
  if (typeof value === 'string' && value.trim()) return { mode, value: value.trim() };
  const legacy = stored?.enabled ? stored.config[field] : undefined;
  if (typeof legacy === 'string' && legacy.trim()) return { mode, value: legacy.trim() };
  if (fallback) return { mode, value: typeof fallback === 'string' ? fallback : await fallback.get() };
  return { mode, value: '' };
}

function synthesizedDefinition(slug: string): PluginDefinition {
  const name = slug
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return { slug, name, version: '', category: 'other', description: '', configSchema: {} };
}

async function tryFindInstance(env: PluginSettingsEnv, slug: string): Promise<StoredInstance | null> {
  try {
    return await findInstance(env, slug);
  } catch {
    // Broken/mock DB: treat as not installed so the fast-fail contract holds.
    return null;
  }
}

export async function tryNativePluginSettings(request: Request, env: PluginSettingsEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === '/api/v1/extensions/plugin' && request.method === 'GET') {
    const admin = await authenticateNativeAdmin(request, env);
    if (!admin) return response({ code: 'UNAUTHORIZED', message: 'Admin authentication required' }, 401);
    const catalogAccess = await resolveNativeAdminAccess(env, admin.id, admin.role);
    if (!adminHasPermission(catalogAccess, ADMIN_PERMISSIONS.PLUGINS_READ)) {
      return response({ code: 'FORBIDDEN', message: 'Permission required: plugins.read' }, 403);
    }
    const listed = [...Object.values(definitions), ...nativeModulesWithSettings().map((module) => moduleDefinition(module.id)!)];
    const knownSlugs = new Set(listed.map((definition) => definition.slug));
    const items: Array<(typeof definitions)[string] & {
      runtimeType: string; source: string; deletedAt: null; enabled: boolean; manifestJson: string;
    }> = await Promise.all(listed.map(async (definition) => {
      const instance = await findInstance(env, definition.slug);
      return {
        ...definition,
        runtimeType: 'cloudflare-native', source: 'native', deletedAt: null,
        enabled: instance?.enabled === 1,
        manifestJson: JSON.stringify({ ...definition, schemaVersion: 1 }),
      };
    }));
    // Instances outside the native registry (e.g. catalog plugins pre-seeded by
    // migration 0038 such as cms/i18n/reviews/media-storage) must still show up
    // in the installed list — the marketplace card reads native_plugin_instances
    // directly, so omitting them here made install and the installed list
    // disagree. Metadata falls back to a prettified slug until the plugin ships
    // a native definition.
    const allInstances = await env.DB.prepare(
      'SELECT plugin_slug, enabled FROM native_plugin_instances WHERE instance_key = ?1',
    ).bind('default').all<{ plugin_slug: string; enabled: number }>();
    for (const row of allInstances.results ?? []) {
      if (knownSlugs.has(row.plugin_slug)) continue;
      const name = row.plugin_slug
        .split('-')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
      items.push({
        slug: row.plugin_slug,
        name,
        version: row.plugin_slug === 'creator-crm' ? '0.0.1' : '',
        category: row.plugin_slug === 'creator-crm' ? 'marketing' : 'other',
        description: '',
        configSchema: {},
        runtimeType: 'cloudflare-native',
        source: 'native',
        deletedAt: null,
        enabled: row.enabled === 1,
        manifestJson: JSON.stringify({ slug: row.plugin_slug, name, schemaVersion: 1 }),
      } as (typeof items)[number]);
    }
    return response({ items, page: 1, limit: items.length, total: items.length, totalPages: 1 });
  }
  const detailMatch = url.pathname.match(/^\/api\/v1\/extensions\/plugin\/([^/]+)$/);
  const instancesMatch = url.pathname.match(/^\/api\/v1\/extensions\/plugin\/([^/]+)\/instances$/);
  const instanceMatch = url.pathname.match(/^\/api\/v1\/extensions\/plugin\/([^/]+)\/instances\/([^/]+)$/);
  const slug = detailMatch?.[1] ?? instancesMatch?.[1] ?? instanceMatch?.[1];
  if (!slug) return null;
  const admin = await authenticateNativeAdmin(request, env);
  if (!admin) return response({ code: 'UNAUTHORIZED', message: 'Admin authentication required' }, 401);
  const pluginAccess = await resolveNativeAdminAccess(env, admin.id, admin.role);
  const pluginPermission = request.method === 'GET' ? ADMIN_PERMISSIONS.PLUGINS_READ : ADMIN_PERMISSIONS.PLUGINS_WRITE;
  if (!adminHasPermission(pluginAccess, pluginPermission)) {
    return response({ code: 'FORBIDDEN', message: `Permission required: ${request.method === 'GET' ? 'plugins.read' : 'plugins.write'}` }, 403);
  }
  // A catalog installation must exist before exposing the workspace or accepting configuration.
  const definition = slug === 'creator-crm' && await findInstance(env, slug)
    ? { slug, name: 'Creator CRM', version: '0.0.1', category: 'marketing', description: 'Creator recruitment and outreach', configSchema: {} }
    : definitionFor(slug);
  if (!definition) {
    // Slugs outside the native registry (e.g. gateway-only plugins such as
    // remoteradar-jobs) must answer fast with structured envelopes. Falling
    // through to the self-referential CORE_ORIGIN proxy hangs every admin
    // navigation until Cloudflare gives up with a 522.
    if (instancesMatch && request.method === 'GET') {
      const limit = Number(new URL(request.url).searchParams.get('limit') ?? 20) || 20;
      const existingRow = await tryFindInstance(env, slug);
      if (existingRow) {
        const synthesized = synthesizedDefinition(slug);
        return response({ items: [await adminInstance(existingRow, synthesized)], page: 1, limit, total: 1, totalPages: 1 });
      }
      return response({ items: [], page: 1, limit, total: 0, totalPages: 0 });
    }
    // Installed-but-not-native-registry plugins (catalog pre-seeds such as
    // cms/i18n) still deserve an openable detail page; truly unknown slugs
    // keep the structured 404.
    if (request.method === 'GET') {
      const existingRow = await tryFindInstance(env, slug);
      if (existingRow) {
        const synthesized = synthesizedDefinition(slug);
        return response({
          ...synthesized,
          runtimeType: 'cloudflare-native', source: 'native',
          manifestJson: JSON.stringify({ ...synthesized, schemaVersion: 1 }),
        });
      }
    }
    return response({ code: 'PLUGIN_NOT_INSTALLED', message: `Plugin "${slug}" is not installed on this native runtime` }, 404);
  }

  if (detailMatch && request.method === 'GET') {
    return response({
      ...definition,
      runtimeType: 'cloudflare-native', source: 'native',
      manifestJson: JSON.stringify({ ...definition, schemaVersion: 1 }),
    });
  }
  if (instancesMatch && request.method === 'GET') {
    const row = await findInstance(env, slug);
    const items = row ? [await adminInstance(row, definition)] : [];
    return response({ items, page: 1, limit: 100, total: items.length, totalPages: items.length ? 1 : 0 });
  }
  if (instancesMatch && request.method === 'POST') {
    const body = await request.json<Record<string, unknown>>().catch(() => ({}));
    try {
      return response(await adminInstance(await saveInstance(env, definition, body), definition), 201);
    } catch (error) {
      return response({ code: 'INVALID_PLUGIN_CONFIG', message: error instanceof Error ? error.message : 'Invalid plugin configuration' }, 400);
    }
  }
  if (instanceMatch && request.method === 'PATCH') {
    const existing = await findInstance(env, slug);
    if (!existing || existing.id !== instanceMatch[2]) return response({ code: 'NOT_FOUND', message: 'Plugin instance not found' }, 404);
    const body = await request.json<Record<string, unknown>>().catch(() => ({}));
    try {
      return response(await adminInstance(await saveInstance(env, definition, body), definition));
    } catch (error) {
      return response({ code: 'INVALID_PLUGIN_CONFIG', message: error instanceof Error ? error.message : 'Invalid plugin configuration' }, 400);
    }
  }
  return null;
}
