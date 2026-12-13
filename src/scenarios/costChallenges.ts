import type { Design } from '../engine/types';
import { design } from './builder';
import { iotTelemetry } from './iotTelemetry';
import { notifications } from './notifications';
import { productSearch } from './productSearch';
import type { AlternativeDesign, Scenario, SolutionGuide } from './schema';
import { SOLUTIONS } from './solutions';
import { urlShortener } from './urlShortener';

/**
 * Cost-optimisation challenges: start from a working but bloated design and cut the bill without
 * failing the brief. Owned by the content workstream; the home page lists COST_CHALLENGES.
 */
export interface CostChallenge {
  /** Scenario id to open (resolved by getScenario). */
  id: string;
  title: string;
  tagline: string;
  /** The scenario this challenge is based on. */
  baseScenarioId: string;
}

interface Def {
  base: Scenario;
  /** Tight: the reference fits with a little room, the bloated starter does not. */
  budget: number;
  tagline: string;
  /** The working but over-provisioned design the player starts from. */
  bloated: Design;
  /** Measured monthly costs, quoted in the brief and the guide (checked by costChallenges.test.ts). */
  bloatedCost: number;
  referenceCost: number;
  /** Where the money goes in the bloated design, and what to cut, one point per entry. */
  savings: string[];
  /** A design halfway between the two, to show that cutting blindly can break the brief. */
  overcut: { title: string; idea: string; design: Design; why: string };
}

const obs = { metrics: true, alerting: true };
const everything = { metrics: true, alerting: true, logs: true, tracing: true };

const DEFS: Def[] = [
  {
    base: urlShortener,
    budget: 7_500,
    tagline: 'The redirect service works. It also costs far more than it should.',
    bloatedCost: 13_100,
    referenceCost: 6_400,
    bloated: design(
      [
        [['client', 'client']],
        [['lb', 'loadBalancer', { nodes: 3 }]],
        [['app', 'appServer', { instances: 24, size: 'medium', dbPoolSize: 10 }]],
        [
          ['cache', 'redis', { memoryGB: 64, replicas: 1, coalescing: true }],
          ['db', 'postgres', { size: 'large', standby: true, readReplicas: 2 }],
        ],
      ],
      [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]],
      everything,
      ['client'],
    ),
    savings: [
      'The database is Large with a standby and two replicas, but behind a cache it only sees misses and creates: a medium primary with one replica is enough.',
      'Redis holds 64 GB for a ~30 GB hot set: 32 GB with one replica keeps it warm through a failure.',
      '24 app instances run at about half load; 16 handle the peak.',
      'Logs and tracing are billed per GB ingested; metrics and alerting are what the incident needs.',
    ],
    overcut: {
      title: 'Cut the cache too',
      idea: 'The lean app tier and database, but no Redis at all.',
      design: design(
        [[['client', 'client']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 16, dbPoolSize: 10 }]], [['db', 'postgres', { readReplicas: 1 }]]],
        [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }]],
        obs,
      ),
      why: 'The cache is what makes the small database possible: without it, 40K redirects/s land on a database sized for misses.',
    },
  },
  {
    base: notifications,
    budget: 4_000,
    tagline: 'Every notification gets delivered. The bill is the problem.',
    bloatedCost: 7_300,
    referenceCost: 3_500,
    bloated: design(
      [
        [['client', 'client', {}, 'Internal services']],
        [['lb', 'loadBalancer']],
        [['app', 'appServer', { instances: 8 }]],
        [['kafka', 'kafka', { brokers: 6, partitions: 48, dlq: true }], ['cache', 'redis', { replicas: 1, memoryGB: 16 }]],
        [['workers', 'worker', { instances: 16, size: 'large', concurrency: 100 }]],
        [['db', 'postgres', { size: 'large', standby: true }], ['provider', 'externalService', { capacityRps: 5000, latencyMs: 150, errorRate: 0.002 }, 'Push/SMS Provider']],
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
      everything,
      ['client', 'provider'],
    ),
    savings: [
      'Sixteen large workers wait on a provider that answers in 150 ms: the work is I/O, not CPU, so 14 medium workers with 100 calls in flight each keep up.',
      'Six Kafka brokers and 48 partitions for ~4,200 messages/s: three brokers handle hundreds of thousands per second.',
      'A standby for a database that only records message status: the brief tolerates a short failover.',
      'Eight app instances only validate and enqueue; four are enough. Logs and tracing add per-GB ingest.',
    ],
    overcut: {
      title: 'Cut the workers too far',
      idea: 'The lean design, but only 3 workers.',
      design: design(
        [
          [['client', 'client', {}, 'Internal services']],
          [['lb', 'loadBalancer']],
          [['app', 'appServer', { instances: 4 }]],
          [['kafka', 'kafka', { partitions: 24, dlq: true }], ['cache', 'redis', { replicas: 1 }]],
          [['workers', 'worker', { instances: 3, concurrency: 100 }]],
          [['db', 'postgres', { size: 'large' }], ['provider', 'externalService', { capacityRps: 5000, latencyMs: 150, errorRate: 0.002 }, 'Push/SMS Provider']],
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
        obs,
      ),
      why: 'Too few workers turn the queue into a growing backlog: notifications arrive minutes late, past the 2-minute promise.',
    },
  },
  {
    base: productSearch,
    budget: 13_500,
    tagline: 'Search is fast and never fails. It also runs on twice the hardware it needs.',
    bloatedCost: 21_700,
    referenceCost: 12_000,
    bloated: design(
      [
        [['client', 'client']],
        [['lb', 'loadBalancer']],
        [['app', 'appServer', { instances: 18 }]],
        [
          ['cache', 'redis', { memoryGB: 80, replicas: 2 }],
          ['db', 'postgres', { size: 'xlarge', standby: true, readReplicas: 2 }],
          ['es', 'elasticsearch', { dataNodes: 8, size: 'large', replicas: 2 }],
        ],
      ],
      [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }], ['app', 'es', { timeoutMs: 1000 }]],
      everything,
      ['client'],
    ),
    savings: [
      'Eight large search nodes with two replicas per shard: five nodes with one replica carry 7,200 searches/s, even with one node down during the incident.',
      'Redis holds 80 GB with two replicas for a 40 GB hot set.',
      'The database only serves product-page misses and updates: a large primary with one replica is enough, without a standby here.',
      'Eighteen app instances run at about a quarter load; ten are enough. Drop logs and tracing.',
    ],
    overcut: {
      title: 'Cut the search cluster to 4 nodes',
      idea: 'The lean design, but with 4 large search nodes instead of 5.',
      design: design(
        [
          [['client', 'client']],
          [['lb', 'loadBalancer']],
          [['app', 'appServer', { instances: 10 }]],
          [['cache', 'redis', { memoryGB: 40, replicas: 1 }], ['db', 'postgres', { size: 'large', readReplicas: 1 }], ['es', 'elasticsearch', { dataNodes: 4, size: 'large', replicas: 1 }]],
        ],
        [['client', 'lb'], ['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }], ['app', 'es', { timeoutMs: 1000 }]],
        obs,
      ),
      why: 'The incident kills a search node. Four nodes minus one cannot carry 7,200 searches/s, so searches fail until it returns.',
    },
  },
  {
    base: iotTelemetry,
    budget: 14_000,
    tagline: 'Every meter reading lands safely. Now make it affordable.',
    bloatedCost: 22_900,
    referenceCost: 13_300,
    bloated: design(
      [
        [['client', 'client', {}, 'Smart meters']],
        [['lb', 'loadBalancer']],
        [['app', 'appServer', { instances: 34 }]],
        [['kafka', 'kafka', { brokers: 6, partitions: 48, replicationFactor: 3, partitionKey: 'fine' }], ['cache', 'redis', { memoryGB: 48, replicas: 1 }]],
        [['workers', 'worker', { instances: 30, size: 'large', concurrency: 200 }]],
        [['cas', 'cassandra', { nodes: 16, replicationFactor: 3, consistency: 'quorum', partitionKey: 'fine' }]],
      ],
      [
        ['client', 'lb'],
        ['lb', 'app'],
        ['app', 'kafka', { timeoutMs: 500 }],
        ['app', 'cache', { timeoutMs: 100 }],
        ['app', 'cas', { timeoutMs: 1000 }],
        ['kafka', 'workers'],
        ['workers', 'cas', { timeoutMs: 1000, retries: 2 }],
      ],
      everything,
      ['client'],
    ),
    savings: [
      'Sixteen Cassandra nodes for ~58K readings/s × 3 replicas: ten nodes absorb it, and Kafka buffers the firmware burst.',
      'Thirty large workers: eighteen drain the log with room for the 1.7× burst.',
      'Thirty-four app instances only validate and publish; twenty are enough.',
      'Six brokers and a 48 GB replicated cache for dashboards that read a few GB: three brokers and 24 GB.',
    ],
    overcut: {
      title: 'Halve the workers',
      idea: 'The lean design, but with 9 workers instead of 18.',
      design: design(
        [
          [['client', 'client', {}, 'Smart meters']],
          [['lb', 'loadBalancer']],
          [['app', 'appServer', { instances: 20 }]],
          [['kafka', 'kafka', { brokers: 3, partitions: 24, replicationFactor: 3, partitionKey: 'fine' }], ['cache', 'redis', { memoryGB: 24 }]],
          [['workers', 'worker', { instances: 9, size: 'large', concurrency: 200 }]],
          [['cas', 'cassandra', { nodes: 10, replicationFactor: 3, consistency: 'quorum', partitionKey: 'fine' }]],
        ],
        [
          ['client', 'lb'],
          ['lb', 'app'],
          ['app', 'kafka', { timeoutMs: 500 }],
          ['app', 'cache', { timeoutMs: 100 }],
          ['app', 'cas', { timeoutMs: 1000 }],
          ['kafka', 'workers'],
          ['workers', 'cas', { timeoutMs: 1000, retries: 2 }],
        ],
        obs,
      ),
      why: 'The workers are the only path from Kafka to storage. Half of them drain the log at half the rate, and the firmware burst leaves a backlog older than the 60-second limit.',
    },
  },
];

const idOf = (base: Scenario) => `cost-${base.id}`;

export const COST_CHALLENGES: CostChallenge[] = DEFS.map((d) => ({
  id: idOf(d.base),
  title: `Cut the bill: ${d.base.title}`,
  tagline: d.tagline,
  baseScenarioId: d.base.id,
}));

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

function guideFor(d: Def): SolutionGuide {
  const base = SOLUTIONS[d.base.id];
  const alternatives: AlternativeDesign[] = [
    {
      id: 'starting',
      title: 'The starting design',
      idea: 'Everything from the brief, over-provisioned everywhere.',
      design: d.bloated,
      expect: 'fail',
      pros: ['Meets every performance and availability requirement with room to spare'],
      cons: [`About ${usd(d.bloatedCost)}/month against a ${usd(d.budget)} budget`, 'Most components run far below the load they are paid for'],
      whenToChoose: 'A launch with unknown traffic, for a few weeks, while you measure. Then right-size.',
    },
    {
      id: 'overcut',
      title: d.overcut.title,
      idea: d.overcut.idea,
      design: d.overcut.design,
      expect: 'fail',
      pros: ['Even cheaper'],
      cons: [d.overcut.why],
      whenToChoose: 'Never: savings that break the brief are not savings.',
    },
  ];
  return {
    walkthrough: [
      `The starting design passes every requirement but costs about ${usd(d.bloatedCost)}/month. The budget is ${usd(d.budget)}.`,
      'Start from the bill (the Cost tab) and each component\'s load at peak: anything far below ~50% at peak is paid-for capacity nobody uses.',
      ...d.savings,
      `The reference meets the same brief for about ${usd(d.referenceCost)}/month. Cut the biggest lines first, then re-run: the incident is where an over-cut design fails.`,
    ],
    nodeNotes: base?.nodeNotes ?? {},
    alternatives,
    facts: [
      { text: 'The AWS Well-Architected Framework has a Cost Optimization pillar whose first practices are measuring usage and right-sizing: matching instance types and counts to the load you actually see.', source: 'AWS Well-Architected Framework, Cost Optimization pillar' },
      ...(base?.facts.slice(0, 2) ?? []),
    ],
  };
}

const cache = new Map<string, Scenario>();

/** Resolves `cost-<baseId>` to a scenario that starts from the bloated design with a tight budget. */
export function costChallengeScenario(id: string): Scenario | undefined {
  const hit = cache.get(id);
  if (hit) return hit;
  const d = DEFS.find((x) => idOf(x.base) === id);
  if (!d) return undefined;
  const b = d.base;
  const s: Scenario = {
    ...b,
    id,
    title: `Cut the bill: ${b.title}`,
    tagline: d.tagline,
    brief: `This ${b.title.toLowerCase()} already works: it meets every requirement, incident included. It also costs about ${usd(d.bloatedCost)}/month, and the budget is ${usd(d.budget)}. Cut the bill under budget without failing anything.`,
    concepts: [...b.concepts, 'cost-optimization', 'right-sizing'],
    clarify: {
      ...b.clarify,
      questions: b.clarify.questions.map((q) => (q.id === 'budget' ? { ...q, answer: `${usd(d.budget)}/month, and the current design costs about ${usd(d.bloatedCost)}.` } : q)),
    },
    requirements: { ...b.requirements, budget: d.budget },
    starter: d.bloated,
    hints: ['Open the Cost tab: which lines are biggest?', 'Run the test and look at each component\'s load at peak. What is far below 50%?', 'Cut one thing at a time and re-run: the incident is where an over-cut design fails.'],
    solution: guideFor(d),
  };
  cache.set(id, s);
  return s;
}
