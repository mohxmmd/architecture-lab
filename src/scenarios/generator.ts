import { getComponent } from '../catalog';
import { Rng } from '../engine/rng';
import { Simulator } from '../engine/simulator';
import type { Design, RequestType } from '../engine/types';
import { design } from './builder';
import { STANDARD_TIMELINE, type Scenario, type ScenarioIncident, type Tier } from './schema';

/**
 * Random challenges. A seed picks a workload family and its numbers; the reference
 * design is sized from those numbers, and the budget is set from the reference's
 * measured cost, so every generated challenge is solvable by construction.
 *
 * A difficulty scales the traffic, tightens the latency and availability targets, leaves less
 * budget slack above the reference and makes the incident harsher. Medium is the original
 * generator: `random-<seed>` ids and their numbers are unchanged.
 */

type Family = 'read-api' | 'ingest' | 'media';

export type Difficulty = 'easy' | 'medium' | 'hard' | 'expert';
export const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard', 'expert'];
export const DIFFICULTY_LABEL: Record<Difficulty, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard', expert: 'Expert' };

interface Profile {
  families: Family[];
  /** Multiplier on the medium traffic ranges, and the rounding step for peak rps. */
  scale: number;
  rpsStep: number;
  p99: Record<Family, number[]>;
  /** Availability choices for read APIs; ingest and media use `availability`. */
  readAvailability: number[];
  availability: number;
  /** Target utilisation the reference design is sized for (lower = more headroom). */
  util: number;
  /** Budget = reference cost × slack, rounded up to `budgetStep` (medium rounds to nearest 500). */
  slack: number;
  budgetStep: number;
  spike: number;
  stampedeBoost: number;
  maxAsks: number;
  tier: (f: Family) => Tier;
}

const PROFILES: Record<Difficulty, Profile> = {
  easy: {
    families: ['read-api', 'media', 'read-api'],
    scale: 0.25,
    rpsStep: 100,
    p99: { 'read-api': [300, 400], ingest: [300, 400], media: [400, 500] },
    readAvailability: [0.99, 0.995],
    availability: 0.99,
    util: 0.6,
    slack: 1.6,
    budgetStep: 100,
    spike: 1.2,
    stampedeBoost: 0.2,
    maxAsks: 6,
    tier: () => 1,
  },
  medium: {
    families: ['read-api', 'ingest', 'media'],
    scale: 1,
    rpsStep: 1000,
    p99: { 'read-api': [150, 200, 250], ingest: [200, 300], media: [250, 300, 400] },
    readAvailability: [0.995, 0.999],
    availability: 0.999,
    util: 0.6,
    slack: 1.3,
    budgetStep: 500,
    spike: 1.3,
    stampedeBoost: 0.25,
    maxAsks: 5,
    tier: (f) => (f === 'ingest' ? 3 : 2),
  },
  hard: {
    families: ['read-api', 'ingest', 'media'],
    scale: 2,
    rpsStep: 1000,
    p99: { 'read-api': [120, 150], ingest: [150, 200], media: [200, 250] },
    readAvailability: [0.999, 0.999],
    availability: 0.999,
    util: 0.55,
    slack: 1.15,
    budgetStep: 100,
    spike: 1.45,
    stampedeBoost: 0.3,
    maxAsks: 4,
    tier: () => 3,
  },
  expert: {
    families: ['read-api', 'ingest', 'media'],
    scale: 3.5,
    rpsStep: 1000,
    p99: { 'read-api': [100, 120], ingest: [120, 150], media: [150, 200] },
    readAvailability: [0.9995, 0.9995],
    availability: 0.9995,
    util: 0.5,
    slack: 1.08,
    budgetStep: 100,
    spike: 1.6,
    stampedeBoost: 0.35,
    maxAsks: 3,
    tier: () => 4,
  },
};

const FAMILY_LABEL: Record<Family, string> = { 'read-api': 'Read-heavy API', ingest: 'Event ingestion', media: 'Media delivery' };
const PRODUCTS: Record<Family, string[]> = {
  'read-api': ['a product catalog API', 'a public profile service', 'a pricing lookup API', 'a game leaderboard'],
  ingest: ['a clickstream collector', 'a payments event log', 'an ad-impression tracker', 'a fleet GPS tracker'],
  media: ['a recipe site with photos', 'a podcast host', 'an online course platform', 'a meme gallery'],
};

const round = (x: number, to: number) => Math.max(to, Math.round(x / to) * to);
const pick = <T,>(rng: Rng, xs: T[]): T => xs[Math.floor(rng.next() * xs.length)];
const between = (rng: Rng, a: number, b: number) => a + rng.next() * (b - a);

interface Params {
  difficulty: Difficulty;
  /** Headroom multiplier relative to medium's 60% target utilisation. */
  h: number;
  family: Family;
  product: string;
  peakRps: number;
  readShare: number;
  p99Ms: number;
  availability: number;
  workingSetGB: number;
  hotKeyShare: number;
  types: RequestType[];
}

// Every difficulty draws from the rng in the same order, so medium reproduces the original numbers.
function params(seed: number, difficulty: Difficulty): Params {
  const prof = PROFILES[difficulty];
  const rng = new Rng(seed * 7919 + 17);
  const family = pick<Family>(rng, prof.families);
  const product = pick(rng, PRODUCTS[family]);
  const base = { difficulty, h: prof.util / 0.6, family, product };
  const peak = (a: number, b: number) => round(between(rng, a * prof.scale, b * prof.scale), prof.rpsStep);
  if (family === 'read-api') {
    const peakRps = peak(6_000, 60_000);
    const readShare = Math.round(between(rng, 0.88, 0.98) * 100) / 100;
    const hotKeyShare = Math.round(between(rng, 0.02, 0.1) * 100) / 100;
    return {
      ...base,
      peakRps,
      readShare,
      p99Ms: pick(rng, prof.p99[family]),
      availability: pick(rng, prof.readAvailability),
      workingSetGB: round(between(rng, 8, 64), 4),
      hotKeyShare,
      types: [
        { id: 'read', label: 'GET /items/:id', share: readShare, cls: 'read', reqKB: 0.4, respKB: 2, cacheable: true, hotKeyShare },
        { id: 'write', label: 'PUT /items/:id', share: 1 - readShare, cls: 'write', reqKB: 1, respKB: 0.3, cacheable: true },
      ],
    };
  }
  if (family === 'ingest') {
    const peakRps = peak(10_000, 60_000);
    const readShare = Math.round(between(rng, 0.02, 0.08) * 100) / 100;
    return {
      ...base,
      peakRps,
      readShare,
      p99Ms: pick(rng, prof.p99[family]),
      availability: prof.availability,
      workingSetGB: 8,
      hotKeyShare: 0,
      types: [
        { id: 'event', label: 'POST /events', share: 1 - readShare, cls: 'write', reqKB: 0.5, respKB: 0.1, asyncOk: true, hotKeyShare: 0.2, fineHotKeyShare: 0.001 },
        { id: 'query', label: 'GET /reports/:id', share: readShare, cls: 'read', reqKB: 0.3, respKB: 6, cacheable: true, dbOps: 2, fineHotKeyShare: 0.001 },
      ],
    };
  }
  const peakRps = peak(5_000, 30_000);
  const readShare = 0.95;
  return {
    ...base,
    peakRps,
    readShare,
    p99Ms: pick(rng, prof.p99[family]),
    availability: prof.availability,
    workingSetGB: 16,
    hotKeyShare: 0,
    types: [
      { id: 'asset', label: 'GET /media/:id', share: 0.6, cls: 'media', reqKB: 0.4, respKB: round(between(rng, 200, 900), 50), cdnMaxHit: 0.95 },
      { id: 'page', label: 'GET /pages/:id', share: 0.35, cls: 'read', reqKB: 0.4, respKB: 8, cacheable: true },
      { id: 'upload', label: 'POST /media', share: 0.05, cls: 'write', reqKB: 4, respKB: 0.3 },
    ],
  };
}

/** A design sized for the parameters with ~40% headroom. */
function reference(p: Params): Design {
  const writes = p.peakRps * (1 - p.readShare);
  const reads = p.peakRps * p.readShare;
  const appCpu = p.family === 'ingest' ? p.peakRps * 0.5 + reads : reads + writes * 1.5;
  const app = Math.max(3, Math.ceil(appCpu / (3000 * 0.6 * p.h)));
  if (p.family === 'read-api') {
    const misses = reads * 0.15;
    const replicas = Math.max(1, Math.ceil(misses / (20_000 * 0.5 * p.h)));
    const shards = Math.max(1, Math.ceil(writes / (6000 * 0.5 * p.h)));
    const cacheShards = Math.max(1, Math.ceil((reads * Math.max(2, p.hotKeyShare * 20)) / 100_000 / 2));
    return design(
      [
        [['client', 'client']],
        [['lb', 'loadBalancer']],
        [['app', 'appServer', { instances: app }]],
        [['cache', 'redis', { shards: cacheShards, replicas: 1, memoryGB: Math.ceil(p.workingSetGB / cacheShards), coalescing: true }], ['db', 'postgres', { size: 'large', standby: true, readReplicas: replicas, shards, partitionKey: 'fine', pooler: true }]],
      ],
      [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
      { metrics: true, alerting: true },
    );
  }
  if (p.family === 'ingest') {
    const events = p.peakRps * (1 - p.readShare);
    const workers = Math.max(2, Math.ceil((events * 1.5) / (6000 * 0.6 * p.h)));
    const nodes = Math.max(3, Math.ceil((events * 3) / 25_000 / (0.6 * p.h)));
    return design(
      [
        [['client', 'client']],
        [['lb', 'loadBalancer']],
        [['app', 'appServer', { instances: app }]],
        [['kafka', 'kafka', { brokers: 3, partitions: Math.max(12, workers * 2), partitionKey: 'fine' }], ['cache', 'redis', { memoryGB: 8, replicas: 1 }]],
        [['workers', 'worker', { instances: workers, size: 'large', concurrency: 200 }]],
        [['cas', 'cassandra', { nodes, replicationFactor: 3, consistency: 'quorum', partitionKey: 'fine' }]],
      ],
      [
        ['client', 'lb'],
        ['lb', 'app'],
        ['app', 'kafka', { timeoutMs: 500 }],
        ['app', 'cache', { timeoutMs: 100 }],
        ['app', 'cas', { timeoutMs: 1000 }],
        ['kafka', 'workers'],
        ['workers', 'cas', { timeoutMs: 1000, retries: 2 }],
      ],
      { metrics: true, alerting: true },
    );
  }
  // Uploads are writes: at Hard/Expert scale they need more than one primary.
  const shards = Math.max(1, Math.ceil(writes / (6000 * 0.5 * p.h)));
  return design(
    [
      [['client', 'client']],
      [['cdn', 'cdn', { hitRatio: 0.95, originShield: true }], ['lb', 'loadBalancer']],
      [['storage', 'objectStorage'], ['app', 'appServer', { instances: Math.max(3, Math.ceil((p.peakRps * 0.4) / (1800 * p.h))) }]],
      [['cache', 'redis', { memoryGB: 16, replicas: 1 }], ['db', 'postgres', { size: 'large', standby: true, readReplicas: 1, pooler: true, ...(shards > 1 ? { shards, partitionKey: 'fine' } : {}) }]],
    ],
    [['client', 'cdn'], ['client', 'lb'], ['cdn', 'storage'], ['lb', 'app'], ['app', 'storage', { timeoutMs: 3000 }], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
    { metrics: true, alerting: true },
  );
}

function incidentFor(p: Params, rng: Rng): ScenarioIncident {
  const prof = PROFILES[p.difficulty];
  const pct = Math.round((prof.spike - 1) * 100);
  const base = { atSec: 70, changes: [] as { atSec: number; text: string }[] };
  if (p.family === 'read-api' && rng.next() < 0.5)
    return {
      ...base,
      durationSec: 40,
      failure: 'cache_stampede',
      target: 'role:cache|role:db',
      params: { boost: prof.stampedeBoost },
      title: 'A hot key expired',
      changes: [{ atSec: 68, text: 'A popular item was featured on the homepage' }],
      rootCause: 'A very popular key expired; concurrent misses all went to the database at once (cache stampede).',
      diagnosis: [
        { id: 'stampede', text: 'A hot cache key expired and its misses flooded the database', correct: true, feedback: 'Yes: hit ratio dipped while traffic stayed flat, and the database saturated.' },
        { id: 'spike', text: 'Traffic spiked', correct: false, feedback: 'Requests per second are flat.' },
        { id: 'crash', text: 'The database crashed', correct: false, feedback: 'The database is up but overloaded.' },
      ],
    };
  return {
    ...base,
    durationSec: 30,
    failure: 'traffic_spike',
    target: 'role:client',
    params: { factor: prof.spike },
    title: `Traffic jumped ${pct}%`,
    changes: [{ atSec: 68, text: p.family === 'ingest' ? 'A partner started replaying a backlog' : 'A newsletter went out to every customer' }],
    rootCause: `A burst of ${prof.spike}× normal peak hit the entry tier for half a minute.`,
    diagnosis: [
      { id: 'burst', text: 'A traffic burst above normal peak', correct: true, feedback: `Yes: requests per second rose ${pct}% while nothing else changed. Headroom, buffering or autoscaling absorb it.` },
      { id: 'bug', text: 'A bad deploy', correct: false, feedback: 'Nothing was deployed and the error signature is overload, not exceptions.' },
      { id: 'db', text: 'A slow disk', correct: false, feedback: 'Storage latency only rose with load.' },
    ],
  };
}

/** Monthly cost of a design at the scenario's average traffic, from a short simulation. */
function costOf(d: Design, p: Params, avgRps: number): number {
  const sim = new Simulator({
    design: d,
    types: p.types,
    traffic: () => avgRps,
    scenario: { clientRttMs: 40, workingSetGB: p.workingSetGB, storageGB: 2000, concurrentConnections: 0, avgRps },
    registry: getComponent,
    seed: 1,
    samples: 20,
  });
  for (let i = 0; i < 60; i++) sim.step();
  return sim.costBreakdown().reduce((a, g) => a + g.lines.reduce((s, l) => s + l.usd, 0), 0);
}

const cache = new Map<string, Scenario>();

/** Medium keeps the original `random-<seed>` id; other difficulties are `random-<difficulty>-<seed>`. */
export const generatedId = (seed: number, difficulty: Difficulty = 'medium') => (difficulty === 'medium' ? `random-${seed}` : `random-${difficulty}-${seed}`);

export function parseGeneratedId(id: string): { seed: number; difficulty: Difficulty } | null {
  const m = /^random-(?:(easy|medium|hard|expert)-)?(\d+)$/.exec(id);
  return m ? { seed: Number(m[2]), difficulty: (m[1] as Difficulty | undefined) ?? 'medium' } : null;
}

export const isGenerated = (id: string) => parseGeneratedId(id) !== null;

const KIND_NAME: Record<string, string> = {
  loadBalancer: 'a load balancer',
  appServer: 'app servers',
  redis: 'Redis',
  postgres: 'Postgres',
  kafka: 'Kafka',
  worker: 'workers',
  cassandra: 'Cassandra',
  cdn: 'a CDN',
  objectStorage: 'object storage',
};

export function generateScenario(seed: number, difficulty: Difficulty = 'medium'): Scenario {
  const key = `${difficulty}:${seed}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const prof = PROFILES[difficulty];
  const p = params(seed, difficulty);
  const rng = new Rng(seed * 104729 + 3);
  const avgRps = Math.round(p.peakRps / 3);
  const ref = reference(p);
  const refCost = costOf(ref, p, avgRps);
  const budget = difficulty === 'medium' ? round(refCost * prof.slack, 500) : Math.ceil((refCost * prof.slack) / prof.budgetStep) * prof.budgetStep;
  const slackPct = Math.round((prof.slack - 1) * 100);
  const parts = Array.from(new Set(ref.nodes.filter((n) => n.kind !== 'client').map((n) => KIND_NAME[n.kind] ?? n.kind)));
  const perDay = Math.round((avgRps * 86_400) / 1e6);
  const s: Scenario = {
    id: generatedId(seed, difficulty),
    tier: prof.tier(p.family),
    title: `Random (${DIFFICULTY_LABEL[difficulty]}): ${FAMILY_LABEL[p.family]} #${seed}`,
    tagline: `Build ${p.product}. ${(p.peakRps / 1000).toFixed(0)}K req/s at peak, p99 ≤ ${p.p99Ms} ms, $${budget.toLocaleString('en-US')}/month.`,
    brief: `Build ${p.product}.`,
    concepts: [],
    clarify: {
      maxAsks: prof.maxAsks,
      questions: [
        { id: 'volume', q: 'How much traffic, and how spiky?', quality: 'critical', answer: `About ${perDay} million requests per day; peaks are ~3× the average.` },
        { id: 'mix', q: 'What is the read/write mix?', quality: 'critical', answer: `${Math.round(p.readShare * 100)}% reads, ${Math.round((1 - p.readShare) * 100)}% writes.` },
        { id: 'latency', q: 'Latency and availability targets?', quality: 'critical', answer: `P99 under ${p.p99Ms} ms, ${(p.availability * 100).toFixed(1)}% of requests must succeed.` },
        { id: 'budget', q: 'Budget?', quality: 'useful', answer: `$${budget.toLocaleString('en-US')}/month.` },
        { id: 'data', q: 'How much hot data is there?', quality: 'useful', answer: `The frequently read set is ~${p.workingSetGB} GB.` },
        { id: 'color', q: 'What is the brand color?', quality: 'irrelevant', answer: 'Not architecture.' },
        { id: 'lang', q: 'Which language should we use?', quality: 'irrelevant', answer: 'Does not change the design.' },
      ],
    },
    estimation: [
      { id: 'peak', label: 'Peak requests per second', unit: 'req/s', truth: p.peakRps, steps: [`${perDay}M requests/day ÷ 86,400 s ≈ ${avgRps.toLocaleString('en-US')} req/s average`, `× ~3 peak factor ≈ ${p.peakRps.toLocaleString('en-US')} req/s`] },
      { id: 'writes', label: 'Peak writes per second', unit: 'req/s', truth: Math.round(p.peakRps * (1 - p.readShare)), steps: [`${p.peakRps.toLocaleString('en-US')} × ${Math.round((1 - p.readShare) * 100)}% writes`] },
    ],
    types: p.types,
    peakRps: p.peakRps,
    avgRps,
    context: { clientRttMs: 40, workingSetGB: p.workingSetGB, storageGB: 2000, concurrentConnections: 0 },
    timeline: STANDARD_TIMELINE,
    requirements: { availability: p.availability, p99Ms: p.p99Ms, budget, ...(p.family === 'ingest' ? { maxAsyncDelaySec: 60 } : {}) },
    starter: design([[['client', 'client']]], [], {}, ['client']),
    incident: incidentFor(p, rng),
    teaching: {
      whatHappened: 'A generated challenge: the numbers decide which parts of the system are the bottleneck.',
      why:
        p.family === 'read-api'
          ? 'Read-heavy traffic is solved by caching and read replicas; the database must still survive cache misses.'
          : p.family === 'ingest'
            ? 'Write-heavy ingestion needs a buffer (a log) and a store whose write capacity grows with nodes.'
            : 'Large responses make bandwidth the cost and the bottleneck: serve bytes from a CDN and object storage, not app servers.',
      signals: ['Find the first resource to saturate as traffic ramps', 'Check cost per component against the budget'],
      fixes: [{ fix: 'See the reference design after you pass', tradeoff: `There are many valid designs; the budget leaves ~${slackPct}% room.` }],
      seniorView: 'Start from the numbers: which resource does peak traffic exhaust first, and what does each fix cost?',
    },
    hints: [
      'Estimate peak load per component before choosing sizes.',
      'Many app instances × their DB pool size must fit under max_connections.',
      `The budget is about ${slackPct}% above a reasonable design.`,
      ...(difficulty === 'easy' ? [`A design that passes uses ${parts.join(', ')}.`] : []),
    ],
    naiveSolution:
      difficulty === 'easy'
        ? design([[['client', 'client']], [['app', 'appServer', { instances: 1, size: 'small' }]], [['db', 'postgres', { size: 'small' }]]], [['client', 'app'], ['app', 'db']])
        : design([[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 2 }]], [['db', 'postgres']]], [['client', 'lb'], ['lb', 'app'], ['app', 'db']]),
    referenceSolution: ref,
  };
  cache.set(key, s);
  return s;
}
