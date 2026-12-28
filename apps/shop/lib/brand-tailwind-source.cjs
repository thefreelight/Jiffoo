const path = require('node:path');

module.exports = ({ entry }) => ({
  postcssPlugin: 'jiffoo-storefront-brand-source',
  Once(root) {
    const input = root.source?.input.file;
    if (!input || path.resolve(input) !== path.resolve(__dirname, '../app/globals.css')) return;

    // Compile the chosen brand and the Core with one utility order.
    const directory = path.posix.dirname(entry).replace(/^\.\//, '');
    root.append({ name: 'source', params: JSON.stringify(`../${directory}`) });
  },
});
