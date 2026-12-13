import { design, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const obs = { metrics: true, alerting: true };
const scheduler: NodeTuple = ['client', 'client', {}, 'URL scheduler'];
const web: NodeTuple = ['web', 'externalService', { capacityRps: 6000, latencyMs: 600, errorRate: 0.01 }, 'The web (sites)'];
const variant = (o: { queue?: NodeTuple; workers?: Record<string, number>; db?: NodeTuple }) =>
  design(
    [
      [scheduler],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 3 }]],
      [o.queue ?? ['queue', 'kafka', { partitions: 24, partitionKey: 'fine' }], ['cache', 'redis', { memoryGB: 4, replicas: 1 }]],
      [['workers', 'worker', o.workers ?? { instances: 6, concurrency: 1000 }]],
      [o.db ?? ['db', 'postgres', { size: 'large', standby: true }], web],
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
    obs,
  );

export const webCrawlerSolution: SolutionGuide = {
  walkthrough: [
    'Peak is 3,000 URLs/s to fetch, each taking ~600 ms, plus a few status lookups. The scheduler only needs "accepted"; the fetch can happen within 2 minutes.',
    'Little\'s law sizes the fetchers: in flight = 3,000/s × 0.6 s ≈ 1,800 open fetches. When sites slow to 3 s, that becomes ~9,000. The limit is open connections, not CPU.',
    'So the API just appends the URL to Kafka (the URL frontier) and answers in milliseconds. A slowdown turns into frontier lag, never into errors for the scheduler.',
    'Six workers with async I/O hold up to 1,000 fetches each: room for the bad day. Parsing costs CPU too (about 3× a normal request), which keeps them busy at peak.',
    'Fetches get a long timeout (10 s), one retry with backoff and jitter, a retry budget and a circuit breaker, so slow sites are not hammered.',
    'Page metadata lands in Postgres: ~3K writes/s on a large primary with a standby. With ~5 TB stored on two copies, gp3 storage is a quarter of the bill. Total ≈ $4.3K/month against $5.5K.',
  ],
  nodeNotes: {
    lb: 'Entry point for the scheduler\'s submit calls; tiny load.',
    app: 'Three small API instances: validate the URL, append it to the frontier, answer "accepted".',
    queue: 'Kafka as the URL frontier, 24 partitions. Keyed finely so one big site does not end up in one partition (per-host politeness is enforced by the fetchers).',
    cache: 'Answers status lookups for recently crawled pages.',
    workers: 'Six fetchers with 1,000 concurrent fetches each (async I/O), parsing pages and writing metadata.',
    db: 'Large Postgres with a standby for page metadata (URL, status, hash, last fetched).',
    web: 'The sites themselves: ~600 ms per fetch on a normal day, much slower during the incident. Not under our control.',
  },
  alternatives: [
    {
      id: 'sync',
      title: 'Fetch synchronously in the API',
      idea: 'No frontier: 20 app servers fetch each page while the scheduler waits for the answer.',
      design: design(
        [[scheduler], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 20 }]], [['db', 'postgres', { size: 'large', standby: true }], web]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }], ['app', 'web', { timeoutMs: 10_000, retries: 1, backoff: 'exponential_jitter' }]],
        obs,
      ),
      expect: 'fail',
      pros: ['Simple: one service, no queue', 'The caller learns the result at once'],
      cons: ['Each fetch holds an API thread for the site\'s whole response time: when sites slow down, only ~77% of submits succeed', 'p99 for "submit" becomes the slowest site\'s latency'],
      whenToChoose: 'An on-demand "preview this link" feature, at a few requests per second.',
    },
    {
      id: 'low-concurrency',
      title: 'Workers with thread-per-fetch concurrency',
      idea: 'The reference, but each worker runs only 50 fetches at a time, like a thread pool.',
      design: variant({ workers: { instances: 6, concurrency: 50 } }),
      expect: 'fail',
      pros: ['Simpler blocking code', 'Gentle on sites by accident'],
      cons: ['300 open fetches total against 1,800 needed: the frontier backs up to ~3.5 minutes, past the 2-minute promise', 'Throughput is set by latency, not by CPU, so the workers look idle while falling behind'],
      whenToChoose: 'Small crawls, or when each fetch needs heavy per-request CPU anyway.',
    },
    {
      id: 'more-workers',
      title: 'Fix low concurrency with more machines',
      idea: '30 workers with 50 fetches each instead of 6 with 1,000.',
      design: variant({ workers: { instances: 30, concurrency: 50 } }),
      expect: 'fail',
      pros: ['No code change from the blocking fetcher'],
      cons: ['~$6K/month, over the $5.5K budget: you are buying machines to wait on sockets', 'Still ~1.7 minutes of lag during the slowdown'],
      whenToChoose: 'As a stopgap while the fetcher moves to async I/O.',
    },
    {
      id: 'sqs',
      title: 'SQS as the URL frontier',
      idea: 'A managed queue instead of Kafka.',
      design: variant({ queue: ['queue', 'sqs'] }),
      expect: 'fail',
      pros: ['Nothing to operate', 'Per-message retries and a dead-letter queue'],
      cons: ['~5 billion URLs a month × send, receive, delete ≈ $6K in request fees: ~$9.6K/month in total', 'No replay of the frontier'],
      whenToChoose: 'Smaller crawls, or with batching (10 URLs per request) to cut the fees ~10×.',
    },
    {
      id: 'cassandra',
      title: 'Cassandra for page metadata',
      idea: 'The reference with a 3-node Cassandra cluster instead of Postgres.',
      design: variant({ db: ['db', 'cassandra', { nodes: 3 }] }),
      expect: 'pass',
      pros: ['~$3.2K/month: local NVMe instead of two copies of 5 TB on gp3', 'Writes scale by adding nodes'],
      cons: ['Queries only by key: no ad-hoc SQL over the crawl', 'Repairs and compaction to operate'],
      whenToChoose: 'When metadata grows by hundreds of GB a day and is read by URL.',
    },
  ],
  facts: [
    { text: 'Little\'s law, L = λW, holds for any stable system: the average number of items inside equals the arrival rate times the average time each spends there.', source: 'John Little, A Proof for the Queuing Formula L = λW (1961)' },
    { text: 'The original Google paper describes a crawler keeping roughly 300 connections open at once per crawler process, using asynchronous I/O and a queue of URLs.', source: 'Brin & Page, The Anatomy of a Large-Scale Hypertextual Web Search Engine (1998)' },
    { text: 'robots.txt is now an Internet standard: the Robots Exclusion Protocol was published as RFC 9309 in 2022, almost 30 years after it was proposed.', source: 'RFC 9309' },
    { text: 'Common Crawl publishes a free monthly crawl of billions of web pages, stored in S3 as WARC files.', source: 'commoncrawl.org' },
  ],
};
