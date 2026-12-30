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
    const pluginApiPaths = [
      { path: '/api/v1/extensions/plugin/:slug/api/:path*' },
      { path: '/api/v1/plugin-storage/:slug/:path+' },
      {
        path: '/api/v1/plugin-files/:id',
        match: '/api/v1/plugin-files/:id([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})',
      },
    ];
    const fallback = rules.filter(rule => rule.source === coreApi);
    return {
      afterFiles: [
        ...rules.filter(rule => rule.source !== coreApi),
        // Keep the existing plugin gateway and private file APIs ahead of the storefront catch-all.
        ...fallback.flatMap(rule => pluginApiPaths.map(({ path, match = path }) => ({
          ...rule, source: match, destination: rule.destination.slice(0, -coreApi.length) + path,
        }))),
      ],
      // Keep the local dynamic asset handler ahead of the catch-all Core API proxy.
      fallback,
    };
  },
  output: undefined,
};
