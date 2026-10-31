import { getComponent } from '../catalog';
import { DT, Simulator } from '../engine/simulator';
import type { Design, RequestType } from '../engine/types';
import { getScenario } from '../scenarios';
import { createDrillSession, drillAfterSecond, drillBeforeTick, drillCommand, scoreDrill, type Drill, type DrillSession, type DrillStep } from './drill';
import { createShiftSession, runAction, scoreShift, shiftAfterSecond, shiftBeforeTick, toggleFlag, type PlanStep, type Shift, type ShiftSession } from './shift';

/** The simulator a shift (or drill) runs on: the scenario's request mix at constant traffic. */
export function simFor(scenarioId: string, trafficScale: number, design: Design, seed = 7, samples?: number, types?: RequestType[]): Simulator {
  const sc = getScenario(scenarioId);
  if (!sc) throw new Error(`Unknown scenario ${scenarioId}`);
  return new Simulator({
    design,
    types: types ?? sc.types,
    traffic: () => sc.peakRps * trafficScale,
    scenario: { ...sc.context, avgRps: sc.avgRps },
    registry: getComponent,
    extraTraffic: sc.extraTraffic,
    seed,
    samples,
  });
}

/** Plays a whole shift with a fixed plan, no UI. Used by tests and for tuning. */
export function runShiftHeadless(shift: Shift, plan: PlanStep[]): { session: ShiftSession; result: ReturnType<typeof scoreShift> } {
  let design = shift.design();
  const sim = simFor(shift.scenarioId, shift.trafficScale, design, 7, 120, shift.types);
  const s = createShiftSession(shift);
  const steps = [...plan].sort((a, b) => a.atSec - b.atSec);
  let next = 0;
  for (let i = 0; i < shift.durationSec / DT + 1; i++) {
    while (next < steps.length && sim.t >= steps[next].atSec) {
      const step = steps[next++];
      if ('flag' in step) toggleFlag(s, sim, design, step.flag);
      else if ('action' in step) {
        const node = design.nodes.find((n) => n.id === step.nodeId)!;
        runAction(s, sim, design, step.action, step.nodeId, getComponent(node.kind).role, node.label ?? step.nodeId);
      } else {
        design = step.design(design);
        sim.setDesign(design);
      }
    }
    shiftBeforeTick(s, sim);
    const f = sim.step();
    if (Math.abs(f.t - Math.round(f.t)) < DT / 2 && shiftAfterSecond(s, f) === 'stop') break;
  }
  return { session: s, result: scoreShift(s) };
}

/** Injects a drill's background noise: a small error rate on the service, present in both versions. */
export function drillDesignNoise(sim: Simulator, drill: Drill) {
  if (drill.baselineErrorRate > 0) sim.injectFailure('packet_loss', drill.target, { rate: drill.baselineErrorRate, source: 'baseline' }, 0);
}

export function runDrillHeadless(drill: Drill, plan: DrillStep[]): { session: DrillSession; result: ReturnType<typeof scoreDrill> } {
  const sim = simFor(drill.scenarioId, drill.trafficScale, drill.design(), 7, 120);
  drillDesignNoise(sim, drill);
  const s = createDrillSession(drill);
  const steps = [...plan].sort((a, b) => a.atSec - b.atSec);
  let next = 0;
  for (let i = 0; i < drill.durationSec / DT + 1; i++) {
    while (next < steps.length && sim.t >= steps[next].atSec) drillCommand(s, steps[next++].command);
    drillBeforeTick(s, sim);
    const f = sim.step();
    if (Math.abs(f.t - Math.round(f.t)) < DT / 2 && drillAfterSecond(s, f) === 'stop') break;
  }
  return { session: s, result: scoreDrill(s) };
}
