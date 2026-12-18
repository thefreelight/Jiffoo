/**
 * Korean Common Messages
 * 
 * Cross-application common messages including buttons, system prompts,
 * error states, and other shared UI text.
 */

export const common = {
  // Direct access keys
  noData: 'No data available',
  loading: 'Loading...',
  redirecting: 'Redirecting...',
  unknown: 'Unknown',
  cancel: 'Cancel',

  // Actions
  actions: {
    save: 'Save',
    saveChanges: 'Save Changes',
    cancel: 'Cancel',
    edit: 'Edit',
    update: 'Update',
    delete: 'Delete',
    view: 'View',
    search: 'Search',
    create: 'Create',
    add: 'Add',
    remove: 'Remove',
    confirm: 'Confirm',
    submit: 'Submit',
    reset: 'Reset',
    clear: 'Clear',
    close: 'Close',
    back: 'Back',
    next: 'Next',
    previous: 'Previous',
    refresh: 'Refresh',
    retry: 'Retry',
    loading: 'Loading...',
    saving: 'Saving...',
    processing: 'Processing...',
    apply: 'Apply',
    filter: 'Filter',
    sort: 'Sort',
    export: 'Export',
    import: 'Import',
    download: 'Download',
    upload: 'Upload',
    uploading: 'Uploading...',
    copy: 'Copy',
    share: 'Share',
    print: 'Print',
    selectAll: 'Select All',
    deselectAll: 'Deselect All',
    goHome: 'Go Home',
    continueShopping: 'Continue Shopping',
    configure: 'Configure',
    manage: 'Manage',
    viewDetails: 'View details',
  },

  // Status
  status: {
    loading: 'Loading',
    success: 'Success',
    error: 'Error',
    warning: 'Warning',
    info: 'Info',
    pending: 'Pending',
    processing: 'Processing',
    completed: 'Completed',
    failed: 'Failed',
    active: 'Active',
    inactive: 'Inactive',
    enabled: 'Enabled',
    disabled: 'Disabled',
    shipped: 'Shipped',
    delivered: 'Delivered',
  },

  // Labels
  labels: {
    all: 'All',
    pages: 'PAGES',
    more: 'MORE',
    file: 'File',
    by: 'by',
    builtin: 'Built-in',
    groups: 'Groups',
    reviews: 'Reviews',
    analytics: 'Analytics',
    salesReport: 'Sales Report',
    overview: 'Overview',
    authentication: 'Authentication',
    utility: 'Utility',
    finance: 'Finance',
  },

  // Common messages
  messages: {
    saveSuccess: 'Saved successfully',
    saveFailed: 'Failed to save changes',
  },

  // Validation
  validation: {
    required: 'This field is required',
    invalidEmail: 'Please enter a valid email address',
    invalidPhone: 'Please enter a valid phone number',
    invalidUrl: 'Please enter a valid URL',
    minLength: 'Must be at least {min} characters',
    maxLength: 'Must be no more than {max} characters',
    passwordMismatch: 'Passwords do not match',
    invalidFormat: 'Invalid format',
  },

  // Error messages
  // Shell chrome: heard by screen readers, seen on keyboard focus or when the network drops.
  shell: {
    skipToMain: '본문으로 건너뛰기',
    offline: '현재 오프라인 상태입니다. 일부 기능을 사용할 수 없습니다.',
    backOnline: '네트워크가 복구되었습니다',
    dismissNotice: '알림 닫기',
  },
  errors: {
    general: 'Something went wrong. Please try again.',
    notFound: 'Not found',
    unauthorized: 'Unauthorized access',
    forbidden: 'Access forbidden',
    serverError: 'Server error. Please try again later.',
    networkError: 'Network error. Please check your connection.',
    rateLimited: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
    timeout: 'Request timed out. Please try again.',
    unknown: 'An unknown error occurred',
    themeUnavailable: 'Theme Component Unavailable',
    componentUnavailable: 'Unable to load component',
    cartUnavailable: 'Unable to load cart component',
    productsUnavailable: 'Unable to load products component',
    checkoutUnavailable: 'Unable to load checkout component',
    checkoutStock: '재고가 부족합니다. 수량을 조정하세요.',
    checkoutAddress: '배송지 정보를 입력하세요.',
    paymentStartFailed: '주문이 생성되었지만 결제가 시작되지 않았습니다',
    checkOrders: '다시 시도하기 전에 주문 내역을 확인하세요.',
    orderFailed: '주문 실패',
    paymentUnavailable: '결제 불가',
    paymentNotSetUp: '이 스토어는 아직 결제를 받을 수 없습니다. 나중에 다시 시도하거나 스토어에 문의해 주세요.',
    signinRequired: '계속하려면 로그인하세요',
    validation: 'Validation Error',
    tryAgain: 'Please try again',
    error: 'Error',
    loginUnavailable: '로그인 양식을 불러오지 못했습니다. 다시 시도해 주세요.',
  },

  // Empty states
  empty: {
    noData: 'No data available',
    noResults: 'No results found',
    noItems: 'No items',
  },

  // Confirmation dialogs
  confirm: {
    delete: 'Are you sure you want to delete this item?',
    discard: 'Are you sure you want to discard your changes?',
    leave: 'Are you sure you want to leave? Your changes may not be saved.',
  },

  // Time and date
  time: {
    now: 'Just now',
    minutesAgo: '{count} minutes ago',
    hoursAgo: '{count} hours ago',
    daysAgo: '{count} days ago',
    today: 'Today',
    yesterday: 'Yesterday',
    tomorrow: 'Tomorrow',
  },

  // Pagination
  pagination: {
    page: 'Page',
    of: 'of',
    itemsPerPage: 'Items per page',
    showingItems: 'Showing {from} to {to} of {total} items',
    firstPage: 'First page',
    lastPage: 'Last page',
    previousPage: 'Previous page',
    nextPage: 'Next page',
  },

  // Language
  language: {
    title: 'Language',
    select: 'Select language',
    en: 'English',
    'zh-Hans': 'Simplified Chinese',
    'zh-Hant': 'Traditional Chinese',
    ja: '日本語',
    ko: '한국어',
    fr: 'Français',
    de: 'Deutsch',
  },

  // Footer
  footer: {
    copyright: '© {year} All rights reserved.',
    termsOfService: 'Terms of Service',
    privacyPolicy: 'Privacy Policy',
    contactUs: 'Contact Us',
    help: 'Help',
  },
};
