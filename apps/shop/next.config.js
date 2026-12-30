const { createNextConfig } = require('../../packages/shared/config/next.config.base');
const { localPatterns } = require('./lib/image-policy');
const { storefrontBrandAliases } = require('./lib/brand-build.cjs');
const brandAliases = storefrontBrandAliases(__dirname, process.env.JIFFOO_STOREFRONT_BRAND);

const baseConfig = createNextConfig({
  appName: 'Shop',
  port: 3003,
  turbopack: { root: require('path').resolve(__dirname, '../..'), resolveAlias: brandAliases.turbopack },
  images: { remotePatterns: [], localPatterns, maximumRedirects: 0 },
  experimental: { globalNotFound: true },
});

module.exports = {
  ...baseConfig,
  webpack(config, options) {
    const configured = baseConfig.webpack?.(config, options) ?? config;
    Object.assign(configured.resolve.alias, brandAliases.webpack);
    return configured;
  },
  async rewrites() {
    const rules = await baseConfig.rewrites();
    const coreApi = '/api/v1/:path*';
    const gateway = '/api/v1/extensions/plugin/:slug/api/:path*';
    const fallback = rules.filter(rule => rule.source === coreApi);
    return {
      afterFiles: [
        ...rules.filter(rule => rule.source !== coreApi),
        // The dynamic storefront catch-all otherwise handles the existing plugin gateway.
        ...fallback.map(rule => ({
          ...rule, source: gateway, destination: rule.destination.slice(0, -coreApi.length) + gateway,
        })),
      ],
      // Keep the local dynamic asset handler ahead of the catch-all Core API proxy.
      fallback,
    };
  },
  output: undefined,
};
