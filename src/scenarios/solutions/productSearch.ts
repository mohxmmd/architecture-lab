import type { Design, NodeSpec } from '../../engine/types';
import { design } from '../builder';
import { productSearch } from '../productSearch';
import type { SolutionGuide } from '../schema';

/** The reference with a few settings changed. */
const variant = (patch: (n: Record<string, NodeSpec>) => void): Design => {
  const d = structuredClone(productSearch.referenceSolution);
  patch(Object.fromEntries(d.nodes.map((n) => [n.id, n])));
  return d;
};

export const productSearchSolution: SolutionGuide = {
  walkthrough: [
    'At the Black Friday peak of 12K req/s, 60% are searches (~7,200/s), 36% product pages (~4,300/s) and 4% updates (~480/s).',
    'A search is "products containing these words, ranked by relevance". A B-tree index cannot answer LIKE \'%word%\', so Postgres scans rows: ~25 row reads per search, ~180K/s in total. No replica count fixes that.',
    'A search engine keeps an inverted index: for each term, the list of products that contain it. A query reads only the matching lists. Elasticsearch with 5 large data nodes runs at ~75% at peak.',
    'The catalog is 50M products × 6 KB ≈ 300 GB. Every shard has 1 replica on another node, so when a node dies its shards are still served and only capacity drops. 4 nodes would not survive losing one.',
    'Product pages must be exact (price, stock), so they read from Postgres, the source of truth, through a 40 GB Redis cache. The search index is a derived copy that may be a second behind.',
    'Updates go to Postgres first, then to the index. In production that second write should come from a queue or change data capture (Debezium), so a failed index write is retried instead of silently lost.',
    'The total is ~$12.0K/month against $14K. Internet egress (52 TB of 6 KB result pages) is the largest line, then the search cluster.',
  ],
  nodeNotes: {
    lb: 'Spreads 12K req/s over 10 app instances; two nodes so the entry point survives a node loss.',
    app: 'Routes searches to Elasticsearch and product pages to Redis/Postgres. 10 instances at ~41% CPU: most of the work happens in the stores.',
    cache: '40 GB holds the hot product pages (the items on sale). A replica keeps the cache warm through a node failure.',
    db: 'The source of truth for products, prices and stock. With the cache in front it runs at ~9% at peak; the replica is for failover and reports.',
    es: '5 large data nodes, every shard with one replica: ~75% CPU at peak, and still enough capacity with one node gone. The 1 s refresh interval makes updates searchable within about a second.',
  },
  alternatives: [
    {
      id: 'postgres-only',
      title: 'Scale Postgres instead of adding a search engine',
      idea: 'No search cluster: an XLarge Postgres with 4 read replicas runs the LIKE queries.',
      design: design(
        [
          [['client', 'client']],
          [['lb', 'loadBalancer']],
          [['app', 'appServer', { instances: 10 }]],
          [['cache', 'redis', { memoryGB: 40, replicas: 1 }], ['db', 'postgres', { size: 'xlarge', readReplicas: 4 }]],
        ],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'fail',
      pros: ['One database, one copy of the data, no sync problem', 'Always-fresh results'],
      cons: ['Row scans scale with catalog size, not with result size: the database still runs over 100% and availability is ~44%', '~$14.4K/month, over budget, and five XLarge instances for one query pattern', 'No relevance ranking or typo tolerance'],
      whenToChoose: 'Small catalogs (thousands of rows). Postgres full-text search (tsvector + GIN index) goes further before you need a separate engine.',
    },
    {
      id: 'no-replicas',
      title: 'Search cluster without replicas',
      idea: 'The same 5 large nodes, but every shard exists only once.',
      design: variant((n) => {
        n.es.config.replicas = 0;
      }),
      expect: 'fail',
      pros: ['Half the indexing work: updates are applied once', 'Same cost here, or a smaller cluster for the same load'],
      cons: ['When a node dies, the shards it held are gone until it is replaced: searches fail or return partial results (~96% availability)', 'A restore from snapshot takes minutes to hours'],
      whenToChoose: 'Bulk reindexing (temporarily set replicas to 0, then back to 1), or an index you can rebuild and briefly do without.',
    },
    {
      id: 'four-nodes',
      title: 'A smaller cluster: 4 large nodes',
      idea: 'Replicas on, but one node fewer to save ~$720/month.',
      design: variant((n) => {
        n.es.config.dataNodes = 4;
      }),
      expect: 'fail',
      pros: ['~$11.3K/month', 'Still has a copy of every shard'],
      cons: ['Already at ~93% CPU at peak; when a node dies, three nodes take four nodes\' load and availability falls to ~84%', 'Replicas protect the data, not the capacity: size for N+1'],
      whenToChoose: 'When peak load leaves room for losing a node, which is not the case on Black Friday.',
    },
    {
      id: 'ten-medium',
      title: '10 medium search nodes instead of 5 large',
      idea: 'The same total CPU and cost, spread over twice as many smaller nodes.',
      design: variant((n) => {
        n.es.config.dataNodes = 10;
        n.es.config.size = 'medium';
      }),
      expect: 'pass',
      pros: ['Losing a node removes 10% of capacity instead of 20%', 'Smaller shards recover faster after a failure'],
      cons: ['Runs a little hotter at peak (~83%)', 'More nodes to patch and more shards to coordinate per query'],
      whenToChoose: 'When the blast radius of a single node matters more than per-node efficiency.',
    },
    {
      id: 'no-cache',
      title: 'Drop the product-page cache',
      idea: 'Serve product pages straight from Postgres; the search cluster stays.',
      design: design(
        [
          [['client', 'client']],
          [['lb', 'loadBalancer']],
          [['app', 'appServer', { instances: 10 }]],
          [['db', 'postgres', { size: 'large', readReplicas: 1 }], ['es', 'elasticsearch', { dataNodes: 5, size: 'large', replicas: 1 }]],
        ],
        [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }], ['app', 'es', { timeoutMs: 1000 }]],
        { metrics: true, alerting: true },
      ),
      expect: 'pass',
      pros: ['~$1K/month cheaper (~$11.0K)', 'Product pages are always exact: no cache invalidation'],
      cons: ['Postgres goes from ~9% to ~41% at peak, so there is less room for growth or a replica failure', 'One very hot sale item now hits the database on every view'],
      whenToChoose: 'A reasonable choice at this size. Add the cache when database load, not habit, asks for it.',
    },
  ],
  facts: [
    { text: 'Elastic recommends keeping shards between about 10 GB and 50 GB. The 300 GB catalog here fits in 6 to 30 primary shards.', source: 'Elastic docs, Size your shards' },
    { text: 'Elasticsearch is "near real-time": new documents become searchable at the next refresh, every 1 second by default. A longer refresh interval makes bulk indexing cheaper.', source: 'Elasticsearch reference, refresh API' },
    { text: 'Elasticsearch and OpenSearch are built on Apache Lucene, the search library Doug Cutting started in 1999. OpenSearch is the fork AWS made from Elasticsearch 7.10 in 2021, after Elastic changed its license.' },
    { text: 'BM25 has been the default relevance scoring in Elasticsearch since version 5.0. It rewards rare terms and stops rewarding a term after it repeats a few times in the same document.' },
  ],
};
