const { storefrontBrandEntry } = require('./lib/brand-build.cjs');

module.exports = {
  plugins: {
    [require.resolve('./lib/brand-tailwind-source.cjs')]: {
      entry: storefrontBrandEntry(process.env.JIFFOO_STOREFRONT_BRAND),
    },
    '@tailwindcss/postcss': {},
  },
};
