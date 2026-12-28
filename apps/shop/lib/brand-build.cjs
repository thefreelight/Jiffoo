const path = require('node:path');

const brandEntries = new Map([
  ['default', './brands/default/index.tsx'],
  ['bokmoo', './brands/bokmoo/index.tsx'],
]);

function storefrontBrandEntry(brand = 'default') {
  const entry = brandEntries.get(brand);
  if (!entry) throw new Error('Unknown JIFFOO_STOREFRONT_BRAND. Choose a registered build input.');
  return entry;
}

function storefrontBrandAliases(shopDirectory, brand) {
  const entry = storefrontBrandEntry(brand);
  const presentation = entry.replace(/index\.tsx$/, 'presentation.tsx');
  return {
    turbopack: { 'storefront-build-brand': entry, 'storefront-build-presentation': presentation },
    webpack: { 'storefront-build-brand$': path.resolve(shopDirectory, entry), 'storefront-build-presentation$': path.resolve(shopDirectory, presentation) },
  };
}

module.exports = { storefrontBrandAliases, storefrontBrandEntry };
