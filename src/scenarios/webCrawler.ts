import { design, type NodeTuple } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

const scheduler: NodeTuple = ['client', 'client', {}, 'URL scheduler'];
const web: NodeTuple = ['web', 'externalService', { capacityRps: 6000, latencyMs: 600, errorRate: 0.01 }, 'The web (sites)'];

export const webCrawler: Scenario = {
  id: 'web-crawler',
  tier: 3,
  title: 'Web Crawler',
  tagline: 'Fetch the web politely, at thousands of pages per second, when every site is slow.',
  brief: 'Build the crawler that keeps a search engine\'s copy of the web fresh.',
  concepts: ['queues-as-buffers', 'message-queues', 'timeouts', 'retries-backoff', 'circuit-breaker'],
  clarify: {
    maxAsks: 5,
    questions: [
      { id: 'rate', q: 'How many pages per second?', quality: 'critical', answer: 'About 3,000 URLs per second at peak, 2,000 on average: ~170 million pages a day.' },
      { id: 'latency', q: 'How long does a site take to respond?', quality: 'critical', answer: '~600 ms on average, and some sites take several seconds. We do not control them.' },
      { id: 'fresh', q: 'How quickly must a scheduled URL be fetched?', quality: 'critical', answer: 'Within 2 minutes of being scheduled. The scheduler only needs a fast "accepted".' },
      { id: 'polite', q: 'Are there limits per site?', quality: 'critical', answer: 'Yes: robots.txt and a few requests per second per host. Hammering a site gets us blocked.' },
      { id: 'sla', q: 'What must the API guarantee?', quality: 'useful', answer: 'The scheduler\'s submit call: p99 under 200 ms, 99.9% accepted.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$5,500/month.' },
      { id: 'lang', q: 'Which HTML parser should we use?', quality: 'irrelevant', answer: 'An implementation detail.' },
      { id: 'ui', q: 'Do we need an admin dashboard?', quality: 'irrelevant', answer: 'Not for this design.' },
    ],
  },
  estimation: [
    { id: 'pages', label: 'Pages per day', unit: 'pages', truth: 172_800_000, steps: ['2,000 pages/s × 86,400 s ≈ 173 million pages a day'] },
    {
      id: 'inflight',
      label: 'Fetches in flight at peak (Little\'s law)',
      unit: 'fetches',
      truth: 1_800,
      steps: ['in flight = rate × time per fetch', '3,000/s × 0.6 s ≈ 1,800 open fetches', 'If sites slow to 3 s: 3,000 × 3 = 9,000'],
    },
    { id: 'storage', label: 'New page metadata per day', unit: 'GB', truth: 345, steps: ['~2 KB of metadata per page × 173M ≈ 345 GB/day'] },
  ],
  types: [
    { id: 'crawl', label: 'POST /crawl (schedule a URL)', share: 0.95, cls: 'write', reqKB: 0.5, respKB: 0.1, asyncOk: true, external: true, processingCost: 3, dbOps: 1 },
    { id: 'status', label: 'GET /pages/:url', share: 0.05, cls: 'read', reqKB: 0.3, respKB: 2, cacheable: true },
  ],
  peakRps: 3_000,
  avgRps: 2_000,
  context: { clientRttMs: 10, workingSetGB: 4, storageGB: 5000, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.999, p99Ms: 200, budget: 5_500, maxAsyncDelaySec: 120 },
  starter: design([[scheduler], [], [], [], [web]], [], {}, ['client', 'web']),
  incident: {
    atSec: 70,
    durationSec: 45,
    failure: 'provider_degraded',
    target: 'role:external',
    params: { latency: 5, capacity: 0.6 },
    title: 'A large hosting provider is slow',
    changes: [{ atSec: 69, text: 'Status page: a major CDN reports elevated latency in Europe' }],
    rootCause: 'Sites started answering 5× slower. With the same fetch rate, five times as many fetches were open at once (Little\'s law); fetchers ran out of concurrency and the frontier backed up.',
    diagnosis: [
      { id: 'slow', text: 'Sites slowed down, so each fetcher held connections 5× longer and ran out of concurrency', correct: true, feedback: 'Yes: throughput fell while CPU stayed low. The fetchers were waiting, not working.' },
      { id: 'cpu', text: 'Parsing pages ran out of CPU', correct: false, feedback: 'CPU dropped: fewer pages arrived to parse.' },
      { id: 'db', text: 'The metadata database is overloaded', correct: false, feedback: 'Writes fell along with fetches.' },
      { id: 'ban', text: 'We were banned by robots.txt', correct: false, feedback: 'Responses are slow, not refused.' },
    ],
  },
  teaching: {
    whatHappened: 'Many sites slowed down at once. Each fetch took five times longer, so five times as many fetches had to be open to keep the same rate. Fetchers that hold a thread per fetch ran out of threads and fell behind.',
    why: 'Little\'s law: in flight = rate × latency. A crawler\'s throughput is limited by how many requests it can keep open, not by CPU. Synchronous fetching ties that limit to threads; async I/O and a queue in front let the rate degrade gracefully while the backlog waits.',
    signals: ['Fetch throughput falling while worker CPU is low', 'Frontier (queue) lag rising', 'p99 of the submit API rising when fetching is synchronous'],
    fixes: [
      { fix: 'A durable URL frontier (queue) between the scheduler and the fetchers', tradeoff: 'URLs wait in line during slowdowns instead of failing.' },
      { fix: 'Async I/O fetchers with high concurrency (hundreds of open fetches each)', tradeoff: 'More memory per worker and careful timeouts.' },
      { fix: 'Per-host rate limits and timeouts, with backoff on errors', tradeoff: 'Slow sites get crawled less often.' },
      { fix: 'Circuit breaker per host or provider', tradeoff: 'A recovering site waits a little longer to be retried.' },
    ],
    seniorView: 'Size I/O-bound systems by concurrency, not CPU: rate × worst-case latency. Then make the slow case degrade into lag, never into errors at the front door.',
  },
  hints: [
    '3,000 fetches/s × 0.6 s each = 1,800 open at once. How many can one fetcher hold?',
    'The scheduler only needs "accepted". Does it have to wait for the fetch?',
    'Look at the worker\'s concurrency setting.',
  ],
  naiveSolution: design(
    [[scheduler], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 6 }]], [['db', 'postgres', { size: 'large' }], web]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }], ['app', 'web', { timeoutMs: 5000, retries: 2, backoff: 'none' }]],
  ),
  referenceSolution: design(
    [
      [scheduler],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 3 }]],
      [['queue', 'kafka', { partitions: 24, partitionKey: 'fine' }], ['cache', 'redis', { memoryGB: 4, replicas: 1 }]],
      [['workers', 'worker', { instances: 6, concurrency: 1000 }]],
      [['db', 'postgres', { size: 'large', standby: true }], web],
    ],
    [
      ['client', 'lb'],
      ['lb', 'app'],
      ['app', 'queue', { timeoutMs: 500 }],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'db', { timeoutMs: 1000 }],
      ['queue', 'workers'],
      ['workers', 'db', { timeoutMs: 1000, retries: 2 }],
      ['workers', 'web', { timeoutMs: 10_000, retries: 1, backoff: 'exponential_jitter', retryBudget: 0.1, circuitBreaker: true }],
    ],
    { metrics: true, alerting: true },
  ),
};
