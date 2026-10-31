import { design, type NodeTuple } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

const llm: NodeTuple = ['llm', 'externalService', { capacityRps: 700, latencyMs: 1500, errorRate: 0.002 }, 'LLM provider A'];
const llm2: NodeTuple = ['llm2', 'externalService', { capacityRps: 500, latencyMs: 1900, errorRate: 0.002 }, 'LLM provider B'];

export const ragAssistant: Scenario = {
  id: 'rag-assistant',
  tier: 4,
  title: 'RAG Assistant',
  tagline: 'An AI help-desk bot over 20M documents, behind a rate-limited LLM API.',
  brief: 'Build an AI assistant that answers customer questions from our documentation and support tickets.',
  concepts: ['vector-search', 'semantic-cache', 'llm-rate-limits', 'provider-fallback'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'qps', q: 'How many questions per second?', quality: 'critical', answer: '~1,200 questions/s at peak (a support widget on every product page).' },
      { id: 'limits', q: 'What are the LLM provider limits?', quality: 'critical', answer: 'Provider A allows ~700 requests/s on our tier; provider B (backup contract) ~500/s. Each answer takes 1.5–2 s.' },
      { id: 'corpus', q: 'How big is the knowledge base?', quality: 'critical', answer: '~20M chunks of docs and tickets, embedded as 1,024-dimension vectors; ~1,000 new chunks/s during business hours.' },
      { id: 'repeat', q: 'How often are questions repeated?', quality: 'critical', answer: 'Very often: "reset password", "refund status"… about half are near-duplicates of a recent question.' },
      { id: 'latency', q: 'How long can users wait?', quality: 'useful', answer: 'P99 under 6 s for an answer (streaming hides some of it).' },
      { id: 'budget', q: 'Infrastructure budget (excluding LLM tokens)?', quality: 'useful', answer: '$12,000/month.' },
      { id: 'model', q: 'Which model is the smartest?', quality: 'irrelevant', answer: 'Not the architecture question; assume the provider is fixed.' },
    ],
  },
  estimation: [
    { id: 'inflight', label: 'LLM calls in flight at peak (no cache)', unit: 'calls', truth: 1800, steps: ["Little's law: 1,200 calls/s × 1.5 s", '≈ 1,800 concurrent calls: threads, not CPU, are the app bottleneck'] },
    { id: 'memory', label: 'Raw vector memory (one copy)', unit: 'GB', truth: 80, steps: ['20M × 1,024 dims × 4 bytes', '≈ 80 GB, plus ~30–50% HNSW graph overhead'] },
    { id: 'llm', label: 'LLM calls/s with a 50% semantic cache hit rate', unit: 'req/s', truth: 600, steps: ['1,200 questions/s × 50% misses', '≈ 600 calls/s: just under provider A\'s limit'] },
  ],
  types: [
    { id: 'ask', label: 'POST /ask', share: 0.8, cls: 'read', reqKB: 1, respKB: 3, search: true, searchCost: 40, external: true, cacheable: true },
    { id: 'history', label: 'GET /conversations/:id', share: 0.15, cls: 'read', reqKB: 0.3, respKB: 4, cacheable: true },
    { id: 'ingest', label: 'POST /documents (chunk + embed)', share: 0.05, cls: 'write', reqKB: 20, respKB: 0.3, asyncOk: true, indexed: true },
  ],
  peakRps: 1_500,
  avgRps: 600,
  context: { clientRttMs: 50, workingSetGB: 400, storageGB: 3000, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.98, p99Ms: 6000, budget: 12000, maxAsyncDelaySec: 120 },
  starter: design([[['client', 'client', {}, 'Support widget']], [], [], [llm, llm2]], [], {}, ['client', 'llm', 'llm2']),
  incident: {
    atSec: 70,
    durationSec: 50,
    failure: 'provider_degraded',
    target: 'llm',
    params: { latency: 2, capacity: 0.5 },
    title: 'LLM provider A is throttling',
    changes: [{ atSec: 68, text: 'Provider A status page: "Elevated latency and 429s for some customers"' }],
    rootCause: 'Provider A halved its throughput for our account and slowed down. Every call above its new limit came back as HTTP 429.',
    diagnosis: [
      { id: 'provider', text: 'The LLM provider is rate-limiting and slow; we exceed its reduced capacity', correct: true, feedback: 'Yes. 429s and latency come from provider A while vector search, cache and database look normal.' },
      { id: 'vector', text: 'The vector database is overloaded', correct: false, feedback: 'Vector queries stay fast; the wait is on the LLM calls.' },
      { id: 'threads', text: 'App servers need more CPU', correct: false, feedback: 'App CPU is low: threads are blocked waiting for the LLM, and the provider is refusing calls.' },
    ],
  },
  teaching: {
    whatHappened: 'Answering a question means retrieving the right chunks and calling an LLM. Without a vector index, every retrieval was a brute-force scan in the database; without a cache, every question was an LLM call, beyond the provider\'s rate limit even on a good day.',
    why: 'The scarce resources in AI systems are external: provider rate limits and slow, expensive model calls. Cheap layers in front (semantic cache, retrieval) decide how many expensive calls you make; a second provider decides whether you survive one provider having a bad day.',
    signals: ['HTTP 429 from the provider', "App threads exhausted while CPU is low (Little's law with 1.5 s calls)", 'Database pegged by vector scans without an ANN index'],
    fixes: [
      { fix: 'Vector database with an HNSW index (or pgvector + HNSW)', tradeoff: 'Approximate results (recall < 100%); memory-hungry index.' },
      { fix: 'Semantic cache of recent answers', tradeoff: 'Possible stale or slightly mismatched answers; needs invalidation when docs change.' },
      { fix: 'Spread calls over two providers (an LLM gateway with fallback)', tradeoff: 'Different models answer differently; two contracts to manage.' },
      { fix: 'More app threads / async I/O for long LLM calls', tradeoff: 'Memory per connection; timeouts must still be bounded.' },
      { fix: 'Timeouts sized for the slowest legitimate call on every hop (client, LB, app)', tradeoff: 'Long timeouts hold resources longer when something hangs.' },
    ],
    seniorView: 'Treat the model like any other rate-limited, slow dependency: cache aggressively, bound concurrency, have a fallback, and degrade (show retrieved sources without a generated answer) rather than fail.',
  },
  hints: [
    '1,200 questions/s is more than provider A allows. What can answer a question without calling it?',
    "A brute-force vector scan in Postgres reads every row. What index answers 'nearest neighbors'?",
    'Each call takes 1.5 s. How many threads does that need?',
    'Every hop in front of the LLM call needs a timeout longer than the call itself (the default is 3 s).',
  ],
  naiveSolution: design(
    [[['client', 'client', {}, 'Support widget']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 6 }]], [['db', 'postgres', { size: 'large' }], llm, llm2]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 2000 }], ['app', 'llm', { timeoutMs: 10000 }]],
    {},
    ['client', 'llm', 'llm2'],
  ),
  referenceSolution: design(
    [
      [['client', 'client', {}, 'Support widget']],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 8, threads: 600 }]],
      [['cache', 'redis', { memoryGB: 100, replicas: 1 }, 'Semantic cache'], ['vec', 'vectorDb', { nodes: 2, replicas: 1, index: 'hnsw', breadth: 'medium' }], ['kafka', 'kafka', { partitions: 12 }]],
      [['db', 'postgres', { size: 'large' }], ['workers', 'worker', { instances: 4 }, 'Embedding workers']],
      [llm, llm2],
    ],
    [
      ['client', 'lb', { timeoutMs: 10000 }],
      ['lb', 'app', { timeoutMs: 10000 }],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'vec', { timeoutMs: 1000 }],
      ['app', 'db', { timeoutMs: 1000 }],
      ['app', 'kafka', { timeoutMs: 500 }],
      ['kafka', 'workers'],
      ['workers', 'vec', { timeoutMs: 2000 }],
      ['workers', 'db', { timeoutMs: 1000 }],
      ['app', 'llm', { timeoutMs: 8000 }],
      ['app', 'llm2', { timeoutMs: 8000 }],
    ],
    { metrics: true, alerting: true },
    ['client', 'llm', 'llm2'],
  ),
};
