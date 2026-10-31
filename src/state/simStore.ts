import { create } from 'zustand';
import { getComponent } from '../catalog';
import { findBottleneck, type Bottleneck } from '../engine/analysis';
import { resolveTarget } from '../engine/evaluate';
import { DT, Simulator } from '../engine/simulator';
import { evaluateAlerts, generateLogs, symptomLines, type Alert, type Baseline, type LogLine } from '../engine/telemetry';
import { interpolate, makeTrafficFn, type TrafficSettings } from '../engine/traffic';
import type { ActiveFailure, Design, Flow, RequestType, SimFrame, SimScenarioContext, Trace } from '../engine/types';
import type { Scenario } from '../scenarios/schema';
import { useDesign } from './designStore';

export interface SimSetup {
  types: RequestType[];
  context: SimScenarioContext;
  peakRps: number;
  p99Target: number;
  budget: number;
  extraTraffic?: (d: Design, baseRps: number) => Flow;
  scenario?: Scenario;
  /** On-call sessions script the run through these. `afterSecond` returning 'stop' ends the run. */
  hooks?: SimHooks;
}

export interface SimHooks {
  beforeTick?: (sim: Simulator) => void;
  afterSecond?: (frame: SimFrame, sim: Simulator) => 'stop' | void;
  onReset?: () => void;
}

export interface HistoryPoint {
  t: number;
  rps: number;
  goodput: number;
  errorRate: number;
  p50: number;
  p95: number;
  p99: number;
  asyncDelaySec: number;
  blocked: number;
  cost: number;
  nodes: Record<string, { u: number; err: number; rps: number; lat: number }>;
}

export type RunMode = 'free' | 'scenario';

export interface IncidentState {
  fired: boolean;
  startedAt?: number;
  alertAt?: number;
  baseline?: Baseline;
  symptoms?: string[];
  alertWall?: number;
  /** Snapshot of the design when the incident hit (for the postmortem's mitigation diff). */
  designAtIncident?: Design;
}

interface SimState {
  setup: SimSetup | null;
  sim: Simulator | null;
  mode: RunMode;
  running: boolean;
  speed: number;
  traffic: TrafficSettings;
  /** Multiplier on the scenario's own traffic profile in scenario mode. */
  scenarioScale: number;
  frame: SimFrame | null;
  history: HistoryPoint[];
  logs: LogLine[];
  traces: Trace[];
  alerts: Alert[];
  failures: ActiveFailure[];
  incident: IncidentState;
  runComplete: boolean;
  bottleneck: Bottleneck | null;
  configure: (setup: SimSetup, mode: RunMode) => void;
  /** Applies a changed request mix / targets to the running simulation without restarting it. */
  updateSetup: (setup: SimSetup) => void;
  reset: () => void;
  play: () => void;
  pause: () => void;
  stepTicks: (n: number) => void;
  advance: (wallSec: number) => void;
  setSpeed: (s: number) => void;
  setTraffic: (t: TrafficSettings) => void;
  setScenarioScale: (k: number) => void;
  setMode: (m: RunMode) => void;
  inject: (kind: string, target: string, params: Record<string, number | string>, durationSec: number) => void;
  clearFailure: (id: string) => void;
  clearFailures: () => void;
}

const MAX_HISTORY = 900;

function trafficFn(setup: SimSetup, mode: RunMode, traffic: TrafficSettings, scale: number): (t: number) => number {
  if (mode === 'scenario' && setup.scenario) {
    const s = setup.scenario;
    return (t) => s.peakRps * scale * interpolate(s.timeline.keyframes, t);
  }
  return makeTrafficFn(traffic);
}

function buildSim(setup: SimSetup, mode: RunMode, traffic: TrafficSettings, scale: number): Simulator {
  return new Simulator({
    design: useDesign.getState().design,
    types: setup.types,
    traffic: trafficFn(setup, mode, traffic, scale),
    scenario: setup.context,
    registry: getComponent,
    extraTraffic: setup.extraTraffic,
    seed: 7,
  });
}

const baselineOf = (pts: HistoryPoint[]): Baseline => {
  const n = Math.max(1, pts.length);
  const util: Record<string, number> = {};
  for (const p of pts) for (const id in p.nodes) util[id] = (util[id] ?? 0) + p.nodes[id].u / n;
  const avg = (sel: (p: HistoryPoint) => number) => pts.reduce((a, p) => a + sel(p), 0) / n;
  return { p99: avg((p) => p.p99), errorRate: avg((p) => p.errorRate), util, asyncDelaySec: avg((p) => p.asyncDelaySec) };
};

const toPoint = (f: SimFrame): HistoryPoint => {
  const nodes: HistoryPoint['nodes'] = {};
  for (const id in f.nodes) {
    const m = f.nodes[id];
    nodes[id] = { u: m.utilization, err: m.errorRate, rps: m.inRps, lat: m.latencyMs };
  }
  return {
    t: Math.round(f.t * 10) / 10,
    rps: f.legitRps,
    goodput: f.goodputRps,
    errorRate: f.errorRate,
    p50: f.p50,
    p95: f.p95,
    p99: f.p99,
    asyncDelaySec: f.asyncDelaySec,
    blocked: f.blockedRps,
    cost: f.costPerMonth,
    nodes,
  };
};

export const useSim = create<SimState>((set, get) => {
  const fresh = () => ({
    frame: null,
    history: [],
    logs: [],
    traces: [],
    alerts: [],
    failures: [],
    incident: { fired: false },
    runComplete: false,
    bottleneck: null,
  });

  /** Runs `n` ticks and folds the results into store state (one React update). */
  const runTicks = (n: number) => {
    const { sim, setup, mode } = get();
    if (!sim || !setup || n <= 0) return;
    const design = useDesign.getState().design;
    let { history, logs, incident, alerts, runComplete } = get();
    history = [...history];
    logs = [...logs];
    incident = { ...incident };
    let frame: SimFrame | null = null;
    const scenario = mode === 'scenario' ? setup.scenario : undefined;
    for (let i = 0; i < n; i++) {
      if (scenario) {
        const inc = scenario.incident;
        if (!incident.fired && sim.t >= inc.atSec) {
          const target = resolveTarget(design, inc.target, getComponent);
          if (target) sim.injectFailure(inc.failure, target, inc.params ?? {}, inc.durationSec);
          incident.fired = true;
          incident.startedAt = sim.t;
          incident.designAtIncident = structuredClone(design);
          incident.baseline = baselineOf(history.slice(-10));
        }
        if (sim.t >= scenario.timeline.durationSec) {
          runComplete = true;
          set({ running: false });
          break;
        }
      }
      setup.hooks?.beforeTick?.(sim);
      frame = sim.step();
      const whole = Math.abs(frame.t - Math.round(frame.t)) < DT / 2;
      if (whole) {
        history.push(toPoint(frame));
        if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
        const lines = generateLogs(frame, design, getComponent);
        if (lines.length) {
          logs.push(...lines);
          if (logs.length > 500) logs.splice(0, logs.length - 500);
        }
        alerts = evaluateAlerts(frame, setup.p99Target);
        if (setup.hooks?.afterSecond?.(frame, sim) === 'stop') {
          runComplete = true;
          set({ running: false });
          break;
        }
        // Incident detection: alerting pages immediately; without it, customers notice ~30s later.
        if (incident.alertAt !== undefined && scenario && incident.startedAt !== undefined && frame.t <= incident.startedAt + scenario.incident.durationSec) {
          incident.symptoms = symptomLines(frame, incident.baseline ?? baselineOf([]), design, getComponent, design.platform);
        }
        if (incident.fired && incident.alertAt === undefined && incident.startedAt !== undefined) {
          const detected = design.platform.alerting && design.platform.metrics ? alerts.length > 0 || frame.t - incident.startedAt > 20 : frame.t - incident.startedAt >= 30;
          if (detected) {
            incident.alertAt = frame.t;
            incident.alertWall = Date.now();
            incident.symptoms = symptomLines(frame, incident.baseline ?? baselineOf([]), design, getComponent, design.platform);
          }
        }
      }
    }
    if (!frame) {
      set({ incident, runComplete });
      return;
    }
    const bottleneck = findBottleneck(frame, design, getComponent, 0.85);
    set({ frame, history, logs, traces: sim.lastTraces, alerts, failures: [...sim.activeFailures], incident, runComplete, bottleneck });
  };

  return {
    setup: null,
    sim: null,
    mode: 'free',
    running: false,
    speed: 1,
    traffic: { baseRps: 1000, pattern: { kind: 'constant' } },
    scenarioScale: 1,
    ...fresh(),
    configure(setup, mode) {
      const traffic: TrafficSettings = { baseRps: setup.peakRps, pattern: { kind: 'constant' } };
      set({ setup, mode, traffic, scenarioScale: 1, running: false, sim: buildSim(setup, mode, traffic, 1), ...fresh() });
    },
    updateSetup(setup) {
      const { sim, mode, traffic, scenarioScale } = get();
      set({ setup });
      if (!sim) return;
      sim.setTypes(setup.types);
      sim.scenario = setup.context;
      sim.traffic = trafficFn(setup, mode, traffic, scenarioScale);
    },
    reset() {
      const { setup, mode, traffic, scenarioScale } = get();
      if (!setup) return;
      set({ running: false, sim: buildSim(setup, mode, traffic, scenarioScale), ...fresh() });
      setup.hooks?.onReset?.();
    },
    play() {
      if (get().runComplete) get().reset();
      set({ running: true });
    },
    pause: () => set({ running: false }),
    stepTicks: (n) => runTicks(n),
    advance(wallSec) {
      const { running, speed } = get();
      if (!running) return;
      const n = Math.min(60, Math.max(1, Math.round((wallSec * speed) / DT)));
      runTicks(n);
    },
    setSpeed: (s) => set({ speed: s }),
    setTraffic(traffic) {
      const { sim, setup, mode, scenarioScale } = get();
      set({ traffic });
      if (sim && setup) sim.traffic = trafficFn(setup, mode, traffic, scenarioScale);
    },
    setScenarioScale(k) {
      const { sim, setup, mode, traffic } = get();
      set({ scenarioScale: k });
      if (sim && setup) sim.traffic = trafficFn(setup, mode, traffic, k);
    },
    setMode(m) {
      set({ mode: m });
      get().reset();
    },
    inject(kind, target, params, durationSec) {
      const { sim } = get();
      if (!sim) return;
      sim.injectFailure(kind, target, params, durationSec);
      set({ failures: [...sim.activeFailures] });
    },
    clearFailure(id) {
      const { sim } = get();
      if (!sim) return;
      sim.clearFailure(id);
      set({ failures: [...sim.activeFailures] });
    },
    clearFailures() {
      const { sim } = get();
      if (!sim) return;
      sim.clearFailures();
      set({ failures: [] });
    },
  };
});

// Keep the simulator's topology in sync with live design edits (runtime state is preserved).
useDesign.subscribe((s, prev) => {
  if (s.revision !== prev.revision) useSim.getState().sim?.setDesign(s.design);
});
