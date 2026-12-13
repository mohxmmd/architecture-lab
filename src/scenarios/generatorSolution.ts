import type { Config, Design } from '../engine/types';
import { design, type EdgeTuple, type NodeTuple } from './builder';
import type { Params } from './generator';
import type { AlternativeDesign, Fact, SolutionGuide } from './schema';

/**
 * The answer key for a generated challenge, written from the same numbers that sized its
 * reference design. Alternatives are sized the same way; the review page runs them, so their
 * text describes mechanisms and tradeoffs and leaves the verdict to the measured result.
 */

const n = (x: number) => Math.round(x).toLocaleString('en-US');
const usd = (x: number) => `$${n(x)}`;
const obs = { metrics: true, alerting: true };

function cfg(d: Design, id: string): Config {
  return d.nodes.find((x) => x.id === id)?.config ?? {};
}
const num = (c: Config, k: string) => (typeof c[k] === 'number' ? (c[k] as number) : 0);

export function generatedSolution(p: Params, ref: Design, refCost: number, budget: number): SolutionGuide {
  if (p.family === 'read-api') return readApi(p, ref, refCost, budget);
  if (p.family === 'ingest') return ingest(p, ref, refCost, budget);
  if (p.family === 'search') return search(p, ref, refCost, budget);
  if (p.family === 'jobs') return jobs(p, ref, refCost, budget);
  return media(p, ref, refCost, budget);
}

const headroom = (p: Params) => `${Math.round(60 * p.h)}%`;

function costStep(refCost: number, budget: number, biggest: string): string {
  return `Cost: the reference runs at about ${usd(refCost)}/month against a ${usd(budget)} budget. ${biggest} A design that passes and spends less than the reference beats it.`;
}

function readApi(p: Params, ref: Design, refCost: number, budget: number): SolutionGuide {
  const reads = p.peakRps * p.readShare;
  const writes = p.peakRps - reads;
  const app = num(cfg(ref, 'app'), 'instances');
  const cache = cfg(ref, 'cache');
  const db = cfg(ref, 'db');
  const shards = num(db, 'shards');
  const replicas = num(db, 'readReplicas');
  const cacheShards = num(cache, 'shards');
  const misses = reads * 0.15;
  const front: NodeTuple[][] = [[['client', 'client']], [['lb', 'loadBalancer']]];
  const dbCfg = { size: 'large', standby: true, readReplicas: replicas, shards, partitionKey: 'fine', pooler: true };
  const cacheCfg = { shards: cacheShards, replicas: 1, memoryGB: num(cache, 'memoryGB'), coalescing: true };
  const edges = (cacheId: string | null, entry = 'lb'): EdgeTuple[] => [
    ['client', entry],
    ...(entry === 'cdn' ? [['cdn', 'lb'] as EdgeTuple] : []),
    ['lb', 'app'],
    ...(cacheId ? [['app', cacheId, { timeoutMs: 100 }] as EdgeTuple] : []),
    ['app', 'db', { timeoutMs: 1000 }],
  ];
  const noCacheReplicas = Math.max(1, Math.ceil(reads / shards / (40_000 * 0.6 * p.h)));
  const alternatives: AlternativeDesign[] = [
    {
      id: 'no-cache',
      title: 'Scale the database instead of caching',
      idea: `No cache: XLarge Postgres with ${noCacheReplicas} read replica${noCacheReplicas > 1 ? 's' : ''} per shard serves all ${n(reads)} reads/s directly.`,
      design: design([...front, [['app', 'appServer', { instances: app }]], [['db', 'postgres', { ...dbCfg, size: 'xlarge', readReplicas: noCacheReplicas }]]], edges(null), obs),
      pros: ['One less system to run and keep consistent', 'Reads are never stale', 'No stampede when a hot key expires'],
      cons: ['Every XLarge replica is ~$1,440/month, and you need one for every ~24K reads/s', 'A hot item still lands on a single shard', 'Replica lag shows up as stale reads right after a write'],
      whenToChoose: 'When reads are a few thousand per second, or the data changes too often for a cache to help.',
    },
    {
      id: 'cdn',
      title: 'Cache GET responses at the CDN',
      idea: 'A CDN in front of the load balancer caches cacheable GET responses at the edge, so most reads never reach your servers.',
      design: design(
        [[['client', 'client']], [['cdn', 'cdn', { cacheApi: true, hitRatio: 0.9 }]], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: Math.max(3, Math.ceil(app * 0.4)) }]], [['cache', 'redis', cacheCfg], ['db', 'postgres', dbCfg]]],
        edges('cache', 'cdn'),
        obs,
      ),
      pros: ['Edge latency for cached reads', 'Far fewer app servers', 'Absorbs bursts and hot keys at the edge'],
      cons: [`CDNs bill per request: ~${n((reads * 0.33 * 2_628_000) / 1e6)}M requests a month at $1 per million adds up fast for small responses`, 'Stale data until the TTL expires or you purge', 'Personalized or authenticated responses cannot be shared'],
      whenToChoose: 'Public, identical responses for everyone (catalogs, prices, profiles), especially with large responses where bandwidth dominates.',
    },
    {
      id: 'dynamodb',
      title: 'DynamoDB instead of Postgres',
      idea: 'Keep the Redis cache, but store items in DynamoDB on-demand: a key-value lookup by id is what it is built for.',
      design: design([...front, [['app', 'appServer', { instances: app }]], [['cache', 'redis', cacheCfg], ['db', 'dynamodb', { partitionKey: 'fine' }]]], edges('cache'), obs),
      pros: ['No shards, replicas or failover to manage', 'Writes scale without resharding', 'Pay per request when traffic is spiky'],
      cons: ['$0.625 per million writes and $0.125 per million reads: steady high traffic can cost more than servers', 'Storage is $0.25/GB-month', 'No joins or ad-hoc SQL'],
      whenToChoose: 'Simple key access patterns, a small team, or traffic that is very uneven over the day.',
    },
    {
      id: 'memcached',
      title: 'Memcached instead of Redis',
      idea: 'A multi-threaded Memcached tier as the cache. It has no replicas and no request coalescing.',
      design: design(
        [...front, [['app', 'appServer', { instances: app }]], [['cache', 'memcached', { shards: Math.max(2, cacheShards), memoryGB: Math.ceil(p.workingSetGB / Math.max(2, cacheShards)) }], ['db', 'postgres', dbCfg]]],
        edges('cache'),
        obs,
      ),
      pros: ['Multi-threaded: more ops per node than a Redis shard', 'Slightly cheaper per GB', 'Very simple'],
      cons: ['No replicas: a lost node is a cold slice of the cache', 'No built-in coalescing, so a hot key expiring becomes a stampede', 'Values only: no sorted sets, counters with TTL or pub/sub'],
      whenToChoose: 'A pure look-aside cache with no hot-key risk, when you want the most ops per dollar.',
    },
  ];
  return {
    walkthrough: [
      `Peak is ${n(p.peakRps)} req/s: ${n(reads)} reads/s and ${n(writes)} writes/s. Size every tier for that peak at about ${headroom(p)} utilization, which leaves room for the incident.`,
      `App tier: a read costs ~1 CPU unit and a write ~1.5. That is ${n(reads + writes * 1.5)} units/s; a medium instance gives 3,000, so ${app} instances.`,
      `Cache: reads are cacheable and the hot set is ~${p.workingSetGB} GB. Redis absorbs ~85% of reads. ${cacheShards > 1 ? `${cacheShards} shards spread the hottest keys (${Math.round(p.hotKeyShare * 100)}% of reads go to one key)` : `One shard handles the load (the hottest key is ${Math.round(p.hotKeyShare * 100)}% of reads)`}; a replica keeps the cache warm through a node failure; coalescing stops a stampede when a hot key expires.`,
      `Database reads: ~15% of reads miss, ${n(misses)}/s. A large Postgres replica serves ~20K reads/s, so ${replicas} replica${replicas > 1 ? 's' : ''} per shard keep${replicas > 1 ? '' : 's'} it near 50%.`,
      `Database writes: a large primary takes ~6K writes/s. ${shards > 1 ? `${n(writes)} writes/s needs ${shards} shards, partitioned by item id so no shard runs hot.` : `${n(writes)} writes/s fits on one primary.`} A Multi-AZ standby covers a primary failure; PgBouncer keeps ${app} instances' connections under max_connections.`,
      costStep(refCost, budget, 'The app tier and internet egress are the largest lines; the data stores are a smaller share.'),
    ],
    nodeNotes: {
      lb: `Spreads ${n(p.peakRps)} req/s over ${app} app instances and stops sending to dead ones.`,
      app: `${app} stateless medium instances: read through the cache, write to Postgres, invalidate the cached item.`,
      cache: `${cacheShards} × ${num(cache, 'memoryGB')} GB Redis with a replica per shard, holding the ~${p.workingSetGB} GB hot set. Coalescing collapses concurrent misses for one key into a single database read.`,
      db: `Large Postgres: ${shards} shard${shards > 1 ? 's' : ''} × (primary + standby + ${replicas} replica${replicas > 1 ? 's' : ''}) behind PgBouncer. It sees only cache misses and writes.`,
    },
    alternatives,
    facts: READ_FACTS,
  };
}

function ingest(p: Params, ref: Design, refCost: number, budget: number): SolutionGuide {
  const events = p.peakRps * (1 - p.readShare);
  const queries = p.peakRps - events;
  const app = num(cfg(ref, 'app'), 'instances');
  const workers = num(cfg(ref, 'workers'), 'instances');
  const cas = num(cfg(ref, 'cas'), 'nodes');
  const partitions = num(cfg(ref, 'kafka'), 'partitions');
  const head: NodeTuple[][] = [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: app }]]];
  const casCfg = { nodes: cas, replicationFactor: 3, consistency: 'quorum', partitionKey: 'fine' };
  const workersCfg = { instances: workers, size: 'large', concurrency: 200 };
  const viaQueue = (queue: NodeTuple, store: NodeTuple): Design =>
    design(
      [...head, [queue, ['cache', 'redis', { memoryGB: 8, replicas: 1 }]], [['workers', 'worker', workersCfg]], [store]],
      [
        ['client', 'lb'],
        ['lb', 'app'],
        ['app', 'queue', { timeoutMs: 500 }],
        ['app', 'cache', { timeoutMs: 100 }],
        ['app', 'store', { timeoutMs: 1000 }],
        ['queue', 'workers'],
        ['workers', 'store', { timeoutMs: 1000, retries: 2 }],
      ],
      obs,
    );
  const pgShards = Math.max(1, Math.ceil(events / (6000 * 0.5 * p.h)));
  const alternatives: AlternativeDesign[] = [
    {
      id: 'direct',
      title: 'Write events straight to Cassandra',
      idea: 'No log in between: app servers write each event to Cassandra before answering.',
      design: design(
        [...head, [['cache', 'redis', { memoryGB: 8, replicas: 1 }], ['cas', 'cassandra', casCfg]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'cas', { timeoutMs: 1000 }]],
        obs,
      ),
      pros: ['Fewer moving parts: no Kafka, no workers', 'Events are queryable as soon as the request returns'],
      cons: ['No buffer: a burst or a slow node reaches clients as timeouts and errors', 'Every write waits for a quorum of replicas', 'Replaying or reprocessing events needs a separate export'],
      whenToChoose: 'Moderate, steady write rates where the store has plenty of headroom.',
    },
    {
      id: 'sqs',
      title: 'SQS instead of Kafka',
      idea: 'A managed queue buffers events; workers pull and write them to Cassandra.',
      design: viaQueue(['queue', 'sqs'], ['store', 'cassandra', casCfg]),
      pros: ['Nothing to size or operate: no brokers or partitions', 'Per-message retries and a dead-letter queue built in'],
      cons: [`Billed per request: ~3 requests per event (send, receive, delete) at ${n(events / 3)}/s average is ~${usd((events / 3) * 3 * 2.628 * 0.4)}/month unless you batch`, 'No replay: a consumed message is gone', 'No ordering per key on standard queues'],
      whenToChoose: 'Lower volumes, or work items (jobs) rather than an event stream that several consumers read.',
    },
    {
      id: 'dynamodb',
      title: 'DynamoDB instead of Cassandra',
      idea: 'Keep Kafka and the workers, but write events into DynamoDB on-demand.',
      design: viaQueue(['queue', 'kafka', { brokers: 3, partitions, partitionKey: 'fine' }], ['store', 'dynamodb', { partitionKey: 'fine' }]),
      pros: ['No nodes, repairs or compactions to run', 'Scales writes per partition automatically'],
      cons: ['$0.625 per million writes: a steady stream of small writes is the most expensive way to use it', 'Items are capped at 400 KB', 'Time-range queries need a careful key design'],
      whenToChoose: 'Spiky or low-volume ingestion, or a team that cannot operate Cassandra.',
    },
    {
      id: 'postgres',
      title: 'Sharded Postgres as the event store',
      idea: `Kafka and workers as in the reference, writing into ${pgShards} large Postgres shard${pgShards > 1 ? 's' : ''} partitioned by device or user id.`,
      design: viaQueue(['queue', 'kafka', { brokers: 3, partitions, partitionKey: 'fine' }], ['store', 'postgres', { size: 'large', shards: pgShards, partitionKey: 'fine', standby: true, pooler: true }]),
      pros: ['SQL for reports and ad-hoc questions', 'A familiar tool for most teams'],
      cons: ['B-tree indexes make every insert a random write; LSM stores like Cassandra append instead', 'Each shard needs a standby to survive failures', 'Resharding later is a project of its own'],
      whenToChoose: 'When the events also need joins or transactions with other data, at moderate volume.',
    },
  ];
  return {
    walkthrough: [
      `Peak is ${n(p.peakRps)} req/s: ${n(events)} events/s written and ${n(queries)} report queries/s. It is write-heavy, so the questions are where to buffer and which store grows its write capacity with nodes.`,
      `App tier: each event costs ~0.5 CPU units to validate and publish, each query ~1. ${app} medium instances handle it at about ${headroom(p)}.`,
      `Kafka takes the events. Clients get an answer as soon as the event is durable in the log, and a burst queues up instead of failing. ${partitions} partitions let up to ${partitions} consumers read in parallel.`,
      `${workers} large workers drain Kafka. Writing ${n(events)} events/s, with retries, takes ~${n(events * 1.5)} units/s; the extra capacity drains the backlog after a burst within the 60 s delay limit.`,
      `Cassandra stores the events: ${cas} nodes with replication factor 3 and QUORUM writes. Each event is written 3 times, so ~${n(events * 3)} replica writes/s spread over ${cas} nodes. Partitioning by a fine key (device + day) stops one hot sender from overloading a node.`,
      costStep(refCost, budget, 'Cassandra nodes and workers are the largest lines.'),
    ],
    nodeNotes: {
      lb: `Spreads ${n(p.peakRps)} req/s over ${app} app instances.`,
      app: `${app} medium instances: validate each event, publish it to Kafka and answer. Report queries read through Redis.`,
      kafka: `3 brokers, ${partitions} partitions keyed by a fine key. The durable buffer that turns a burst into lag instead of errors.`,
      cache: 'Redis caches the report queries, so they do not compete with the event writes in Cassandra.',
      workers: `${workers} large workers with 200 concurrent writes each. They retry failed writes; Kafka offsets make the processing at-least-once.`,
      cas: `${cas} nodes, RF 3, QUORUM. An LSM store: writes are appended in memory and to a commit log, which is why it absorbs write-heavy load cheaply.`,
    },
    alternatives,
    facts: INGEST_FACTS,
  };
}

function media(p: Params, ref: Design, refCost: number, budget: number): SolutionGuide {
  const asset = p.types.find((t) => t.id === 'asset');
  const assetKB = asset?.respKB ?? 500;
  const app = num(cfg(ref, 'app'), 'instances');
  const db = cfg(ref, 'db');
  const assetsPerSec = p.peakRps * 0.6;
  const gbps = (assetsPerSec * assetKB * 8) / 1e6;
  const back: NodeTuple[][] = [
    [['storage', 'objectStorage'], ['app', 'appServer', { instances: app }]],
    [['cache', 'redis', { memoryGB: 16, replicas: 1 }], ['db', 'postgres', db]],
  ];
  const backEdges: EdgeTuple[] = [['lb', 'app'], ['app', 'storage', { timeoutMs: 3000 }], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]];
  const appForBytes = Math.max(app, Math.ceil(gbps / 10 / 0.6));
  const alternatives: AlternativeDesign[] = [
    {
      id: 'no-shield',
      title: 'The same CDN without an origin shield',
      idea: 'Every edge location fetches its own misses from the bucket.',
      design: design(
        [[['client', 'client']], [['cdn', 'cdn', { hitRatio: 0.95 }], ['lb', 'loadBalancer']], ...back],
        [['client', 'cdn'], ['client', 'lb'], ['cdn', 'storage'], ...backEdges],
        obs,
      ),
      pros: ['$200/month cheaper', 'One less cache layer to reason about'],
      cons: ['About 4× more origin requests, all at once after a purge or a new release', 'Higher origin egress and request cost'],
      whenToChoose: 'Small catalogs, or users concentrated near a few edge locations.',
    },
    {
      id: 'bucket',
      title: 'Serve media straight from the bucket',
      idea: 'No CDN: clients download media from object storage and pages from the app tier.',
      design: design([[['client', 'client']], [['lb', 'loadBalancer']], ...back], [['client', 'lb'], ['client', 'storage'], ...backEdges], obs),
      pros: ['Simplest setup: no CDN configuration or invalidation', 'Object storage scales to the request rate on its own'],
      cons: ['Every byte is billed as internet egress from the bucket ($0.09/GB first tier)', 'Users far from the region pay the full round trip on every request', 'A flash crowd hits the origin directly'],
      whenToChoose: 'Internal tools or tiny traffic where latency and bandwidth do not matter.',
    },
    {
      id: 'app-proxy',
      title: 'Stream media through the app servers',
      idea: `App servers read each file from the bucket and send it to the user: ${gbps.toFixed(1)} Gbps at peak, so ~${appForBytes} instances just for network.`,
      design: design(
        [[['client', 'client']], [['lb', 'loadBalancer']], [['storage', 'objectStorage'], ['app', 'appServer', { instances: appForBytes }]], [['cache', 'redis', { memoryGB: 16, replicas: 1 }], ['db', 'postgres', db]]],
        [['client', 'lb'], ...backEdges],
        obs,
      ),
      pros: ['Full control: auth checks, watermarking, per-user logic on every download'],
      cons: ['App servers become a bandwidth tier: NICs, not CPU, decide how many you need', 'Internet egress from servers is billed at the cloud rate', 'Every download holds a server connection open'],
      whenToChoose: 'Almost never for public media. Use signed CDN URLs for access control instead.',
    },
  ];
  return {
    walkthrough: [
      `Peak is ${n(p.peakRps)} req/s: ~${n(assetsPerSec)} media downloads/s of ~${n(assetKB)} KB, ~${n(p.peakRps * 0.35)} page reads/s and ~${n(p.peakRps * 0.05)} uploads/s.`,
      `Media is ${gbps.toFixed(1)} Gbps at peak. Bandwidth, not CPU, is the problem: bytes should not flow through app servers at all.`,
      'A CDN serves media from edges close to users with a ~95% hit ratio. An origin shield collapses the misses from every edge into one request to the bucket.',
      'Object storage is the origin. Transfer from S3 to CloudFront is free, and the bucket handles any request rate without servers.',
      `The dynamic part (pages and uploads) is a normal web app: ${app} app instances, Redis for page reads and Postgres for metadata with a standby and a read replica.`,
      costStep(refCost, budget, 'CDN bandwidth is by far the largest line: at this scale the bill is mostly bytes.'),
    ],
    nodeNotes: {
      cdn: 'Caches media at the edge (95% hit ratio) with an origin shield in front of the bucket. Most of the monthly bill is its bandwidth.',
      lb: 'Entry point for pages and uploads only; media never touches it.',
      storage: 'The origin and the system of record for every file. Uploads land here.',
      app: `${app} medium instances for pages, metadata and upload handling.`,
      cache: 'Caches page reads so Postgres only sees misses and writes.',
      db: 'Metadata (titles, owners, file keys) with a standby and a read replica.',
    },
    alternatives,
    facts: MEDIA_FACTS,
  };
}

function search(p: Params, ref: Design, refCost: number, budget: number): SolutionGuide {
  const searches = p.peakRps * p.types[0].share;
  const items = p.peakRps * p.types[1].share;
  const app = num(cfg(ref, 'app'), 'instances');
  const es = num(cfg(ref, 'es'), 'dataNodes');
  const esSize = String(cfg(ref, 'es').size ?? 'large');
  const db = cfg(ref, 'db');
  const replicas = num(db, 'readReplicas');
  const head: NodeTuple[][] = [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: app }]]];
  const cacheNode: NodeTuple = ['cache', 'redis', { memoryGB: p.workingSetGB, replicas: 1, coalescing: true }];
  const dbNode: NodeTuple = ['db', 'postgres', db];
  const edges = (withEs: boolean): EdgeTuple[] => [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }], ...(withEs ? [['app', 'es', { timeoutMs: 1000 }] as EdgeTuple] : [])];
  const scanReplicas = Math.min(15, Math.max(2, Math.ceil((searches * 25) / (40_000 * 0.6))));
  const alternatives: AlternativeDesign[] = [
    {
      id: 'sql-search',
      title: 'Search with SQL (LIKE / full-text in Postgres)',
      idea: `No search engine: XLarge Postgres with ${scanReplicas} read replicas answers every query by scanning (~25 row reads each).`,
      design: design([...head, [cacheNode, ['db', 'postgres', { size: 'xlarge', standby: true, readReplicas: scanReplicas, pooler: true }]]], edges(false), obs),
      pros: ['One database, always consistent', 'Fine for small catalogs and simple filters'],
      cons: [`${n(searches)} searches/s × ~25 row reads is ${n(searches * 25)} reads/s: replicas multiply fast`, 'No relevance ranking, typo tolerance or facets without extensions'],
      whenToChoose: 'Small catalogs (thousands of items) or exact-match filters.',
    },
    {
      id: 'no-replicas',
      title: 'Search cluster without shard replicas',
      idea: `The same ${es} search nodes, but every shard exists only once.`,
      design: design([...head, [cacheNode, dbNode, ['es', 'elasticsearch', { dataNodes: es, size: esSize, replicas: 0 }]]], edges(true), obs),
      pros: ['Indexing is cheaper: each document is written once', 'Same node count and cost'],
      cons: ['When a node dies, its shards are unsearchable until it returns or is rebuilt from the database', 'Search capacity drops with the node'],
      whenToChoose: 'Indexes you can rebuild quickly and can afford to lose briefly.',
    },
    {
      id: 'other-size',
      title: esSize === 'large' ? 'More, smaller search nodes' : 'Fewer, larger search nodes',
      idea: esSize === 'large' ? `${es * 2} medium search nodes instead of ${es} large ones.` : `3 large search nodes instead of ${es} medium ones.`,
      design: design([...head, [cacheNode, dbNode, ['es', 'elasticsearch', esSize === 'large' ? { dataNodes: es * 2, size: 'medium', replicas: 1 } : { dataNodes: 3, size: 'large', replicas: 1 }]]], edges(true), obs),
      pros: esSize === 'large' ? ['Losing one node removes a smaller share of capacity', 'Finer-grained scaling'] : ['More headroom for growth', 'Fewer, bigger machines to run'],
      cons: esSize === 'large' ? ['A medium node serves less than half of a large one, so you may need more than twice as many', 'More nodes to patch and monitor'] : ['Paying for capacity the traffic does not need yet', 'Each node loss removes a bigger share'],
      whenToChoose: esSize === 'large' ? 'When failure blast radius matters more than per-node efficiency.' : 'When traffic is about to grow and resharding later is costly.',
    },
  ];
  return {
    walkthrough: [
      `Peak is ${n(p.peakRps)} req/s: ${n(searches)} full-text searches/s, ${n(items)} item-page reads/s and ${n(p.peakRps * 0.03)} updates/s.`,
      `A search in Postgres (LIKE '%term%') reads ~25 rows per query: ${n(searches * 25)} row reads/s. An inverted index maps each word straight to the items that contain it.`,
      `Elasticsearch: a ${esSize} data node serves ~${esSize === 'large' ? '2,000' : '900'} searches/s, so ${es} nodes keep the cluster near 50% at peak. One replica per shard keeps every shard searchable when a node dies.`,
      `Item pages are cacheable: Redis (${p.workingSetGB} GB, the hot set) absorbs ~85% of them; Postgres with ${replicas} read replica${replicas > 1 ? 's' : ''} serves the misses and stays the source of truth.`,
      `Updates go to Postgres first, then to the index (and invalidate the cache). ${app} app instances run the API at about ${headroom(p)}.`,
      costStep(refCost, budget, 'The search cluster and internet egress are the largest lines.'),
    ],
    nodeNotes: {
      lb: `Spreads ${n(p.peakRps)} req/s over ${app} app instances.`,
      app: `${app} stateless instances: searches go to the index, item pages to the cache, updates to Postgres and then the index.`,
      cache: `${p.workingSetGB} GB Redis with a replica for item pages; coalescing protects Postgres from a stampede on a hot item.`,
      db: `Large Postgres with a standby and ${replicas} read replica${replicas > 1 ? 's' : ''}: the system of record. The index can always be rebuilt from it.`,
      es: `${es} ${esSize} search nodes with one replica per shard: queries spread over all copies, and a dead node costs capacity, not data.`,
    },
    alternatives,
    facts: SEARCH_FACTS,
  };
}

function jobs(p: Params, ref: Design, refCost: number, budget: number): SolutionGuide {
  const submits = p.peakRps * p.types[0].share;
  const statuses = p.peakRps - submits;
  const pc = p.types[0].processingCost ?? 1;
  const app = num(cfg(ref, 'app'), 'instances');
  const workers = num(cfg(ref, 'workers'), 'instances');
  const partitions = num(cfg(ref, 'queue'), 'partitions');
  const head: NodeTuple[][] = [[['client', 'client']], [['lb', 'loadBalancer']]];
  const dbCfg = cfg(ref, 'db');
  const queued = (queue: NodeTuple, workerCfg: Config, appInstances = app): Design =>
    design(
      [...head, [['app', 'appServer', { instances: appInstances }]], [queue, ['cache', 'redis', { memoryGB: 4, replicas: 1 }]], [['workers', 'worker', workerCfg]], [['db', 'postgres', dbCfg]]],
      [['client', 'lb'], ['lb', 'app'], ['app', 'queue', { timeoutMs: 500 }], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }], ['queue', 'workers'], ['workers', 'db', { timeoutMs: 1000, retries: 2 }]],
      obs,
    );
  const kafka: NodeTuple = ['queue', 'kafka', { partitions, partitionKey: 'fine' }];
  const syncApp = Math.max(app, Math.ceil((submits * pc + statuses) / (6000 * 0.6 * p.h)));
  const alternatives: AlternativeDesign[] = [
    {
      id: 'inline',
      title: 'Do the work in the request',
      idea: `No queue or workers: ${syncApp} large app servers process each job while the client waits.`,
      design: design(
        [...head, [['app', 'appServer', { instances: syncApp, size: 'large' }]], [['cache', 'redis', { memoryGB: 4, replicas: 1 }], ['db', 'postgres', dbCfg]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        obs,
      ),
      pros: ['Simplest code path', 'The client gets the result in the response'],
      cons: ['Nothing runs the heavy background step, so jobs are never finished: here, as in production, the work needs a worker pool', 'Request latency would include the whole job, and a burst would queue inside the web tier and time out'],
      whenToChoose: 'Jobs that take milliseconds, not seconds.',
    },
    {
      id: 'sqs',
      title: 'SQS instead of Kafka',
      idea: 'A managed queue with competing consumers.',
      design: queued(['queue', 'sqs'], { instances: workers, size: 'large', concurrency: 200 }),
      pros: ['Nothing to size: no brokers or partitions', 'Per-message visibility timeout, retries and a dead-letter queue: a natural fit for jobs'],
      cons: [`~3 requests per job at ${n(submits / 3)} jobs/s average is ~${usd((submits / 3) * 3 * 2.628 * 0.4)}/month in request fees unless you batch`, 'No replay of past jobs'],
      whenToChoose: 'Most job queues: per-job acknowledgement matters more than replay.',
    },
    {
      id: 'medium-workers',
      title: 'Twice as many medium workers',
      idea: `${workers * 2} medium workers instead of ${workers} large ones: the same CPU in smaller pieces.`,
      design: queued(kafka, { instances: workers * 2, size: 'medium', concurrency: 200 }),
      pros: ['Losing one worker removes a smaller share of capacity', 'Finer steps when scaling'],
      cons: ['Same price for the same CPU', 'More instances, each opening its own database connections'],
      whenToChoose: 'When jobs are uneven and a single slow job should block less capacity.',
    },
    {
      id: 'autoscale',
      title: 'Autoscale the worker pool',
      idea: `Start with ${Math.max(2, Math.ceil(workers / 2))} large workers and let the pool grow with the backlog (up to ${workers * 2}).`,
      design: queued(kafka, { instances: Math.max(2, Math.ceil(workers / 2)), size: 'large', concurrency: 200, autoscale: true, maxInstances: workers * 2 }),
      pros: ['Pays for the average, not the peak (billed at the average instance count)', 'Follows daily cycles automatically'],
      cons: ['New workers take tens of seconds to start, so a burst is first absorbed by the backlog', 'Needs a queue-depth or lag metric to scale on'],
      whenToChoose: 'Uneven daily load with a delay budget of minutes, which is most background work.',
    },
  ];
  return {
    walkthrough: [
      `Peak is ${n(p.peakRps)} req/s: ${n(submits)} job submissions/s and ${n(statuses)} status checks/s. Each job costs about ${pc}× a normal request in CPU.`,
      `That is ${n(submits * pc)} CPU units/s of processing. Doing it inside web requests would make every request as slow as a job and every burst a timeout.`,
      `So the API only validates the job, appends it to Kafka (${partitions} partitions) and answers. The brief allows 2 minutes until a job finishes.`,
      `Workers: a large worker gives ~6,000 units/s, so ${workers} large workers keep the pool near ${headroom(p)} at peak; the spare capacity drains a burst's backlog well inside the 2 minutes.`,
      `Status checks are cached in Redis; Postgres stores each job and its result. ${app} app instances handle the API at about ${headroom(p)}.`,
      costStep(refCost, budget, 'The worker pool is the largest line: you are paying for the processing.'),
    ],
    nodeNotes: {
      lb: `Spreads ${n(p.peakRps)} req/s over ${app} app instances.`,
      app: `${app} instances: validate, enqueue and answer "accepted"; serve status checks from Redis.`,
      queue: `Kafka with ${partitions} partitions keyed by job id: the buffer that turns a burst of jobs into a short backlog.`,
      cache: 'Caches job status, so polling clients do not hit Postgres.',
      workers: `${workers} large workers, 200 jobs in flight each. Sized for processing CPU, not request count.`,
      db: `Large Postgres with a standby and PgBouncer${num(dbCfg, 'shards') > 1 ? `, ${num(dbCfg, 'shards')} shards keyed by job id` : ''}: jobs, their state and results.`,
    },
    alternatives,
    facts: JOBS_FACTS,
  };
}

const SEARCH_FACTS: Fact[] = [
  { text: 'An inverted index maps every term to the list of documents that contain it, so a search reads a few posting lists instead of scanning every row. Lucene, behind Elasticsearch and OpenSearch, is built on it.', source: 'Apache Lucene documentation' },
  { text: 'Elastic recommends keeping shards between about 10 GB and 50 GB; too many small shards waste memory and slow searches down.', source: 'Elastic docs, Size your shards' },
  { text: 'Elasticsearch is "near real-time": new documents become searchable at the next refresh, every 1 second by default.', source: 'Elasticsearch reference, refresh API' },
  { text: 'BM25 has been Elasticsearch\'s default relevance scoring since version 5.0: rare terms count more, and repeating a term has diminishing returns.' },
];

const JOBS_FACTS: Fact[] = [
  { text: 'An SQS message that is received but not deleted becomes visible again after its visibility timeout, so a crashed worker\'s job is retried by another one. Jobs must therefore be idempotent.', source: 'Amazon SQS documentation' },
  { text: 'Sidekiq, Celery and similar job frameworks all follow the same pattern: the web process enqueues, a separate worker pool processes, and a broker (Redis, RabbitMQ, SQS) sits in between.' },
  { text: 'Little\'s law sizes a worker pool: jobs in progress = arrival rate × processing time. 500 jobs/s that take 2 s each need 1,000 in flight.', source: 'John Little, A Proof for the Queuing Formula L = λW (1961)' },
  { text: 'Kubernetes KEDA scales deployments on queue length or consumer lag (Kafka, SQS, RabbitMQ), including down to zero when the queue is empty.', source: 'KEDA documentation' },
];

const READ_FACTS: Fact[] = [
  { text: 'Reading 1 MB sequentially from memory takes ~0.25 ms; a round trip inside one data center ~0.5 ms; a packet from California to the Netherlands and back ~150 ms. A cache hit wins by orders of magnitude.', source: 'Jeff Dean, Latency numbers every programmer should know' },
  { text: 'Facebook serves billions of cache requests per second from memcached and invented "leases" to stop thundering herds and stale sets.', source: 'Scaling Memcache at Facebook, NSDI 2013' },
  { text: 'Postgres starts with max_connections = 100, and every connection is a separate server process. That is why large fleets put PgBouncer in front.', source: 'PostgreSQL documentation' },
  { text: 'DynamoDB peaked at 126 million requests per second during Amazon Prime Day 2023.', source: 'AWS News Blog, Prime Day 2023' },
];

const INGEST_FACTS: Fact[] = [
  { text: 'LinkedIn, where Kafka was created, reported handling over 7 trillion messages a day in 2019.', source: 'LinkedIn Engineering blog, 2019' },
  { text: 'Cassandra and other LSM-tree stores turn random writes into sequential ones: a write goes to a commit log and an in-memory table, then is flushed to immutable SSTables that are merged later (compaction).', source: "O'Neil et al., The Log-Structured Merge-Tree, 1996" },
  { text: 'Discord moved its message store from 177 Cassandra nodes to 72 ScyllaDB nodes in 2022, and p99 read latency fell from 40–125 ms to about 15 ms.', source: 'Discord blog, How Discord Stores Trillions of Messages, 2023' },
  { text: 'An SQS standard queue bills $0.40 per million requests, and each 64 KB chunk of a message counts as one request. Batching up to 10 messages per call is the biggest saving.', source: 'Amazon SQS pricing' },
];

const MEDIA_FACTS: Fact[] = [
  { text: 'Netflix serves its video from Open Connect appliances it places inside internet providers\' networks; AWS runs the control plane (browsing, sign-in, recommendations).', source: 'Netflix Open Connect overview' },
  { text: 'S3 supports at least 3,500 PUT/COPY/POST/DELETE and 5,500 GET/HEAD requests per second per partitioned prefix, and scales by adding prefixes.', source: 'Amazon S3 performance guidelines' },
  { text: 'Data transfer from S3 to CloudFront is free, so a bucket behind a CDN pays only for storage, requests and the CDN\'s own bandwidth.', source: 'Amazon CloudFront pricing' },
  { text: 'YouTube said in 2019 that more than 500 hours of video are uploaded every minute.', source: 'YouTube press, 2019' },
];
