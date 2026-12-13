import type { Design, NodeSpec } from '../../engine/types';
import { design } from '../builder';
import { rideSharing } from '../rideSharing';
import type { SolutionGuide } from '../schema';

/** The reference with a few settings changed. */
const variant = (patch: (n: Record<string, NodeSpec>) => void): Design => {
  const d = structuredClone(rideSharing.referenceSolution);
  patch(Object.fromEntries(d.nodes.map((n) => [n.id, n])));
  return d;
};

export const rideSharingSolution: SolutionGuide = {
  walkthrough: [
    '1 million online drivers each send a location every 4 seconds: 250,000 writes/s at peak. Rider searches ("nearby drivers") and trip creation are only ~5% of the traffic.',
    'A Postgres primary absorbs ~3K writes/s, so durable per-update writes would need ~83 primaries. That number says the store is wrong, not that you need more Postgres.',
    'A location is only useful for a few seconds and is overwritten by the next one. Keep the latest position in memory: Redis does ~100K ops/s per shard, so 5 shards carry 250K/s with headroom.',
    'History (2.2 TB/day) is still needed for billing, disputes and analytics, but not on the request path. The app appends each update to Kafka; 10 workers batch them into object storage.',
    'Partition by a fine key (a geohash cell), not by city. When a stadium empties, one city gets more than half of all updates; a city-keyed Kafka partition melts while the others idle.',
    'Postgres keeps only trips (~1% of traffic) and the data that needs transactions. 48 app instances run at ~92% CPU at peak, with pools of 4 connections each (192 total).',
    'The total is ~$12.9K/month against $15K. The load balancer is a real line here (~220 LCUs, ~$1.3K): 250K small requests/s mean many new connections and bytes.',
  ],
  nodeNotes: {
    lb: 'Two nodes in front of 48 app instances. At this request rate the ALB is billed by new connections, not by the hour.',
    app: 'Stateless handlers: write the location to Redis, append it to Kafka, answer "nearby drivers" from Redis. 48 medium instances at ~92% CPU at peak; small DB pools because few requests touch Postgres.',
    cache: 'The live map: the latest position of every driver, sharded by geohash cell over 5 shards with a replica each. Positions expire on their own if a driver goes offline.',
    kafka: 'A buffer for location history. 48 partitions keyed by fine geohash spread a stadium crowd over many partitions, so no single partition becomes the bottleneck.',
    workers: 'Consume Kafka and write large batches to object storage. Batching turns 250K tiny writes/s into a few big files per second.',
    db: 'Trips, payments and driver accounts: the data that needs transactions. A large instance keeps it at ~50% at peak; a medium one would run at ~99% and leave no headroom.',
    storage: 'Cheap, durable location history (60 TB) for billing disputes and analytics, written in batches.',
  },
  alternatives: [
    {
      id: 'city-key',
      title: 'Partition the location stream by city',
      idea: 'The reference, but Kafka partitions by city instead of by geohash cell.',
      design: variant((n) => {
        n.kafka.config.partitionKey = 'coarse';
      }),
      expect: 'fail',
      pros: ['Simple to reason about: one partition holds one city', 'Per-city ordering for free'],
      cons: ['When the concert ends, one city takes over half of all updates; its partition hits 100% and availability falls to ~52%', 'Adding partitions does not help: a single hot key always lands on one partition'],
      whenToChoose: 'Only when load per key is known to be even, which is never true for geography.',
    },
    {
      id: 'history-in-postgres',
      title: 'Write the location history straight to Postgres',
      idea: 'Drop Kafka, the workers and the bucket: the app writes every location update into Postgres as well as Redis.',
      design: design(
        [
          [['client', 'client', {}, 'Driver & rider apps']],
          [['lb', 'loadBalancer', { nodes: 2 }]],
          [['app', 'appServer', { instances: 48, dbPoolSize: 4 }]],
          [['cache', 'redis', { shards: 5, replicas: 1, memoryGB: 8, partitionKey: 'fine' }], ['db', 'postgres', { partitionKey: 'fine' }]],
        ],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'fail',
      pros: ['Fewer moving parts', '~$4K/month cheaper on paper', 'History is queryable with SQL right away'],
      cons: ['Postgres receives ~240K writes/s and runs at ~500%: almost every request fails', 'App threads pile up waiting on the database, so even Redis-only requests time out'],
      whenToChoose: 'Small fleets (a few thousand writes/s), or when history is sampled down before it is stored.',
    },
    {
      id: 'sqs',
      title: 'SQS instead of Kafka for history',
      idea: 'Use a managed queue instead of a Kafka cluster to carry the location history to the workers.',
      design: design(
        [
          [['client', 'client', {}, 'Driver & rider apps']],
          [['lb', 'loadBalancer', { nodes: 2 }]],
          [['app', 'appServer', { instances: 48, dbPoolSize: 4 }]],
          [['cache', 'redis', { shards: 5, replicas: 1, memoryGB: 8, partitionKey: 'fine' }], ['q', 'sqs']],
          [['workers', 'worker', { instances: 10, concurrency: 400 }], ['db', 'postgres', { partitionKey: 'fine' }]],
          [['storage', 'objectStorage']],
        ],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'q', { timeoutMs: 500 }], ['app', 'db', { timeoutMs: 1000 }], ['q', 'workers'], ['workers', 'storage', { timeoutMs: 5000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'fail',
      pros: ['Nothing to operate: no brokers, partitions or disks', 'Scales without planning'],
      cons: ['~105K messages/s on average × 3 requests each (send, receive, delete) is ~830 billion requests a month: ~$330K/month at $0.40 per million', 'No replay: once consumed, a message is gone'],
      whenToChoose: 'Low or bursty message rates (up to a few thousand per second), or with batching of 10 messages per request.',
    },
    {
      id: 'one-redis',
      title: 'One big Redis node for all locations',
      idea: 'A single 40 GB Redis primary instead of 5 shards: the data fits in memory easily.',
      design: variant((n) => {
        n.cache.config.shards = 1;
        n.cache.config.memoryGB = 40;
      }),
      expect: 'fail',
      pros: ['Simplest Redis setup: no cluster mode, no cross-shard queries', 'Slightly cheaper'],
      cons: ['Memory was never the limit: one Redis process runs commands on one core, ~100K ops/s', 'At 250K writes/s it saturates and availability drops to ~39%'],
      whenToChoose: 'Up to ~50K ops/s. Size Redis by operations per second first, then by memory.',
    },
    {
      id: 'cassandra',
      title: 'Cassandra instead of Postgres for trips',
      idea: 'Keep Redis and the history stream, but store trips in a 6-node Cassandra cluster (replication factor 3, QUORUM).',
      design: variant((n) => {
        n.db.kind = 'cassandra';
        n.db.config = { nodes: 6, replicationFactor: 3, consistency: 'quorum', partitionKey: 'fine' };
      }),
      expect: 'pass',
      pros: ['Write capacity grows by adding nodes; no single primary', 'Survives a node loss without failover', 'Runs at ~8% at peak, so years of growth fit'],
      cons: ['~$2K/month more than one Postgres primary', 'No multi-row transactions: charging a rider and closing a trip need careful design', 'Queries must follow the partition key'],
      whenToChoose: 'When trip writes grow past what one primary handles, or the system must run in several regions.',
    },
  ],
  facts: [
    {
      text: 'Uber built H3, a hexagonal grid over the whole planet with 16 resolutions. A hexagon has the same distance to all six neighbors, which makes "drivers within k rings" simple and fair.',
      source: "Uber Engineering, H3: Uber's Hexagonal Hierarchical Spatial Index (2018)",
    },
    { text: 'A 6-character geohash is a cell of about 1.2 km × 0.6 km; 7 characters is about 153 m × 153 m. Each extra character cuts the cell area by 32.' },
    { text: "Two points a meter apart can have completely different geohash prefixes if they sit on a cell boundary. That is why a nearby search always checks the 8 neighboring cells too." },
    { text: 'Redis has geospatial commands built in: GEOADD stores each position in a sorted set, using a 52-bit geohash as the score, and GEOSEARCH finds members within a radius.', source: 'Redis documentation' },
  ],
};
