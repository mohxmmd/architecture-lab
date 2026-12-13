import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { EdgeConfig } from '../../engine/types';
import type { SolutionGuide } from '../schema';

const client: NodeTuple = ['client', 'client', {}, 'Checkout apps'];
const psp: NodeTuple = ['psp', 'externalService', { capacityRps: 3000, latencyMs: 400, errorRate: 0.001 }, 'Payment Provider'];
/** Old app versions retry twice after 2.5 s with no backoff; we cannot change that. */
const clientEdge: Partial<EdgeConfig> = { timeoutMs: 2500, retries: 2, backoff: 'none' };
const careful: Partial<EdgeConfig> = { timeoutMs: 4000, retries: 1, backoff: 'exponential_jitter', retryBudget: 0.2 };

/** The reference shape with a different app config, provider call policy, or a Redis key store. */
function paymentDesign(app: Record<string, number | boolean>, pspEdge: Partial<EdgeConfig>, redisKeys = false) {
  return design(
    [[client], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 6, threads: 2000, ...app }]], [['db', 'postgres', { standby: true, size: 'large' }], ...(redisKeys ? [['cache', 'redis', { replicas: 1 }] as NodeTuple] : [])], [psp]],
    [['client', 'lb', clientEdge], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }], ...(redisKeys ? [['app', 'cache', { timeoutMs: 100 }] as EdgeTuple] : []), ['app', 'psp', pspEdge]],
    { metrics: true, alerting: true, logs: true },
  );
}

export const paymentSolution: SolutionGuide = {
  walkthrough: [
    '~900 charges/s at peak, plus status checks: ~3,000 req/s. The volume is modest; the hard requirement is zero double charges.',
    'The provider takes ~400 ms normally and seconds when degraded. Clients give up after 2.5 s and retry twice, and old app versions cannot be changed. A timeout does not mean the charge failed: it may still succeed after the client has gone.',
    'So every charge carries an idempotency key, created by the client and stored with the payment. A retry with the same key returns the first result instead of charging again, and the key is passed to the provider, which deduplicates on its side too.',
    'Our own call to the provider uses a 4 s timeout (longer than its normal p99), one retry with exponential backoff and jitter, and a retry budget, so we never add a burst of retries when the provider is weakest.',
    'Little\'s law sizes the app tier: 900/s × 0.4 s ≈ 360 calls in flight normally, but 900 × 3 s ≈ 2,700 when the provider slows. 6 instances × 2,000 threads cover the bad day; the CPU is barely used (~19%).',
    'Payment state needs strong consistency and must survive a database failure, so a large Postgres with a Multi-AZ standby, reading status from the primary.',
    'Total ~$2.9K/month against $6K, including ~$690 of storage (3 TB of payment records on the primary and its standby). Payment systems spend on correctness, not on capacity.',
  ],
  nodeNotes: {
    lb: 'Spreads ~3K req/s over the app instances and routes around a dead one.',
    app: 'Runs the payment state machine (created → pending → succeeded/failed). It checks the idempotency key before charging and passes it to the provider. 2,000 threads per instance because slow provider calls hold a thread each.',
    db: 'Payments, their states and idempotency keys, in one transaction. Large for headroom (~42% at peak), with a standby so a failed primary is replaced in a minute or two without losing committed payments.',
    psp: 'The payment provider: ~400 ms, 3,000 calls/s, supports an Idempotency-Key header. You cannot fix its latency, only how you react to it.',
  },
  alternatives: [
    {
      id: 'no-keys',
      title: 'Better timeouts and backoff, no idempotency keys',
      idea: 'Fix our retry policy (4 s timeout, backoff, jitter, budget) but do not deduplicate.',
      design: paymentDesign({ idempotencyKeys: false }, careful),
      expect: 'fail',
      pros: ['Fewer retries from our side', 'No key storage or lookups'],
      cons: ['Clients still retry after 2.5 s while the charge is in progress: ~34K duplicate charges in the run', 'Availability ~96% (target 98%)'],
      whenToChoose: 'Never for side effects that move money. Good retry hygiene is necessary but not sufficient.',
    },
    {
      id: 'no-retries',
      title: 'Turn off retries',
      idea: 'If retries cause duplicates, remove our retries to the provider entirely.',
      design: paymentDesign({ idempotencyKeys: false }, { timeoutMs: 4000, retries: 0 }),
      expect: 'fail',
      pros: ['We never resend a charge ourselves'],
      cons: ['The client edge retries anyway, and we cannot update old apps: still ~26K duplicate charges', 'Transient provider errors now fail the payment: ~96% availability'],
      whenToChoose: 'Never as the fix. You do not control every retry in the system; deduplication has to happen on the server.',
    },
    {
      id: 'short-timeouts',
      title: 'Idempotency keys with 2 s timeouts and instant retries',
      idea: 'Deduplicate correctly, but keep the original aggressive call policy to the provider.',
      design: paymentDesign({ idempotencyKeys: true }, { timeoutMs: 2000, retries: 2, backoff: 'none' }),
      expect: 'fail',
      pros: ['Zero duplicate charges: the keys work'],
      cons: ['A 2 s timeout is shorter than the provider\'s slow responses, so good charges are abandoned and retried at once', 'Availability ~96%, under the 98% target'],
      whenToChoose: 'Never. Correctness and availability are separate problems: keys prevent double charges; timeouts and backoff decide how many payments succeed.',
    },
    {
      id: 'small-pool',
      title: 'Idempotency keys with a normal thread pool',
      idea: 'The reference, but with 400 threads per instance, a typical default.',
      design: paymentDesign({ idempotencyKeys: true, threads: 400 }, careful),
      expect: 'fail',
      pros: ['Less memory per instance', 'Zero duplicate charges'],
      cons: ['When the provider slows to seconds, 6 × 400 threads cannot hold ~2,700 calls in flight: requests queue and fail, availability ~88%'],
      whenToChoose: 'Only with non-blocking I/O (async clients), where waiting costs a little memory instead of a thread.',
    },
    {
      id: 'redis-keys',
      title: 'Idempotency keys in Redis',
      idea: 'The reference, plus a Redis cluster that stores idempotency keys with a 24 h TTL in front of Postgres.',
      design: paymentDesign({ idempotencyKeys: true }, careful, true),
      expect: 'pass',
      pros: ['Key lookups take well under a millisecond and keep load off the primary', 'Keys expire on their own'],
      cons: ['~$230/month more (~$3.1K total)', 'The key and the payment are no longer in one transaction: a crash between them can lose a key', 'Redis replication is asynchronous, so a failover can lose recent keys'],
      whenToChoose: 'Very high request rates. Most payment systems keep keys in the same database transaction as the payment, as the reference does.',
    },
  ],
  facts: [
    {
      text: 'Stripe accepts an Idempotency-Key header on POST requests and returns the saved result for any retry with the same key. Keys can be removed after they are at least 24 hours old.',
      source: 'Stripe API reference, Idempotent requests',
    },
    { text: 'Brandur Leach\'s well-known write-up shows how to build Stripe-style idempotency keys in Postgres, with "atomic phases" so a retry resumes where the last attempt stopped.', source: 'Implementing Stripe-like Idempotency Keys in Postgres (2017)' },
    { text: 'The IETF HTTP APIs working group is standardising an Idempotency-Key request header so clients and servers agree on how to retry POST safely.', source: 'IETF draft, The Idempotency-Key HTTP Header Field' },
    { text: 'The Two Generals\' Problem shows that no protocol over an unreliable network can guarantee both sides agree an action happened. That is why a timeout is ambiguous, and why exactly-once effects come from deduplication.' },
    { text: 'Visa says its network can handle more than 65,000 transaction messages per second.', source: 'Visa fact sheet' },
  ],
};
