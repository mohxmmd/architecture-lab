import { create } from 'zustand';
import { getComponent } from '../catalog';
import type { Design } from '../engine/types';
import { createDrillSession, drillAfterSecond, drillBeforeTick, drillCommand, scoreDrill, type DrillCommand, type DrillResult, type DrillSession } from '../oncall/drill';
import { getDrill } from '../oncall/drills';
import { drillDesignNoise } from '../oncall/headless';
import type { ActionKind } from '../oncall/runbook';
import { createShiftSession, logDesignChange, runAction, scoreShift, shiftAfterSecond, shiftBeforeTick, toggleFlag, type ShiftResult, type ShiftSession } from '../oncall/shift';
import { getShift } from '../oncall/shifts';
import { diffDesigns } from '../persistence/diff';
import { getScenario } from '../scenarios';
import { useDesign } from './designStore';
import { useProgress } from './progressStore';
import { useSim, type SimHooks } from './simStore';

export type OnCallKind = 'shift' | 'drill';

type Active = { kind: 'shift'; session: ShiftSession } | { kind: 'drill'; session: DrillSession };

interface OnCallState {
  active: Active | null;
  /** Bumps every simulated second and on every player action, to re-render panels. */
  tick: number;
  result: { kind: 'shift'; r: ShiftResult } | { kind: 'drill'; r: DrillResult } | null;
  pointsGained: number;
  open: (kind: OnCallKind, id: string) => void;
  act: (kind: ActionKind, nodeId: string) => void;
  diagnose: (optionId: string) => void;
  flag: (flagId: string) => void;
  command: (c: DrillCommand) => void;
  restart: () => void;
  /** Ends the session without scoring (navigating away). */
  close: () => void;
}

export const useOnCall = create<OnCallState>((set, get) => {
  const bump = () => set({ tick: get().tick + 1 });

  const finish = () => {
    const a = get().active;
    if (!a) return;
    const result = a.kind === 'shift' ? ({ kind: 'shift', r: scoreShift(a.session) } as const) : ({ kind: 'drill', r: scoreDrill(a.session) } as const);
    const def = a.kind === 'shift' ? a.session.shift : a.session.drill;
    const { pointsGained } = useProgress.getState().recordOnCall(`${a.kind}:${def.id}`, { passed: result.r.passed, score: result.r.score, concepts: def.concepts });
    set({ result, pointsGained });
  };

  /** Starts (or restarts) the session on the simulator that useSim currently holds. */
  const begin = (kind: OnCallKind, id: string) => {
    if (kind === 'shift') {
      const shift = getShift(id)!;
      set({ active: { kind, session: createShiftSession(shift) }, result: null, pointsGained: 0 });
    } else {
      const drill = getDrill(id)!;
      set({ active: { kind, session: createDrillSession(drill) }, result: null, pointsGained: 0 });
      const sim = useSim.getState().sim;
      if (sim) drillDesignNoise(sim, drill);
    }
    bump();
  };

  const hooks = (kind: OnCallKind, id: string, design: () => Design): SimHooks => ({
    beforeTick(sim) {
      const a = get().active;
      if (a?.kind === 'shift') shiftBeforeTick(a.session, sim);
      else if (a?.kind === 'drill') drillBeforeTick(a.session, sim);
    },
    afterSecond(frame) {
      const a = get().active;
      if (!a) return;
      const r = a.kind === 'shift' ? shiftAfterSecond(a.session, frame) : drillAfterSecond(a.session, frame);
      bump();
      if (r === 'stop') finish();
      return r;
    },
    onReset() {
      // Restarting means a fresh shift: original architecture, new session.
      useDesign.getState().setDesign(design());
      begin(kind, id);
    },
  });

  return {
    active: null,
    tick: 0,
    result: null,
    pointsGained: 0,
    open(kind, id) {
      const def = kind === 'shift' ? getShift(id) : getDrill(id);
      if (!def) return;
      const sc = getScenario(def.scenarioId)!;
      useDesign.getState().setDesign(def.design());
      useSim.getState().configure(
        {
          types: ('types' in def && def.types) || sc.types,
          context: { ...sc.context, avgRps: sc.avgRps },
          peakRps: sc.peakRps * def.trafficScale,
          p99Target: def.slo.p99Ms,
          budget: 0,
          extraTraffic: sc.extraTraffic,
          hooks: hooks(kind, id, def.design),
        },
        'free',
      );
      begin(kind, id);
    },
    act(kind, nodeId) {
      const a = get().active;
      const sim = useSim.getState().sim;
      if (a?.kind !== 'shift' || !sim || get().result) return;
      const design = useDesign.getState().design;
      const node = design.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      const def = getComponent(node.kind);
      runAction(a.session, sim, design, kind, nodeId, def.role, node.label ?? def.label);
      bump();
    },
    flag(flagId) {
      const a = get().active;
      const sim = useSim.getState().sim;
      if (a?.kind !== 'shift' || !sim || get().result) return;
      toggleFlag(a.session, sim, useDesign.getState().design, flagId);
      bump();
    },
    diagnose(optionId) {
      const a = get().active;
      if (a?.kind !== 'shift') return;
      const s = a.session;
      const solved = s.diagnosisAttempts.some((id) => s.shift.diagnosis.find((d) => d.id === id)?.correct);
      if (solved || s.diagnosisAttempts.includes(optionId)) return;
      s.diagnosisAttempts.push(optionId);
      bump();
    },
    command(c) {
      const a = get().active;
      if (a?.kind !== 'drill' || get().result) return;
      drillCommand(a.session, c);
      // Rollouts happen in simulated time, so make sure the clock is running.
      if (!useSim.getState().running) useSim.getState().play();
      bump();
    },
    restart() {
      useSim.getState().reset();
    },
    close: () => set({ active: null, result: null }),
  };
});

// Live design edits during a shift are mitigations: record them in the shift log.
useDesign.subscribe((s, prev) => {
  const a = useOnCall.getState().active;
  if (a?.kind !== 'shift' || s.revision === prev.revision || s.loadSeq !== prev.loadSeq) return;
  const sim = useSim.getState().sim;
  const changes = diffDesigns(prev.design, s.design);
  if (!sim || !changes.length) return;
  for (const c of changes) logDesignChange(a.session, sim.t, `Design change: ${c}`);
  useOnCall.setState({ tick: useOnCall.getState().tick + 1 });
});
