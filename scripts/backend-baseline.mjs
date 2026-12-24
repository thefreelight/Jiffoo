import { performance } from 'node:perf_hooks';

const flag = process.argv[2] ?? '--plan';
const plan = {
  target: {
    approval: 'Central approval and exclusive access to an existing validation deployment',
    forbidden: ['18447', 'production providers', 'shared validation resources without authorization'],
    pin: ['source SHA', 'image IDs', 'migration manifest', 'normalized schema', 'CPU/memory limits', 'storage', 'fixture seed', 'provider behavior'],
    topology: ['2 API / 2 Worker baseline', '1 API / 1 Worker contrast when already available'],
    stop: ['schema drift', 'wrong resource identity', 'outside approved budget or window'],
  },
  fixtures: [
    { products: 1_000, variants: 5_000, orders: 10_000, seed: 41 },
    { products: 10_000, variants: 100_000, orders: 100_000, seed: 42 },
    { products: 100_000, variants: 1_000_000, orders: 1_000_000, seed: 43 },
  ],
  modes: ['idle', 'process cold', 'Redis cold with warm DB', 'warm', 'after invalidation'],
  concurrency: [1, 4, 16, 32, 64],
  offeredRate: 'Use a separate constant-arrival-rate pass around the measured saturation knee; record offered, admitted and dropped arrivals.',
  repetitions: 3,
  groups: [
    { name: 'worker attribution', input: ['empty', 100, 1000, 10000], steps: ['record /healthz progress and /health/queues', 'sample PostgreSQL waits', 'join stable stage and SQL fingerprint in the same window', 'compare isolated and mixed API traffic'] },
    { name: 'payment reconciliation', input: [100, 1000, 10000], steps: ['seed eligible fixture data through an approved harness', 'run deterministic stub with success, delay, unknown and recovery', 'measure at least three complete scheduler periods', 'verify one provider session and one accepted payment fact per request key'] },
    { name: 'product reads', input: ['stock true/false', 'hot and rare search', 'first and deep pages', '20/100 products', '200/304'], steps: ['run read groups separately', 'capture named query plans, rows, bytes and pool waits', 'repeat after controlled invalidation'] },
    { name: 'checkout', input: [1, 10, 50], steps: ['warm cart, request quotes', 'place orders only using the approved harness and fixture providers', 'compare one hot SKU with dispersed SKU traffic', 'compare provider stages and database waits'] },
    { name: 'admin reporting', input: ['statistics cold/warm', 'order and product filters and deep pages', 'exports'], steps: ['run graphs and exports separately', 'repeat alongside product/checkout traffic', 'capture query counts, response bytes, RSS and event loop delay'] },
  ],
  record: {
    http: ['p50/p95/p99', 'throughput', 'timeouts', '429', '5xx', 'business errors', 'bytes'],
    application: ['process CPU', 'RSS', 'heap', 'GC', 'event loop delay and utilization', 'queries per request', 'instrumentation overhead'],
    postgres: ['query-id calls and execution time deltas', 'rows and buffers', 'temporary blocks', 'lock wait events', 'connection errors', 'transaction entry wall time'],
    redis: ['hit/miss by purpose', 'command latency', 'memory', 'evictions', 'connections'],
    worker: ['oldest due age', 'queue depth/lower bound', 'claim, attempt and completion rates', 'retries', 'processing and queue delay', 'drain time'],
  },
  interpretation: 'Do not report sparse p99, capacity outside observed saturation, or improvements without matched repetitions and correctness evidence.',
};

if (flag === '--plan') {
  console.log(JSON.stringify(plan, null, 2));
} else if (flag === '--overhead') {
  const { createRouteLatencyRecorder } = await import('../apps/api/src/infra/route-latency.ts');
  const iterations = 300_000;
  const measure = enabled => {
    const recorder = createRouteLatencyRecorder();
    const start = performance.now();
    let samples = 0;
    for (let i = 0; i < iterations; i++) {
      const ms = i % 1000;
      samples += ms;
      if (enabled) recorder.record('GET', i % 2 ? '/api/v1/products' : '/api/v1/products/:id', 200, ms);
    }
    const elapsed = performance.now() - start;
    if (enabled && recorder.drain().rows.reduce((count, row) => count + row.count, 0) !== iterations) throw new Error('Incomplete sample');
    return { ms: elapsed, checksum: samples };
  };
  for (let i = 0; i < 4; i++) { measure(false); measure(true); }
  const pairs = Array.from({ length: 9 }, (_, i) => {
    const first = measure(i % 2 === 0), second = measure(i % 2 !== 0);
    if (first.checksum !== second.checksum) throw new Error('Unmatched samples');
    return ((i % 2 ? second.ms - first.ms : first.ms - second.ms) * 1000) / iterations;
  });
  console.log(JSON.stringify({ node: process.version, iterations, pairs: pairs.length, unit: 'microseconds per record', median: pairs.slice().sort((a, b) => a - b)[4], samples: pairs, scope: 'in-memory histogram only; no HTTP, log transport, DB or Redis' }, null, 2));
} else {
  console.error('Usage: node scripts/backend-baseline.mjs [--plan|--overhead]');
  process.exitCode = 1;
}
