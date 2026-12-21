/**
 * Traditional Chinese Common Messages
 * 
 * Cross-application common messages including buttons, system prompts,
 * error states, and other shared UI text.
 */

export const common = {
  // Direct access keys
  noData: '沒有可用的資料',
  loading: '載入中...',
  redirecting: '正在跳轉...',
  unknown: '未知',
  cancel: '取消',

  // Actions
  actions: {
    save: '儲存',
    saveChanges: '儲存變更',
    cancel: '取消',
    edit: '編輯',
    update: '更新',
    delete: '刪除',
    view: '查看',
    search: '搜尋',
    create: '建立',
    add: '新增',
    remove: '移除',
    confirm: '確認',
    submit: '提交',
    reset: '重設',
    clear: '清除',
    close: '關閉',
    back: '返回',
    next: '下一步',
    previous: '上一步',
    refresh: '重新整理',
    retry: '重試',
    loading: '載入中...',
    saving: '儲存中...',
    processing: '處理中...',
    apply: '套用',
    filter: '篩選',
    sort: '排序',
    export: '匯出',
    import: '匯入',
    download: '下載',
    upload: '上傳',
    uploading: '上傳中...',
    copy: '複製',
    share: '分享',
    print: '列印',
    selectAll: '全選',
    deselectAll: '取消全選',
    goHome: '返回首頁',
    continueShopping: '繼續購物',
    configure: '設定',
    manage: '管理',
    viewDetails: '檢視詳情',
  },

  // Status
  status: {
    loading: '載入中',
    success: '成功',
    error: '錯誤',
    warning: '警告',
    info: '資訊',
    pending: '待處理',
    processing: '處理中',
    completed: '已完成',
    failed: '失敗',
    active: '啟用',
    inactive: '停用',
    enabled: '已啟用',
    disabled: '已停用',
    shipped: '已發貨',
    delivered: '已送達',
    "live": "實時",
  },

  // Common messages
  messages: {
    saveSuccess: '儲存成功',
    saveFailed: '儲存失敗',
    "loading": "正在載入…",
  },

  // Labels
  labels: {
    all: '全部',
    file: '檔案',
    by: '由',
    builtin: '內建',
    pages: '頁面',
    more: '更多',
    groups: '群組',
    reviews: '評論',
    analytics: '分析',
    salesReport: '銷售報告',
    overview: '概覽',
    authentication: '身份驗證',
    utility: '工具',
    finance: '財務',
  },

  // Validation
  validation: {
    required: '此欄位為必填',
    invalidEmail: '請輸入有效的電子郵件地址',
    invalidPhone: '請輸入有效的電話號碼',
    invalidUrl: '請輸入有效的網址',
    minLength: '至少需要 {min} 個字元',
    maxLength: '不可超過 {max} 個字元',
    passwordMismatch: '密碼不相符',
    invalidFormat: '格式無效',
  },

  // Error messages
  // Shell chrome: heard by screen readers, seen on keyboard focus or when the network drops.
  shell: {
    skipToMain: '跳至主要內容',
    offline: '你目前處於離線狀態，部分功能可能無法使用。',
    backOnline: '網路已恢復',
    dismissNotice: '關閉提示',
    "openMenu": "開啟選單",
    "updateAvailable": "有新版本可用",
    "collapsePlugins": "收起外掛",
    "expandPlugins": "展開外掛",
    "managementWorkspace": "管理工作空間",
    "notifications": "通知",
    "aiAssistant": "AI 助手",
  },
  errors: {
    uploadStorageUnavailable: '上傳儲存暫時無法使用，請稍後再試。',
    uploadStorageCorrupt: '上傳的媒體已損毀，請重新上傳圖片。',
    general: '發生錯誤，請重試。',
    notFound: '找不到資料',
    unauthorized: '未授權的存取',
    forbidden: '禁止存取',
    serverError: '伺服器錯誤，請稍後重試。',
    networkError: '網路錯誤，請檢查您的連線。',
    rateLimited: '請求過於頻繁，請稍後再試。',
    timeout: '請求逾時，請重試。',
    unknown: '發生未知錯誤',
    themeUnavailable: '主題組件不可用',
    componentUnavailable: '無法載入組件',
    cartUnavailable: '無法載入購物車組件',
    productsUnavailable: '無法載入商品組件',
    checkoutUnavailable: '無法載入結帳組件',
    checkoutStock: '商品庫存不足，請調整購物車數量。',
    checkoutAddress: '請補全收貨地址和聯絡電話。',
    paymentStartFailed: '訂單已建立，付款未啟動',
    checkOrders: '請先查看我的訂單，避免重複下單。',
    orderFailed: '下單失敗',
    paymentUnavailable: '暫時無法付款',
    paymentNotSetUp: '商店尚未開通付款，請稍後再試或聯絡客服。',
    signinRequired: '請登入後繼續',
    validation: '驗證錯誤',
    tryAgain: '請重試',
    error: '錯誤',
    loginUnavailable: '登入表單暫時無法載入，請重試。',
    orderHasNoPaymentRecord: '這單沒有付款紀錄，本來就不算銷售額，不需要標記。',
  },

  // Empty states
  empty: {
    noData: '沒有可用的資料',
    noResults: '找不到結果',
    noItems: '沒有項目',
  },

  // Confirmation dialogs
  confirm: {
    delete: '確定要刪除此項目嗎？',
    discard: '確定要捨棄變更嗎？',
    leave: '確定要離開嗎？您的變更可能不會被儲存。',
  },

  // Time and date
  time: {
    now: '剛剛',
    minutesAgo: '{count} 分鐘前',
    hoursAgo: '{count} 小時前',
    daysAgo: '{count} 天前',
    today: '今天',
    yesterday: '昨天',
    tomorrow: '明天',
  },

  // Pagination
  pagination: {
    page: '頁',
    of: '/',
    itemsPerPage: '每頁項目數',
    showingItems: '顯示第 {from} 至 {to} 項，共 {total} 項',
    firstPage: '第一頁',
    lastPage: '最後一頁',
    previousPage: '上一頁',
    nextPage: '下一頁',
    "pagination": "分頁",
  },

  // Language
  language: {
    title: '語言',
    select: '選擇語言',
    en: '英文',
    'zh-Hant': '繁體中文',
    ja: '日語',
    ko: '韓語',
    fr: '法語',
    de: '德語',
    "zh-Hans": "簡體中文",
    "changeLanguage": "切換語言",
  },

  // Footer
  footer: {
    copyright: '© {year} 版權所有。',
    termsOfService: '服務條款',
    privacyPolicy: '隱私政策',
    contactUs: '聯絡我們',
    help: '說明',
  },
  "refresh": "重新整理",
  "retry": "重試",
  "save": "儲存",
  "saving": "正在儲存…",
  "dialog": {
    "close": "關閉"
  },
  "errorPage": {
    "errorId": "錯誤 ID："
  },
  "globalError": {
    "retry": "再試一次",
    "title": "出錯了！"
  },
  "notFound": {
    "goBackHome": "回到首頁",
    "pageNotFound": "找不到頁面",
    "sorryThePageYouAreLooking": "抱歉，你要找的頁面不存在。"
  },
  "state": {
    "back": "返回",
    "errorDetailsDevelopmentMode": "錯誤詳情（開發模式）",
    "goHome": "回首頁",
    "retry": "重試"
  },
};

