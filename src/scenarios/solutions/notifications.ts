import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { EdgeConfig } from '../../engine/types';
import type { SolutionGuide } from '../schema';

const M = { metrics: true, alerting: true };
const client: NodeTuple = ['client', 'client', {}, 'Internal services'];
const provider: NodeTuple = ['provider', 'externalService', { capacityRps: 8000, latencyMs: 150, errorRate: 0.002 }, 'SMS/Email Provider'];
const careful: Partial<EdgeConfig> = { timeoutMs: 5000, retries: 2, backoff: 'exponential_jitter', retryBudget: 0.2, circuitBreaker: true };

/** API → queue → workers → provider, like the reference, with a choice of queue and worker count. */
const queued = (queue: NodeTuple, workers: number) =>
  design(
    [[client], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 4 }]], [queue, ['cache', 'redis', { replicas: 1 }]], [['workers', 'worker', { instances: workers, concurrency: 100 }]], [['db', 'postgres', { size: 'large' }], provider]],
    [
      ['client', 'lb'],
      ['lb', 'app'],
      ['app', queue[0], { timeoutMs: 500 }],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'db', { timeoutMs: 1000 }],
      [queue[0], 'workers'],
      ['workers', 'db', { timeoutMs: 1000 }],
      ['workers', 'provider', careful] as EdgeTuple,
    ],
    M,
  );
const kafka: NodeTuple = ['kafka', 'kafka', { partitions: 24, dlq: true }];

export const notificationsSolution: SolutionGuide = {
  walkthrough: [
    '150M notifications a day is ~1,750 sends/s on average and ~4,200/s at peak. With status reads (30% of calls) the API peaks at ~6,000 req/s.',
    'Callers need a fast acknowledgement (p99 < 300 ms), not a delivered SMS. Delivery may take up to 2 minutes. That gap is the whole design: accept now, deliver later.',
    'The provider is the weak link: 150 ms normally, ~3 s during the incident, with 30% of its capacity. Any request that waits for it inherits its bad day.',
    'So the API only writes the request to Kafka (a few ms) and answers. A 45 s provider stall at 4,200 msg/s leaves ~189K messages queued; Kafka stores that easily on disk.',
    'Workers drain the queue. Little\'s law says 4,200/s × 0.15 s ≈ 630 calls in flight; 14 workers × 100 concurrent calls leaves room for the slow period. Worst delay in the run is ~40 s, well under 2 minutes.',
    'Worker calls to the provider use exponential backoff with jitter, a retry budget (retries ≤ 20% of traffic) and a circuit breaker, so retries cannot multiply load on a provider that is already struggling. A dead-letter queue keeps messages that keep failing.',
    'Postgres records each notification and its status; Redis caches status reads. Total ~$3.5K/month against $4K.',
  ],
  nodeNotes: {
    lb: 'Spreads ~6K req/s over the API instances and routes around a dead one.',
    app: 'A thin API: validate, write to Kafka, record the request, answer 202 Accepted. It never calls the provider, so provider latency never reaches callers. 4 instances run at ~33% CPU.',
    kafka: 'The buffer between "accepted" and "delivered". 24 partitions let up to 24 consumers read in parallel; messages wait safely on disk while the provider is slow. The DLQ holds messages that failed every retry.',
    cache: 'Caches delivery status for GET /notify/:id, which is 30% of API calls.',
    workers: 'Consume from Kafka and call the provider with backoff, jitter, a retry budget and a circuit breaker. They run flat out at peak; that is fine, the queue absorbs the difference.',
    db: 'Stores each notification and its status. Both the API (create) and workers (status updates) write to it, so a large instance.',
    provider: 'The third-party SMS/email service: 8K sends/s contract limit, ~150 ms. You cannot make it faster; you can only stop it from taking you down with it.',
  },
  alternatives: [
    {
      id: 'sync-careful',
      title: 'Stay synchronous, but retry carefully',
      idea: 'No queue. The API calls the provider directly, with backoff, jitter, a retry budget and a circuit breaker on that call.',
      design: design(
        [[client], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 8 }]], [['cache', 'redis', { replicas: 1 }], ['db', 'postgres', { size: 'large' }], provider]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }], ['app', 'provider', careful] as EdgeTuple],
        M,
      ),
      expect: 'fail',
      pros: ['Cheapest design (~$2.1K/month)', 'Callers learn the delivery result immediately', 'No queue to operate'],
      cons: ['Good retry hygiene stops the retry storm, but threads still wait seconds for a slow provider', 'When the breaker opens, those sends fail instead of waiting: availability falls to ~75% and p99 to 330 ms'],
      whenToChoose: 'Low volume, or when the caller truly must know the result now (and can handle failure).',
    },
    {
      id: 'sqs',
      title: 'SQS instead of Kafka',
      idea: 'The same pipeline, with a managed queue billed per request instead of Kafka brokers.',
      design: queued(['queue', 'sqs', {}], 14),
      expect: 'fail',
      pros: ['Nothing to operate: no brokers, partitions or disks', 'Built-in dead-letter queue and per-message retry visibility'],
      cons: ['Send, receive and delete are three billed requests per message: ~$5.5K/month here, which puts the design at ~$8.3K', 'Batching 10 messages per call would cut that ~10×, but needs client work', 'No replay of old messages'],
      whenToChoose: 'Lower volume (a few hundred messages/s), or with batching. Kafka wins when volume is high and steady, or when you need replay.',
    },
    {
      id: 'fewer-workers',
      title: 'Fewer workers, more queueing',
      idea: 'The reference with 6 workers instead of 14: let the queue hold peaks longer instead of draining them fast.',
      design: queued(kafka, 6),
      expect: 'pass',
      pros: ['~$560/month cheaper (~$3.0K total)', 'Workers write to Postgres more evenly, so the database is calmer and API p99 drops to ~47 ms'],
      cons: ['Worst delivery delay grows to ~60 s: half the 2-minute budget is gone before any provider trouble', 'Less margin for a longer outage or a bigger campaign'],
      whenToChoose: 'When delivery delay has slack and cost matters. Alert on consumer lag in seconds.',
    },
    {
      id: 'too-few-workers',
      title: 'Too few workers',
      idea: 'Only 3 workers: the queue keeps everything safe, but drains too slowly.',
      design: queued(kafka, 3),
      expect: 'fail',
      pros: ['Cheapest queued design (~$2.8K/month)', 'Nothing is lost: the API stays fast and every message is eventually sent'],
      cons: ['Messages wait up to ~156 s, past the 2-minute limit. One-time passwords arrive after the user gave up'],
      whenToChoose: 'Never for time-sensitive messages. It shows that a queue moves the problem from errors to delay; it does not remove it.',
    },
  ],
  facts: [
    {
      text: 'Adding jitter to exponential backoff spreads retries out in time. In AWS\'s simulations, "full jitter" (a random wait between 0 and the backoff) cut total work and completion time compared with backoff alone.',
      source: 'Marc Brooker, Exponential Backoff And Jitter, AWS Architecture Blog (2015)',
    },
    { text: 'Little\'s law, L = λW: the number of requests in flight equals arrival rate × time each one spends. When a dependency gets 20× slower, you need 20× the threads or connections to keep the same throughput.', source: 'John Little, Operations Research (1961)' },
    { text: 'Kafka was built at LinkedIn and open-sourced in 2011. By 2019 LinkedIn\'s Kafka clusters handled more than 7 trillion messages a day.', source: 'LinkedIn engineering blog (2019)' },
    { text: 'SQS standard queues deliver at least once, so a message can arrive twice. FIFO queues deduplicate messages sent with the same deduplication ID within a 5-minute window.', source: 'Amazon SQS documentation' },
  ],
};
