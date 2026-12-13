import type { ComponentDefinition, EdgeSpec, Modifiers, NodeSpec, RequestType, Role } from './types';

export interface FailureContext {
  elapsed: number;
  node: NodeSpec;
  def: ComponentDefinition;
  types: RequestType[];
  /** The target node's outgoing edges (e.g. a client's reconnect policy). */
  outEdges: EdgeSpec[];
}

export interface FailureParam {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  step?: number;
}

export interface FailureDef {
  kind: string;
  label: string;
  description: string;
  roles: Role[] | 'any';
  params: FailureParam[];
  defaultDurationSec: number;
  /** Not offered in the chaos panel (used by on-call runbooks). */
  hidden?: boolean;
  /** Targets a region name: applied to every node in that region. */
  regional?: boolean;
  apply: (mods: Modifiers, p: Record<string, number | string>, c: FailureContext) => void;
}

/** Leak growth at which a pod hits its memory limit, and how long a restart takes. */
const OOM_GROWTH = 1.5;
const POD_RESTART_SEC = 10;
/** Replicas the scheduler packs onto one node when nothing spreads them. */
const PODS_PER_NODE = 8;

const n = (p: Record<string, number | string>, key: string, fallback: number): number => {
  const v = p[key];
  return typeof v === 'number' ? v : fallback;
};

const cfgNum = (node: NodeSpec, key: string, fallback = 0): number => {
  const v = node.config[key];
  return typeof v === 'number' ? v : fallback;
};

const multTypes = (mods: Modifiers, types: RequestType[], pred: (t: RequestType) => boolean, factor: number) => {
  for (const t of types) if (pred(t)) mods.typeMult[t.id] = (mods.typeMult[t.id] ?? 1) * factor;
};

export const FAILURES: Record<string, FailureDef> = {
  node_down: {
    kind: 'node_down',
    label: 'Kill node',
    description: 'One instance dies. Redundant components lose a share of capacity or fail over; single instances go down.',
    roles: 'any',
    params: [],
    defaultDurationSec: 60,
    apply(mods, _p, { elapsed, node, def }) {
      switch (node.kind) {
        case 'postgres':
          if (node.config.standby === true) mods.down = elapsed < 30; // automatic failover
          else if (cfgNum(node, 'readReplicas') > 0) mods.down = elapsed < 120; // manual replica promotion
          else mods.down = true;
          return;
        case 'redis':
          if (cfgNum(node, 'replicas') > 0) mods.down = elapsed < 10;
          else {
            mods.down = true;
          }
          return;
        case 'kafka': {
          const brokers = cfgNum(node, 'brokers', 1);
          if (brokers >= 3 && cfgNum(node, 'replicationFactor', 1) >= 2) mods.capacityMult *= 1 - 1 / brokers;
          else mods.down = true;
          return;
        }
        case 'memcached': {
          // The dead node's keys move to other nodes, which do not have them yet (cold until refilled).
          const n = cfgNum(node, 'shards', 1);
          if (n < 2) {
            mods.down = true;
            return;
          }
          const lost = node.config.hashing === 'modulo' ? 1 - 1 / n : 1 / n;
          mods.capacityMult *= 1 - 1 / n;
          mods.warmness *= 1 - lost * Math.max(0, 1 - elapsed / 90);
          return;
        }
        case 'cassandra': {
          const n = cfgNum(node, 'nodes', 1);
          const rf = Math.min(cfgNum(node, 'replicationFactor', 1), n);
          const cl = node.config.consistency;
          const acks = cl === 'one' ? 1 : cl === 'all' ? rf : Math.floor(rf / 2) + 1;
          if (n < 2) {
            mods.down = true;
            return;
          }
          mods.capacityMult *= 1 - 1 / n;
          // Ranges stored on the dead node keep rf−1 live replicas: enough only if that covers the consistency level.
          if (rf - 1 < acks) mods.errorRate += Math.min(1, rf / n);
          return;
        }
        case 'elasticsearch': {
          const n = cfgNum(node, 'dataNodes', 1);
          if (n < 2) {
            mods.down = true;
            return;
          }
          mods.capacityMult *= 1 - 1 / n;
          // Without replicas the shards on the dead node are gone: searches return partial results / fail.
          if (cfgNum(node, 'replicas', 0) < 1) mods.errorRate += 1 / n;
          return;
        }
        case 'zookeeper':
          // One member lost: a leader election (~2 s) if it was the leader, then fine. 1–2 nodes lose their majority.
          if (cfgNum(node, 'nodes', 3) >= 3) mods.down = elapsed < 2;
          else mods.down = true;
          return;
        case 'dns':
          mods.down = node.config.secondaryProvider !== true;
          return;
        default: {
          const inst = def.instances(node.config);
          if (inst >= 2 && def.role !== 'external') {
            mods.capacityMult *= 1 - 1 / inst;
            mods.deadShare = Math.max(mods.deadShare, 1 / inst);
          } else mods.down = true;
        }
      }
    },
  },
  slow: {
    kind: 'slow',
    label: 'Add latency',
    description: 'The component becomes slow (GC pauses, slow disk, missing index): latency ×factor, capacity reduced.',
    roles: 'any',
    params: [
      { key: 'factor', label: 'Latency ×', default: 10, min: 2, max: 100 },
      { key: 'capacity', label: 'Capacity ×', default: 0.5, min: 0.05, max: 1, step: 0.05 },
    ],
    defaultDurationSec: 60,
    apply(mods, p) {
      mods.latencyMult *= n(p, 'factor', 10);
      mods.capacityMult *= n(p, 'capacity', 0.5);
    },
  },
  capacity_drop: {
    kind: 'capacity_drop',
    label: 'Reduce capacity',
    description: 'CPU throttling / noisy host: capacity drops to a fraction.',
    roles: ['compute', 'worker', 'db', 'cache', 'queue', 'lb', 'gateway'],
    params: [{ key: 'factor', label: 'Capacity ×', default: 0.3, min: 0.05, max: 1, step: 0.05 }],
    defaultDurationSec: 60,
    apply(mods, p) {
      mods.capacityMult *= n(p, 'factor', 0.3);
    },
  },
  packet_loss: {
    kind: 'packet_loss',
    label: 'Drop packets',
    description: 'A share of requests to this component fail at the network level.',
    // Only components whose behavior reads mods.errorRate.
    roles: ['compute', 'worker', 'db', 'external'],
    params: [{ key: 'rate', label: 'Loss rate', default: 0.05, min: 0.001, max: 1, step: 0.01 }],
    defaultDurationSec: 60,
    apply(mods, p) {
      mods.errorRate += n(p, 'rate', 0.05);
    },
  },
  cache_stampede: {
    kind: 'cache_stampede',
    label: 'Cache stampede',
    description: 'A hot key expires: every request for it misses at the same moment and hits the database.',
    roles: ['cache'],
    params: [{ key: 'boost', label: 'Extra hot-key share', default: 0.2, min: 0, max: 0.9, step: 0.05 }],
    defaultDurationSec: 40,
    apply(mods, p) {
      mods.hotKeyExpired = true;
      mods.hotKeyBoost += n(p, 'boost', 0.2);
    },
  },
  cache_flush: {
    kind: 'cache_flush',
    label: 'Flush cache (cold start)',
    description: 'The cache is emptied (restart, purge, deploy). Hit ratio collapses and recovers as keys are re-populated.',
    roles: ['cache', 'cdn'],
    params: [{ key: 'recoverySec', label: 'Warm-up seconds', default: 60, min: 5, max: 600 }],
    defaultDurationSec: 60,
    apply(mods, p, { elapsed }) {
      mods.warmness *= Math.min(1, elapsed / n(p, 'recoverySec', 60));
    },
  },
  hot_key: {
    kind: 'hot_key',
    label: 'Hot key / partition',
    description: 'One key suddenly receives a large share of traffic, overloading one shard/partition.',
    roles: ['cache', 'db', 'queue'],
    params: [{ key: 'share', label: 'Hot share', default: 0.4, min: 0.05, max: 0.95, step: 0.05 }],
    defaultDurationSec: 60,
    apply(mods, p) {
      mods.hotKeyBoost += n(p, 'share', 0.4);
    },
  },
  traffic_spike: {
    kind: 'traffic_spike',
    label: 'Traffic spike',
    description: 'Demand multiplies suddenly (launch, marketing push, viral moment).',
    roles: ['client'],
    params: [{ key: 'factor', label: 'Traffic ×', default: 5, min: 1.5, max: 100 }],
    defaultDurationSec: 45,
    apply(mods, p) {
      mods.trafficMult *= n(p, 'factor', 5);
    },
  },
  malicious_burst: {
    kind: 'malicious_burst',
    label: 'Malicious burst',
    description: 'Bots hammer the API (credential stuffing / scraping).',
    roles: ['client'],
    params: [{ key: 'factor', label: 'Attack ×', default: 40, min: 2, max: 500 }],
    defaultDurationSec: 60,
    apply(mods, p, { types }) {
      multTypes(mods, types, (t) => !!t.malicious, n(p, 'factor', 40));
    },
  },
  noisy_neighbor: {
    kind: 'noisy_neighbor',
    label: 'Noisy neighbor',
    description: 'One large tenant suddenly sends many times its normal traffic.',
    roles: ['client'],
    params: [{ key: 'factor', label: 'Tenant traffic ×', default: 20, min: 2, max: 200 }],
    defaultDurationSec: 60,
    apply(mods, p, { types }) {
      multTypes(mods, types, (t) => !!t.tenant, n(p, 'factor', 20));
    },
  },
  celebrity_post: {
    kind: 'celebrity_post',
    label: 'Celebrity posts',
    description: 'Accounts with tens of millions of followers start posting.',
    roles: ['client'],
    params: [{ key: 'factor', label: 'Celebrity posts ×', default: 50, min: 2, max: 1000 }],
    defaultDurationSec: 60,
    apply(mods, p, { types }) {
      multTypes(mods, types, (t) => !!t.celebrity, n(p, 'factor', 50));
    },
  },
  reconnect_storm: {
    kind: 'reconnect_storm',
    label: 'Reconnect storm',
    description: 'Every client reconnects at once (deploy, network blip). Clients with jittered backoff spread the herd out.',
    roles: ['client'],
    params: [{ key: 'factor', label: 'Connect requests × (synchronized)', default: 30, min: 2, max: 500 }],
    defaultDurationSec: 30,
    apply(mods, p, { types, outEdges }) {
      // Clients that retry on a fixed schedule (no jitter) reconnect in lockstep. Jittered backoff spreads the
      // same reconnects over several times the window, so the peak connect rate is about a third.
      const jittered = outEdges.length > 0 && outEdges.every((e) => e.config.backoff === 'exponential_jitter');
      const factor = n(p, 'factor', 30);
      multTypes(mods, types, (t) => t.id === 'connect', jittered ? 1 + (factor - 1) / 3 : factor);
    },
  },
  bad_deploy: {
    kind: 'bad_deploy',
    label: 'Bad deployment',
    description: 'A new version ships with a bug. `fraction` is the share of instances running it (rollouts change it live).',
    roles: ['compute', 'worker'],
    params: [
      { key: 'errorRate', label: 'Error rate of new version', default: 0.12, min: 0, max: 1, step: 0.01 },
      { key: 'latency', label: 'Latency × of new version', default: 1, min: 1, max: 20, step: 0.5 },
      { key: 'fraction', label: 'Share of instances on it', default: 1, min: 0, max: 1, step: 0.05 },
    ],
    defaultDurationSec: 0,
    apply(mods, p, { elapsed }) {
      const f = n(p, 'fraction', 1);
      const err = n(p, 'errorRate', 0.12);
      // Optional leak: the new version slows down the longer it runs.
      const lat = n(p, 'latency', 1) * (1 + (n(p, 'leakPerMin', 0) * elapsed) / 60);
      mods.errorRate += f * err;
      mods.latencyMult *= 1 + f * (lat - 1);
      if (f > 0 && (err > 0 || lat > 1.05)) mods.badDeploy = true;
    },
  },
  memory_leak: {
    kind: 'memory_leak',
    label: 'Memory leak',
    description: 'Heap grows until GC thrashes: latency climbs and capacity falls over time. A restart resets it; only a fix or rollback stops it.',
    roles: ['compute', 'worker'],
    params: [
      { key: 'rate', label: 'Slowdown per minute', default: 2, min: 0.2, max: 20, step: 0.2 },
      { key: 'offsetSec', label: 'Already leaking for (s)', default: 0, min: 0, max: 3600 },
    ],
    defaultDurationSec: 0,
    apply(mods, p, { elapsed, node }) {
      const rate = n(p, 'rate', 2);
      let g = (rate * (elapsed + n(p, 'offsetSec', 0))) / 60;
      if (node.config.runtime === 'k8s' && node.config.memoryLimits !== false && g > OOM_GROWTH) {
        // Each pod is OOMKilled at its memory limit and restarts with an empty heap. Pods leak out of step,
        // so on average they sit halfway to the limit, and a share is always restarting.
        const cycleSec = (OOM_GROWTH * 60) / Math.max(rate, 0.01);
        g = OOM_GROWTH / 2;
        mods.capacityMult *= 1 - Math.min(0.5, POD_RESTART_SEC / cycleSec);
        mods.oomKills = true;
      }
      mods.latencyMult *= 1 + g;
      mods.capacityMult *= 1 / (1 + 0.5 * g);
      mods.leak = Math.max(mods.leak, g);
    },
  },
  provider_degraded: {
    kind: 'provider_degraded',
    label: 'Provider degraded',
    description: 'A third-party dependency becomes slow and throttles.',
    roles: ['external'],
    params: [
      { key: 'latency', label: 'Latency ×', default: 15, min: 2, max: 100 },
      { key: 'capacity', label: 'Capacity ×', default: 0.3, min: 0.05, max: 1, step: 0.05 },
    ],
    defaultDurationSec: 60,
    apply(mods, p) {
      mods.latencyMult *= n(p, 'latency', 15);
      mods.capacityMult *= n(p, 'capacity', 0.3);
      mods.errorRate += 0.02;
    },
  },
  region_outage: {
    kind: 'region_outage',
    label: 'Region outage',
    description: 'A whole cloud region becomes unreachable: every node placed in it goes down.',
    roles: 'any',
    params: [],
    defaultDurationSec: 0,
    hidden: true,
    regional: true,
    apply(mods, _p, { elapsed, node }) {
      // Multi-region data stores survive; a cross-region replica can be promoted after a while.
      if (node.kind === 'dynamodb' && node.config.globalTable === true) return;
      if (node.kind === 'postgres' && node.config.crossRegionReplica === true) {
        mods.down = elapsed < 60;
        return;
      }
      mods.down = true;
    },
  },
  node_drain: {
    kind: 'node_drain',
    label: 'Drain a cluster node',
    description: 'A Kubernetes node is drained (upgrade, maintenance): its pods are evicted and rescheduled elsewhere (~30 s). A PodDisruptionBudget limits how many go at once.',
    roles: ['compute', 'worker'],
    params: [],
    defaultDurationSec: 30,
    apply(mods, _p, { node, def }) {
      const pods = Math.max(1, def.instances(node.config));
      if (node.config.runtime !== 'k8s') {
        // A VM fleet: one instance is taken out for maintenance.
        mods.capacityMult *= pods > 1 ? 1 - 1 / pods : 0;
        mods.down = pods <= 1;
        return;
      }
      if (node.config.pdb === true) {
        // maxUnavailable: 1. Pods are evicted one at a time, each waiting for its replacement.
        mods.capacityMult *= pods > 1 ? 1 - 1 / pods : 0;
        mods.down = pods <= 1;
        return;
      }
      // Without a PDB (or anti-affinity) the scheduler packs replicas onto few nodes, ~8 per node,
      // and a drain evicts every pod on it at once: a small deployment loses all of them.
      const evicted = Math.min(1, PODS_PER_NODE / pods);
      if (evicted >= 1) mods.down = true;
      else mods.capacityMult *= 1 - evicted;
    },
  },
  feature_off: {
    kind: 'feature_off',
    label: 'Feature turned off',
    description: 'A kill switch hides a feature: clients stop sending its requests (the page renders without it).',
    roles: ['client'],
    params: [],
    defaultDurationSec: 0,
    hidden: true,
    apply(mods, p) {
      if (typeof p.type === 'string') mods.typeMult[p.type] = 0;
    },
  },
  replica_lag: {
    kind: 'replica_lag',
    label: 'Replica lag',
    description: 'Replicas apply WAL slowly (vacuum, long query, IO): replication lag grows.',
    roles: ['db'],
    params: [{ key: 'factor', label: 'Apply rate ×', default: 0.3, min: 0.05, max: 1, step: 0.05 }],
    defaultDurationSec: 90,
    apply(mods, p) {
      mods.replicaApplyMult *= n(p, 'factor', 0.3);
    },
  },
};

export function failuresForRole(role: Role): FailureDef[] {
  return Object.values(FAILURES).filter((f) => !f.hidden && (f.roles === 'any' || f.roles.includes(role)));
}
