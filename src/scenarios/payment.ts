import { design, type NodeTuple } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

const psp: NodeTuple = ['psp', 'externalService', { capacityRps: 3000, latencyMs: 400, errorRate: 0.001 }, 'Payment Provider'];
const clientEdge = { timeoutMs: 2500, retries: 2, backoff: 'none' as const };

export const payment: Scenario = {
  id: 'payment',
  tier: 3,
  title: 'Payment System',
  tagline: 'Timeouts are ambiguous. Make sure the same request never charges twice.',
  brief: 'Build the checkout payment service that charges customers through a payment provider.',
  concepts: ['idempotency', 'timeouts', 'retries-backoff', 'circuit-breaker', 'exactly-once-effects', 'reconciliation'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'volume', q: 'How many payments per second at peak?', quality: 'critical', answer: '~900 charges/s at peak (3,000 req/s including status checks).' },
      { id: 'dupes', q: 'Is charging a customer twice ever acceptable?', quality: 'critical', answer: 'Never. Every duplicate charge is a refund, a support ticket and lost trust.' },
      { id: 'clients', q: 'How do clients behave when a request times out?', quality: 'critical', answer: 'Mobile clients time out after 2.5s and retry up to 2 times. We cannot update old app versions.' },
      { id: 'provider', q: 'How does the payment provider behave?', quality: 'critical', answer: '~400ms typical, sometimes seconds. Supports an Idempotency-Key header.' },
      { id: 'consistency', q: 'What consistency do payment states need?', quality: 'useful', answer: 'Strong: status must reflect the latest write (read from the primary).' },
      { id: 'latency', q: 'Latency target?', quality: 'useful', answer: 'P99 under 3s (provider-bound). During provider incidents up to 2% failures is tolerated, but zero double charges.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$6,000/month.' },
      { id: 'currency', q: 'Which currencies do we support?', quality: 'irrelevant', answer: 'Business detail; does not change the architecture.' },
      { id: 'color', q: 'What color is the pay button?', quality: 'irrelevant', answer: 'Not architecture.' },
    ],
  },
  estimation: [
    { id: 'charges', label: 'Peak charges per second', unit: 'req/s', truth: 900, steps: ['3,000 req/s × 30% payments ≈ 900 charges/s'] },
    {
      id: 'inflight',
      label: 'In-flight provider calls at peak (Little\'s law)',
      unit: 'calls',
      truth: 360,
      steps: ['900/s × 0.4 s ≈ 360 concurrent calls', 'If the provider slows to 3s: 900 × 3 = 2,700 in flight'],
    },
    {
      id: 'dupeRisk',
      label: 'Potential duplicate charges/s if 30% of calls time out and are retried',
      unit: 'charges/s',
      truth: 270,
      steps: ['900 × 30% timeouts ≈ 270 retries/s', 'A timeout does not mean the charge failed. Without idempotency each retry can charge again'],
    },
  ],
  types: [
    { id: 'pay', label: 'POST /payments', share: 0.3, cls: 'write', reqKB: 1, respKB: 0.5, external: true, sideEffect: true, dbOps: 2 },
    { id: 'status', label: 'GET /payments/:id', share: 0.7, cls: 'read', reqKB: 0.3, respKB: 0.5 },
  ],
  peakRps: 3_000,
  avgRps: 1_000,
  context: { clientRttMs: 60, workingSetGB: 4, storageGB: 3000, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.98, p99Ms: 3000, budget: 6000, maxDuplicates: 0 },
  starter: design([[['client', 'client', {}, 'Checkout apps']], [], [], [], [psp]], [], {}, ['client', 'psp']),
  incident: {
    atSec: 70,
    durationSec: 40,
    failure: 'provider_degraded',
    target: 'role:external',
    params: { latency: 6, capacity: 0.6 },
    title: 'Support: "I was charged twice!"',
    changes: [{ atSec: 69, text: 'Provider status: degraded performance in card authorization' }],
    rootCause:
      'The provider slowed to ~3s. Client and server timeouts fired while the provider was still processing the charge; the retries created new charges because nothing tied the retry to the original attempt.',
    diagnosis: [
      { id: 'idem', text: 'Timeouts + retries without idempotency keys re-executed charges the provider had already processed', correct: true, feedback: 'Exactly: a timeout means "unknown", not "failed".' },
      { id: 'provider-bug', text: 'The payment provider has a bug that double-charges', correct: false, feedback: 'The provider did what it was asked, twice. We asked twice.' },
      { id: 'db-race', text: 'A database race condition created two payment rows', correct: false, feedback: 'The duplicates correlate with timeouts and retries, not with concurrent writes.' },
      { id: 'fraud', text: 'Fraudsters are replaying requests', correct: false, feedback: 'These are legitimate customers; the replays come from our own retry logic.' },
    ],
  },
  teaching: {
    whatHappened: 'The provider got slow. Timeouts fired while charges were still being processed, and each retry (from clients and from our service) created a new charge.',
    why: 'A timeout is ambiguous: the operation may have succeeded. Retrying a non-idempotent side effect turns at-least-once delivery into double execution.',
    signals: ['Duplicate charges in reconciliation', 'Retries/s rising together with provider latency', 'Timeouts while the provider later reports success'],
    fixes: [
      { fix: 'Idempotency keys stored in Postgres/Redis and passed to the provider', tradeoff: 'An extra lookup per request; keys must be retained (e.g. 24h).' },
      { fix: 'Timeouts longer than the provider\'s p99, with retries using backoff and jitter', tradeoff: 'Slower failure detection.' },
      { fix: 'Circuit breaker + async status ("pending") when the provider is degraded', tradeoff: 'More states in the payment state machine.' },
      { fix: 'Reconciliation job against provider reports', tradeoff: 'Detects problems after the fact; does not prevent them.' },
    ],
    seniorView: 'Exactly-once delivery is impossible over unreliable networks; exactly-once effects come from idempotency plus deduplication. Model payments as a state machine (created → pending → succeeded/failed) and reconcile.',
  },
  hints: [
    'A timeout does not mean the charge failed.',
    'Who retries? The client edge has retries you do not control.',
    'Look for the "Idempotency keys" setting on the app server.',
    "Slow provider calls hold threads: in-flight = rate × latency (Little's law). Size pools for the bad day.",
  ],
  naiveSolution: design(
    [[['client', 'client', {}, 'Checkout apps']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 6, threads: 400 }]], [['db', 'postgres']], [psp]],
    [['client', 'lb', clientEdge], ['lb', 'app'], ['app', 'db'], ['app', 'psp', { timeoutMs: 2000, retries: 2, backoff: 'none' }]],
  ),
  referenceSolution: design(
    [
      [['client', 'client', {}, 'Checkout apps']],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 6, threads: 2000, idempotencyKeys: true }]],
      [['db', 'postgres', { standby: true, size: 'large' }]],
      [psp],
    ],
    [
      ['client', 'lb', clientEdge],
      ['lb', 'app'],
      ['app', 'db', { timeoutMs: 1000 }],
      ['app', 'psp', { timeoutMs: 4000, retries: 1, backoff: 'exponential_jitter', retryBudget: 0.2 }],
    ],
    { metrics: true, alerting: true, logs: true },
  ),
};
