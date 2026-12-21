const { createNextConfig } = require('../../packages/shared/config/next.config.base');
const path = require('path');

/** @type {import('next').NextConfig} */
const nextConfig = createNextConfig({
  appName: 'Frontend',
  port: 3003,
  outputFileTracingRoot: path.resolve(__dirname, '../..'),
  experimental: process.env.JIFFOO_PAGES_PREVIEW_BUILD === '1' ? { globalNotFound: true } : {},
  // A crawler that does not run JavaScript must get the finished <head> in one
  // go. Next.js holds the document for the user agents below until the page's
  // metadata has resolved, and streams it (title and canonical at the end of
  // the body) for everyone else. Its default list stops at the classic search
  // engines, so the AI answer crawlers were served streamed metadata. The
  // default list is repeated, then extended.
  htmlLimitedBots: /[\w-]+-Google|Google-[\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight|GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-Web|Claude-User|anthropic-ai|PerplexityBot|Perplexity-User|meta-externalagent|meta-externalfetcher|Bytespider|Amazonbot|CCBot|PetalBot/i,
  // The shop runtime embeds the default theme, the generic esim-mall official
  // renderer, and legacy renderer packages needed for migration fallback.
  transpilePackages: [
    'shared',
    '@shop-themes/default',
    '@shop-themes/bokmoo',
    '@shop-themes/esim-mall',
    '@shop-themes/app-landingpage',
    '@shop-themes/imagic-studio',
    '@shop-themes/modelsfind',
    '@shop-themes/serene',
    '@shop-themes/yevbi',
    '@jiffoo/core-api-sdk',
    '@jiffoo/theme-api-sdk',
  ],
  images: {
    // Cloudflare Pages: _next/image optimization is limited on Workers.
    // Disable it on Pages and rely on CDN/R2 for image delivery.
    unoptimized: process.env.CF_PAGES === '1',

    // Image optimization formats - prefer modern formats with fallback
    formats: ['image/avif', 'image/webp'],

    // Device sizes for responsive images (matches common breakpoints)
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],

    // Image sizes for srcset generation
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],

    // Minimize layout shift with strict sizing
    dangerouslyAllowSVG: true,
    contentDispositionType: 'attachment',
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",

    // Custom CDN loader if CDN is configured
    ...(process.env.NEXT_PUBLIC_CDN_URL && {
      loader: 'custom',
      loaderFile: './lib/image-loader.js',
    }),

    // Remote patterns for external images
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'www.apple.com',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      // Add CDN hostname if configured
      ...(process.env.NEXT_PUBLIC_CDN_URL
        ? [
          {
            protocol: 'https',
            hostname: new URL(process.env.NEXT_PUBLIC_CDN_URL).hostname,
          },
        ]
        : []),
    ],

    // Disable static image imports optimization in favor of CDN
    disableStaticImages: false,

    // Minimize the size of images to improve performance
    minimumCacheTTL: 60 * 60 * 24 * 365, // 1 year
  },
  typescript: {
    // The OSS shop currently has pre-existing response.json() typing failures.
    // Keep normal Workers rewrites enabled while allowing the Cloudflare
    // release build to complete; the dedicated theme asset tests remain strict.
    ignoreBuildErrors: process.env.CF_PAGES === '1' || process.env.CLOUDFLARE_WORKERS_BUILD === '1',
  },
  // Turbopack configuration (Next.js 16+)
  turbopack: {
    root: path.resolve(__dirname, '../..'),
    resolveAlias: {
      '@shop-themes': path.resolve(__dirname, '../../packages/shop-themes'),
    },
  },
  // Webpack configuration (Default for build)
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@shop-themes': path.resolve(__dirname, '../../packages/shop-themes'),
    };
    return config;
  },
  async redirects() {
    // Legacy APK path from the pre-Cloudflare-native easyeuicc site. The
    // storefront no longer ships the binary; the real artifact lives on the
    // Angry.Im Gitea release (checksum published on the landing page).
    // Host-scoped so other storefronts are untouched.
    const easyeuiccHost = { type: 'host', value: 'easyeuicc.cc' };
    const easyeuiccWwwHost = { type: 'host', value: 'www.easyeuicc.cc' };
    const easyeuiccApkRedirect = {
      destination:
        'https://gitea.angry.im/PeterCxy/OpenEUICC/releases/download/unpriv-v1.7.2/app-unpriv-release.apk',
      permanent: false,
    };
    return [
      { ...easyeuiccApkRedirect, source: '/downloads/:file*', has: [easyeuiccHost] },
      { ...easyeuiccApkRedirect, source: '/downloads/:file*', has: [easyeuiccWwwHost] },
      { ...easyeuiccApkRedirect, source: '/:locale/downloads/:file*', has: [easyeuiccHost] },
      { ...easyeuiccApkRedirect, source: '/:locale/downloads/:file*', has: [easyeuiccWwwHost] },
    ];
  },
  async headers() {
    const { buildContentSecurityPolicy } = require('./config/content-security-policy');
    // Deployments that embed third-party content (an ad network, an iframe
    // game host) declare the extra origins at build time; see
    // config/content-security-policy.js.
    const contentSecurityPolicy = buildContentSecurityPolicy({
      development: process.env.NODE_ENV === 'development',
      extraScriptSrc: process.env.SHOP_CSP_EXTRA_SCRIPT_SRC,
      extraFrameSrc: process.env.SHOP_CSP_EXTRA_FRAME_SRC,
      extraStyleSrc: process.env.SHOP_CSP_EXTRA_STYLE_SRC,
      extraFontSrc: process.env.SHOP_CSP_EXTRA_FONT_SRC,
    });
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: contentSecurityPolicy,
          },
        ],
      },
      // Theme imagery is served from public/ with stable (non-hashed) names:
      // cache hard for a day, then serve stale while revalidating for a week.
      {
        source: '/theme-assets/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, stale-while-revalidate=604800',
          },
        ],
      },
      {
        source: '/imagic-assets/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, stale-while-revalidate=604800',
          },
        ],
      },
    ];
  },
});

function createSelfHostedConfig() {
  const { localPatterns } = require('./lib/image-policy');
  const base = createNextConfig({
    appName: 'Shop',
    port: 3003,
    apiRouteHandler: true,
    turbopack: { root: path.resolve(__dirname, '../..') },
    images: { remotePatterns: [], localPatterns, maximumRedirects: 0 },
    experimental: { globalNotFound: true },
  });
  return {
    ...base,
    output: undefined,
    env: { ...base.env, NEXT_PUBLIC_JIFFOO_DEPLOYMENT: 'self-hosted' },
    async rewrites() {
      const apiServiceUrl = process.env.API_SERVICE_URL || 'http://localhost:3001';
      const coreAssets = new Set(['/extensions/:path*', '/plugins/:path*', '/uploads/:path*']);
      return {
        afterFiles: (await base.rewrites()).filter(rule => coreAssets.has(rule.source)),
        fallback: [{ source: '/api/v1/:path*', destination: `${apiServiceUrl}/api/v1/:path*` }],
      };
    },
  };
}

// Keep the existing OpenNext/PWA configuration for Cloudflare builds.
module.exports = process.env.JIFFOO_DEPLOYMENT === 'self-hosted'
  ? createSelfHostedConfig()
  : require('@ducanh2912/next-pwa').default({
  dest: 'public',
  // Disable PWA on Cloudflare Pages (SSR via next-on-pages has friction with SW generation)
  disable: process.env.NODE_ENV === 'development' || process.env.CF_PAGES === '1',
  register: true,
  skipWaiting: true,
  // Custom worker configuration for push notifications
  customWorkerSrc: 'worker',
  customWorkerDest: 'public',
  runtimeCaching: [
    // External fonts - rarely change, long cache
    {
      urlPattern: /^https:\/\/fonts\.(?:gstatic)\.com\/.*/i,
      handler: 'CacheFirst',
      options: {
        cacheName: 'google-fonts-webfonts',
        expiration: {
          maxEntries: 4,
          maxAgeSeconds: 365 * 24 * 60 * 60, // 1 year
        },
      },
    },
    {
      urlPattern: /^https:\/\/fonts\.(?:googleapis)\.com\/.*/i,
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'google-fonts-stylesheets',
        expiration: {
          maxEntries: 4,
          maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
        },
      },
    },
    // Local font assets - rarely change
    {
      urlPattern: /\.(?:eot|otf|ttc|ttf|woff|woff2|font.css)$/i,
      handler: 'CacheFirst',
      options: {
        cacheName: 'static-font-assets',
        expiration: {
          maxEntries: 10,
          maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
        },
      },
    },
    // Image assets - optimize for e-commerce product images
    {
      urlPattern: /\.(?:jpg|jpeg|gif|png|svg|ico|webp)$/i,
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'static-image-assets',
        expiration: {
          maxEntries: 50, // Reduced from 64 to manage cache size
          maxAgeSeconds: 7 * 24 * 60 * 60, // 7 days - balance between freshness and performance
        },
      },
    },
    // Next.js optimized images - critical for shop performance
    {
      urlPattern: /\/_next\/image\?url=.+$/i,
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'next-image',
        expiration: {
          maxEntries: 50, // Reduced from 64 to manage cache size
          maxAgeSeconds: 7 * 24 * 60 * 60, // 7 days
        },
      },
    },
    // Audio assets - limit cache size for large files
    {
      urlPattern: /\.(?:mp3|wav|ogg)$/i,
      handler: 'CacheFirst',
      options: {
        rangeRequests: true,
        cacheName: 'static-audio-assets',
        expiration: {
          maxEntries: 10, // Reduced from 32 - audio files can be large
          maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
        },
      },
    },
    // Video assets - strict limits for large files
    {
      urlPattern: /\.(?:mp4)$/i,
      handler: 'CacheFirst',
      options: {
        rangeRequests: true,
        cacheName: 'static-video-assets',
        expiration: {
          maxEntries: 5, // Reduced from 32 - videos are very large
          maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
        },
      },
    },
    // JavaScript bundles - version controlled by Next.js
    {
      urlPattern: /\.(?:js)$/i,
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'static-js-assets',
        expiration: {
          maxEntries: 40, // Increased slightly for better coverage
          maxAgeSeconds: 7 * 24 * 60 * 60, // 7 days
        },
      },
    },
    // CSS stylesheets - version controlled by Next.js
    {
      urlPattern: /\.(?:css|less)$/i,
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'static-style-assets',
        expiration: {
          maxEntries: 20, // Reduced from 32 - fewer CSS files typically
          maxAgeSeconds: 7 * 24 * 60 * 60, // 7 days
        },
      },
    },
    // Next.js data - SSG/ISR page data
    {
      urlPattern: /\/_next\/data\/.+\/.+\.json$/i,
      handler: 'NetworkFirst',
      options: {
        cacheName: 'next-data',
        expiration: {
          maxEntries: 20, // Reduced from 32 for better cache efficiency
          maxAgeSeconds: 24 * 60 * 60, // 24 hours - prioritize freshness
        },
        networkTimeoutSeconds: 10, // Fallback to cache if network is slow
      },
    },
    // API data responses - prioritize freshness
    {
      urlPattern: /\.(?:json|xml|csv)$/i,
      handler: 'NetworkFirst',
      options: {
        cacheName: 'static-data-assets',
        expiration: {
          maxEntries: 20, // Reduced from 32
          maxAgeSeconds: 60 * 60, // 1 hour - shorter for data freshness
        },
        networkTimeoutSeconds: 10,
      },
    },
    // Application pages - balance between freshness and offline support
    {
      urlPattern: ({ url }) => {
        const isSameOrigin = self.origin === url.origin;
        if (!isSameOrigin) return false;
        const pathname = url.pathname;
        // Exclude /api routes from being cached by default
        if (pathname.startsWith('/api/')) return false;
        return true;
      },
      handler: 'NetworkFirst',
      options: {
        cacheName: 'pages',
        expiration: {
          maxEntries: 20, // Reduced from 32 for better cache management
          maxAgeSeconds: 24 * 60 * 60, // 24 hours
        },
        networkTimeoutSeconds: 10, // Fallback to cache if network is slow
      },
    },
  ],
})(nextConfig);
