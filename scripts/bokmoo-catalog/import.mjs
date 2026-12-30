import { parseArgs } from 'node:util';
import { applyPlan, buildPlan, createApiClient, loadSnapshot, preflight } from './importer.mjs';

const HELP = `Bokmoo test catalog fixture (public storefront snapshot; no BOSS calls)

  node scripts/bokmoo-catalog/import.mjs --digital-category ID --physical-category ID [options]

  --scope sample|full    Representative sample or all 231 rows (default: sample)
  --qa-stock N          Controlled initial stock per new digital SKU (default: 5)
  --default-locale CODE QA store locale (default: en)
  --admin-origin URL    Optional approved, explicitly ported loopback Core origin
  --apply               Write to the verified QA store (default: no writes)
  --activate            Activate only after authoritative digital readback; requires --apply
  --help                Show this help

Offline output is a deterministic import plan. Online mode adds read-only conflict checks
unless --apply is set. Online access requires the BOKMOO_QA_APPROVED_ORIGIN,
BOKMOO_QA_EXPECTED_STORE and BOKMOO_QA_ADMIN_TOKEN environment variables.
Approve a dedicated QA runtime only; never select Environment A or B.
Physical rows are held without Admin writes because the source omits their currency.`;

async function main() {
  const { values } = parseArgs({ options: {
    scope: { type: 'string', default: 'sample' },
    'digital-category': { type: 'string' },
    'physical-category': { type: 'string' },
    'default-locale': { type: 'string', default: 'en' },
    'qa-stock': { type: 'string', default: '5' },
    'admin-origin': { type: 'string' },
    apply: { type: 'boolean', default: false },
    activate: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  } });
  if (values.help) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  if (values.apply && !values['admin-origin']) throw new Error('--apply requires --admin-origin');
  if (values.activate && !values.apply) throw new Error('--activate requires --apply');
  if (!/^\d+$/.test(values['qa-stock'])) throw new Error('--qa-stock must be a decimal integer');
  const plan = buildPlan(await loadSnapshot(), {
    scope: values.scope, qaStock: Number(values['qa-stock']), defaultLocale: values['default-locale'],
    categoryIds: { digital: values['digital-category'], goods: values['physical-category'] },
  });
  if (!values['admin-origin']) {
    process.stdout.write(`${JSON.stringify({ mode: 'offline-dry-run', plan }, null, 2)}\n`);
    return;
  }
  const api = createApiClient(values['admin-origin'], {
    approvedOrigin: process.env.BOKMOO_QA_APPROVED_ORIGIN,
    token: process.env.BOKMOO_QA_ADMIN_TOKEN,
  });
  const options = { expectedStore: process.env.BOKMOO_QA_EXPECTED_STORE, activate: values.activate };
  const results = values.apply ? await applyPlan(api, plan, options) : await preflight(api, plan, options);
  process.stdout.write(`${JSON.stringify({
    mode: values.apply ? 'qa-apply' : 'online-dry-run', snapshotSha256: plan.snapshotSha256,
    scope: plan.scope, counts: plan.counts, results,
  }, null, 2)}\n`);
}

main().catch(error => {
  process.stderr.write(`Bokmoo catalog: ${error.message}\n`);
  process.exitCode = 1;
});
