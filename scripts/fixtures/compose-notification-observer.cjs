// Preloaded only by the two disposable Compose acceptance workers.
const { createHash } = require('node:crypto');
const { appendFileSync, readFileSync } = require('node:fs');
const { registerHooks } = require('node:module');
const { relative, resolve, sep } = require('node:path');
const { fileURLToPath } = require('node:url');

function observeRegistration(register, observationFile) {
  return ctx => register({
    ...ctx,
    contracts: {
      ...ctx.contracts,
      implement(name, version, implementation) {
        if (name !== 'notification' || version !== 3) return ctx.contracts.implement(name, version, implementation);
        return ctx.contracts.implement(name, version, {
          ...implementation,
          send(input) {
            const digest = createHash('sha256').update(input.idempotencyKey).digest('hex');
            appendFileSync(observationFile, digest + '\n');
            return implementation.send(input);
          },
        });
      },
    },
  });
}
module.exports = { observeRegistration };

const observationFile = process.env.COMPOSE_NOTIFICATION_OBSERVER_FILE;
if (observationFile) {
  if (process.env.DATABASE_URL !== 'postgresql://postgres:postgres@postgres:5432/jiffoo_core_test') {
    throw new Error('Compose notification observation requires the isolated acceptance database');
  }
  const extensionsPath = resolve(process.env.EXTENSIONS_PATH);
  appendFileSync(observationFile, '', { mode: 0o644 });
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (!url.startsWith('file:')) return loaded;
      const filename = fileURLToPath(url);
      const parts = relative(extensionsPath, filename).split(sep);
      if (parts.length !== 4 || parts[0] !== 'plugins' || parts[1] !== 'console-email'
        || !/^[a-f0-9]{64}$/.test(parts[2]) || parts[3] !== 'index.js') return loaded;
      if (loaded.format && loaded.format !== 'commonjs') throw new Error('Expected the CommonJS console-email contract');
      const original = Buffer.from(loaded.source ?? readFileSync(filename)).toString('utf8');
      return { ...loaded, format: 'commonjs', source: original + `\nmodule.exports.register = require(${JSON.stringify(__filename)}).observeRegistration(module.exports.register, ${JSON.stringify(observationFile)});\n` };
    },
  });
}
