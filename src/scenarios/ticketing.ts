import { design, type NodeTuple } from './builder';
import type { Scenario } from './schema';

const fans: NodeTuple = ['client', 'client', {}, 'Fans'];

export const ticketing: Scenario = {
  id: 'ticketing',
  tier: 4,
  title: 'Concert Ticketing',
  tagline: 'Every fan wants the same 50,000 seats at 10:00. No seat may be sold twice.',
  brief: 'Build the ticket sale for a stadium tour that sells out in minutes.',
  concepts: ['distributed-locks', 'contention', 'seat-holds', 'queue-based-load-leveling', 'coordination-services'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'traffic', q: 'How much traffic when the sale opens?', quality: 'critical', answer: 'About 40,000 requests per second at 10:00, for several minutes. Between sales it is a few hundred.' },
      { id: 'mix', q: 'What are fans doing?', quality: 'critical', answer: '~75% load the seat map, ~20% try to hold a seat, ~5% check out a held seat.' },
      { id: 'double', q: 'What happens if two fans pick the same seat?', quality: 'critical', answer: 'Exactly one may get it. A seat is held for 10 minutes while that fan pays; a seat sold twice is a disaster at the gate.' },
      { id: 'checkout', q: 'Must checkout finish instantly?', quality: 'critical', answer: 'No. Once a seat is held, the purchase can be confirmed within a minute.' },
      { id: 'sla', q: 'Latency and availability targets?', quality: 'useful', answer: 'P99 under 400 ms, 99.5% success during the sale.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$9,500/month.' },
      { id: 'map', q: 'How big is the seat map?', quality: 'useful', answer: 'About 6 KB per section; it changes as seats are held, but a second of staleness is fine.' },
      { id: 'font', q: 'Which font for the tickets?', quality: 'irrelevant', answer: 'Not architecture.' },
      { id: 'mobile', q: 'Is there a mobile app?', quality: 'irrelevant', answer: 'Yes, but it calls the same API.' },
    ],
  },
  estimation: [
    { id: 'holds', label: 'Seat-hold attempts per second at peak', unit: 'req/s', truth: 8_000, steps: ['40,000 req/s × 20% holds ≈ 8,000 holds/s'] },
    { id: 'lockOps', label: 'Lock operations per second', unit: 'ops/s', truth: 16_000, steps: ['Each hold acquires and releases a lock: 8,000 × 2 ≈ 16,000 lock ops/s', 'That is more than a consensus service (etcd, ZooKeeper) commits per second'] },
    { id: 'maps', label: 'Seat-map reads per second', unit: 'req/s', truth: 30_000, steps: ['40,000 × 75% ≈ 30,000 reads/s, mostly for the same few sections'] },
  ],
  types: [
    { id: 'seats', label: 'GET /events/:id/seats', share: 0.75, cls: 'read', reqKB: 0.4, respKB: 6, cacheable: true, hotKeyShare: 0.4 },
    { id: 'hold', label: 'POST /holds', share: 0.2, cls: 'write', reqKB: 0.5, respKB: 0.3, needsLock: true, dbOps: 0, hotKeyShare: 0.3, fineHotKeyShare: 0.002 },
    { id: 'checkout', label: 'POST /orders', share: 0.05, cls: 'write', reqKB: 1, respKB: 0.3, asyncOk: true, dbOps: 2 },
  ],
  peakRps: 40_000,
  avgRps: 2_500,
  context: { clientRttMs: 40, workingSetGB: 4, storageGB: 300, concurrentConnections: 0 },
  timeline: {
    durationSec: 180,
    keyframes: [
      [0, 0.1],
      [6, 1],
      [150, 0.9],
      [180, 0.6],
    ],
  },
  requirements: { availability: 0.995, p99Ms: 400, budget: 9_500, maxAsyncDelaySec: 60 },
  starter: design([[fans]], [], {}, ['client']),
  incident: {
    atSec: 70,
    durationSec: 30,
    failure: 'traffic_spike',
    target: 'role:client',
    params: { factor: 1.4 },
    title: 'A second date was announced mid-sale',
    changes: [{ atSec: 68, text: 'Promoter: second show added, link posted on the artist\'s account' }],
    rootCause: 'A 40% surge on top of the on-sale peak. Every extra hold is two more lock operations, so the lock service is the first thing to run out of headroom.',
    diagnosis: [
      { id: 'surge', text: 'A traffic surge on top of the peak, and the lock path ran out of headroom', correct: true, feedback: 'Yes: requests jumped 40%, and lock operations grew twice as fast as holds.' },
      { id: 'deadlock', text: 'A deadlock between two seat locks', correct: false, feedback: 'Locks are released; they are just too many per second.' },
      { id: 'cache', text: 'The seat-map cache was flushed', correct: false, feedback: 'The cache hit ratio is steady.' },
      { id: 'payment', text: 'The payment provider is down', correct: false, feedback: 'Checkout is queued and draining normally.' },
    ],
  },
  teaching: {
    whatHappened: 'Thousands of fans tried to hold seats every second. Each hold takes a lock on the seat, checks it is free, writes the hold and releases the lock. When traffic surged, whatever held the locks ran out of capacity first.',
    why: 'A lock turns concurrent requests for one resource into a line. Where the line is kept decides the ceiling: database row locks compete with every other query, a consensus service (etcd, ZooKeeper) commits only thousands of writes per second, and Redis handles 100K+ simple operations per second per shard.',
    signals: ['Lock service or database primary near 100% while page views are fine', 'Hold latency rising faster than traffic', 'Timeouts on POST /holds only'],
    fixes: [
      { fix: 'Short-lived seat locks in Redis (SET key NX PX), keyed by seat', tradeoff: 'Redis locks are fast but not consensus-safe across failover: keep the database\'s unique constraint as the final guard.' },
      { fix: 'Queue checkout and confirm asynchronously', tradeoff: 'The fan sees "processing" for a few seconds.' },
      { fix: 'Waiting room: admit fans to the seat map at a fixed rate', tradeoff: 'A fair, predictable load, but fans wait in a virtual line.' },
      { fix: 'Coordination service (etcd/ZooKeeper) for locks', tradeoff: 'Strongest guarantees, but built for a few thousand writes per second: right for leader election, wrong for per-seat locks at this rate.' },
    ],
    seniorView: 'Pick the lock by its rate and its failure mode. For per-item locks at high rate, use a fast store with a lease and keep a constraint in the database as the safety net (fencing). Save consensus for low-rate, high-stakes coordination like leader election.',
  },
  hints: [
    'Every hold needs a lock: 8K holds/s is 16K lock operations per second. Which component can do that?',
    'Check the coordination service\'s capacity in the library before using it for per-seat locks.',
    'Checkout does not need to finish while the fan waits.',
    'Count database connections: app instances × pool size, plus the workers, must stay under max_connections.',
  ],
  naiveSolution: design(
    [[fans], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 20 }]], [['coord', 'zookeeper', { nodes: 3 }], ['db', 'postgres', { size: 'large', readReplicas: 2 }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'coord', { timeoutMs: 500 }], ['app', 'db', { timeoutMs: 1000 }]],
  ),
  referenceSolution: design(
    [
      [fans],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 24 }]],
      [['cache', 'redis', { replicas: 1, memoryGB: 8, coalescing: true, partitionKey: 'fine' }], ['queue', 'kafka', { partitions: 12, partitionKey: 'fine' }]],
      [['workers', 'worker', { instances: 4 }]],
      [['db', 'postgres', { size: 'large', standby: true, pooler: true }]],
    ],
    [
      ['client', 'lb'],
      ['lb', 'app'],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'queue', { timeoutMs: 500 }],
      ['app', 'db', { timeoutMs: 1000 }],
      ['queue', 'workers'],
      ['workers', 'db', { timeoutMs: 1000, retries: 2 }],
    ],
    { metrics: true, alerting: true },
  ),
};
