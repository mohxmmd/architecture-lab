import type { ComponentDefinition } from '../engine/types';
import { bool, num, SIZE_COST, sizeField, str } from './common';
import { processCompute } from './compute';
import { computePrice } from './pricing';

export const worker: ComponentDefinition = {
  kind: 'worker',
  role: 'worker',
  label: 'Worker',
  category: 'Compute',
  icon: 'Cog',
  color: '#16a34a',
  description: 'Consumes jobs from a queue and does the slow work (DB writes, provider calls, processing) off the request path.',
  defaults: { instances: 2, size: 'medium', concurrency: 50, dbPoolSize: 10, runtime: 'vm', memoryLimits: true, pdb: false, autoscale: false, maxInstances: 50, idempotencyKeys: false, fanout: 'write' },
  configSchema: [
    { key: 'instances', label: 'Instances (min)', type: 'number', min: 1, max: 1000, help: 'Each instance is one consumer. Parallelism is capped by Kafka partitions.' },
    sizeField,
    { key: 'concurrency', label: 'Concurrent jobs / instance', type: 'number', min: 1, max: 1000 },
    { key: 'dbPoolSize', label: 'DB pool size / instance', type: 'number', min: 1, max: 200 },
    {
      key: 'runtime',
      label: 'Runtime',
      type: 'select',
      options: [
        { value: 'vm', label: 'Virtual machines (autoscaling boots in ~45 s)' },
        { value: 'k8s', label: 'Kubernetes pods (HPA boots in ~15 s)' },
      ],
    },
    { key: 'memoryLimits', label: 'Memory limits (Kubernetes)', type: 'boolean', help: 'A pod over its limit is OOMKilled and restarted: a leak becomes restarts instead of a slow death.' },
    { key: 'pdb', label: 'PodDisruptionBudget (Kubernetes)', type: 'boolean', help: 'maxUnavailable 1: node drains evict one pod at a time.' },
    { key: 'autoscale', label: 'Autoscaling', type: 'boolean' },
    { key: 'maxInstances', label: 'Max instances', type: 'number', min: 1, max: 1000 },
    { key: 'idempotencyKeys', label: 'Idempotency keys', type: 'boolean', help: 'Dedupe redelivered/retried side effects (needs Redis or Postgres neighbor).' },
    {
      key: 'fanout',
      label: 'Feed fanout strategy',
      type: 'select',
      options: [
        { value: 'write', label: 'Fanout on write (push)' },
        { value: 'read', label: 'Fanout on read (pull)' },
        { value: 'hybrid', label: 'Hybrid (skip celebrities)' },
      ],
    },
  ],
  connectsTo: ['cache', 'db', 'storage', 'external', 'queue', 'compute', 'search', 'coord', 'idgen'],
  instances: (cfg) => num(cfg, 'instances', 1),
  process: (inflow, ctx) => processCompute(inflow, ctx, true),
  cost(cfg, u) {
    const p = computePrice((SIZE_COST[str(cfg, 'size', 'medium')] ?? 70) * u.instances, u.pricingModel);
    return [{ label: `Workers ×${u.instances.toFixed(0)}${bool(cfg, 'autoscale') ? ' (avg, autoscaled)' : ''}${p.note}`, usd: p.usd }];
  },
  learn: {
    why: 'Background work (sending emails, resizing images, writing votes) should not hold up user requests.',
    scaling: 'Add instances to drain a queue faster. Workers set the pace at which downstream systems are hit.',
    realWorld: 'Celery, Sidekiq, a Kubernetes Deployment consuming a queue, AWS Lambda triggered by SQS.',
    pairsWith: 'A queue as the source of jobs, and the database or services they write to.',
  },
  pricing:
    'Same instances as app servers: c7g.large / xlarge / 2xlarge on a 1-year Savings Plan ($35 / $70 / $140 a month). Workers have no internet egress. Spot instances cost up to ~70% less for interruptible batch work.',
  tradeoffs: {
    pros: ['Moves slow work off the request path', 'Scales independently of the API', 'Absorbs spikes via the queue'],
    cons: ['Adds delay (eventual processing)', 'Needs idempotency (at-least-once delivery)', 'Parallelism capped by partitions'],
  },
  failureModes: ['node_down', 'slow', 'capacity_drop', 'bad_deploy', 'memory_leak', 'node_drain'],
  redundant: (cfg) => num(cfg, 'instances', 1) >= 2,
  summary: (cfg) => `×${num(cfg, 'instances', 1)} ${str(cfg, 'size', 'medium')}${str(cfg, 'runtime') === 'k8s' ? ' · k8s' : ''}${bool(cfg, 'autoscale') ? ' · auto' : ''}`,
};
