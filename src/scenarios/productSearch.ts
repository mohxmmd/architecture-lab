import { design } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

export const productSearch: Scenario = {
  id: 'product-search',
  tier: 2,
  title: 'Product Search',
  tagline: 'Full-text search over a catalog: the query your database cannot serve.',
  brief: 'Add search to an online store: a search box with typo tolerance, filters and sorting.',
  concepts: ['search-index', 'inverted-index', 'dual-writes', 'index-replicas'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'qps', q: 'How many searches per second at peak?', quality: 'critical', answer: '~7,000 searches/s at peak (Black Friday), out of ~12,000 requests/s overall.' },
      { id: 'catalog', q: 'How big is the catalog?', quality: 'critical', answer: '~50 million products, ~6 KB each including descriptions.' },
      { id: 'features', q: 'What kind of search: exact match or full text?', quality: 'critical', answer: 'Full text with typo tolerance, relevance ranking, and filters (brand, price, rating).' },
      { id: 'freshness', q: 'How fresh must results be after a price or stock change?', quality: 'critical', answer: 'Within a few seconds is fine. The product page itself must be exact.' },
      { id: 'latency', q: 'Latency target?', quality: 'useful', answer: 'P99 under 300 ms for search and product pages.' },
      { id: 'writes', q: 'How often do products change?', quality: 'useful', answer: '~500 updates/s (prices, stock levels, new listings).' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$14,000/month (search results are large, so bandwidth is a real cost).' },
      { id: 'ml', q: 'Should we use a neural ranking model?', quality: 'irrelevant', answer: 'Maybe someday. Lexical relevance is fine for now.' },
      { id: 'logo', q: 'Can the search box show our logo?', quality: 'irrelevant', answer: 'Not architecture.' },
    ],
  },
  estimation: [
    { id: 'search', label: 'Peak searches per second', unit: 'req/s', truth: 7200, steps: ['12,000 req/s × 60% searches', '≈ 7,200 searches/s'] },
    { id: 'index', label: 'Index size (one copy)', unit: 'GB', truth: 300, steps: ['50M products × ~6 KB', '≈ 300 GB of source documents (the inverted index adds overhead)'] },
    {
      id: 'scan',
      label: 'Rows a LIKE query scans without an index',
      unit: 'rows',
      truth: 50_000_000,
      steps: ["WHERE description LIKE '%wireless headphones%' cannot use a B-tree index", 'so it reads every row: ~50M per query'],
    },
  ],
  types: [
    { id: 'search', label: 'GET /search?q=', share: 0.6, cls: 'read', reqKB: 0.3, respKB: 6, search: true, searchCost: 25 },
    { id: 'product', label: 'GET /products/:id', share: 0.36, cls: 'read', reqKB: 0.3, respKB: 4, cacheable: true, dbOps: 2, hotKeyShare: 0.02 },
    { id: 'update', label: 'PATCH /products/:id', share: 0.04, cls: 'write', reqKB: 2, respKB: 0.3, cacheable: true, indexed: true },
  ],
  peakRps: 12_000,
  avgRps: 4_000,
  context: { clientRttMs: 40, workingSetGB: 40, storageGB: 600, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.999, p99Ms: 300, budget: 14000 },
  starter: design([[['client', 'client']]], [], {}, ['client']),
  incident: {
    atSec: 70,
    durationSec: 50,
    failure: 'node_down',
    target: 'role:search|role:db',
    title: 'A search node died during the sale',
    changes: [
      { atSec: 30, text: 'Black Friday sale started: homepage links to /search?q=deals' },
      { atSec: 68, text: 'Cloud provider: instance retirement notice for one search data node' },
    ],
    rootCause: 'One search data node was terminated. With replicas, its shards are served from copies on other nodes and only capacity drops. Without replicas, the shards it held are missing and searches fail or return partial results.',
    diagnosis: [
      { id: 'node', text: 'A search node was lost; whether that hurts depends on index replicas and spare capacity', correct: true, feedback: 'Yes. The node vanished, capacity dropped by 1/N, and shards without a replica copy became unavailable.' },
      { id: 'db', text: 'PostgreSQL is overloaded by the sale', correct: false, feedback: 'Postgres serves product pages and updates. Its load did not change when the node died.' },
      { id: 'reindex', text: 'A full reindex is running', correct: false, feedback: 'No reindex was started; indexing volume is normal.' },
      { id: 'cache', text: 'The product cache was flushed', correct: false, feedback: 'The cache hit ratio is unchanged.' },
    ],
  },
  teaching: {
    whatHappened: 'Searches need an inverted index. A relational database answers "contains these words" by scanning the whole table, so search traffic dominated the database. With a search cluster, losing one node only costs capacity if every shard has a replica.',
    why: "A B-tree index helps prefix and exact lookups, not LIKE '%word%' or relevance ranking. Search engines precompute term → document lists, so a query reads only the matching postings.",
    signals: ['DB CPU pegged while product-page traffic is modest', 'Slow-query logs full of LIKE scans', 'After adding a search cluster: search latency stable, DB load drops sharply', 'During the incident: "missing shards" errors without replicas'],
    fixes: [
      { fix: 'Dedicated search cluster (Elasticsearch / OpenSearch) for search queries', tradeoff: 'A second copy of the data to keep in sync; another system to operate.' },
      { fix: 'Index replicas (≥1) and N+1 data nodes', tradeoff: 'Every replica also indexes every update: more hardware.' },
      { fix: 'Index updates through a queue or CDC (Debezium) instead of dual writes from the app', tradeoff: 'A few seconds of indexing lag, but no silent divergence.' },
      { fix: 'Postgres full-text search (tsvector + GIN) for smaller catalogs', tradeoff: 'Simpler, but weaker relevance and it competes with OLTP load.' },
    ],
    seniorView: 'The database stays the source of truth; the search index is a derived view you can rebuild. Design for reindexing (aliases, blue/green indexes) from day one.',
  },
  hints: [
    "7,200 searches/s × a full scan each is far beyond any single database. What kind of index answers 'contains these words'?",
    'Updates must reach the search index too. What happens if that write fails?',
    'If a search node dies, which shards are still available?',
  ],
  naiveSolution: design(
    [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 10 }]], [['cache', 'redis', { memoryGB: 48 }], ['db', 'postgres', { size: 'large', readReplicas: 1 }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
  ),
  referenceSolution: design(
    [
      [['client', 'client']],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 10 }]],
      [['cache', 'redis', { memoryGB: 40, replicas: 1 }], ['db', 'postgres', { size: 'large', readReplicas: 1 }], ['es', 'elasticsearch', { dataNodes: 5, size: 'large', replicas: 1 }]],
    ],
    [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }], ['app', 'es', { timeoutMs: 1000 }]],
    { metrics: true, alerting: true },
  ),
};
