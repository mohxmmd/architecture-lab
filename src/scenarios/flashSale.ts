import { design, type EdgeTuple, type NodeTuple } from './builder';
import type { Scenario } from './schema';

const entry: NodeTuple[][] = [[['client', 'client', {}, 'Shoppers']], [['lb', 'loadBalancer']]];
const edges = (...extra: EdgeTuple[]): EdgeTuple[] => [['client', 'lb'], ['lb', 'app'], ...extra];

export const flashSale: Scenario = {
  id: 'flash-sale',
  tier: 3,
  title: 'Flash Sale',
  tagline: 'One product, one minute, everyone at once. Keep the page up and take every order.',
  brief: 'Run a midnight flash sale for a limited-edition sneaker.',
  concepts: ['hot-keys', 'local-caching', 'queue-based-load-leveling', 'async-processing', 'inventory-contention'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'traffic', q: 'How much traffic when the sale opens?', quality: 'critical', answer: 'About 30,000 requests per second within seconds of midnight, falling off over the next few minutes. Normal days are a tenth of that.' },
      { id: 'mix', q: 'What are people doing?', quality: 'critical', answer: '~80% refresh the product page, ~15% try to place an order, ~5% check their order status.' },
      { id: 'hot', q: 'Is the traffic spread over many products?', quality: 'critical', answer: 'No. Most of it is one product: the sneaker everyone wants. Its page and its inventory row are the hottest keys we have.' },
      { id: 'orders', q: 'Must an order be confirmed instantly?', quality: 'critical', answer: 'No. We can say "order received" right away and confirm within 30 seconds, as long as no accepted order is lost.' },
      { id: 'sla', q: 'Latency and availability targets?', quality: 'useful', answer: 'P99 under 300 ms for every request, 99.5% success over the whole sale.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$12,000/month (the infrastructure also serves normal days).' },
      { id: 'oversell', q: 'Can we sell more pairs than we have?', quality: 'useful', answer: 'No. Inventory is decremented in the database, one order at a time per product.' },
      { id: 'theme', q: 'Should the countdown timer be animated?', quality: 'irrelevant', answer: 'A product detail.' },
      { id: 'lang', q: 'Which framework for the storefront?', quality: 'irrelevant', answer: 'Does not change the architecture.' },
    ],
  },
  estimation: [
    { id: 'views', label: 'Product page reads per second at the peak', unit: 'req/s', truth: 24_000, steps: ['30,000 req/s × 80% page views ≈ 24,000 reads/s'] },
    { id: 'orders', label: 'Order attempts per second at the peak', unit: 'req/s', truth: 4_500, steps: ['30,000 × 15% ≈ 4,500 orders/s'] },
    {
      id: 'hotRow',
      label: 'Writes per second to the one hot inventory row',
      unit: 'writes/s',
      truth: 2_700,
      steps: ['~60% of orders are for the sneaker: 4,500 × 60% ≈ 2,700 writes/s', 'All of them lock the same row, one at a time: a single primary cannot shard that away'],
    },
  ],
  types: [
    { id: 'view', label: 'GET /products/:id', share: 0.8, cls: 'read', reqKB: 0.4, respKB: 6, cacheable: true, hotKeyShare: 0.6, fineHotKeyShare: 0.6 },
    { id: 'order', label: 'POST /orders', share: 0.15, cls: 'write', reqKB: 1, respKB: 0.3, asyncOk: true, dbOps: 2, hotKeyShare: 0.6, fineHotKeyShare: 0.001 },
    { id: 'status', label: 'GET /orders/:id', share: 0.05, cls: 'read', reqKB: 0.3, respKB: 0.5, cacheable: true },
  ],
  peakRps: 30_000,
  avgRps: 3_000,
  context: { clientRttMs: 40, workingSetGB: 8, storageGB: 500, concurrentConnections: 0 },
  timeline: {
    durationSec: 180,
    keyframes: [
      [0, 0.15],
      [8, 1],
      [150, 0.85],
      [180, 0.5],
    ],
  },
  requirements: { availability: 0.995, p99Ms: 300, budget: 12_000, maxAsyncDelaySec: 30 },
  starter: design([[['client', 'client', {}, 'Shoppers']]], [], {}, ['client']),
  incident: {
    atSec: 70,
    durationSec: 40,
    failure: 'hot_key',
    target: 'role:cache|role:db',
    params: { share: 0.25 },
    title: 'An influencer posted the product link',
    changes: [{ atSec: 68, text: 'Marketing: product link shared by an account with 30M followers' }],
    rootCause: 'Even more of the traffic piled onto the single hottest key: the sneaker\'s page and its inventory row. Sharding cannot split one key, so the primary that owns the row took the whole surge.',
    diagnosis: [
      { id: 'hot', text: 'A single hot key (one product) concentrated the load on one cache shard and one database row', correct: true, feedback: 'Yes: total traffic barely moved, but the load on the hottest key jumped.' },
      { id: 'spike', text: 'Total traffic doubled', correct: false, feedback: 'Requests per second rose only a little. Look at how the load is spread, not how big it is.' },
      { id: 'db', text: 'The database ran out of disk', correct: false, feedback: 'Storage is fine. The problem is contention on one key.' },
      { id: 'bots', text: 'A bot attack', correct: false, feedback: 'These are real shoppers following a link.' },
    ],
  },
  teaching: {
    whatHappened: 'Most shoppers wanted the same product. Its page is one cache key and its stock is one database row, so the surge landed on two keys. The page held (one Redis shard serves 100K+ reads/s); the orders, written synchronously, queued up behind the inventory row and tied up every app thread.',
    why: 'Sharding spreads different keys over machines; it cannot split one key. Reads of a hot key need copies (a cache, replicas, local caches); writes to a hot key need a buffer: a queue that accepts every order now and applies them at a pace the row can take.',
    signals: ['Database primary near 100% while replicas and the cache are quiet', 'App threads blocked on database calls, p99 jumping to seconds', 'Order queue lag, if orders are queued'],
    fixes: [
      { fix: 'Accept orders into a queue keyed by order id and confirm them asynchronously', tradeoff: '"Order received" is not "order confirmed": the UI and emails must say so.' },
      { fix: 'Cache the product page (Redis, plus a local cache on each app server for the very hottest keys)', tradeoff: 'The stock count shown can be a second stale.' },
      { fix: 'Pre-split inventory into buckets (10 rows of 100 pairs instead of 1 row of 1,000)', tradeoff: 'More complex stock logic; the last few pairs need care.' },
      { fix: 'Waiting room or lottery in front of checkout', tradeoff: 'A worse experience, but a fair and predictable load.' },
    ],
    seniorView: 'Ask "how many keys does the peak touch?" before "how much traffic is there?". Load that concentrates on one key needs replication (reads) or buffering (writes), not more shards. And pick queue keys by what must stay ordered: orders for one product do not need to share a partition.',
  },
  hints: [
    '80% of requests read one product page. Where can that page live so no single machine serves all of it?',
    'Orders do not need an instant confirmation. What absorbs a burst of writes?',
    'If you use Kafka, check its partition key: which key do all the sneaker orders share?',
  ],
  naiveSolution: design([...entry, [['app', 'appServer', { instances: 12 }]], [['db', 'postgres', { size: 'large', readReplicas: 2 }]]], edges(['app', 'db', { timeoutMs: 1000 }])),
  referenceSolution: design(
    [
      ...entry,
      [['app', 'appServer', { instances: 10 }]],
      [['cache', 'redis', { replicas: 1, memoryGB: 8, coalescing: true }], ['queue', 'kafka', { partitions: 12, partitionKey: 'fine' }]],
      [['workers', 'worker', { instances: 6 }]],
      [['db', 'postgres', { size: 'xlarge', standby: true }]],
    ],
    edges(['app', 'cache', { timeoutMs: 100 }], ['app', 'queue', { timeoutMs: 500 }], ['app', 'db', { timeoutMs: 1000 }], ['queue', 'workers'], ['workers', 'db', { timeoutMs: 1000, retries: 2 }]),
    { metrics: true, alerting: true },
  ),
};
