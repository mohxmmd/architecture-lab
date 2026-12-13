import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const obs = { metrics: true, alerting: true };
const fans: NodeTuple = ['client', 'client', {}, 'Fans'];
const cache: NodeTuple = ['cache', 'redis', { replicas: 1, memoryGB: 8, coalescing: true, partitionKey: 'fine' }];
const kafka: NodeTuple = ['queue', 'kafka', { partitions: 12, partitionKey: 'fine' }];
const base: EdgeTuple[] = [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'queue', { timeoutMs: 500 }], ['app', 'db', { timeoutMs: 1000 }], ['queue', 'workers'], ['workers', 'db', { timeoutMs: 1000, retries: 2 }]];

/** The reference layout with an optional coordination service for locks and a different app tier or database. */
const variant = (opts: { coord?: NodeTuple; app?: number; db?: NodeTuple }) =>
  design(
    [[fans], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: opts.app ?? 24 }]], [cache, kafka, ...(opts.coord ? [opts.coord] : [])], [['workers', 'worker', { instances: 4 }]], [opts.db ?? ['db', 'postgres', { size: 'large', standby: true, pooler: true }]]],
    [...base, ...(opts.coord ? [['app', 'coord', { timeoutMs: 500 }] as EdgeTuple] : [])],
    obs,
  );

export const ticketingSolution: SolutionGuide = {
  walkthrough: [
    'Peak is 40K req/s from the first seconds: ~30K seat-map reads, ~8K seat holds and ~2K checkouts per second.',
    'Each hold takes a lock on the seat, checks it is free and records the hold: 8K holds/s means ~16K lock operations per second.',
    'A coordination service (etcd, ZooKeeper) commits a few thousand to ~15K writes/s, and more nodes make each commit slower. Redis does 100K+ simple operations per shard, and a key with a timeout (SET NX PX) is exactly a seat hold that expires on its own.',
    'Seat maps are cacheable for a second, so Redis also serves the ~30K reads/s; coalescing keeps a hot section from stampeding Postgres.',
    'Checkout goes through Kafka: the fan already holds the seat, so confirming it within a minute is fine, and four workers write orders at a steady pace.',
    '24 medium app instances run at ~60% CPU. With the default pool of 20, that is 480 connections plus the workers\', over Postgres\'s 500: PgBouncer multiplexes them onto a few real connections.',
    'Total ≈ $7.5K/month against $9.5K. The database keeps a unique constraint on (event, seat) as the final guard, whatever the lock does.',
  ],
  nodeNotes: {
    lb: 'Spreads 40K req/s over 24 app instances.',
    app: 'Serves seat maps from Redis, takes seat locks in Redis and publishes checkouts to Kafka. 24 medium instances at ~60% CPU.',
    cache: 'Two jobs: the seat-map cache, and the seat holds themselves (a key per seat with a 10-minute expiry). Keyed by seat, so one popular section does not land on one shard.',
    queue: 'Kafka with 12 partitions keyed by order id: checkouts wait here instead of in front of the database.',
    workers: 'Four workers confirm checkouts: write the order, mark the seat sold, retry on timeouts.',
    db: 'Large Postgres with a standby and PgBouncer. It stores sold seats and orders, with a unique constraint per seat.',
  },
  alternatives: [
    {
      id: 'zookeeper',
      title: 'Seat locks in a coordination service',
      idea: 'The reference, but locks go to a 3-node etcd/ZooKeeper ensemble, the textbook "distributed lock" answer.',
      design: variant({ coord: ['coord', 'zookeeper', { nodes: 3 }] }),
      expect: 'fail',
      pros: ['Consensus-backed locks survive any single node failure without ever granting a lock twice', 'Fencing tokens come built in (zxid / revision)'],
      cons: ['16K lock operations per second is twice what the ensemble commits: it runs at 200% and only ~72% of requests succeed', 'p99 for holds rises to ~590 ms'],
      whenToChoose: 'Low-rate, high-stakes coordination: leader election, configuration, a lock taken a few times per second.',
    },
    {
      id: 'zookeeper-5',
      title: 'A bigger ensemble: 5 large nodes',
      idea: 'Try to fix the lock service by adding nodes and making them larger.',
      design: variant({ coord: ['coord', 'zookeeper', { nodes: 5, size: 'large' }] }),
      expect: 'fail',
      pros: ['Survives two node failures instead of one'],
      cons: ['Every write still goes through one leader and needs a majority: more nodes make commits slower, not faster', 'Still ~74% success at peak'],
      whenToChoose: 'When you need more fault tolerance for a low write rate, never for more throughput.',
    },
    {
      id: 'db-locks',
      title: 'Row locks in the database',
      idea: 'No Redis: SELECT … FOR UPDATE on the seat row, with an XLarge primary and two replicas to carry the load.',
      design: design(
        [[fans], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 24 }]], [kafka, ['db', 'postgres', { size: 'xlarge', standby: true, readReplicas: 2 }]], [['workers', 'worker', { instances: 4 }]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'queue', { timeoutMs: 500 }], ['app', 'db', { timeoutMs: 1000 }], ['queue', 'workers'], ['workers', 'db', { timeoutMs: 1000, retries: 2 }]],
        obs,
      ),
      expect: 'fail',
      pros: ['One system of record: the lock and the data can never disagree', 'Transactions make "check free, then hold" atomic'],
      cons: ['Seat maps, holds and checkouts all compete for one primary: ~54% success', '~$11.6K/month, over budget, and still not enough'],
      whenToChoose: 'Hundreds of holds per second, not thousands: most ticket sales outside the biggest on-sales.',
    },
    {
      id: 'sync-checkout',
      title: 'Synchronous checkout',
      idea: 'Redis locks as in the reference, but checkout writes to Postgres while the fan waits.',
      design: design(
        [[fans], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 24 }]], [cache, ['db', 'postgres', { size: 'large', standby: true, readReplicas: 1 }]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        obs,
      ),
      expect: 'fail',
      pros: ['The fan gets a final answer at once', 'No Kafka or workers to run (~$7.1K/month)'],
      cons: ['Checkouts meet the surge head-on: success falls to ~99.2%, under the 99.5% target'],
      whenToChoose: 'When checkout volume is small and steady.',
    },
    {
      id: 'fewer-apps',
      title: 'Fewer app instances instead of PgBouncer',
      idea: '20 app instances so their connection pools fit under max_connections without a pooler.',
      design: variant({ app: 20, db: ['db', 'postgres', { size: 'large', standby: true }] }),
      expect: 'pass',
      pros: ['A little cheaper (~$7.2K/month)', 'One less component'],
      cons: ['App CPU at ~72% and the database at its limit during the surge: almost no headroom', 'Every future instance needs its connections counted again'],
      whenToChoose: 'When the fleet is small and stable; add PgBouncer before scaling out further.',
    },
  ],
  facts: [
    {
      text: 'In November 2022, Ticketmaster\'s Taylor Swift Eras Tour presale drew about 3.5 billion system requests, four times its previous peak, and the general sale was cancelled.',
      source: 'Ticketmaster statement, November 2022',
    },
    {
      text: 'Martin Kleppmann showed that a Redis lock with a timeout cannot by itself protect a resource: a paused client can wake up after its lease expired. The fix is a fencing token checked by the storage.',
      source: 'Martin Kleppmann, How to do distributed locking (2016)',
    },
    {
      text: 'Google\'s Chubby lock service paper says it was designed for coarse-grained locks held for hours or days, not fine-grained locks taken thousands of times per second.',
      source: 'Burrows, The Chubby lock service for loosely-coupled distributed systems, OSDI 2006',
    },
    {
      text: 'Redis\'s SET key value NX PX 600000 sets a key only if it does not exist, with a 10-minute expiry: one command that is both the lock and the hold timer.',
      source: 'Redis documentation, SET',
    },
  ],
};
