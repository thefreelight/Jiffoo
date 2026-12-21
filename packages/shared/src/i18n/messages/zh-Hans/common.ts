/**
 * Simplified Chinese Common Messages
 * 
 * Cross-application common messages including buttons, system prompts,
 * error states, and other shared UI text.
 */

export const common = {
  // Direct access keys
  noData: '暂无数据',
  loading: '加载中...',
  redirecting: '正在跳转...',
  unknown: '未知',
  cancel: '取消',

  // Actions
  actions: {
    save: '保存',
    saveChanges: '保存更改',
    cancel: '取消',
    edit: '编辑',
    update: '更新',
    delete: '删除',
    view: '查看',
    search: '搜索',
    create: '创建',
    add: '新增',
    remove: '移除',
    confirm: '确认',
    submit: '提交',
    reset: '重置',
    clear: '清除',
    close: '关闭',
    back: '返回',
    next: '下一步',
    previous: '上一步',
    refresh: '刷新',
    retry: '重试',
    loading: '加载中...',
    saving: '保存中...',
    processing: '处理中...',
    apply: '应用',
    filter: '筛选',
    sort: '排序',
    export: '导出',
    import: '导入',
    download: '下载',
    upload: '上传',
    uploading: '上传中...',
    copy: '复制',
    share: '分享',
    print: '打印',
    selectAll: '全选',
    deselectAll: '取消全选',
    goHome: '返回首页',
    continueShopping: '继续购物',
    configure: '设置',
    manage: '管理',
    viewDetails: '查看详情',
  },

  // Status
  status: {
    loading: '加载中',
    success: '成功',
    error: '错误',
    warning: '警告',
    info: '信息',
    pending: '待处理',
    processing: '处理中',
    completed: '已完成',
    failed: '失败',
    active: '启用',
    inactive: '停用',
    enabled: '已启用',
    disabled: '已停用',
    shipped: '已发货',
    delivered: '已送达',
    live: '实时',
  },

  // Common messages
  messages: {
    saveSuccess: '保存成功',
    saveFailed: '保存失败',
    loading: '正在加载…',
  },

  // Labels
  labels: {
    all: '全部',
    file: '文件',
    by: '由',
    builtin: '内建',
    pages: '页面',
    more: '更多',
    groups: '群组',
    reviews: '评论',
    analytics: '分析',
    salesReport: '销售报告',
    overview: '概览',
    authentication: '身份验证',
    utility: '工具',
    finance: '财务',
  },

  // Validation
  validation: {
    required: '此项为必填项',
    invalidEmail: '请输入有效的电子邮件地址',
    invalidPhone: '请输入有效的电话号码',
    invalidUrl: '请输入有效的网址',
    minLength: '至少需要 {min} 个字元',
    maxLength: '不可超过 {max} 个字元',
    passwordMismatch: '密码不相符',
    invalidFormat: '格式无效',
  },

  // Error messages
  // Shell chrome: heard by screen readers, seen on keyboard focus or when the network drops.
  shell: {
    skipToMain: '跳到主要内容',
    offline: '你当前处于离线状态，部分功能可能无法使用。',
    backOnline: '网络已恢复',
    dismissNotice: '关闭提示',
    openMenu: '打开菜单',
    updateAvailable: '有新版本可用',
    collapsePlugins: '收起插件',
    expandPlugins: '展开插件',
    managementWorkspace: '管理工作空间',
    notifications: '通知',
    aiAssistant: 'AI 助手',
  },
  errors: {
    uploadStorageUnavailable: '上传存储暂时不可用，请稍后重试。',
    uploadStorageCorrupt: '上传的媒体已损坏，请重新上传图片。',
    general: '发生错误，请重试。',
    notFound: '找不到数据',
    unauthorized: '未授权的访问',
    forbidden: '禁止访问',
    serverError: '服务器错误，请稍后重试。',
    networkError: '网络错误，请检查您的连接。',
    rateLimited: '请求过于频繁，请稍后再试。',
    timeout: '请求超时，请重试。',
    unknown: '发生未知错误',
    themeUnavailable: '主题组件不可用',
    componentUnavailable: '无法加载组件',
    cartUnavailable: '无法加载购物车组件',
    productsUnavailable: '无法加载商品组件',
    checkoutUnavailable: '无法加载结算组件',
    checkoutStock: '商品库存不足，请调整购物车数量。',
    checkoutAddress: '请补全收货地址和联系电话。',
    paymentStartFailed: '订单已创建，支付未启动',
    checkOrders: '请先查看我的订单，避免重复下单。',
    orderFailed: '下单失败',
    paymentUnavailable: '暂时无法付款',
    paymentNotSetUp: '店铺尚未开通付款，请稍后再试或联系客服。',
    signinRequired: '请登录后继续',
    validation: '验证错误',
    tryAgain: '请重试',
    error: '错误',
    loginUnavailable: '登录表单暂时无法加载，请重试。',
    orderHasNoPaymentRecord: '这单没有付款记录，本来就不算销售额，不需要标记。',
  },

  // Empty states
  empty: {
    noData: '暂无数据',
    noResults: '找不到结果',
    noItems: '没有项目',
  },

  // Confirmation dialogs
  confirm: {
    delete: '确定要删除此项目吗？',
    discard: '确定要放弃更改吗？',
    leave: '确定要离开吗？您的变更可能不会被保存。',
  },

  // Time and date
  time: {
    now: '刚刚',
    minutesAgo: '{count} 分钟前',
    hoursAgo: '{count} 小时前',
    daysAgo: '{count} 天前',
    today: '今天',
    yesterday: '昨天',
    tomorrow: '明天',
  },

  // Pagination
  pagination: {
    page: '页',
    of: '/',
    itemsPerPage: '每页项目数',
    showingItems: '显示第 {from} 至 {to} 项，共 {total} 项',
    firstPage: '第一页',
    lastPage: '最后一页',
    previousPage: '上一页',
    nextPage: '下一页',
    pagination: '分页',
  },

  // Language
  language: {
    title: '语言',
    select: '选择语言',
    en: '英文',
    'zh-Hant': '繁体中文',
    'zh-Hans': '简体中文',
    ja: '日语',
    ko: '韩语',
    fr: '法语',
    de: '德语',
    changeLanguage: '切换语言',
  },

  // Footer
  footer: {
    copyright: '© {year} 版权所有。',
    termsOfService: '服务条款',
    privacyPolicy: '隐私政策',
    contactUs: '联系我们',
    help: '说明',
  },
  refresh: '刷新',
  retry: '重试',
  save: '保存',
  saving: '正在保存…',
  dialog: {
    close: '关闭',
  },
  errorPage: {
    errorId: '错误 ID：',
  },
  globalError: {
    retry: '再试一次',
    title: '出错了！',
  },
  notFound: {
    goBackHome: '回到首页',
    pageNotFound: '找不到页面',
    sorryThePageYouAreLooking: '抱歉，你要找的页面不存在。',
  },
  state: {
    back: '返回',
    errorDetailsDevelopmentMode: '错误详情（开发模式）',
    goHome: '回首页',
    retry: '重试',
  },
};

