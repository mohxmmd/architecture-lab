import type { ComponentDefinition } from '../engine/types';
import { bool, egressGB, num, SIZE_COST, sizeField, str } from './common';
import { processCompute } from './compute';

export const appServer: ComponentDefinition = {
  kind: 'appServer',
  role: 'compute',
  label: 'App Server',
  category: 'Compute',
  icon: 'Server',
  color: '#22c55e',
  description: 'Stateless API service. Scales horizontally; throughput is limited by CPU and by threads blocked on downstream calls.',
  defaults: {
    runtime: 'vm',
    memoryLimits: true,
    pdb: false,
    instances: 2,
    size: 'medium',
    threads: 200,
    dbPoolSize: 20,
    autoscale: false,
    maxInstances: 20,
    websocket: false,
    localCache: false,
    idempotencyKeys: false,
    fanout: 'write',
  },
  configSchema: [
    { key: 'instances', label: 'Instances (min)', type: 'number', min: 1, max: 500 },
    sizeField,
    { key: 'threads', label: 'Threads / instance', type: 'number', min: 10, max: 2000, step: 10, help: "Little's law: max rps = threads ÷ downstream latency." },
    { key: 'dbPoolSize', label: 'DB pool size / instance', type: 'number', min: 1, max: 500, help: 'Connections each instance opens to each database.' },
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
    { key: 'autoscale', label: 'Autoscaling', type: 'boolean', help: 'Adds 50% capacity when CPU > 70% for 3s; new instances take ~45s to boot.' },
    { key: 'maxInstances', label: 'Max instances', type: 'number', min: 1, max: 1000 },
    { key: 'websocket', label: 'WebSocket mode', type: 'boolean', help: '100K persistent connections per instance (vs 10K for HTTP).' },
    { key: 'localCache', label: 'In-process cache', type: 'boolean', help: 'Absorbs hot keys before they reach Redis/DB (staleness!).' },
    { key: 'idempotencyKeys', label: 'Idempotency keys', type: 'boolean', help: 'Dedupe retried side effects using a key store (needs Redis or Postgres neighbor).' },
    {
      key: 'fanout',
      label: 'Feed fanout strategy',
      type: 'select',
      options: [
        { value: 'write', label: 'Fanout on write (push)' },
        { value: 'read', label: 'Fanout on read (pull)' },
        { value: 'hybrid', label: 'Hybrid (push, pull for celebrities)' },
      ],
    },
  ],
  connectsTo: ['cache', 'db', 'queue', 'storage', 'external', 'compute', 'lb', 'search', 'coord', 'idgen'],
  instances: (cfg) => num(cfg, 'instances', 1),
  process: (inflow, ctx) => processCompute(inflow, ctx, false),
  cost(cfg, u) {
    const gb = egressGB(u.fromRoles, ['client', 'lb', 'gateway'], u.types);
    const lines = [{ label: `App servers ×${u.instances.toFixed(0)}`, usd: (SIZE_COST[str(cfg, 'size', 'medium')] ?? 70) * u.instances }];
    if (gb > 1) lines.push({ label: 'App egress to internet', usd: gb * 0.09 });
    return lines;
  },
  learn: {
    why: 'Every web app needs somewhere to run its code: it receives a request, applies the business rules and sends a response.',
    scaling: 'Keep it stateless and scale out by adding instances. Each instance adds CPU, but also opens its own connections to the database.',
    realWorld: 'Your Node.js, Python, Go or Java service running on VMs or as Kubernetes pods.',
    pairsWith: 'A load balancer in front to share traffic; a cache and a database behind it.',
  },
  tradeoffs: {
    pros: ['Stateless: scale out by adding instances', 'Autoscaling follows demand'],
    cons: ['Every instance opens DB connections', 'Threads block on slow dependencies (cascading failures)', 'Autoscaling reacts in tens of seconds, not instantly'],
  },
  failureModes: ['node_down', 'slow', 'capacity_drop', 'bad_deploy', 'memory_leak', 'node_drain'],
  redundant: (cfg) => num(cfg, 'instances', 1) >= 2,
  summary: (cfg) =>
    `×${num(cfg, 'instances', 1)} ${str(cfg, 'size', 'medium')}${str(cfg, 'runtime') === 'k8s' ? ' · k8s' : ''}${bool(cfg, 'autoscale') ? ' · auto' : ''}${bool(cfg, 'websocket') ? ' · ws' : ''}`,
};
