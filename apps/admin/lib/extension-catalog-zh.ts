/**
 * Simplified/Traditional Chinese overlays for official-extension catalog
 * entries. The marketplace catalog carries English-only name/description
 * fields (the platform catalog API has no localized fields), so the admin
 * renders these overlays when the session locale is Chinese. Slugs without
 * an entry fall back to the catalog text.
 */

export interface ExtensionCatalogLocalization {
  name: string;
  description: string;
}

const ZH_HANS: Record<string, ExtensionCatalogLocalization> = {
  seo: {
    name: 'SEO 管理器',
    description: '重定向管理：命中统计、404 监控与一键转换。robots.txt、sitemap.xml、canonical/hreflang 与产品结构化数据已内置于框架，随店面自动生效。',
  },
  'programmatic-seo': {
    name: '程序化 SEO',
    description: '按模板批量生成 SEO 落地页，通过店面路由渲染，放大长尾关键词覆盖。',
  },
  'aeo-booster': {
    name: 'AEO 加速器',
    description: '面向 AI 搜索的答案引擎优化：AI 爬虫访问策略、llms.txt 与 FAQ 结构化数据。',
  },
  cms: { name: '内容管理', description: '站点内容与 CMS 能力。' },
  i18n: { name: '多语言', description: '店面多语言与区域设置管理。' },
  coupon: { name: '优惠券', description: '优惠券与促销规则管理。' },
  reviews: { name: '商品评价', description: '商品评价收集与展示。' },
  'media-storage': { name: '媒体存储', description: '图片与媒体资源的存储管理。' },
  'support-hub': {
    name: '客服中心',
    description: '店面联系入口与 AI 客服聊天：AI 自动回复、转人工渠道、会话留存，以及可选的机器人 Webhook。',
  },
  'smtp-email': { name: 'SMTP 邮件', description: '用于验证码与事务邮件的 SMTP 发信通道。' },
  stripe: { name: 'Stripe 支付', description: 'Stripe 收银台、Webhook 与退款。' },
  shipping: { name: '物流', description: '物流追踪、Odoo 履约、快递100 与 4PX 承运商操作。' },
  'bokmoo-connect': {
    name: 'BOKMOO Connect',
    description: 'BOKMOO 实体卡的领取能力：印刷码领取会话、安卓 / 读卡器读取 EID / ICCID、账号绑卡，以及受控的卡片库存导入。',
  },
  'game-stats': {
    name: '游戏统计',
    description: '游戏站点的匿名游玩统计：当前在线人数，以及每款游戏每天的会话数、玩家数和游玩时长。不保存个人数据。',
  },
  'traffic-analytics': {
    name: '流量分析',
    description: '店面访问从哪里来、来了之后做了什么：访客、访问次数、页面浏览、渠道（自然搜索、AI 助手、社交、邮件、直接访问）、来源与落地页。不保存个人数据：没有 cookie、不存 IP 地址、不存设备标识。',
  },
  wallet: { name: '虚拟钱包', description: '储值余额与交易流水。' },
  subscription: { name: '订阅与会员', description: '订阅与会员状态管理。' },
  affiliate: { name: '联盟营销', description: '联盟伙伴、推荐归因与佣金账本，支持店面自助入驻。' },
  'imager-ai': { name: 'AI 图像生成', description: '按钱包额度计费的 AI 图像生成。' },
  odoo: { name: 'Odoo', description: '对接 Odoo 的商品、库存、订单与履约。' },
  'google-auth': { name: 'Google 登录', description: '使用 Google 账号注册、登录与绑定。' },
  'facebook-auth': { name: 'Facebook 登录', description: '使用 Facebook 账号注册、登录与绑定。' },
  'apple-auth': { name: 'Apple 登录', description: '使用 Apple 账号注册、登录与绑定。' },
  'ai-api-hub': {
    name: 'AI API 中心',
    description: '统一接入 OpenAI 兼容、火山方舟、Gemini 和 Anthropic 风格的模型服务，提供对话与图片生成接口。',
  },
  'content-archive': {
    name: '内容归档',
    description: '把从社交和对话平台采集的内容按用户归档，支持搜索、版本记录和导出 Markdown。',
  },
  'currency': { name: '多币种与汇率', description: '维护店面的多币种列表和汇率，并提供供主题使用的价格换算接口。' },
  'email-inbox': { name: '邮件收件箱', description: '通过 IMAP 把邮箱来信同步到后台收件箱，按会话查看并记录回复。' },
  'firepath-core': {
    name: 'FirePath 核心',
    description: '为 FirePath 用户提供收支记账、FIRE 进度看板和每日任务的 API。',
  },
  'girls-importer': {
    name: 'Girls 资料导入',
    description: '从支持的外部站点抓取个人资料，本地化图片与文案，审核后批量建档。',
  },
  'hermes-bridge': {
    name: 'Hermes 桥接',
    description: '在工作区隔离下把 Agentra 营销活动交给 Hermes 执行，并回收规范化的潜在客户数据。',
  },
  'paypal': {
    name: 'PayPal 收款',
    description: '通过 PayPal 收款，支持退款和基于 Webhook 的订单状态跟踪。',
  },
  'pdf-invoice': { name: 'PDF 发票', description: '订单支付后自动生成 PDF 发票，供客户自行下载。' },
  'push': { name: '推送通知', description: '订单付款、发货、取消或退款时，通过 FCM 向顾客的手机推送通知。' },
  'remoteradar-applications': {
    name: 'RemoteRadar 求职申请',
    description: '管理简历证据、经审批的求职材料包，并跟踪每个职位的申请进度。',
  },
  'remoteradar-jobs': {
    name: 'RemoteRadar 职位',
    description: '从多个授权来源采集远程职位，支持按技能、薪资、地区等条件搜索和保存搜索条件。',
  },
  'resend': {
    name: 'Resend 邮件',
    description: '通过 Resend 发送订单确认、发货通知等事务邮件，支持自定义邮件模板。',
  },
  'wishlist': { name: '心愿单', description: '让顾客收藏商品到心愿单，并在商品页和账户中心查看与移除。' },
  'yipay': { name: '易支付', description: '通过易支付网关收款，使用签名跳转结账和异步通知确认订单。' },
};

const ZH_HANT: Record<string, ExtensionCatalogLocalization> = {
  seo: {
    name: 'SEO 管理器',
    description: '重定向管理：命中統計、404 監控與一鍵轉換。robots.txt、sitemap.xml、canonical/hreflang 與商品結構化資料已內建於框架，隨店面自動生效。',
  },
  'programmatic-seo': {
    name: '程式化 SEO',
    description: '按模板批次生成 SEO 落地頁，透過店面路由渲染，放大長尾關鍵字覆蓋。',
  },
  'aeo-booster': {
    name: 'AEO 加速器',
    description: '面向 AI 搜尋的答案引擎最佳化：AI 爬蟲存取策略、llms.txt 與 FAQ 結構化資料。',
  },
  cms: { name: '內容管理', description: '站點內容與 CMS 能力。' },
  i18n: { name: '多語言', description: '店面多語言與區域設定管理。' },
  coupon: { name: '優惠券', description: '優惠券與促銷規則管理。' },
  reviews: { name: '商品評價', description: '商品評價收集與展示。' },
  'media-storage': { name: '媒體儲存', description: '圖片與媒體資源的儲存管理。' },
  'support-hub': {
    name: '客服中心',
    description: '店面聯絡入口與 AI 客服聊天：AI 自動回覆、轉人工管道、對話留存，以及可選的機器人 Webhook。',
  },
  'smtp-email': { name: 'SMTP 郵件', description: '用於驗證碼與事務郵件的 SMTP 發信通道。' },
  stripe: { name: 'Stripe 支付', description: 'Stripe 結帳、Webhook 與退款。' },
  shipping: { name: '物流', description: '物流追蹤、Odoo 履約、快遞100 與 4PX 承運商操作。' },
  'bokmoo-connect': {
    name: 'BOKMOO Connect',
    description: 'BOKMOO 實體卡的領取能力：印刷碼領取會話、Android / 讀卡器讀取 EID / ICCID、帳號綁卡，以及受控的卡片庫存匯入。',
  },
  'game-stats': {
    name: '遊戲統計',
    description: '遊戲網站的匿名遊玩統計：目前線上人數，以及每款遊戲每天的會話數、玩家數和遊玩時長。不保存個人資料。',
  },
  'traffic-analytics': {
    name: '流量分析',
    description: '店面訪問從哪裡來、來了之後做了什麼：訪客、訪問次數、頁面瀏覽、渠道（自然搜尋、AI 助手、社交、郵件、直接訪問）、來源與落地頁。不保存個人資料：沒有 cookie、不存 IP 位址、不存裝置識別碼。',
  },
  wallet: { name: '虛擬錢包', description: '儲值餘額與交易流水。' },
  subscription: { name: '訂閱與會員', description: '訂閱與會員狀態管理。' },
  affiliate: { name: '聯盟行銷', description: '聯盟夥伴、推薦歸因與佣金帳本，支援店面自助入駐。' },
  'imager-ai': { name: 'AI 圖像生成', description: '按錢包額度計費的 AI 圖像生成。' },
  odoo: { name: 'Odoo', description: '對接 Odoo 的商品、庫存、訂單與履約。' },
  'google-auth': { name: 'Google 登入', description: '使用 Google 帳號註冊、登入與綁定。' },
  'facebook-auth': { name: 'Facebook 登入', description: '使用 Facebook 帳號註冊、登入與綁定。' },
  'apple-auth': { name: 'Apple 登入', description: '使用 Apple 帳號註冊、登入與綁定。' },
  'ai-api-hub': {
    name: 'AI API 中樞',
    description: '統一接入 OpenAI 相容、火山方舟、Gemini 和 Anthropic 風格的模型服務，提供對話與圖片產生介面。',
  },
  'content-archive': {
    name: '內容封存',
    description: '把從社交和對話平台擷取的內容依使用者封存，支援搜尋、版本記錄和匯出 Markdown。',
  },
  'currency': { name: '多幣別與匯率', description: '維護店面的多幣別清單和匯率，並提供供主題呼叫的價格換算介面。' },
  'email-inbox': { name: '郵件收件匣', description: '透過 IMAP 把信箱來信同步到後台收件匣，依對話檢視並記錄回覆。' },
  'firepath-core': {
    name: 'FirePath 核心',
    description: '為 FirePath 使用者提供收支記帳、FIRE 進度儀表板和每日任務的 API。',
  },
  'girls-importer': {
    name: 'Girls 檔案匯入',
    description: '從支援的外部網站擷取檔案，在地化圖片與文案，審核後批次建立檔案。',
  },
  'hermes-bridge': {
    name: 'Hermes 橋接',
    description: '在工作區隔離下把 Agentra 行銷活動交給 Hermes 執行，並回收標準化的潛在客戶資料。',
  },
  'paypal': {
    name: 'PayPal 收款',
    description: '透過 PayPal 收款，支援退款和基於 Webhook 的訂單狀態追蹤。',
  },
  'pdf-invoice': { name: 'PDF 發票', description: '訂單付款後自動產生 PDF 發票，供顧客自行下載。' },
  'push': { name: '推播通知', description: '訂單付款、出貨、取消或退款時，透過 FCM 向顧客的手機推播通知。' },
  'remoteradar-applications': {
    name: 'RemoteRadar 求職申請',
    description: '管理履歷證據、經審核的求職資料包，並追蹤每個職位的申請進度。',
  },
  'remoteradar-jobs': {
    name: 'RemoteRadar 職缺',
    description: '從多個授權來源擷取遠端職缺，支援依技能、薪資、地區等條件搜尋和儲存搜尋設定檔。',
  },
  'resend': {
    name: 'Resend 郵件',
    description: '透過 Resend 傳送訂單確認、出貨通知等交易郵件，支援自訂郵件範本。',
  },
  'wishlist': { name: '願望清單', description: '讓顧客收藏商品到願望清單，並在商品頁和帳戶中心檢視與移除。' },
  'yipay': { name: '易支付', description: '透過易支付閘道收款，使用簽名轉址結帳和非同步通知確認訂單。' },
};

/**
 * Simplified/Traditional Chinese overlays for plugin configuration fields.
 * The native plugin catalog carries English-only field labels, so the
 * settings forms render these overlays when the session locale is Chinese.
 * A field without an entry falls back to the catalog label.
 */
type ConfigFieldLocalization = string | { label: string; description?: string; placeholder?: string };

const CONFIG_FIELDS_ZH_HANS: Record<string, Record<string, ConfigFieldLocalization>> = {
  'support-hub': {
    enabled: '启用 Support Hub',
    telegramEnabled: '启用 Telegram', telegramLink: 'Telegram 链接',
    whatsappEnabled: '启用 WhatsApp', whatsappLink: 'WhatsApp 链接',
    feishuEnabled: '启用飞书 / Lark', feishuLink: '飞书 / Lark 链接',
    httpsChatEnabled: '启用网页聊天', httpsChatUrl: '网页聊天地址',
    retentionDays: '会话保留天数', autoAssign: '自动分配', defaultQueue: '默认队列',
    chatEnabled: '启用客服聊天', aiEnabled: '启用 AI 回复', aiProvider: 'AI 服务商',
    aiBaseUrl: 'AI 接口地址', aiApiKey: 'AI API 密钥', aiModel: 'AI 模型',
    aiSystemPrompt: 'AI 系统提示词', aiWelcomeMessage: '聊天欢迎语', aiHandoffMessage: '转人工提示语',
    botWebhookEnabled: '启用机器人 Webhook', botWebhookUrl: '机器人 Webhook 地址',
  },
  'smtp-email': {
    smtpHost: 'SMTP 主机', smtpPort: 'SMTP 端口', smtpSecure: '启用隐式 TLS（SSL）', smtpUser: 'SMTP 用户名',
    smtpPass: 'SMTP 密码', fromEmail: '发件人邮箱', fromName: '发件人名称', replyTo: '回复地址',
    smtpTestSubject: '测试邮件主题模板', smtpTestText: '测试邮件纯文本模板', smtpTestHtml: '测试邮件 HTML 模板',
  },
  stripe: {
    mode: { label: '当前 Stripe 模式', description: '测试模式用于沙箱支付；正式模式会产生真实扣款。' },
    secretKey: { label: 'Stripe 密钥', description: '服务端凭据。粘贴标准密钥（sk_...）或最小权限的受限密钥（rk_...），不要填到可发布密钥里。' },
    testSecretKey: '测试密钥', testPublishableKey: '测试可发布密钥', testWebhookSecret: '测试 Webhook 签名密钥',
    liveSecretKey: '正式密钥', livePublishableKey: '正式可发布密钥', liveWebhookSecret: '正式 Webhook 签名密钥',
    publishableKey: { label: 'Stripe 可发布密钥', description: '来自 Stripe 控制台“开发者 → API 密钥”的浏览器端公钥，以 pk_ 开头；不要粘贴 sk_ 或 rk_ 密钥。' },
    webhookSecret: { label: 'Webhook 签名密钥', description: '本实例 Webhook 端点的签名密钥，从 Stripe 控制台“开发者 → Webhook → 对应端点 → 签名密钥”复制。' },
  },
  shipping: {
    mode: { label: '承运商环境', description: '承运商提供测试环境时使用测试接口。' },
    kuaidi100Enabled: '启用快递100', kuaidi100Key: '快递100 Key', kuaidi100Customer: '快递100 Customer ID',
    kuaidi100Secret: '快递100 Secret', kuaidi100CallbackSalt: '快递100 回调盐值',
    kuaidi100ApiBaseUrl: { label: '快递100 API 地址', description: '覆盖 https://api.kuaidi100.com（面单订单）的地址，例如一个从国内出口的中继。' },
    kuaidi100PollBaseUrl: { label: '快递100 轮询地址', description: '覆盖 https://poll.kuaidi100.com（查询、订阅、揽收）的地址，例如一个从国内出口的中继。' },
    kuaidi100CallbackUrl: { label: '快递100 回调地址', description: '接收快递100 物流推送的公开 Webhook 地址（例如 https://api.example.com/api/v1/extensions/plugin/shipping/api/admin/webhooks/kuaidi100）。' },
    kuaidi100PrintMode: { label: '默认面单打印方式', description: 'browser：浏览器预览直打（不限打印机）；kuaimai：快麦 E31G 云打印；kuaidi100_cloud：快递100 云盒/云打印机。' },
    kuaidi100PickupPayMode: { label: '聚合寄件运费结算方式', description: '免网点账号聚合寄件（bOrder）默认付费方式：online 线上预充值结算 / offline 寄件人线下直付快递员。' },
    kuaidi100PrinterSiid: { label: '云打印机设备码 (siid)', description: '快递100 云打印机或云盒（如 YH100 / KX100L）的 siid 设备码。' },
    kuaidi100DefaultCarrier: { label: '默认打单快递公司', description: '云打印电子面单时的默认国内承运商（如 sf 顺丰、zto 中通、yto 圆通）。' },
    kuaidi100PartnerId: { label: '电子面单客户号 (partnerId)', description: '向快递网点申请的月结账号或电子面单客户号。' },
    kuaidi100PartnerKey: { label: '电子面单密码 (partnerKey)', description: '选填，部分快递网点要求填写电子面单密钥。' },
    kuaidi100PartnerSecret: { label: '电子面单附加密钥 (partnerSecret)', description: '选填，部分快递公司接口所需的额外密钥。' },
    kuaidi100Net: { label: '网点名称/代码 (net)', description: '选填，中通/申通/圆通等网点字段。' },
    kuaidi100TempId: { label: '电子面单模板 ID (tempId)', description: '在快递100企业版后台“电子面单模板”获取的模板 ID。' },
    kuaidi100PayType: { label: '运费支付方式', description: 'SHIPPER 寄方付 / CONSIGNEE 到付 / MONTHLY 月结 / THIRDPARTY 第三方付。' },
    kuaidi100ExpType: { label: '快递产品类型 (expType)', description: '例如：标准快递、顺丰标快、顺丰特快。' },
    kuaidi100SenderName: '默认寄件人姓名',
    kuaidi100SenderMobile: '默认寄件人手机号',
    kuaidi100SenderAddress: { label: '默认寄件人地址', description: '完整寄件地址（含省、市、区和街道门牌号）。' },
    kuaidi100DefaultCargo: { label: '默认托寄物名称', description: '当订单无商品摘要时使用的默认品名（如 蓝牙卡）。' },
    kuaidi100CarrierAccountsJson: { label: '多快递电子面单账号配置 (JSON)', description: '按快递编码配置多个网点账号（如 sf 顺丰、yunda 韵达、jd 京东），格式示例：{"sf":{"partnerId":"月结号","payType":"MONTHLY"},"yunda":{"partnerId":"客户号","partnerKey":"密码"},"jd":{"partnerId":"客户号","partnerKey":"密码"}}；不填 tempId 时自动匹配 76×130mm 官方一联模板。' },
    kuaimaiEnabled: { label: '启用快麦云打印', description: '把快递100 生成的电子面单图片直接推送到快麦 4G/WiFi 云打印机（如 E31G）自动出纸。' },
    kuaimaiAppId: { label: '快麦 App ID', description: '在快麦云打印后台（admin.iot.kuaimai.com → 系统集成）获取。' },
    kuaimaiAppSecret: { label: '快麦 App Secret', description: '在快麦云打印后台“系统集成”获取的接口签名密钥。' },
    kuaimaiDeviceSn: { label: '快麦打印机序列号 (SN)', description: '快麦 E31G 机身底部标签上的序列号（SN）。' },
    kuaimaiDeviceKey: { label: '快麦设备密钥 (deviceKey)', description: '快麦 E31G 机身底部标签上的设备密钥，用于后台一键绑定打印机。' },
    kuaimaiLabelWidthMm: { label: '快麦面单宽度 (mm)', description: '热敏纸宽度（毫米），3 寸快麦 E31G 默认 76。' },
    kuaimaiLabelHeightMm: { label: '快麦面单高度 (mm)', description: '热敏纸高度（毫米），一联电子面单默认 130。' },
    kuaimaiTemplateId: { label: '快麦模板 ID（可选）', description: '在快麦云开放平台（admin.iot.kuaimai.com）模板管理里获取的模板 ID；填后自动走快麦云模板打印，留空则走内置 76×130 标准面单。' },
    kuaimaiTemplateTableName: { label: '快麦模板字段表名', description: '快麦后台字段管理里绑定的表名（默认 waybill），可用字段：carrierName、trackingNumber、bulkpen、pkgName、destName、recipientName、recipientMobile、recipientAddress、senderName、senderMobile、senderAddress、cargo、orderId、remark、payMode、printTime。' },
    kuaimaiApiBaseUrl: { label: '快麦 API 地址', description: '可选覆盖 https://cloud.kuaimai.com，例如走国内中继地址。' },
    yunyangEnabled: { label: '启用云洋物流聚合', description: '开启云洋开放平台（open.yunyangwl.com），支持顺丰/京东/韵达/圆通/中通/申通/极兔/德邦免网点一键比价和下单。' },
    yunyangAppId: { label: '云洋 APPID', description: '在云洋开放平台“账号信息”页复制的 32 位 APPID。' },
    yunyangAppKey: { label: '云洋 APPKEY（密钥）', description: '在云洋开放平台“账号信息”页复制的 36 位 APPKEY。' },
    yunyangApiBaseUrl: { label: '云洋 API 地址', description: '可选覆盖 https://api.yunyangwl.com。' },
    fourpxEnabled: '启用 4PX', fourpxAppKey: '4PX App Key', fourpxAppSecret: '4PX App Secret',
    fourpxAccessToken: '4PX Access Token', fourpxLanguage: '4PX 返回语言',
  },
  'imager-ai': {
    baseUrl: '服务商接口地址', model: '模型', apiKey: '服务商 API 密钥', creditCost: '每次生成消耗额度',
  },
  odoo: {
    baseUrl: 'Odoo 地址', database: '数据库', username: '用户名', apiKey: 'API 密钥', webhookSecret: '履约 Webhook 密钥',
  },
  'google-auth': {
    clientId: 'Google OAuth 客户端 ID', clientSecret: 'Google OAuth 客户端密钥',
    androidClientId: 'Android 客户端 ID（App 令牌校验）', iosClientId: 'iOS 客户端 ID（App 令牌校验）',
  },
  'facebook-auth': { appId: 'Facebook 应用 ID', appSecret: { label: 'Facebook 应用密钥', placeholder: 'Meta 应用密钥' } },
  'game-stats': {
    heartbeatWindowSeconds: { label: '心跳窗口（秒）', description: '玩家最近一次心跳在这个时间内，就算作正在玩。' },
    retentionDays: { label: '原始数据保留天数', description: '会话和玩家标识保留这么久；每日汇总会一直保留。' },
    timezoneOffsetMinutes: { label: '时区偏移（分钟）', description: '每日汇总按这个相对 UTC 向东的分钟数划分日期。' },
    allowedOrigins: { label: '允许的来源', description: '允许从浏览器上报游玩记录的站点来源，多个用逗号分隔。' },
  },
  'apple-auth': {
    servicesId: 'Services ID（网页端）', teamId: 'Apple 开发者 Team ID', keyId: 'Key ID（.p8 密钥）',
    privateKey: '私钥（.p8 内容）', bundleId: 'App Bundle ID（App 令牌校验）',
  },
};

const CONFIG_FIELDS_ZH_HANT: Record<string, Record<string, ConfigFieldLocalization>> = {
  'support-hub': {
    enabled: '啟用 Support Hub',
    telegramEnabled: '啟用 Telegram', telegramLink: 'Telegram 連結',
    whatsappEnabled: '啟用 WhatsApp', whatsappLink: 'WhatsApp 連結',
    feishuEnabled: '啟用飛書 / Lark', feishuLink: '飛書 / Lark 連結',
    httpsChatEnabled: '啟用網頁聊天', httpsChatUrl: '網頁聊天網址',
    retentionDays: '對話保留天數', autoAssign: '自動分配', defaultQueue: '預設佇列',
    chatEnabled: '啟用客服聊天', aiEnabled: '啟用 AI 回覆', aiProvider: 'AI 服務商',
    aiBaseUrl: 'AI 介面網址', aiApiKey: 'AI API 金鑰', aiModel: 'AI 模型',
    aiSystemPrompt: 'AI 系統提示詞', aiWelcomeMessage: '聊天歡迎語', aiHandoffMessage: '轉人工提示語',
    botWebhookEnabled: '啟用機器人 Webhook', botWebhookUrl: '機器人 Webhook 網址',
  },
  'smtp-email': {
    smtpHost: 'SMTP 主機', smtpPort: 'SMTP 連接埠', smtpSecure: '啟用隱含 TLS（SSL）', smtpUser: 'SMTP 使用者名稱',
    smtpPass: 'SMTP 密碼', fromEmail: '寄件者信箱', fromName: '寄件者名稱', replyTo: '回覆地址',
    smtpTestSubject: '測試郵件主旨範本', smtpTestText: '測試郵件純文字範本', smtpTestHtml: '測試郵件 HTML 範本',
  },
  stripe: {
    mode: { label: '目前的 Stripe 模式', description: '測試模式用於沙箱付款；正式模式會產生真實扣款。' },
    secretKey: { label: 'Stripe 金鑰', description: '伺服器端憑證。貼上標準金鑰（sk_...）或最小權限的受限金鑰（rk_...），不要填到可發布金鑰欄位。' },
    testSecretKey: '測試金鑰', testPublishableKey: '測試可發布金鑰', testWebhookSecret: '測試 Webhook 簽章金鑰',
    liveSecretKey: '正式金鑰', livePublishableKey: '正式可發布金鑰', liveWebhookSecret: '正式 Webhook 簽章金鑰',
    publishableKey: { label: 'Stripe 可發布金鑰', description: '來自 Stripe 控制台「開發者 → API 金鑰」的瀏覽器端公鑰，以 pk_ 開頭；不要貼上 sk_ 或 rk_ 金鑰。' },
    webhookSecret: { label: 'Webhook 簽章金鑰', description: '本實例 Webhook 端點的簽章金鑰，從 Stripe 控制台「開發者 → Webhook → 對應端點 → 簽章金鑰」複製。' },
  },
  shipping: {
    mode: { label: '承運商環境', description: '承運商提供測試環境時使用測試介面。' },
    kuaidi100Enabled: '啟用快遞100', kuaidi100Key: '快遞100 Key', kuaidi100Customer: '快遞100 Customer ID',
    kuaidi100Secret: '快遞100 Secret', kuaidi100CallbackSalt: '快遞100 回呼鹽值',
    kuaidi100ApiBaseUrl: { label: '快遞100 API 網址', description: '覆蓋 https://api.kuaidi100.com（面單訂單）的網址，例如一個從國內出口的中繼。' },
    kuaidi100PollBaseUrl: { label: '快遞100 輪詢網址', description: '覆蓋 https://poll.kuaidi100.com（查詢、訂閱、攬收）的網址，例如一個從國內出口的中繼。' },
    kuaidi100CallbackUrl: { label: '快遞100 回呼網址', description: '接收快遞100 物流推送的公開 Webhook 網址（例如 https://api.example.com/api/v1/extensions/plugin/shipping/api/admin/webhooks/kuaidi100）。' },
    kuaidi100PrintMode: { label: '預設面單列印方式', description: 'browser：瀏覽器預覽直印（不限印表機）；kuaimai：快麥 E31G 雲端列印；kuaidi100_cloud：快遞100 雲盒/雲端印表機。' },
    kuaidi100PickupPayMode: { label: '聚合寄件運費結算方式', description: '免網點帳號聚合寄件（bOrder）預設付費方式：online 線上預儲值結算 / offline 寄件人線下直付快遞員。' },
    kuaidi100PrinterSiid: { label: '雲端印表機設備碼 (siid)', description: '快遞100 雲端印表機或雲盒（如 YH100 / KX100L）的 siid 設備碼。' },
    kuaidi100DefaultCarrier: { label: '預設打單快遞公司', description: '雲端列印電子面單時的預設國內承運商（如 sf 順豐、zto 中通、yto 圓通）。' },
    kuaidi100PartnerId: { label: '電子面單客戶號 (partnerId)', description: '向快遞網點申請的月結帳號或電子面單客戶號。' },
    kuaidi100PartnerKey: { label: '電子面單密碼 (partnerKey)', description: '選填，部分快遞網點要求填寫電子面單金鑰。' },
    kuaidi100PartnerSecret: { label: '電子面單附加金鑰 (partnerSecret)', description: '選填，部分快遞公司介面所需的額外金鑰。' },
    kuaidi100Net: { label: '網點名稱/代碼 (net)', description: '選填，中通/申通/圓通等網點欄位。' },
    kuaidi100TempId: { label: '電子面單範本 ID (tempId)', description: '在快遞100企業版後台「電子面單範本」取得的範本 ID。' },
    kuaidi100PayType: { label: '運費支付方式', description: 'SHIPPER 寄方付 / CONSIGNEE 到付 / MONTHLY 月結 / THIRDPARTY 第三方付。' },
    kuaidi100ExpType: { label: '快遞產品類型 (expType)', description: '例如：標準快遞、順豐標快、順豐特快。' },
    kuaidi100SenderName: '預設寄件人姓名',
    kuaidi100SenderMobile: '預設寄件人手機號',
    kuaidi100SenderAddress: { label: '預設寄件人地址', description: '完整寄件地址（含省、市、區和街道門牌號）。' },
    kuaidi100DefaultCargo: { label: '預設托寄物名稱', description: '當訂單無商品摘要時使用的預設品名（如 藍牙卡）。' },
    kuaidi100CarrierAccountsJson: { label: '多快遞電子面單帳號設定 (JSON)', description: '按快遞編碼設定多個網點帳號（如 sf 順豐、yunda 韻達、jd 京東），格式範例：{"sf":{"partnerId":"月結號","payType":"MONTHLY"},"yunda":{"partnerId":"客戶號","partnerKey":"密碼"},"jd":{"partnerId":"客戶號","partnerKey":"密碼"}}；未填 tempId 時自動套用 76×130mm 官方一聯範本。' },
    kuaimaiEnabled: { label: '啟用快麥雲端列印', description: '將快遞100 產生的電子面單圖片直接推送到快麥 4G/WiFi 雲端印表機（如 E31G）自動出紙。' },
    kuaimaiAppId: { label: '快麥 App ID', description: '在快麥雲端列印後台（admin.iot.kuaimai.com → 系統整合）取得。' },
    kuaimaiAppSecret: { label: '快麥 App Secret', description: '在快麥雲端列印後台「系統整合」取得的介面簽章金鑰。' },
    kuaimaiDeviceSn: { label: '快麥印表機序號 (SN)', description: '快麥 E31G 機身底部標籤上的序號（SN）。' },
    kuaimaiDeviceKey: { label: '快麥設備金鑰 (deviceKey)', description: '快麥 E31G 機身底部標籤上的設備金鑰，用於後台一鍵綁定印表機。' },
    kuaimaiLabelWidthMm: { label: '快麥面單寬度 (mm)', description: '熱感紙寬度（毫米），3 吋快麥 E31G 預設 76。' },
    kuaimaiLabelHeightMm: { label: '快麥面單高度 (mm)', description: '熱感紙高度（毫米），一聯電子面單預設 130。' },
    kuaimaiTemplateId: { label: '快麥模板 ID（可選）', description: '在快麥雲開放平台（admin.iot.kuaimai.com）模板管理取得之模板 ID；填寫後自動使用快麥雲模板列印，留空則使用內建 76×130 標準面單。' },
    kuaimaiTemplateTableName: { label: '快麥模板欄位表名', description: '快麥後台欄位管理綁定的表名（預設 waybill），可用欄位：carrierName、trackingNumber、bulkpen、pkgName、destName、recipientName、recipientMobile、recipientAddress、senderName、senderMobile、senderAddress、cargo、orderId、remark、payMode、printTime。' },
    kuaimaiApiBaseUrl: { label: '快麥 API 網址', description: '可選覆蓋 https://cloud.kuaimai.com，例如走國內中繼網址。' },
    yunyangEnabled: { label: '啟用雲洋物流聚合', description: '開啟雲洋開放平台（open.yunyangwl.com），支援順豐/京東/韻達/圓通/中通/申通/極兔/德邦免網點一鍵比價與下單。' },
    yunyangAppId: { label: '雲洋 APPID', description: '在雲洋開放平台「帳號資訊」頁複製的 32 位 APPID。' },
    yunyangAppKey: { label: '雲洋 APPKEY（金鑰）', description: '在雲洋開放平台「帳號資訊」頁複製的 36 位 APPKEY。' },
    yunyangApiBaseUrl: { label: '雲洋 API 網址', description: '可選覆蓋 https://api.yunyangwl.com。' },
    fourpxEnabled: '啟用 4PX', fourpxAppKey: '4PX App Key', fourpxAppSecret: '4PX App Secret',
    fourpxAccessToken: '4PX Access Token', fourpxLanguage: '4PX 回傳語言',
  },
  'imager-ai': {
    baseUrl: '服務商介面網址', model: '模型', apiKey: '服務商 API 金鑰', creditCost: '每次生成消耗額度',
  },
  odoo: {
    baseUrl: 'Odoo 網址', database: '資料庫', username: '使用者名稱', apiKey: 'API 金鑰', webhookSecret: '履約 Webhook 金鑰',
  },
  'google-auth': {
    clientId: 'Google OAuth 用戶端 ID', clientSecret: 'Google OAuth 用戶端金鑰',
    androidClientId: 'Android 用戶端 ID（App 權杖驗證）', iosClientId: 'iOS 用戶端 ID（App 權杖驗證）',
  },
  'facebook-auth': { appId: 'Facebook 應用程式 ID', appSecret: { label: 'Facebook 應用程式金鑰', placeholder: 'Meta 應用程式金鑰' } },
  'game-stats': {
    heartbeatWindowSeconds: { label: '心跳視窗（秒）', description: '玩家最近一次心跳在這個時間內，就算作正在玩。' },
    retentionDays: { label: '原始資料保留天數', description: '會話和玩家識別碼保留這麼久；每日彙總會一直保留。' },
    timezoneOffsetMinutes: { label: '時區偏移（分鐘）', description: '每日彙總按這個相對 UTC 向東的分鐘數劃分日期。' },
    allowedOrigins: { label: '允許的來源', description: '允許從瀏覽器上報遊玩記錄的網站來源，多個用逗號分隔。' },
  },
  'apple-auth': {
    servicesId: 'Services ID（網頁端）', teamId: 'Apple 開發者 Team ID', keyId: 'Key ID（.p8 金鑰）',
    privateKey: '私鑰（.p8 內容）', bundleId: 'App Bundle ID（App 權杖驗證）',
  },
};

function resolveConfigField(
  slug: string,
  field: string,
  locale?: string,
): ConfigFieldLocalization | undefined {
  if (!locale || !locale.startsWith('zh')) return undefined;
  const table = locale === 'zh-Hant' ? CONFIG_FIELDS_ZH_HANT : CONFIG_FIELDS_ZH_HANS;
  return table[slug]?.[field];
}

export function localizePluginConfigLabel(slug: string, field: string, fallback: string, locale?: string): string {
  const overlay = resolveConfigField(slug, field, locale);
  return typeof overlay === 'string' ? overlay : overlay?.label ?? fallback;
}

/** The hint inside an empty field, in the store's language; an example (a key format, an address) is left as it is. */
export function localizePluginConfigPlaceholder(slug: string, field: string, fallback: string, locale?: string): string {
  const overlay = resolveConfigField(slug, field, locale);
  return typeof overlay === 'object' ? overlay.placeholder ?? fallback : fallback;
}

export function localizePluginConfigDescription(slug: string, field: string, fallback: string, locale?: string): string {
  const overlay = resolveConfigField(slug, field, locale);
  return typeof overlay === 'object' ? overlay.description ?? fallback : fallback;
}

/**
 * Human labels for enumerated config options whose raw values are technical
 * identifiers ("live", "cn"). Options without an entry show their raw value.
 */
const CONFIG_OPTIONS: Record<string, Record<string, Record<string, string>>> = {
  stripe: { mode: { test: 'Test mode', live: 'Live mode' } },
  shipping: { mode: { test: 'Test', live: 'Live' }, fourpxLanguage: { cn: 'Chinese', en: 'English' } },
};

const CONFIG_OPTIONS_ZH_HANS: Record<string, Record<string, Record<string, string>>> = {
  stripe: { mode: { test: '测试模式', live: '正式模式' } },
  shipping: { mode: { test: '测试', live: '正式' }, fourpxLanguage: { cn: '中文', en: 'English' } },
};

const CONFIG_OPTIONS_ZH_HANT: Record<string, Record<string, Record<string, string>>> = {
  stripe: { mode: { test: '測試模式', live: '正式模式' } },
  shipping: { mode: { test: '測試', live: '正式' }, fourpxLanguage: { cn: '中文', en: 'English' } },
};

export function localizePluginConfigOption(slug: string, field: string, option: string, locale?: string): string {
  const zhTable = !locale || !locale.startsWith('zh')
    ? undefined
    : locale === 'zh-Hant' ? CONFIG_OPTIONS_ZH_HANT : CONFIG_OPTIONS_ZH_HANS;
  return zhTable?.[slug]?.[field]?.[option] ?? CONFIG_OPTIONS[slug]?.[field]?.[option] ?? option;
}

export function localizeExtensionName(slug: string, fallback: string, locale?: string): string {
  if (!locale || !locale.startsWith('zh')) return fallback;
  const table = locale === 'zh-Hant' ? ZH_HANT : ZH_HANS;
  return table[slug]?.name ?? fallback;
}

export function localizeExtensionDescription(slug: string, fallback: string, locale?: string): string {
  if (!locale || !locale.startsWith('zh')) return fallback;
  const table = locale === 'zh-Hant' ? ZH_HANT : ZH_HANS;
  return table[slug]?.description ?? fallback;
}
