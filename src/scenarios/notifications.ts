import { design, type NodeTuple } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

const provider: NodeTuple = ['provider', 'externalService', { capacityRps: 8000, latencyMs: 150, errorRate: 0.002 }, 'SMS/Email Provider'];

export const notifications: Scenario = {
  id: 'notifications',
  tier: 2,
  title: 'Notification System',
  tagline: 'Async work, retries and backpressure when a provider slows down.',
  brief: 'Design a service that sends notifications (email, SMS, push) for the rest of the company.',
  concepts: ['async-processing', 'message-queues', 'retries-backoff', 'circuit-breaker', 'dead-letter-queue', 'retry-storm'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'volume', q: 'How many notifications per day, and what is the peak?', quality: 'critical', answer: '~150M/day; campaigns push the peak to ~4,200 sends/s.' },
      { id: 'sync', q: 'Do callers need to wait until the notification is delivered?', quality: 'critical', answer: 'No. Callers need a fast acknowledgement (P99 < 300ms); delivery can be asynchronous.' },
      { id: 'delay', q: 'How quickly must notifications be delivered?', quality: 'critical', answer: 'Within 2 minutes, even during provider hiccups. OTP codes are time-sensitive.' },
      { id: 'provider', q: 'What are the provider\'s limits and reliability?', quality: 'critical', answer: '8K sends/s contract limit, ~150ms latency, and occasional slowdowns lasting minutes.' },
      { id: 'dupes', q: 'Is a duplicate notification acceptable?', quality: 'useful', answer: 'Annoying but tolerable; a lost OTP is worse.' },
      { id: 'status', q: 'Do clients query delivery status?', quality: 'useful', answer: 'Yes: ~30% of API calls are status reads.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$4,000/month for infrastructure (provider fees excluded).' },
      { id: 'templates', q: 'What templating engine should we use?', quality: 'irrelevant', answer: 'Irrelevant to the architecture.' },
      { id: 'emoji', q: 'Do we support emoji in SMS?', quality: 'irrelevant', answer: 'Product detail.' },
    ],
  },
  estimation: [
    { id: 'avg', label: 'Average sends per second', unit: 'msg/s', truth: 1_736, steps: ['150,000,000 ÷ 86,400 ≈ 1,736 msg/s'] },
    { id: 'peakApi', label: 'Peak API requests per second (sends + status)', unit: 'req/s', truth: 6_000, steps: ['Peak sends ≈ 4,200/s', 'Status reads are 30% of calls → 4,200 ÷ 0.7 ≈ 6,000 req/s'] },
    {
      id: 'workers',
      label: 'Concurrent provider calls needed at peak',
      unit: 'calls',
      truth: 630,
      steps: ["Little's law: concurrency = rate × latency", '4,200/s × 0.15 s ≈ 630 in-flight calls'],
    },
    {
      id: 'backlog',
      label: 'Backlog if the provider stalls for 45s',
      unit: 'messages',
      truth: 189_000,
      steps: ['4,200 msg/s × 45 s ≈ 189,000 queued messages', 'A durable queue absorbs this; a synchronous API cannot'],
    },
  ],
  types: [
    { id: 'send', label: 'POST /notify', share: 0.7, cls: 'write', reqKB: 1, respKB: 0.2, asyncOk: true, external: true, dbOps: 1 },
    { id: 'status', label: 'GET /notify/:id', share: 0.3, cls: 'read', reqKB: 0.3, respKB: 0.5, cacheable: true },
  ],
  peakRps: 6_000,
  avgRps: 2_500,
  context: { clientRttMs: 20, workingSetGB: 4, storageGB: 2000, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.999, p99Ms: 300, budget: 4000, maxAsyncDelaySec: 120 },
  starter: design([[['client', 'client', {}, 'Internal services']], [], [], [], [], [provider]], [], {}, ['client', 'provider']),
  incident: {
    atSec: 70,
    durationSec: 45,
    failure: 'provider_degraded',
    target: 'role:external',
    params: { latency: 20, capacity: 0.3 },
    title: 'Notification API latency is exploding',
    changes: [{ atSec: 50, text: 'Status page (provider): "Investigating elevated latency in us-east"' }],
    rootCause:
      'The provider slowed from 150ms to ~3s. Calls timed out and were retried immediately, multiplying load on an already throttled provider (retry storm). Threads blocked on the provider and the slowdown cascaded into the API.',
    diagnosis: [
      { id: 'storm', text: 'Slow provider → timeouts → immediate retries amplify load and block threads (retry storm + cascade)', correct: true, feedback: 'Yes: the dependency got slow and our retry policy made it worse.' },
      { id: 'db', text: 'Database is overloaded by status reads', correct: false, feedback: 'DB load is unchanged. Follow the slow calls in the traces.' },
      { id: 'traffic', text: 'Incoming traffic spiked', correct: false, feedback: 'Callers send the same volume. The calls to the provider multiplied because of retries.' },
      { id: 'cpu', text: 'App servers need more CPU', correct: false, feedback: 'CPU is low: threads are waiting, not computing (Little\'s law).' },
    ],
  },
  teaching: {
    whatHappened: 'The provider slowed down. Synchronous calls held threads for seconds, and timeouts triggered instant retries that tripled provider load. The API stopped answering at all.',
    why: 'Coupling the request path to a slow third party makes their latency yours. Retries without backoff and budgets add load exactly when the dependency is weakest.',
    signals: ['Provider latency ↑, retries/s ↑', 'App threads 100% busy with low CPU', 'Timeout errors in logs', 'API p99 ≈ the timeout value'],
    fixes: [
      { fix: 'Queue sends (Kafka) and deliver from workers; the API only enqueues', tradeoff: 'Delivery becomes eventual; needs idempotent consumers.' },
      { fix: 'Exponential backoff + jitter + a retry budget', tradeoff: 'Slower recovery for individual messages.' },
      { fix: 'Circuit breaker on the provider', tradeoff: 'Fails fast; messages wait for the half-open probe.' },
      { fix: 'Dead-letter queue for messages that keep failing', tradeoff: 'Needs a replay process.' },
      { fix: 'Fallback provider', tradeoff: 'Cost, and a second integration to maintain.' },
    ],
    seniorView: 'Put a queue between business events and third parties, cap retries with budgets, and alert on consumer lag in seconds, not messages.',
  },
  hints: ['Does the caller really need to wait for the SMS to be sent?', 'What happens to retries when the provider is slow?', "Little's law: in-flight = rate × latency."],
  naiveSolution: design(
    [[['client', 'client', {}, 'Internal services']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 6 }]], [['cache', 'redis'], ['db', 'postgres'], provider]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'cache'], ['app', 'db'], ['app', 'provider', { timeoutMs: 2000, retries: 3, backoff: 'none' }]],
  ),
  referenceSolution: design(
    [
      [['client', 'client', {}, 'Internal services']],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 4 }]],
      [['kafka', 'kafka', { partitions: 24, dlq: true }], ['cache', 'redis', { replicas: 1 }]],
      [['workers', 'worker', { instances: 14, concurrency: 100 }]],
      [['db', 'postgres', { size: 'large' }], provider],
    ],
    [
      ['client', 'lb'],
      ['lb', 'app'],
      ['app', 'kafka', { timeoutMs: 500 }],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'db', { timeoutMs: 1000 }],
      ['kafka', 'workers'],
      ['workers', 'db', { timeoutMs: 1000 }],
      ['workers', 'provider', { timeoutMs: 5000, retries: 2, backoff: 'exponential_jitter', retryBudget: 0.2, circuitBreaker: true }],
    ],
    { metrics: true, alerting: true },
  ),
};
