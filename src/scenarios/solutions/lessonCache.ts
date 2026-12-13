import { design, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const scores = (cache: NodeTuple | null, db: NodeTuple[2]) =>
  design(
    [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 13 }]], cache ? [cache, ['db', 'postgres', db]] : [['db', 'postgres', db]]],
    [['client', 'lb'], ['lb', 'app'], ...(cache ? [['app', 'cache', { timeoutMs: 100 }] as [string, string, { timeoutMs: number }]] : []), ['app', 'db']],
  );

export const lessonCacheSolution: SolutionGuide = {
  walkthrough: [
    '24,000 requests/s at peak, 97% reads: ~23,300 reads/s. A large Postgres handles ~20K reads/s, so the database alone saturates and most requests fail (45.7% availability).',
    'The reads are repetitive: everyone asks for the same few live matches, and a score changes a few times a minute. A score a second or two old is fine, which makes caching allowed.',
    'Today\'s matches fit in well under 8 GB, so a 4 GB Redis node holds the hot set. Redis answers in under a millisecond and handles ~100K operations/s.',
    'With a ~90% hit ratio, only ~2,300 reads/s reach the database, so a medium Postgres is enough (~39% at peak). The cache made the database cheaper, not just faster.',
    'A Redis replica keeps the cache available if its node dies. Without it, a cache failure would send all 23K reads/s back to the database at once.',
    '13 medium app servers run at ~62% at peak, leaving room for the 1.3× burst after a late goal.',
    'Cost: ~$2,280/month against $3,000, which is less than the naive design with a large database and no cache ($2,512). The two Redis copies cost just $104.',
  ],
  nodeNotes: {
    lb: 'Spreads up to ~31K req/s (with the burst) over 13 app servers.',
    app: 'Reads the cache first, falls back to Postgres on a miss and writes the result to the cache (cache-aside). ~62% CPU at peak.',
    cache: '4 GB holds today\'s matches. One replica so a node failure does not dump all reads on the database. ~15% busy at peak: Redis has lots of headroom.',
    db: 'The source of truth for scores. It only sees cache misses and the 3% writes, so a medium instance at ~39% is enough.',
  },
  alternatives: [
    {
      id: 'bigger-db',
      title: 'A bigger database instead of a cache',
      idea: 'No cache: an XLarge Postgres serves all 23K reads/s directly.',
      design: scores(null, { size: 'xlarge' }),
      expect: 'fail',
      pros: ['It works: 100% availability, P99 84 ms', 'Always-fresh scores, no invalidation'],
      cons: ['$3,244/month, over the $3,000 budget', 'The database is at ~70% at peak, so the next traffic jump needs an even bigger, more expensive instance'],
      whenToChoose: 'When reads must never be stale (account balances) or are all different, so a cache would rarely hit.',
    },
    {
      id: 'read-replicas',
      title: 'Read replicas instead of a cache',
      idea: 'A medium primary plus two medium read replicas to share the reads.',
      design: scores(null, { size: 'medium', readReplicas: 2 }),
      expect: 'fail',
      pros: ['Scores stay fresh (replicas lag only milliseconds behind)', 'Replicas double as failover targets'],
      cons: ['Each copy is a full database: $2,907/month, and three medium instances still cannot absorb 23K reads/s', 'The database tier runs at ~109% at peak, app threads pile up waiting, and only 57.3% of requests succeed'],
      whenToChoose: 'Reads that are spread over a lot of data (searches, reports), where a cache would have a poor hit ratio.',
    },
    {
      id: 'memcached',
      title: 'Memcached instead of Redis',
      idea: 'The same cache-aside pattern with one 4 GB Memcached node.',
      design: scores(['cache', 'memcached', { shards: 1, memoryGB: 4 }], { size: 'medium' }),
      expect: 'pass',
      pros: ['Simple and multi-threaded: one node uses every core', 'Slightly cheaper ($2,232/month)'],
      cons: ['No replication: if the node dies, its cached data is gone and the database takes the full load', 'Only strings: no sorted sets, counters or pub/sub'],
      whenToChoose: 'A pure look-aside cache where losing the cache now and then is acceptable.',
    },
    {
      id: 'small-db',
      title: 'Lean on the cache: a small database',
      idea: 'Keep the replicated Redis, but shrink Postgres to a small instance.',
      design: scores(['cache', 'redis', { memoryGB: 4, replicas: 1 }], { size: 'small' }),
      expect: 'pass',
      pros: ['Cheapest design that passes: $2,108/month'],
      cons: ['The database runs at ~77% at peak and the burst costs a few failed requests (99.99% availability)', 'If the cache ever goes cold, a small database cannot carry the reads'],
      whenToChoose: 'When you trust the cache to stay warm (replicated, with protection against stampedes) and need every dollar.',
    },
  ],
  facts: [
    {
      text: 'Reading from memory takes about 100 nanoseconds, a round trip inside a data center about half a millisecond, and a disk seek about 10 milliseconds. A cache wins by turning disk work into memory work.',
      source: 'Jeff Dean, Numbers Everyone Should Know',
    },
    {
      text: 'Facebook\'s memcache tier handles billions of requests per second and holds trillions of items, mostly to keep reads away from MySQL.',
      source: 'Scaling Memcache at Facebook, NSDI 2013',
    },
    {
      text: '"There are only two hard things in Computer Science: cache invalidation and naming things." The quip is attributed to Phil Karlton, a Netscape engineer.',
    },
    {
      text: 'Redis runs commands on a single main thread, so commands never interleave and simple operations are atomic, but one very hot key is limited to what one CPU core can serve.',
      source: 'Redis documentation',
    },
  ],
};
