import { getComponent } from '../catalog';
import type { EvaluationResult } from '../engine/evaluate';
import type { Design, NodeSpec } from '../engine/types';

export interface ReviewQuestion {
  id: string;
  question: string;
  /** What a strong answer covers (revealed after the player answers). */
  strongAnswer: string[];
}

interface Rule {
  id: string;
  when: (d: Design, ev: EvaluationResult) => NodeSpec | boolean | undefined;
  ask: (n: NodeSpec | undefined, d: Design) => Omit<ReviewQuestion, 'id'>;
}

const find = (d: Design, kind: string) => d.nodes.find((n) => n.kind === kind);
const label = (n: NodeSpec | undefined) => (n ? (n.label ?? getComponent(n.kind).label) : 'it');

const RULES: Rule[] = [
  {
    id: 'pg-no-standby',
    when: (d) => d.nodes.find((n) => n.kind === 'postgres' && n.config.standby !== true),
    ask: (n) => ({
      question: `Your ${label(n)} primary dies at peak. What is your RTO and RPO, and who or what promotes a new primary?`,
      strongAnswer: ['Synchronous standby / Multi-AZ for automatic failover (~30s RTO, RPO≈0)', 'Async replicas promote faster than a restore but can lose recent writes', 'Fencing the old primary to avoid split brain', 'Clients must reconnect: connection storms after failover'],
    }),
  },
  {
    id: 'pg-replicas',
    when: (d) => d.nodes.find((n) => n.kind === 'postgres' && typeof n.config.readReplicas === 'number' && n.config.readReplicas > 0),
    ask: () => ({
      question: 'A user updates their profile, reloads, and sees the old value. Why, and how do you give read-your-writes consistency?',
      strongAnswer: ['Replica lag: the read went to a replica', 'Route reads after a write to the primary for a short window (session stickiness)', 'Or track the LSN/version and wait for the replica to catch up', 'Cache invalidation must also follow writes'],
    }),
  },
  {
    id: 'redis',
    when: (d) => find(d, 'redis'),
    ask: (n) => ({
      question: `${label(n)} is flushed at peak traffic. What happens to your database in the next 10 seconds?`,
      strongAnswer: ['All reads miss: DB load = raw read traffic (often 10–20×)', 'Need DB headroom or protection: request coalescing, load shedding, rate limiting misses', 'Warm the cache gradually; replicas for Redis to avoid cold starts', 'Alert on hit ratio, not just errors'],
    }),
  },
  {
    id: 'kafka',
    when: (d) => find(d, 'kafka'),
    ask: (n) => ({
      question: `How did you choose ${label(n)}'s partition count and partition key? What ordering guarantees do you give consumers?`,
      strongAnswer: ['Partitions ≥ max consumer parallelism you will ever need (they are hard to change later)', 'Ordering only within a partition: key by entity (order id, conversation id)', 'Low-cardinality keys create hot partitions', 'Consumers must be idempotent: at-least-once delivery means duplicates'],
    }),
  },
  {
    id: 'tenant-leakage',
    when: (d) => d.nodes.find((n) => n.kind === 'apiGateway' && n.config.tenantQuotas === true),
    ask: () => ({
      question: 'Tenants share your app servers, cache and database. How do you guarantee tenant A can never read tenant B\'s data, even through a bug?',
      strongAnswer: ['Tenant id comes from the authenticated token, never from the request body or URL', 'Enforce it in the data layer too: Postgres row-level security, tenant-prefixed cache keys, per-tenant encryption keys', 'Tests and audits that try cross-tenant access', 'Silo the largest or most sensitive tenants (own schema / database) when isolation matters more than cost'],
    }),
  },
  {
    id: 'multi-region',
    when: (d) => d.nodes.some((n) => n.region && n.region !== 'us-east'),
    ask: () => ({
      question: 'You run in two regions. Two users update the same record in different regions at the same moment. What happens, and how much data do you lose if a region dies?',
      strongAnswer: ['Async multi-region replication: last writer wins (by timestamp) unless you add conflict handling', 'RPO = replication lag at the moment of failure; sync replication makes it zero but adds the RTT to every write', 'Route each record\'s writes to a home region to avoid conflicts', 'RTO = health-check detection + DNS TTL (+ capacity in the surviving region)'],
    }),
  },
  {
    id: 'search-sync',
    when: (d) => find(d, 'elasticsearch'),
    ask: (n) => ({
      question: `A product update commits in the database but the write to ${label(n)} fails. What do users see, and how do you keep the index in sync?`,
      strongAnswer: ['Dual writes from the app silently diverge: the index shows the old price', 'Index from a queue or change data capture (outbox / Debezium) so every committed change is eventually indexed', 'Idempotent, versioned index updates (external version = row version)', 'Periodic reconciliation and the ability to rebuild the index from the source of truth'],
    }),
  },
  {
    id: 'cassandra-consistency',
    when: (d) => find(d, 'cassandra'),
    ask: (n) => ({
      question: `Which consistency level do reads and writes to ${label(n)} use, and what happens when one replica of a partition is down?`,
      strongAnswer: ['QUORUM writes + QUORUM reads (R + W > RF) read the latest acknowledged write', 'RF=3 at QUORUM tolerates one replica down per partition; ALL does not', 'ONE is faster but can read stale data; hinted handoff and repair converge later', 'LOCAL_QUORUM for multi-datacenter to avoid cross-region latency'],
    }),
  },
  {
    id: 'dynamo-hot-key',
    when: (d) => find(d, 'dynamodb'),
    ask: (n) => ({
      question: `What is the busiest partition key in ${label(n)}, and what happens when it gets more than 1,000 writes per second?`,
      strongAnswer: ['A single partition key is capped (~1K WCU, 3K RCU): requests throttle regardless of table capacity', 'Write sharding: add a random suffix to hot keys and scatter-gather on read', 'Cache hot reads (DAX / Redis)', 'Model access patterns first: the key design decides scalability'],
    }),
  },
  {
    id: 'dns-failover',
    when: (d) => find(d, 'dns'),
    ask: (n) => ({
      question: `Your primary region goes dark. How long until users reach the standby through ${label(n)}, and what decides that time?`,
      strongAnswer: ['Health-check detection (e.g. 3 × 10 s) plus TTL expiry in client and resolver caches', 'Some clients ignore TTLs: anycast or a global load balancer fails over faster', 'The standby must already have capacity (or scale before traffic arrives)', 'Data: is the standby region up to date (replication lag = data loss window)?'],
    }),
  },
  {
    id: 'standard-queue',
    when: (d) => d.nodes.find((n) => n.kind === 'sqs' && n.config.queueType !== 'fifo'),
    ask: (n) => ({
      question: `${label(n)} is a standard queue. What happens if a message is delivered twice, or out of order?`,
      strongAnswer: ['At-least-once delivery: consumers must be idempotent (dedupe by message or business id)', 'No ordering: carry versions or timestamps and ignore stale updates', 'FIFO queues give ordering per message group at lower throughput', 'Visibility timeout must exceed processing time, or messages are processed twice'],
    }),
  },
  {
    id: 'retries-no-backoff',
    when: (d) => d.edges.some((e) => e.config.retries > 0 && e.config.backoff === 'none'),
    ask: () => ({
      question: 'Some of your retries have no backoff. Walk me through what happens when that dependency becomes 10× slower.',
      strongAnswer: ['Timeouts fire → immediate retries multiply load (up to (1+r)×)', 'The dependency gets slower → more timeouts: a retry storm', 'Exponential backoff + jitter, retry budgets (~10–20%)', 'Circuit breakers to fail fast'],
    }),
  },
  {
    id: 'external-no-breaker',
    when: (d) => d.edges.some((e) => d.nodes.find((n) => n.id === e.target)?.kind === 'externalService' && !e.config.circuitBreaker),
    ask: () => ({
      question: 'The third-party provider hangs for 30 seconds. What happens to your thread pools and to unrelated endpoints?',
      strongAnswer: ["Little's law: in-flight calls = rate × latency → threads exhausted", 'Unrelated endpoints sharing the pool fail too (no bulkhead)', 'Tight timeouts, circuit breaker, separate pools (bulkheads)', 'Move the call off the request path (queue + worker)'],
    }),
  },
  {
    id: 'single-lb',
    when: (d) => d.nodes.find((n) => (n.kind === 'loadBalancer' || n.kind === 'apiGateway') && n.config.mode !== 'managed' && n.config.nodes === 1),
    ask: (n) => ({
      question: `Your ${label(n)} runs on a single node. What happens when it dies?`,
      strongAnswer: ['Total outage: it is a single point of failure', 'Run ≥2 nodes across zones, with DNS/anycast failover', 'Managed LBs handle this for you, at a cost'],
    }),
  },
  {
    id: 'autoscale',
    when: (d) => d.nodes.find((n) => n.config.autoscale === true),
    ask: () => ({
      question: 'Traffic goes up 10× within 30 seconds. Is your autoscaler fast enough?',
      strongAnswer: ['Instances take tens of seconds to minutes to boot and warm', 'Keep headroom or scale on leading indicators', 'Queue and shed load while scaling', 'Downstream dependencies (DB connections) must scale too'],
    }),
  },
  {
    id: 'no-observability',
    when: (d) => !d.platform.metrics || !d.platform.alerting,
    ask: () => ({
      question: 'How would you have detected this incident, and what would have paged you?',
      strongAnswer: ['SLO-based alerts on error rate and latency (burn rates)', 'Saturation metrics per component (USE / RED)', 'Logs and traces to find the root cause quickly', 'Without metrics, customers become your monitoring'],
    }),
  },
  {
    id: 'over-budget',
    when: (_d, ev) => ev.checks.some((c) => c.id === 'budget' && !c.pass),
    ask: () => ({
      question: 'You are over budget. What would you cut first, and what risk would that add?',
      strongAnswer: ['Find the biggest line item (often bandwidth or databases)', 'Right-size over-provisioned components', 'Shift bytes to CDN / object storage; cache to shrink DBs', 'State the reliability tradeoff explicitly'],
    }),
  },
  {
    id: 'growth',
    when: () => true,
    ask: () => ({
      question: 'Traffic grows 10× next year. Which component breaks first, and what is your plan?',
      strongAnswer: ['Name the component and its limiting resource (use the capacity analysis)', 'Stateless tiers scale out; stateful tiers need partitioning', 'Cost grows too: what becomes the dominant line item?'],
    }),
  },
];

export function reviewQuestions(design: Design, ev: EvaluationResult, max = 5): ReviewQuestion[] {
  const out: ReviewQuestion[] = [];
  for (const r of RULES) {
    if (out.length >= max) break;
    const m = r.when(design, ev);
    if (!m) continue;
    out.push({ id: r.id, ...r.ask(typeof m === 'object' ? m : undefined, design) });
  }
  return out;
}
