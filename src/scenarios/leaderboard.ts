import { design, type NodeTuple } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

const players: NodeTuple = ['client', 'client', {}, 'Players'];

export const leaderboard: Scenario = {
  id: 'leaderboard',
  tier: 2,
  title: 'Game Leaderboard',
  tagline: 'Millions of scores, one global ranking, answered in milliseconds.',
  brief: 'Build the global leaderboard for a popular mobile game.',
  concepts: ['caching', 'local-caching', 'read-replicas', 'redundancy', 'cold-cache'],
  clarify: {
    maxAsks: 5,
    questions: [
      { id: 'traffic', q: 'How many requests per second?', quality: 'critical', answer: 'About 20,000 at peak in the evening: 60% load the top 100, 25% ask "what is my rank?", 15% submit a score after a match.' },
      { id: 'players', q: 'How many players are ranked?', quality: 'critical', answer: '50 million players with a score.' },
      { id: 'fresh', q: 'How fresh must the ranking be?', quality: 'critical', answer: 'A new score should show up within a few seconds. The top 100 can be a second old.' },
      { id: 'sla', q: 'Latency and availability?', quality: 'useful', answer: 'P99 under 150 ms, 99.9% success.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$6,500/month.' },
      { id: 'history', q: 'Do we keep score history?', quality: 'useful', answer: 'Yes, every score is stored durably for anti-cheat reviews.' },
      { id: 'avatars', q: 'Do we show avatars next to names?', quality: 'irrelevant', answer: 'Served by the existing image CDN.' },
      { id: 'engine', q: 'Which game engine is it built with?', quality: 'irrelevant', answer: 'Does not affect the backend.' },
    ],
  },
  estimation: [
    { id: 'top', label: 'Top-100 reads per second at peak', unit: 'req/s', truth: 12_000, steps: ['20,000 × 60% ≈ 12,000 reads/s, all for the same list'] },
    { id: 'rank', label: 'Rank lookups per second', unit: 'req/s', truth: 5_000, steps: ['20,000 × 25% ≈ 5,000 lookups/s'] },
    {
      id: 'memory',
      label: 'Memory for a sorted set of every player',
      unit: 'GB',
      truth: 5,
      steps: ['50M members × ~100 bytes (id, score, skip-list overhead) ≈ 5 GB', 'It fits in memory on one node'],
    },
  ],
  types: [
    { id: 'top', label: 'GET /leaderboard/top', share: 0.6, cls: 'read', reqKB: 0.3, respKB: 2, cacheable: true, dbOps: 4, hotKeyShare: 0.9 },
    { id: 'rank', label: 'GET /players/:id/rank', share: 0.25, cls: 'read', reqKB: 0.3, respKB: 0.3, cacheable: true, dbOps: 8 },
    { id: 'score', label: 'POST /scores', share: 0.15, cls: 'write', reqKB: 0.5, respKB: 0.2, cacheable: true },
  ],
  peakRps: 20_000,
  avgRps: 6_000,
  context: { clientRttMs: 50, workingSetGB: 5, storageGB: 400, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.999, p99Ms: 150, budget: 6_500 },
  starter: design([[players]], [], {}, ['client']),
  incident: {
    atSec: 70,
    durationSec: 40,
    failure: 'node_down',
    target: 'role:cache',
    title: 'The leaderboard node rebooted',
    changes: [{ atSec: 69, text: 'Cloud provider: scheduled maintenance on cache host' }],
    rootCause: 'The Redis node holding the sorted set went away. Until a replica took over (about 10 s), every top-100 and rank request fell through to Postgres, which must sort or count millions of rows to answer. Without a replica, that lasted the whole outage.',
    diagnosis: [
      { id: 'cache', text: 'The cache node died, and the database had to compute rankings itself', correct: true, feedback: 'Yes: cache hit ratio fell to zero and Postgres CPU jumped while traffic stayed flat.' },
      { id: 'spike', text: 'A tournament ended and traffic spiked', correct: false, feedback: 'Requests per second are flat.' },
      { id: 'cheat', text: 'Cheaters flooded the score endpoint', correct: false, feedback: 'Score submissions are normal; reads are failing.' },
      { id: 'disk', text: 'Postgres ran out of disk', correct: false, feedback: 'Disk is fine; CPU is the problem.' },
    ],
  },
  teaching: {
    whatHappened: 'The Redis node that holds the ranking restarted. Until its replica was promoted, top-100 and rank requests had to be computed by Postgres, which sorts or counts millions of rows per request. Without enough read capacity behind the cache, it saturated in seconds.',
    why: 'A ranking is expensive to compute and cheap to maintain: a sorted set updates in O(log n) per score and answers "top 100" or "my rank" in O(log n). A replica shortens the outage to the failover time, but something must carry those seconds: local copies of the top 100 on every app server, and database replicas sized for the fallback.',
    signals: ['Cache hit ratio drops to 0 on one node', 'Postgres CPU at 100% with flat traffic', 'p99 for GET /leaderboard jumps to seconds'],
    fixes: [
      { fix: 'Keep the ranking in a Redis sorted set (ZADD, ZREVRANGE, ZREVRANK) with a replica', tradeoff: 'Memory costs money; a failover loses the last second of updates unless scores are replayed.' },
      { fix: 'Keep a copy of the top 100 inside every app server (local cache)', tradeoff: 'Each server is up to a second behind; nobody notices on a leaderboard.' },
      { fix: 'Read replicas sized for the seconds when the cache is gone', tradeoff: 'Capacity you pay for and rarely use: insurance.' },
      { fix: 'Precompute the top 100 every second and serve it as a static value', tradeoff: 'Slightly stale; fine for most games.' },
      { fix: 'Approximate ranks for the long tail ("top 12%")', tradeoff: 'Less precise for most players, far cheaper.' },
    ],
    seniorView: 'Pick the data structure first: a leaderboard is a sorted set, not a table you sort on every read. Then make that structure as available as the database behind it.',
  },
  hints: [
    '"What is my rank among 50 million?" is a COUNT over millions of rows in SQL. Which data structure answers it in microseconds?',
    'What happens to reads if the node holding the ranking disappears?',
    'A replica takes ~10 s to take over. Which part of your design carries those 10 s?',
  ],
  naiveSolution: design(
    [[players], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 8 }]], [['db', 'postgres', { size: 'large', readReplicas: 2 }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }]],
  ),
  referenceSolution: design(
    [
      [players],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 8, localCache: true }]],
      [['cache', 'redis', { memoryGB: 8, replicas: 1, coalescing: true }], ['db', 'postgres', { size: 'large', readReplicas: 2 }]],
    ],
    [
      ['client', 'lb'],
      ['lb', 'app'],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'db', { timeoutMs: 1000 }],
    ],
    { metrics: true, alerting: true },
  ),
};
