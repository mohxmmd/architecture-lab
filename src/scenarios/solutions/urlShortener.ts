import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const front: NodeTuple[][] = [[['client', 'client']], [['lb', 'loadBalancer']]];
const edges = (cache: string | null): EdgeTuple[] => [['client', 'lb'], ['lb', 'app'], ...(cache ? [['app', cache, { timeoutMs: 100 }] as EdgeTuple] : []), ['app', 'db', { timeoutMs: 1000 }]];

export const urlShortenerSolution: SolutionGuide = {
  walkthrough: [
    '1 billion redirects a day is ~11.6K/s on average and ~40K/s at peak. Creates are ~116/s, so 99% of the work is reads: design the read path first.',
    'One medium Postgres serves roughly 10K simple reads/s. Serving 40K/s from the database alone needs a much bigger primary plus several replicas, and that costs more than the budget allows.',
    'Redirects are ideal for caching: the code never changes after it is created, and ~20% of links get ~80% of clicks. The ~30 GB hot set fits in one 32 GB Redis node, which handles 100K+ ops/s.',
    'With an ~85–90% hit ratio, Postgres sees only a few thousand reads/s. One read replica adds headroom and a failover target.',
    'The incident is a cache stampede: a viral key expires and every concurrent miss goes to the database at once. Request coalescing (single-flight) lets one request rebuild the key while the others wait.',
    '16 medium app instances run at ~84% CPU at peak. Each has a pool of 10 database connections: 160 in total, well under Postgres\'s 500.',
    'The total is about $6.4K/month against an $8.5K budget. The largest lines are storage (9 TB of links on gp3, stored twice: ~$2.1K), internet egress (~15 TB of redirects) and the app tier.',
  ],
  nodeNotes: {
    lb: 'Spreads 40K req/s over 16 app instances and routes around a dead one. Two LB nodes so the entry point is not a single point of failure.',
    app: 'Stateless redirect handlers: look up the code in Redis, fall back to Postgres on a miss. 16 medium instances leave ~15% CPU headroom at peak.',
    cache: '32 GB holds the ~30 GB hot set. A replica keeps the cache warm if the primary dies (a cold cache would send 40K/s to Postgres). Coalescing is what defeats the stampede.',
    db: 'The source of truth for 5 years of links. It only sees cache misses and creates, so a medium instance with one read replica is enough.',
  },
  alternatives: [
    {
      id: 'bigger-db',
      title: 'Scale the database instead of caching',
      idea: 'No cache: an XLarge Postgres primary with three read replicas absorbs every redirect directly.',
      design: design([...front, [['app', 'appServer', { instances: 16 }]], [['db', 'postgres', { size: 'xlarge', readReplicas: 3 }]]], edges(null), { metrics: true, alerting: true }),
      expect: 'fail',
      pros: ['One less system to run', 'No cache invalidation or stampedes', 'Reads are always fresh'],
      cons: ['Four XLarge database instances cost ~$5.8K/month, and each one stores all 9 TB of links (~$4.1K of storage): ~$12.7K in total, far over budget', 'Every new 10K reads/s needs another expensive replica', 'Replica lag can serve a link that was just created as "not found"'],
      whenToChoose: 'Low traffic (a few thousand reads/s) or data that changes too often to cache.',
    },
    {
      id: 'cdn',
      title: 'Cache redirects at the CDN edge',
      idea: 'Put a CDN in front with API caching on, so most redirects are answered from an edge location near the user.',
      design: design(
        [[['client', 'client']], [['cdn', 'cdn', { cacheApi: true, hitRatio: 0.9 }]], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 6 }]], [['cache', 'redis', { memoryGB: 32, replicas: 1, coalescing: true }], ['db', 'postgres', { readReplicas: 1 }]]],
        [['client', 'cdn'], ['cdn', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'fail',
      pros: ['The fastest redirects: p99 drops to ~25 ms', 'The origin barely notices a viral link', 'Fewer app servers'],
      cons: ['~30 billion requests a month at $1 per million HTTPS requests is ~$30K/month: the design costs ~$36K, four times the budget', 'Purging a deleted or abusive link from every edge takes time', 'Click analytics need edge logs instead of app logs'],
      whenToChoose: 'When latency matters more than cost, or with a flat-rate CDN contract that does not bill per request.',
    },
    {
      id: 'dynamodb',
      title: 'DynamoDB instead of Postgres',
      idea: 'Keep the Redis cache, but store links in DynamoDB: a key-value lookup by short code is exactly what it is built for.',
      design: design([...front, [['app', 'appServer', { instances: 16 }]], [['cache', 'redis', { memoryGB: 32, replicas: 1, coalescing: true }], ['db', 'dynamodb']]], edges('cache'), { metrics: true, alerting: true }),
      expect: 'pass',
      pros: ['No database servers to patch, size or fail over', 'Scales writes and storage without sharding', 'Passes for ~$6.2K/month, slightly less than the reference: 9 TB stored once at $0.25/GB (~$2,250) costs about the same as two gp3 copies in Postgres, and there are no instances to pay for'],
      cons: ['No ad-hoc SQL for support or analytics', 'Hot keys still need the cache in front', 'Per-request pricing: without the cache, 30 billion reads a month would cost far more'],
      whenToChoose: 'A team without database operators, or when links must be written in several regions.',
    },
    {
      id: 'no-coalescing',
      title: 'The same design without request coalescing',
      idea: 'Identical to the reference, but the cache does not collapse concurrent misses for the same key.',
      design: design([...front, [['app', 'appServer', { instances: 16 }]], [['cache', 'redis', { memoryGB: 32, replicas: 1 }], ['db', 'postgres', { readReplicas: 1 }]]], edges('cache'), { metrics: true, alerting: true }),
      expect: 'fail',
      pros: ['Simpler cache client', 'Fine on a normal day'],
      cons: ['When the viral key expires, thousands of misses hit Postgres at once and ~13% of requests fail', 'A Memcached tier without coalescing fails the same way'],
      whenToChoose: 'Never for hot keys. It shows that a cache that works on a normal day can still fail you on the worst day.',
    },
    {
      id: 'local-cache',
      title: 'Add an in-process cache on each app server',
      idea: 'The reference plus a small LRU cache inside every app instance, so the hottest links never leave the process.',
      design: design([...front, [['app', 'appServer', { instances: 16, localCache: true }]], [['cache', 'redis', { memoryGB: 32, replicas: 1, coalescing: true }], ['db', 'postgres', { readReplicas: 1 }]]], edges('cache'), { metrics: true, alerting: true }),
      expect: 'pass',
      pros: ['Hot links skip the network hop to Redis', 'Spreads a single hot key over 16 processes instead of one Redis shard', 'Costs nothing extra'],
      cons: ['16 separate copies to invalidate when a link is deleted', 'Memory per instance limits how much it can hold'],
      whenToChoose: 'When one key is hot enough to overload a single cache shard, which is typical for viral links.',
    },
  ],
  facts: [
    { text: 'Seven base-62 characters (a–z, A–Z, 0–9) give 62⁷ ≈ 3.5 trillion codes: about 960 years of links at 10 million a day.' },
    {
      text: 'HTTP 301 (permanent) redirects are cached by browsers, so repeat clicks never reach your servers. That saves load but hides clicks from analytics, which is why many shorteners use 302 instead.',
      source: 'RFC 9110, HTTP Semantics',
    },
    {
      text: 'Facebook fixed thundering herds in memcache with "leases": on a miss, only the client holding the lease may refill the key; the others wait briefly or take a stale value.',
      source: 'Scaling Memcache at Facebook, NSDI 2013',
    },
    {
      text: 'Probabilistic early expiration (XFetch) refreshes a hot key slightly before it expires, with a probability that grows as expiry approaches, so the refresh rarely becomes a stampede.',
      source: 'Vattani et al., Optimal Probabilistic Cache Stampede Prevention, VLDB 2015',
    },
    { text: 'Twitter wraps every link posted in a tweet with its own t.co shortener, which lets it check links for malware and count clicks.' },
  ],
};
