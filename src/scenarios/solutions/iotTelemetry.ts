import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const front: NodeTuple[][] = [[['client', 'client', {}, 'Smart meters']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 20 }]]];
const workers: NodeTuple = ['workers', 'worker', { instances: 18, size: 'large', concurrency: 200 }];
const cache: NodeTuple = ['cache', 'redis', { memoryGB: 24 }];
const cassandra: NodeTuple = ['cas', 'cassandra', { nodes: 10, replicationFactor: 3, consistency: 'quorum', partitionKey: 'fine' }];
/** Readings go through a buffer (`queue`) to workers that write to `store`; dashboards read the store through Redis. */
const buffered = (queue: NodeTuple, store: NodeTuple) =>
  design(
    [...front, [queue, cache], [workers], [store]],
    [
      ['client', 'lb'],
      ['lb', 'app'],
      ['app', queue[0], { timeoutMs: 500 }],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', store[0], { timeoutMs: 1000 }],
      [queue[0], 'workers'],
      ['workers', store[0], { timeoutMs: 1000, retries: 2 }],
    ] as EdgeTuple[],
    { metrics: true, alerting: true },
  );
const kafka: NodeTuple = ['kafka', 'kafka', { brokers: 3, partitions: 24, replicationFactor: 3, partitionKey: 'fine' }];

export const iotTelemetrySolution: SolutionGuide = {
  walkthrough: [
    '3 million meters report every minute and sync on the hour: ~30K readings/s on average, ~60K/s at peak. 97% of requests are writes; dashboards add ~2K reads/s, always for one meter over a time range.',
    'A large Postgres primary takes roughly 6K writes/s, so 60K/s would need about 10 primaries that you shard and operate yourself. The naive design (one XLarge primary) sits at 100% and only ~9% of requests succeed.',
    'Cassandra is built for this. Writes are appended to a commit log and an in-memory table, then flushed to immutable files (an LSM tree), and the partition key spreads them over the ring. Write capacity grows with every node: 10 nodes at RF=3 run at ~87% at peak.',
    'The partition key is (device_id, day). Device-level keys spread load evenly, so no single node gets hot. The day bucket keeps each partition bounded and lets old data expire with a TTL after 13 months.',
    'Kafka sits between the API and the database. The app acknowledges a reading once Kafka has it (replicated 3 times), and workers write to Cassandra at their own pace. The firmware burst (1.7× for 30 s) becomes ~11 s of consumer lag instead of failed writes, inside the 60 s freshness target.',
    '18 large workers are fully busy at peak, and that is fine: the log holds the excess and they catch up after the burst. 24 partitions keyed by device keep each meter\'s readings in order.',
    'The total is about $13.3K/month against $14K. Cassandra ($4.5K for nodes, plus ~$0.9K of cross-AZ traffic because every write is copied to replicas in two other availability zones), the workers ($2.5K) and internet egress for dashboards ($2.3K) are the big lines; three Kafka brokers cost only $750.',
  ],
  nodeNotes: {
    lb: 'Spreads 60K small HTTPS posts per second over the app tier. Readings are tiny, so it is billed mostly on new connections and bytes (~69 LCU).',
    app: 'Authenticates the meter, validates the reading and hands it to Kafka, so it never waits on the database for writes. 20 instances run at about half their CPU at peak.',
    kafka: 'The shock absorber: a durable, replicated log that accepts bursts faster than storage can write them. Keyed by device so each meter\'s readings stay in order.',
    cache: 'Caches dashboard results (a meter\'s usage over a range) for a minute. Dashboards may lag a minute anyway, so the cache costs nothing in freshness.',
    workers: 'Consume readings from Kafka and write them to Cassandra in batches, retrying on timeouts. Their pace, not the devices\', decides the write rate.',
    cas: '10 nodes, each reading stored on 3 of them (RF=3). QUORUM writes and reads (2 of 3) survive one node down and still read your own writes. About 500 TB of raw readings over 13 months.',
  },
  alternatives: [
    {
      id: 'sharded-postgres',
      title: 'Sharded Postgres behind the same Kafka',
      idea: 'Keep Kafka and the workers, but store readings in 8 large Postgres shards keyed by device.',
      design: buffered(kafka, ['db', 'postgres', { size: 'large', shards: 8, partitionKey: 'fine', pooler: true }]),
      expect: 'fail',
      pros: ['SQL, joins and familiar tooling', 'Teams already know how to run Postgres', 'TimescaleDB on top adds time partitioning and compression'],
      cons: ['Storing ~500 TB of readings on gp3 is ~$57.5K/month on its own: ~$71K in total, five times the budget', 'At peak the shards run past their write capacity: only Kafka\'s buffer keeps up (12 s of lag)', 'No standbys, and resharding 8 primaries as fleets grow is manual work'],
      whenToChoose: 'Fewer devices, or when analysts need SQL over the raw data and the team has no wide-column experience.',
    },
    {
      id: 'no-buffer',
      title: 'Write straight to Cassandra, no Kafka',
      idea: 'Same Cassandra cluster, but the app writes every reading synchronously before it answers the meter.',
      design: design(
        [...front, [cache, cassandra]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'cas', { timeoutMs: 1000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'fail',
      pros: ['$9.7K/month: no brokers or workers', 'Readings are queryable the moment they are acknowledged', 'Fewer moving parts'],
      cons: ['Each request holds an app thread until 2 of 3 replicas confirm the write; the app tier runs at ~150% at peak and only ~43% of requests succeed', 'Nothing absorbs the firmware burst: the overflow is rejected, and meters must retry'],
      whenToChoose: 'Steady, modest write rates where the store has plenty of headroom and devices retry reliably.',
    },
    {
      id: 'sqs',
      title: 'SQS instead of Kafka',
      idea: 'A managed queue buffers readings instead of a Kafka cluster.',
      design: buffered(['q', 'sqs'], cassandra),
      expect: 'fail',
      pros: ['No brokers to run or partitions to plan', 'Scales automatically, with dead-letter queues built in'],
      cons: ['Billed per request: ~29K readings/s × send, receive and delete is ~$92K/month, seven times the budget', 'Batching 10 messages per call cuts that to ~$9K, still far more than three Kafka brokers ($750)', 'No replay and no per-device ordering in a standard queue'],
      whenToChoose: 'Low or spiky volumes (thousands of messages per second at most), where paying per message beats running brokers.',
    },
    {
      id: 'dynamodb',
      title: 'DynamoDB as the time-series store',
      idea: 'Keep Kafka and the workers, but write readings into a DynamoDB table on demand.',
      design: buffered(kafka, ['db', 'dynamodb']),
      expect: 'fail',
      pros: ['No database servers to operate', 'TTL deletes old readings for free'],
      cons: ['Storage alone is $125K/month: 500 TB at $0.25/GB', 'Writes at $0.625 per million add ~$33K/month: about $166K in total, 12× the budget', 'The table could not keep up with peak writes: lag reached 73 s, past the 60 s target'],
      whenToChoose: 'Small fleets, or when only recent data stays hot and older readings move to cheap object storage.',
    },
  ],
  facts: [
    {
      text: 'Discord moved its messages from 177 Cassandra nodes to 72 ScyllaDB nodes (a Cassandra-compatible database in C++). p99 read latency fell from 40–125 ms to about 15 ms.',
      source: 'Discord engineering blog, How Discord Stores Trillions of Messages (2023)',
    },
    {
      text: 'Cassandra\'s storage design comes from Google Bigtable: writes go to a commit log and a memtable, which is flushed to immutable SSTables that are merged later (compaction). Writes never update data in place.',
      source: 'Chang et al., Bigtable, OSDI 2006',
    },
    {
      text: 'For time series with TTLs, Cassandra has a compaction strategy that groups data by time window (TimeWindowCompactionStrategy), so whole files expire at once instead of being rewritten.',
      source: 'Apache Cassandra documentation',
    },
    {
      text: 'LinkedIn, where Kafka was created, reported running Kafka at over 7 trillion messages per day.',
      source: 'LinkedIn engineering blog (2019)',
    },
  ],
};
