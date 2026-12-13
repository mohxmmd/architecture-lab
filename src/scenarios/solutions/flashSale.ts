import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const obs = { metrics: true, alerting: true };
const entry: NodeTuple[][] = [[['client', 'client', {}, 'Shoppers']], [['lb', 'loadBalancer']]];
const cache: NodeTuple = ['cache', 'redis', { replicas: 1, memoryGB: 8, coalescing: true }];
const db: NodeTuple = ['db', 'postgres', { size: 'xlarge', standby: true }];
const queued = (app: NodeTuple, queue: NodeTuple): ReturnType<typeof design> =>
  design(
    [...entry, [app], [cache, queue], [['workers', 'worker', { instances: 6 }]], [db]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'queue', { timeoutMs: 500 }], ['app', 'db', { timeoutMs: 1000 }], ['queue', 'workers'], ['workers', 'db', { timeoutMs: 1000, retries: 2 }]] as EdgeTuple[],
    obs,
  );
const app: NodeTuple = ['app', 'appServer', { instances: 10 }];

export const flashSaleSolution: SolutionGuide = {
  walkthrough: [
    'Peak is 30K req/s within seconds of midnight: ~24K product-page reads, ~4.5K orders and ~1.5K status checks per second. About 60% of it is for one product.',
    'Reads: the product page is cacheable. One Redis node serves 100K+ reads/s, so even the hottest key fits on one shard; a replica keeps the cache warm if a node dies, and coalescing stops a stampede when the page expires.',
    'Writes: every sneaker order decrements the same inventory row. Synchronous orders make app threads wait on that row, and at 4.5K orders/s the waits pile up into timeouts across the whole site.',
    'So orders go into Kafka and the app answers "order received" at once. Six workers apply them at a pace the primary can take; the brief allows 30 s until confirmation, and the backlog stays near zero.',
    'Kafka\'s partition key matters: keyed by product, every sneaker order lands in one partition with one consumer. Keyed by order id, the 12 partitions share the work.',
    'The primary is an XLarge Postgres (~12K writes/s) with a Multi-AZ standby, because losing it in the middle of a sale is the worst possible moment.',
    'Ten medium app instances run at ~93% CPU at peak. The total is ~$8.9K/month against $12K; a third of that is internet egress for the product pages.',
  ],
  nodeNotes: {
    lb: 'Spreads 30K req/s over 10 app instances; two LB nodes so the entry point has no single point of failure.',
    app: 'Serves pages from Redis, publishes orders to Kafka and answers immediately. 10 medium instances at ~93% CPU at peak.',
    cache: 'Holds the product pages. One shard is enough even for the hottest key; the replica protects against a cold cache mid-sale; coalescing protects against a stampede.',
    queue: 'Kafka with 12 partitions keyed by order id: it turns a burst of orders into a backlog the workers drain, without putting every order in one partition.',
    workers: 'Six workers apply orders to the database (decrement stock, write the order) and retry on timeouts.',
    db: 'XLarge Postgres with a standby: the single source of truth for stock. It sees order writes at the workers\' pace plus cache misses.',
  },
  alternatives: [
    {
      id: 'sync',
      title: 'Synchronous orders on a big database',
      idea: 'No queue: the app writes every order straight to the XLarge primary and waits for it.',
      design: design(
        [...entry, [app], [cache, db]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        obs,
      ),
      expect: 'fail',
      pros: ['Instant confirmation', 'Fewer moving parts and cheaper (~$7.7K/month)'],
      cons: ['Only ~82% of requests succeed: app threads wait on the hot row, and the waits spread to page views too', 'p99 reaches 3 s at peak'],
      whenToChoose: 'Normal days, when orders arrive at tens per second and spread over many products.',
    },
    {
      id: 'product-key',
      title: 'Kafka keyed by product id',
      idea: 'The reference, but orders are partitioned by product, so all sneaker orders share one partition.',
      design: queued(app, ['queue', 'kafka', { partitions: 12, partitionKey: 'coarse' }]),
      expect: 'fail',
      pros: ['Orders for one product are processed strictly in order'],
      cons: ['One partition means one consumer: the backlog grows to ~47 s, past the 30 s promise', 'Adding partitions or workers does not help while the key stays the same'],
      whenToChoose: 'When per-product ordering truly matters and no single product dominates the traffic.',
    },
    {
      id: 'sqs',
      title: 'SQS instead of Kafka',
      idea: 'A managed queue with competing consumers buffers the orders.',
      design: queued(app, ['queue', 'sqs']),
      expect: 'pass',
      pros: ['No brokers or partitions to size', 'No partition key to get wrong', 'Built-in dead-letter queue'],
      cons: ['Billed per request: send, receive and delete for every order is ~$1.4K/month here, about twice three Kafka brokers', 'No replay of past orders'],
      whenToChoose: 'Smaller or spikier stores, where paying per message beats running brokers all month.',
    },
    {
      id: 'cdn',
      title: 'Cache the product page at the CDN',
      idea: 'Put a CDN with API caching in front, so page views are answered at the edge.',
      design: design(
        [[['client', 'client', {}, 'Shoppers']], [['cdn', 'cdn', { cacheApi: true, hitRatio: 0.9 }]], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 6 }]], [cache, ['queue', 'sqs']], [['workers', 'worker', { instances: 6 }]], [db]],
        [['client', 'cdn'], ['cdn', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'queue', { timeoutMs: 500 }], ['app', 'db', { timeoutMs: 1000 }], ['queue', 'workers'], ['workers', 'db', { timeoutMs: 1000, retries: 2 }]],
        obs,
      ),
      expect: 'fail',
      pros: ['p99 drops to ~38 ms', 'The origin barely notices page views'],
      cons: ['~$17K/month in total, well over the budget: CDN request fees alone are ~$7.9K for ~7.9 billion small requests a month', 'The stock count on the page can lag for the TTL'],
      whenToChoose: 'Large, static product pages (images, video), or a flat-rate CDN contract.',
    },
    {
      id: 'local-cache',
      title: 'Add an in-process cache on each app server',
      idea: 'The reference plus a small LRU cache inside every app instance for the hottest pages.',
      design: queued(['app', 'appServer', { instances: 10, localCache: true }], ['queue', 'kafka', { partitions: 12, partitionKey: 'fine' }]),
      expect: 'pass',
      pros: ['Hot pages skip the Redis round trip', 'Protects Redis if one key ever exceeds what a shard can serve'],
      cons: ['Ten copies to invalidate when the price or stock changes', 'Not needed at this scale: one Redis shard already holds the load'],
      whenToChoose: 'When one key is hot enough to overload a single cache shard (hundreds of thousands of reads per second).',
    },
  ],
  facts: [
    {
      text: 'Alibaba\'s Singles\' Day reported a peak of 583,000 orders per second in 2020, prepared for with months of load tests on production-like traffic.',
      source: 'Alibaba Cloud, 11.11 Global Shopping Festival 2020',
    },
    {
      text: 'Queue-based load leveling is a named cloud design pattern: a queue between a task and a service smooths heavy, intermittent load so the service runs at a steady rate.',
      source: 'Microsoft Azure Architecture Center, Queue-Based Load Leveling pattern',
    },
    {
      text: 'Kafka only guarantees order within a partition, and a partition is read by at most one consumer in a group. The partition key decides both ordering and parallelism.',
      source: 'Apache Kafka documentation',
    },
    {
      text: 'Postgres row locks serialize writers: concurrent UPDATEs of the same row wait for each other, so a single hot row has a throughput ceiling no matter how big the server is.',
      source: 'PostgreSQL documentation, Explicit Locking',
    },
  ],
};
