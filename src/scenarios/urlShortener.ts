import { design } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

const starter = design([[['client', 'client']]], [], {}, ['client']);

export const urlShortener: Scenario = {
  id: 'url-shortener',
  tier: 1,
  title: 'URL Shortener',
  tagline: 'Read-heavy traffic, caching, and the day a link goes viral.',
  brief: 'Build a URL shortener like bit.ly.',
  concepts: ['load-balancing', 'caching', 'read-replicas', 'cache-stampede', 'capacity-estimation'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'writes', q: 'How many new short URLs are created per day?', quality: 'critical', answer: '~10 million new URLs per day.' },
      { id: 'reads', q: 'How many redirects per day? What is the read/write ratio?', quality: 'critical', answer: '~1 billion redirects/day: about 100 reads for every write.' },
      { id: 'latency', q: 'What latency do users expect for a redirect?', quality: 'critical', answer: 'P99 under 200 ms end-to-end, including ~40ms of client network time.' },
      { id: 'availability', q: 'What availability do we need?', quality: 'critical', answer: '99.9%. Broken links in marketing campaigns are very visible.' },
      { id: 'budget', q: 'Is there a budget?', quality: 'useful', answer: '$8,500/month for infrastructure, including storage.' },
      { id: 'spikes', q: 'Is traffic steady or spiky?', quality: 'useful', answer: 'Peaks are ~3.5× average. A single link can go viral and take a big share of traffic.' },
      { id: 'retention', q: 'How long are links kept?', quality: 'useful', answer: '5 years by default.' },
      { id: 'analytics', q: 'Do we need click analytics?', quality: 'useful', answer: 'Eventually (async), not in this version.' },
      { id: 'lang', q: 'Which programming language should we use?', quality: 'irrelevant', answer: "Doesn't matter for the architecture." },
      { id: 'ui', q: 'Should the dashboard support dark mode?', quality: 'irrelevant', answer: 'Out of scope for system design.' },
      { id: 'alias', q: 'Can users choose custom aliases?', quality: 'useful', answer: 'Yes, but it is rare (<1% of creates).' },
    ],
  },
  estimation: [
    {
      id: 'avgReads',
      label: 'Average redirects per second',
      unit: 'req/s',
      truth: 11_574,
      steps: ['1,000,000,000 redirects/day ÷ 86,400 s/day', '≈ 11,574 redirects/s on average'],
    },
    {
      id: 'peakReads',
      label: 'Peak redirects per second',
      unit: 'req/s',
      truth: 40_000,
      steps: ['average 11.6K/s × peak factor ~3.5', '≈ 40,000 redirects/s at peak'],
    },
    {
      id: 'writes',
      label: 'Average creates per second',
      unit: 'req/s',
      truth: 116,
      steps: ['10,000,000 creates/day ÷ 86,400', '≈ 116 creates/s (writes are tiny compared with reads)'],
    },
    {
      id: 'storage',
      label: 'New storage per year',
      unit: 'GB',
      truth: 1825,
      steps: ['~500 bytes per row (short code, long URL, owner, timestamps)', '10M/day × 365 × 500 B ≈ 1.8 TB/year'],
    },
    {
      id: 'cache',
      label: 'Cache size for the hot set',
      unit: 'GB',
      truth: 30,
      steps: ['~20% of links get ~80% of clicks (Pareto)', 'hot set ≈ 60M links × 500 B ≈ 30 GB'],
    },
  ],
  types: [
    { id: 'redirect', label: 'GET /:code (redirect)', share: 0.99, cls: 'read', reqKB: 0.4, respKB: 0.5, cacheable: true, hotKeyShare: 0.08 },
    { id: 'create', label: 'POST /urls (create)', share: 0.01, cls: 'write', reqKB: 1, respKB: 0.3, cacheable: true },
  ],
  peakRps: 40_000,
  avgRps: 11_600,
  context: { clientRttMs: 40, workingSetGB: 30, storageGB: 9000, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.999, p99Ms: 200, budget: 8500 },
  starter,
  incident: {
    atSec: 70,
    durationSec: 40,
    failure: 'cache_stampede',
    target: 'role:cache|role:db',
    params: { boost: 0.25 },
    title: 'A celebrity just tweeted one of your links',
    changes: [
      { atSec: 10, text: 'Config: redirect cache TTL set to 300s for all keys (no jitter)' },
      { atSec: 68, text: 'Marketing: campaign link bit.ly/7Hx2 shared by an account with 80M followers' },
    ],
    rootCause:
      'The viral link\'s cache entry expired. Thousands of concurrent requests missed at the same instant and all went to PostgreSQL to rebuild the same value (thundering herd / cache stampede).',
    diagnosis: [
      { id: 'stampede', text: 'A hot cache key expired and every request for it hit the database at once (cache stampede)', correct: true, feedback: 'Exactly: cache expiry → thundering herd → DB overload.' },
      { id: 'appcpu', text: 'App servers ran out of CPU because of more traffic', correct: false, feedback: 'App CPU looks fine. Check what the cache and the database are doing.' },
      { id: 'dbdown', text: 'The database primary crashed', correct: false, feedback: 'The DB is up but saturated; it is not down. Look at why its load jumped.' },
      { id: 'ddos', text: 'We are under a DDoS attack', correct: false, feedback: 'Traffic is legitimate: one popular link, normal clients.' },
    ],
  },
  teaching: {
    whatHappened: 'When the viral link expired from Redis, its whole share of traffic became cache misses at once. PostgreSQL saturated, latency spiked and requests failed.',
    why: 'Cache-aside caches make the DB size itself for the hit ratio, not the raw traffic. A synchronized miss briefly shows the DB the raw traffic.',
    signals: ['DB CPU jumps to ~100% while total traffic is flat', 'Cache hit ratio dips sharply', '"cache MISS storm" logs', 'p99 spikes while app CPU stays normal'],
    fixes: [
      { fix: 'Request coalescing (single-flight): one request rebuilds the key, the others wait', tradeoff: 'Waiters see slightly higher latency; needs per-key locking.' },
      { fix: 'Stale-while-revalidate: serve the old value while refreshing in the background', tradeoff: 'Briefly stale data, which is fine for redirects.' },
      { fix: 'Jittered TTLs + proactive refresh of hot keys', tradeoff: 'More complex cache management.' },
      { fix: 'Read replicas / DB headroom', tradeoff: 'Costs money and only moves the cliff.' },
    ],
    seniorView: 'Size the database for a cold or partially cold cache, not just the steady-state hit ratio. Alert on hit-ratio drops, not only on errors.',
  },
  hints: [
    '40K redirects/s is far more than one PostgreSQL instance can read (~10K/s on medium).',
    'Redirects are extremely cacheable: a tiny hot set gets most of the traffic.',
    'What happens to the DB when a hot cache key expires?',
  ],
  naiveSolution: design(
    [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 6 }]], [['db', 'postgres', { size: 'large' }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db']],
  ),
  referenceSolution: design(
    [
      [['client', 'client']],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 16, dbPoolSize: 10 }]],
      [
        ['cache', 'redis', { memoryGB: 32, replicas: 1, coalescing: true }],
        ['db', 'postgres', { readReplicas: 1 }],
      ],
    ],
    [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
    { metrics: true, alerting: true },
  ),
};
