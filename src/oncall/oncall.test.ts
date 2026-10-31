import { describe, expect, it } from 'vitest';
import type { DrillStep } from './drill';
import { DRILLS, getDrill } from './drills';
import { runDrillHeadless, runShiftHeadless } from './headless';
import { getShift, setEdge, setNode, SHIFTS } from './shifts';

const canaryThen = (cmd: 'rollback' | 'promote', at: number): DrillStep[] => [
  { atSec: 10, command: { kind: 'start', strategy: 'canary' } },
  { atSec: at, command: { kind: cmd } },
];

describe.each(SHIFTS)('shift $id', (shift) => {
  it(shift.expectNoAction ? 'is lost if you act on a false alarm' : 'is lost if nobody acts', () => {
    const plan = shift.expectNoAction ? [{ atSec: 40, action: 'failover' as const, nodeId: 'db' }] : [];
    expect(runShiftHeadless(shift, plan).result.passed).toBe(false);
  });
  it('is resolved by its reference mitigation', () => {
    const { result } = runShiftHeadless(shift, shift.solution);
    expect(result.passed).toBe(true);
    expect(result.mttrSec).not.toBeNull();
    expect(result.score).toBeGreaterThanOrEqual(60);
  });
  it('has exactly one correct diagnosis', () => {
    expect(shift.diagnosis.filter((d) => d.correct)).toHaveLength(1);
  });
});

describe('shift lessons', () => {
  it('a restart only buys time against a memory leak', () => {
    const s = getShift('slow-leak')!;
    const { session, result } = runShiftHeadless(s, [{ atSec: 30, action: 'restart', nodeId: 'app' }]);
    expect(result.passed).toBe(false);
    // It was healthy for a while after the restart.
    expect(session.samples.some((x) => x.t > 70 && x.t < 120 && x.healthy)).toBe(true);
  });

  it('failing over removes the trigger, but the retry storm sustains itself (metastable)', () => {
    const s = getShift('retry-storm')!;
    expect(runShiftHeadless(s, [{ atSec: 45, action: 'failover', nodeId: 'db' }]).result.passed).toBe(false);
  });

  it('restarting the wrong component does not help', () => {
    expect(runShiftHeadless(getShift('friday-deploy')!, [{ atSec: 45, action: 'restart', nodeId: 'app' }]).result.passed).toBe(false);
    expect(runShiftHeadless(getShift('cache-down')!, [{ atSec: 45, action: 'restart', nodeId: 'db' }]).result.passed).toBe(false);
  });

  it('a kill switch saves the store; a circuit breaker alone does not', () => {
    const s = getShift('slow-dependency')!;
    expect(runShiftHeadless(s, [{ atSec: 45, flag: 'recs' }]).result.passed).toBe(true);
    const breaker = runShiftHeadless(s, [{ atSec: 45, design: (d) => setEdge(d, 'app->recs', { timeoutMs: 200, circuitBreaker: true }), note: '' }]);
    expect(breaker.result.passed).toBe(false);
  });

  it('more shards cannot fix a hot key; a finer key can', () => {
    const s = getShift('stadium-hot-key')!;
    expect(runShiftHeadless(s, [{ atSec: 45, design: (d) => setNode(d, 'cache', { shards: 12 }), note: '' }]).result.passed).toBe(false);
  });

  it('DNS failover is gradual: detection plus TTL', () => {
    const { session } = runShiftHeadless(getShift('region-down')!, getShift('region-down')!.solution);
    const at = (t: number) => session.samples.find((x) => x.t === t)!.errorRate;
    expect(at(70)).toBeGreaterThan(0.9); // still detecting
    expect(at(100)).toBeGreaterThan(0.1); // caches expiring
    expect(at(100)).toBeLessThan(0.9);
    expect(at(150)).toBeLessThan(0.01);
  });

  it('a cluster upgrade needs both a PodDisruptionBudget and spare replicas', () => {
    const s = getShift('cluster-upgrade')!;
    const patch = (cfg: Record<string, number | boolean>) => [{ atSec: 40, design: (d: Parameters<typeof setNode>[0]) => setNode(d, 'app', cfg), note: '' }];
    expect(runShiftHeadless(s, patch({ pdb: true })).result.passed).toBe(false);
    expect(runShiftHeadless(s, patch({ instances: 5 })).result.passed).toBe(false);
  });

  it('is deterministic', () => {
    const s = getShift('cache-down')!;
    expect(runShiftHeadless(s, s.solution).session.samples).toEqual(runShiftHeadless(s, s.solution).session.samples);
  });
});

describe.each(DRILLS)('drill $id', (drill) => {
  it('passes with its reference plan', () => {
    const { result } = runDrillHeadless(drill, drill.solution);
    expect(result.passed).toBe(true);
    expect(result.budgetUsed).toBeLessThanOrEqual(1);
  });
  it('fails if the wrong decision is made', () => {
    const wrong = drill.bug ? [10, 20, 30, 40, 50].map((t, i) => ({ atSec: t, command: i ? { kind: 'promote' } : { kind: 'start', strategy: 'canary' } })) as DrillStep[] : canaryThen('rollback', 40);
    const { result } = runDrillHeadless(drill, wrong);
    expect(result.correct).toBe(false);
    expect(result.passed).toBe(false);
  });
  it('fails if nothing is decided', () => {
    expect(runDrillHeadless(drill, []).result.outcome).toBe('unfinished');
  });
});

describe('rollout strategies', () => {
  it('a rolling update exposes far more users to a bad release than a canary', () => {
    const d = getDrill('npe-release')!;
    const rolling = runDrillHeadless(d, [
      { atSec: 10, command: { kind: 'start', strategy: 'rolling' } },
      { atSec: 30, command: { kind: 'rollback' } },
    ]).result;
    const canary = runDrillHeadless(d, canaryThen('rollback', 30)).result;
    expect(rolling.outcome).toBe('rolled back');
    expect(rolling.budgetUsed).toBeGreaterThan(1);
    expect(canary.budgetUsed).toBeLessThan(rolling.budgetUsed / 10);
  });

  it('blue/green switches everything at once and back at once', () => {
    const d = getDrill('clean-release')!;
    const { session, result } = runDrillHeadless(d, [
      { atSec: 10, command: { kind: 'start', strategy: 'bluegreen' } },
      { atSec: 20, command: { kind: 'promote' } }, // too early: green not ready
      { atSec: 35, command: { kind: 'promote' } },
    ]);
    expect(session.samples.find((x) => x.t === 25)!.fraction).toBe(0);
    expect(session.samples.find((x) => x.t === 40)!.fraction).toBe(1);
    expect(result.passed).toBe(true);
  });

  it('a small canary shows a noisy error rate', () => {
    const { session } = runDrillHeadless(getDrill('clean-release')!, canaryThen('promote', 170));
    const v2 = session.samples.filter((x) => x.fraction === 0.01).map((x) => x.v2Err!);
    const v1 = session.samples.filter((x) => x.fraction === 0.01).map((x) => x.v1Err!);
    const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    expect(spread(v2)).toBeGreaterThan(5 * spread(v1));
  });
});
