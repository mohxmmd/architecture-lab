import type { Simulator } from '../engine/simulator';
import type { Design, Role } from '../engine/types';

/**
 * Operational actions an on-call engineer can take without changing the design.
 * Each takes time, may hurt while it runs, and only cures specific failures.
 * Design changes (scale out, add replicas, tune retries) are the other kind of mitigation.
 */

export type ActionKind = 'rollback' | 'restart' | 'failover';

export interface ActionDef {
  kind: ActionKind;
  label: string;
  /** Shown before the player commits: what it does and what it costs. */
  help: (role: Role) => string;
  roles: Role[];
}

export const ACTIONS: ActionDef[] = [
  {
    kind: 'rollback',
    label: 'Roll back to previous version',
    help: () => 'Rolling redeploy of the last good build (~20 s). One instance at a time is out of rotation while it runs.',
    roles: ['compute', 'worker'],
  },
  {
    kind: 'restart',
    label: 'Restart',
    help: (role) =>
      role === 'cache'
        ? 'Restarts Redis. It comes back empty: every key is a miss until the cache warms up again.'
        : role === 'db'
          ? 'Restarts the database. It is unavailable for ~20 s.'
          : 'Rolling restart (~20 s), one instance at a time. Clears in-memory state such as a leaked heap.',
    roles: ['compute', 'worker', 'cache', 'db'],
  },
  {
    kind: 'failover',
    label: 'Fail over to standby / replica',
    help: () => 'Promotes the standby (or a replica) to primary. ~10 s of errors while clients reconnect.',
    roles: ['db'],
  },
];

export interface PendingAction {
  kind: ActionKind;
  nodeId: string;
  startedAt: number;
  completesAt: number;
}

export interface ActionStart {
  pending: PendingAction | null;
  message: string;
}

const instancesOf = (design: Design, id: string) => {
  const v = design.nodes.find((n) => n.id === id)?.config.instances;
  return typeof v === 'number' ? v : 1;
};

/** Starts an action: applies its immediate side effects and returns what completes later. */
export function startAction(sim: Simulator, design: Design, kind: ActionKind, nodeId: string, role: Role): ActionStart {
  const t = sim.t;
  if (kind === 'rollback' || (kind === 'restart' && (role === 'compute' || role === 'worker'))) {
    const n = instancesOf(design, nodeId);
    // Rolling: one instance out at a time. With a single instance, it is down.
    if (n > 1) sim.injectFailure('capacity_drop', nodeId, { factor: 1 - 1 / n, source: 'runbook' }, 20);
    else sim.injectFailure('node_down', nodeId, { source: 'runbook' }, 20);
    return { pending: { kind, nodeId, startedAt: t, completesAt: t + 20 }, message: kind === 'rollback' ? 'Rolling back to the previous build' : 'Rolling restart started' };
  }
  if (kind === 'restart' && role === 'cache') {
    for (const f of sim.activeFailures.filter((f) => f.target === nodeId && f.params.source !== 'runbook')) sim.clearFailure(f.id);
    sim.injectFailure('cache_flush', nodeId, { recoverySec: 45, source: 'runbook' }, 45);
    return { pending: null, message: 'Redis restarted: back up, but empty (cold cache)' };
  }
  if (kind === 'restart' && role === 'db') {
    sim.injectFailure('node_down', nodeId, { source: 'runbook' }, 20);
    return { pending: { kind, nodeId, startedAt: t, completesAt: t + 20 }, message: 'Database restarting (unavailable ~20 s)' };
  }
  if (kind === 'failover') {
    sim.injectFailure('packet_loss', nodeId, { rate: 0.6, source: 'runbook' }, 10);
    return { pending: { kind, nodeId, startedAt: t, completesAt: t + 10 }, message: 'Failing over to the standby' };
  }
  return { pending: null, message: 'Nothing to do' };
}

/** Failures each action removes when it completes. */
const CURES: Record<ActionKind, string[]> = {
  rollback: ['bad_deploy', 'memory_leak'],
  restart: ['slow', 'memory_leak', 'node_down'],
  failover: ['slow', 'replica_lag', 'node_down'],
};

/** Completes a due action. Returns a log line describing what changed. */
export function completeAction(sim: Simulator, a: PendingAction): string {
  const cured = sim.activeFailures.filter((f) => f.target === a.nodeId && f.params.source !== 'runbook' && CURES[a.kind].includes(f.kind));
  // A rollback only removes a leak that the last deploy introduced.
  const effective = cured.filter((f) => a.kind !== 'rollback' || f.kind !== 'memory_leak' || f.params.fromDeploy === 1);
  for (const f of effective) {
    sim.clearFailure(f.id);
    // Restarting a leaking process frees the heap, but the leak starts again from zero.
    if (a.kind === 'restart' && f.kind === 'memory_leak') sim.injectFailure('memory_leak', f.target, { ...f.params, offsetSec: 0 }, 0);
  }
  const what = { rollback: 'Rollback', restart: 'Restart', failover: 'Failover' }[a.kind];
  if (!effective.length) return `${what} finished. Nothing it could fix was wrong here.`;
  if (a.kind === 'restart' && effective.some((f) => f.kind === 'memory_leak')) return `${what} finished. Heap usage is back to normal… for now.`;
  return `${what} finished.`;
}
