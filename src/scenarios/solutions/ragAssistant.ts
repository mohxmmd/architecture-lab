import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const llm: NodeTuple = ['llm', 'externalService', { capacityRps: 700, latencyMs: 1500, errorRate: 0.002 }, 'LLM provider A'];
const llm2: NodeTuple = ['llm2', 'externalService', { capacityRps: 500, latencyMs: 1900, errorRate: 0.002 }, 'LLM provider B'];
const hnsw: NodeTuple = ['vec', 'vectorDb', { nodes: 2, replicas: 1, index: 'hnsw', breadth: 'medium' }];

/** The reference shape with one part swapped out, to show what each part is for. */
function variant(o: { cache?: boolean; vec?: NodeTuple | null; secondProvider?: boolean; longTimeouts?: boolean } = {}) {
  const vec = o.vec === undefined ? hnsw : o.vec;
  const cache = o.cache !== false;
  const t = o.longTimeouts === false ? {} : { timeoutMs: 10000 };
  return design(
    [
      [['client', 'client', {}, 'Support widget']],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 8, threads: 600 }]],
      [...(cache ? [['cache', 'redis', { memoryGB: 100, replicas: 1 }, 'Semantic cache'] as NodeTuple] : []), ...(vec ? [vec] : []), ['kafka', 'kafka', { partitions: 12 }]],
      [['db', 'postgres', { size: 'large' }], ['workers', 'worker', { instances: 4 }, 'Embedding workers']],
      [llm, llm2],
    ],
    [
      ['client', 'lb', t],
      ['lb', 'app', t],
      ...(cache ? [['app', 'cache', { timeoutMs: 100 }]] : []),
      ...(vec ? [['app', 'vec', { timeoutMs: 1000 }], ['workers', 'vec', { timeoutMs: 2000 }]] : []),
      ['app', 'db', { timeoutMs: 1000 }],
      ['app', 'kafka', { timeoutMs: 500 }],
      ['kafka', 'workers'],
      ['workers', 'db', { timeoutMs: 1000 }],
      ['app', 'llm', { timeoutMs: 8000 }],
      ...(o.secondProvider === false ? [] : [['app', 'llm2', { timeoutMs: 8000 }]]),
    ] as EdgeTuple[],
    { metrics: true, alerting: true },
    ['client', 'llm', 'llm2'],
  );
}

export const ragAssistantSolution: SolutionGuide = {
  walkthrough: [
    'Peak is ~1,200 questions/s (1,500 requests/s with history and ingestion). Provider A allows ~700 calls/s and provider B ~500/s, and each answer takes 1.5–2 s. Even both providers together (1,200/s) leave no headroom, and a single bad day at one of them breaks the product.',
    'Half the questions are near-duplicates ("reset password", "refund status"). A semantic cache matches a new question to a recent one by meaning (embedding similarity) and returns the stored answer. At a ~50% hit rate, LLM calls drop to ~600/s.',
    'Those ~600 calls/s are spread over both providers (A ~45% busy, B ~63% at peak), so when A throttles to half capacity, B absorbs the overflow.',
    'Retrieval: 20M chunks × 1,024 dimensions × 4 bytes is ~82 GB of raw vectors. Scanning them all for every question is impossible at this rate. A vector database with an HNSW index finds the nearest chunks by walking a graph, touching a tiny fraction of the vectors: 2 nodes plus replicas run at ~14%.',
    'Concurrency, not CPU, limits the app tier. By Little\'s law, 1,200 calls/s × ~1.5–2 s is ~2,000 calls in flight, so 8 instances get 600 threads each (4,800 total). Every hop in front of the LLM call gets a 10 s timeout and the LLM call itself 8 s, so slow answers during throttling are not cut off by a 3 s default.',
    'New documents (~1,000 chunks/s) go through Kafka to embedding workers, which write vectors to the vector database and metadata to Postgres without slowing down questions.',
    'About $7.5K/month against $12K, excluding LLM tokens. The 100 GB semantic cache and its replica ($2.6K) are the biggest line, and they also cut the token bill in half.',
  ],
  nodeNotes: {
    lb: 'Spreads questions over the app tier with a 10 s timeout, long enough for a slow LLM answer.',
    app: '8 instances × 600 threads. They mostly wait on the LLM, so CPU stays at ~23%; threads are what runs out first.',
    cache: 'The semantic cache: 100 GB of recent questions and answers, looked up by embedding similarity. It halves LLM calls and is the cheapest way to stay under provider limits.',
    vec: 'HNSW index over ~20M chunks: 2 nodes, each with a replica so retrieval survives a node loss. Approximate search trades a little recall for answers in milliseconds.',
    kafka: 'Buffers document ingestion so embedding work never competes with live questions.',
    db: 'Conversations, document metadata and permissions. It is no longer asked to do vector math.',
    workers: 'Chunk and embed new documents from Kafka, then write vectors and metadata. 4 instances keep the ~120 s freshness target.',
    llm: 'Provider A: ~700 calls/s, ~1.5 s per answer. During the incident it halves its capacity and doubles latency.',
    llm2: 'Provider B: the backup contract, ~500 calls/s. Sending it a share of traffic every day means its path is known to work when A fails.',
  },
  alternatives: [
    {
      id: 'no-cache',
      title: 'No semantic cache',
      idea: 'Every question goes to retrieval and an LLM call, spread over both providers.',
      design: variant({ cache: false }),
      expect: 'fail',
      pros: ['$4.9K/month: no 200 GB of cache memory', 'Every answer is generated fresh from current documents'],
      cons: ['~1,200 LLM calls/s fill both providers: B runs at ~120% even before the incident', 'Only ~75% of questions get an answer, and p99 reaches 10 s', 'Twice the LLM token bill, which usually dwarfs the infrastructure cost'],
      whenToChoose: 'Low traffic, or questions that rarely repeat (deep research, personalized answers).',
    },
    {
      id: 'one-provider',
      title: 'Only provider A',
      idea: 'The reference with the backup provider unwired: one contract, one model.',
      design: variant({ secondProvider: false }),
      expect: 'fail',
      pros: ['One model, so answers are consistent in style and quality', 'One contract and one set of rate limits to manage'],
      cons: ['When A throttles to half capacity, the overflow has nowhere to go: availability 91.9%, p99 8 s', 'A provider outage is a full outage of your product'],
      whenToChoose: 'When answer consistency matters more than availability, or the provider offers reserved throughput with an SLA.',
    },
    {
      id: 'ivf',
      title: 'IVF index instead of HNSW',
      idea: 'Cluster the vectors (inverted file index) and search only the closest clusters, instead of keeping an HNSW graph.',
      design: variant({ vec: ['vec', 'vectorDb', { nodes: 2, replicas: 1, index: 'ivf', breadth: 'medium' }] }),
      expect: 'pass',
      pros: ['Passes at $6.9K/month: the index needs less memory, so the vector database costs $960 instead of $1,600', 'Combines well with compression (product quantization) for very large corpora'],
      cons: ['Lower recall at the same speed: the best chunk is missed more often, and answers get worse quietly', 'Clusters are trained on the data and drift as documents change; they need periodic rebuilding'],
      whenToChoose: 'Hundreds of millions of vectors, where HNSW memory becomes the main cost.',
    },
    {
      id: 'postgres-scan',
      title: 'Vectors in Postgres without an ANN index',
      idea: 'Store embeddings in a Postgres column and compute distances in SQL, without a vector index.',
      design: variant({ vec: null }),
      expect: 'fail',
      pros: ['One database, transactional with the metadata', 'Exact results'],
      cons: ['Every question scans millions of rows: Postgres runs at ~137% and only ~20% of questions succeed', 'Adding an HNSW index (pgvector supports one) would fix most of it'],
      whenToChoose: 'Small corpora (tens of thousands of chunks). With pgvector\'s HNSW index, Postgres scales much further.',
    },
    {
      id: 'default-timeouts',
      title: 'The reference with default 3 s timeouts',
      idea: 'Identical, but the client and load balancer hops keep the default 3 s timeout.',
      design: variant({ longTimeouts: false }),
      expect: 'fail',
      pros: ['p99 looks great (~3.1 s), because nothing takes longer than 3 s'],
      cons: ['Answers slower than 3 s are cut off while the LLM call keeps running and is billed anyway', 'During throttling, when answers slow down, only ~94% of questions succeed'],
      whenToChoose: 'Never for LLM calls. Size each timeout from the slowest legitimate response on that path, and stream partial answers.',
    },
  ],
  facts: [
    {
      text: 'HNSW (Hierarchical Navigable Small World) builds layered proximity graphs: a search starts in a sparse top layer and descends, so it touches only a small fraction of the vectors. Most vector databases use it.',
      source: 'Malkov & Yashunin, IEEE TPAMI 2018 (arXiv 2016)',
    },
    {
      text: 'The term "retrieval-augmented generation" comes from a 2020 Facebook AI Research paper that paired a retriever over Wikipedia with a text generator.',
      source: 'Lewis et al., Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks, NeurIPS 2020',
    },
    {
      text: 'LLM APIs enforce limits in both requests per minute and tokens per minute. Going over returns HTTP 429, often with a retry-after header. Long prompts with many retrieved chunks hit the token limit first.',
      source: 'OpenAI and Anthropic API rate limit documentation',
    },
    {
      text: 'pgvector added HNSW indexes in version 0.5.0 (2023), which made approximate nearest-neighbor search practical inside Postgres.',
      source: 'pgvector changelog',
    },
    { text: 'Storing vectors as 8-bit integers instead of 32-bit floats (scalar quantization) cuts memory 4×, usually at a small cost in recall: ~82 GB becomes ~20 GB here.' },
  ],
};
