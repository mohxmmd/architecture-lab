import { design, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const obs = { metrics: true, alerting: true };
const players: NodeTuple = ['client', 'client', {}, 'Players'];
const variant = (opts: { local?: boolean; redisReplicas?: number; db?: NodeTuple }) =>
  design(
    [
      [players],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 8, localCache: opts.local ?? true }]],
      [['cache', 'redis', { memoryGB: 8, replicas: opts.redisReplicas ?? 1, coalescing: true }], opts.db ?? ['db', 'postgres', { size: 'large', readReplicas: 2 }]],
    ],
    [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
    obs,
  );

export const leaderboardSolution: SolutionGuide = {
  walkthrough: [
    'Peak is 20K req/s: ~12K top-100 reads (all for the same list), ~5K rank lookups and ~3K score submissions per second.',
    'In SQL, the top 100 is a sort and "my rank" is a COUNT over millions of rows. Even with indexes, that is several database operations per request: far more than any database tier at this price can serve 17K times a second.',
    'A Redis sorted set keeps every player ordered by score: ZADD updates a score, ZREVRANGE returns the top 100 and ZREVRANK returns a rank, each in O(log n). 50 million players fit in ~5 GB.',
    'Postgres stays the durable record of every score (for anti-cheat reviews). It takes ~3K writes/s, well within a large primary.',
    'The incident takes the Redis node away. A replica is promoted in ~10 s; for those seconds the reads fall through. A local copy of the top 100 in every app server absorbs the hottest key, and two Postgres read replicas carry the rank lookups.',
    'Eight medium app instances at ~90% CPU; ~$5.2K/month against $6.5K. Egress and the database copies are the largest lines.',
  ],
  nodeNotes: {
    lb: 'Spreads 20K req/s over 8 app instances.',
    app: '8 medium instances with an in-process cache: the top 100 is the same for everyone, so each server keeps a copy that is at most a second old.',
    cache: 'Redis holding the sorted set (8 GB for 50M players) with a replica, so a node loss is a ~10 s failover instead of an outage.',
    db: 'Large Postgres with two read replicas: the durable score history, and the fallback for rank lookups while Redis fails over.',
  },
  alternatives: [
    {
      id: 'sql',
      title: 'Rank with SQL queries',
      idea: 'No Redis: ORDER BY score LIMIT 100 and COUNT(*) WHERE score > mine, on a large primary with two replicas.',
      design: design(
        [[players], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 8 }]], [['db', 'postgres', { size: 'large', readReplicas: 2 }]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }]],
      ),
      expect: 'fail',
      pros: ['One system, always consistent', 'Fine for a few hundred players or a few requests per second'],
      cons: ['Every read recomputes the ranking: only ~29% of requests succeed at peak', 'App threads pile up waiting on the database'],
      whenToChoose: 'Small games, or rankings computed once a day by a batch job.',
    },
    {
      id: 'no-replica',
      title: 'Redis without a replica',
      idea: 'The reference, but the sorted set lives on a single Redis node.',
      design: variant({ redisReplicas: 0 }),
      expect: 'pass',
      pros: ['~$100/month cheaper', 'Passes here: the local caches and two database replicas carry the reads for the whole 40 s outage'],
      cons: ['The database replicas become the only safety net: with one replica instead of two, the same design drops to ~84% success', 'After the node returns, a 50M-member sorted set must be rebuilt from Postgres, which takes minutes'],
      whenToChoose: 'When the fallback path is sized for a full cache outage and a slow rebuild is acceptable.',
    },
    {
      id: 'no-local',
      title: 'Redis replica, no local cache',
      idea: 'A Redis replica and two database replicas, but no in-process copy of the top 100.',
      design: variant({ local: false }),
      expect: 'fail',
      pros: ['Every server always shows the latest top 100', 'Same cost as the reference'],
      cons: ['During the 10 s failover, all 12K top-100 reads per second hit Postgres: ~96% success, short of 99.9%'],
      whenToChoose: 'When the hot list must never be even a second stale.',
    },
    {
      id: 'more-replicas',
      title: 'More database replicas instead of a local cache',
      idea: 'Try to carry the failover with a third Postgres read replica.',
      design: design(
        [[players], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 8 }]], [['cache', 'redis', { memoryGB: 8, replicas: 1, coalescing: true }], ['db', 'postgres', { size: 'large', readReplicas: 3 }]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        obs,
      ),
      expect: 'fail',
      pros: ['More read capacity for every other query too'],
      cons: ['~$6K/month and still ~97% success: computing rankings is so expensive that a few replicas cannot replace a cached answer', 'Replicas lag behind the primary'],
      whenToChoose: 'When the fallback queries are cheap, which rankings are not.',
    },
    {
      id: 'bigger-db',
      title: 'One bigger replica instead of two',
      idea: 'An XLarge Postgres with one read replica behind the same Redis and local cache.',
      design: variant({ db: ['db', 'postgres', { size: 'xlarge', readReplicas: 1 }] }),
      expect: 'pass',
      pros: ['Also survives the failover', 'More headroom on the primary for score writes'],
      cons: ['Costs more than two large replicas', 'Fewer copies: losing one machine removes half the fallback capacity'],
      whenToChoose: 'When writes, not reads, are what the database is short of.',
    },
  ],
  facts: [
    { text: 'Redis sorted sets are implemented with a skip list plus a hash table, so adding a member, finding its rank and reading a range all take O(log n).', source: 'Redis documentation, Sorted sets' },
    { text: 'ZREVRANGE (or ZRANGE … REV since Redis 6.2) returns the top N members in score order, and ZREVRANK returns one member\'s position: the two leaderboard queries in single commands.', source: 'Redis documentation' },
    { text: 'Redis Sentinel or Redis Cluster promotes a replica when a primary fails. Detection plus election typically takes several seconds, which is why clients need a fallback for that window.', source: 'Redis documentation, High availability with Sentinel' },
    { text: 'Many large games show exact ranks only near the top and a percentile ("top 5%") for everyone else, because an exact rank for millions of players is costly and changes every second.' },
  ],
};
