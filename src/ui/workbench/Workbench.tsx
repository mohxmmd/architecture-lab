import { ReactFlowProvider } from '@xyflow/react';
import { BookOpen, ChevronDown, ChevronUp, Home, Laptop, Pause, Play, RotateCcw, Send, Siren, SkipForward } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { useHelp } from '../../state/helpStore';
import { useSim, type HistoryPoint } from '../../state/simStore';
import { Button, cx, fmtMs, fmtPct, fmtRps, fmtUsd, Stat } from '../common';
import { BriefTab } from '../dock/BriefTab';
import { ChaosTab } from '../dock/ChaosTab';
import { CostTab } from '../dock/CostTab';
import { InvestigateTab } from '../dock/InvestigateTab';
import { MetricsTab } from '../dock/MetricsTab';
import { TrafficTab } from '../dock/TrafficTab';
import { VersionsTab } from '../dock/VersionsTab';
import { Canvas } from './Canvas';
import { Inspector } from './Inspector';
import { Library } from './Library';
import { NextStep } from './NextStep';
import { StarterTemplates } from './StarterTemplates';
import { PredictDialog } from './PredictDialog';

const TABS = ['Metrics', 'Traffic', 'Chaos', 'Investigate', 'Cost', 'Versions'] as const;
const TAB_HINT: Record<string, string> = {
  Brief: 'The problem, the targets you have found and hints',
  Metrics: 'Charts over time: traffic, latency, errors and load per component',
  Traffic: 'Change how much traffic arrives and its shape',
  Chaos: 'Break things on purpose: kill a server, slow a database',
  Investigate: 'Logs, alerts and recent changes: find the root cause of an incident',
  Cost: 'The monthly bill, line by line',
  Versions: 'Save, compare and restore designs',
};
type BuiltinTab = (typeof TABS)[number];

export interface WorkbenchProps {
  /** Replaces the component library column (the library is still shown below it). */
  side?: ReactNode;
  /** Built-in dock tabs to hide, e.g. Chaos during an on-call shift. */
  hiddenTabs?: BuiltinTab[];
  extraTabs?: { id: string; render: () => ReactNode }[];
  defaultTab?: string;
}

/** Drives the simulation from requestAnimationFrame (speed-scaled, capped per frame). */
function useSimDriver() {
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      acc += dt;
      if (acc >= 1 / 15) {
        useSim.getState().advance(acc);
        acc = 0;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (useHelp.getState().open) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) useDesign.getState().redo();
        else useDesign.getState().undo();
      } else if (e.key === ' ') {
        e.preventDefault();
        const s = useSim.getState();
        if (s.running) s.pause();
        else s.play();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

interface Snapshot {
  p99: number;
  goodput: number;
  errorRate: number;
  cost: number;
}

/** Mean of the last `span` simulated seconds of history, to smooth single-tick noise. */
function recent(history: HistoryPoint[], t: number, span = 3): Snapshot | null {
  const pts = history.filter((p) => p.t > t - span && p.t <= t);
  if (!pts.length) return null;
  const mean = (f: (p: HistoryPoint) => number) => pts.reduce((a, p) => a + f(p), 0) / pts.length;
  return { p99: mean((p) => p.p99), goodput: mean((p) => p.goodput), errorRate: mean((p) => p.errorRate), cost: mean((p) => p.cost) };
}

const SETTLE_SEC = 10;

/**
 * Before/after for live edits: when the design changes during a run, remember the last few
 * seconds, wait ~10 simulated seconds for queues to settle, then report the change.
 */
function useChangeDelta() {
  const revision = useDesign((s) => s.revision);
  const t = useSim((s) => s.frame?.t ?? 0);
  const [pending, setPending] = useState<{ at: number; before: Snapshot } | null>(null);
  const [result, setResult] = useState<{ before: Snapshot; after: Snapshot } | null>(null);
  const lastRev = useRef(revision);
  useEffect(() => {
    if (revision === lastRev.current) return;
    lastRev.current = revision;
    const { history, frame } = useSim.getState();
    const now = frame ? recent(history, frame.t) : null;
    if (!frame || !now) return;
    // Several quick edits count as one change, measured from before the first.
    setPending((p) => ({ at: frame.t, before: p?.before ?? now }));
    setResult(null);
  }, [revision]);
  useEffect(() => {
    if (!pending) return;
    if (t < pending.at) return setPending(null); // the run was reset
    if (t < pending.at + SETTLE_SEC) return;
    const after = recent(useSim.getState().history, t);
    if (after) setResult({ before: pending.before, after });
    setPending(null);
  }, [t, pending]);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 15_000);
    return () => clearTimeout(timer);
  }, [result]);
  return { measuring: !!pending, result };
}

/** "was 3.06s ↓", green when the change helped and red when it hurt. */
function Was({ before, after, lowerIsBetter, fmt }: { before: number; after: number; lowerIsBetter: boolean; fmt: (n: number) => string }) {
  const rel = Math.abs(after - before) / Math.max(Math.abs(before), 1e-9);
  if (rel < 0.03) return <span className="text-ink-400">no change</span>;
  const better = lowerIsBetter ? after < before : after > before;
  return (
    <span className={better ? 'text-emerald-300' : 'text-red-300'}>
      was {fmt(before)} {after > before ? '↑' : '↓'}
    </span>
  );
}

function Toolbar() {
  const running = useSim((s) => s.running);
  const speed = useSim((s) => s.speed);
  const frame = useSim((s) => s.frame);
  const setup = useSim((s) => s.setup);
  const mode = useSim((s) => s.mode);
  const runComplete = useSim((s) => s.runComplete);
  const { play, pause, reset, stepTicks, setSpeed } = useSim.getState();
  const view = useGame((s) => s.view);
  const [predicting, setPredicting] = useState(false);
  const scenario = setup?.scenario;
  const budget = setup?.budget ?? 0;
  const cost = frame?.costPerMonth ?? 0;
  const p99t = setup?.p99Target ?? 200;
  const { measuring, result } = useChangeDelta();
  const d = result;
  return (
    <div className="flex items-center gap-3 border-b border-ink-700 bg-ink-900 px-3 py-1.5">
      <div className="flex items-center gap-1">
        {running ? (
          <Button variant="primary" onClick={pause} title="Pause (space)">
            <Pause size={15} /> Pause
          </Button>
        ) : (
          <Button variant="primary" onClick={play} title="Play (space)">
            <Play size={15} /> {runComplete ? 'Run again' : frame ? 'Resume' : mode === 'scenario' ? 'Run scenario test' : 'Run'}
          </Button>
        )}
        <Button variant="ghost" onClick={() => stepTicks(10)} title="Step 1s">
          <SkipForward size={15} />
        </Button>
        <Button variant="ghost" onClick={reset} title="Reset simulation">
          <RotateCcw size={15} />
        </Button>
        <div className="ml-1 flex rounded-md bg-ink-800 p-0.5">
          {[1, 5, 20].map((s) => (
            <button key={s} onClick={() => setSpeed(s)} className={cx('rounded px-2 py-0.5 font-mono text-[11px]', speed === s ? 'bg-ink-600 text-ink-100' : 'text-ink-400')}>
              {s}×
            </button>
          ))}
        </div>
      </div>
      <div className="h-7 w-px bg-ink-700" />
      <div className="grid flex-1 grid-cols-6 gap-3">
        <Stat label="Sim time" term="sim-time" help="Simulated seconds. The scenario test covers about 3 minutes of traffic, including the incident." value={`${(frame?.t ?? 0).toFixed(0)}s${scenario && mode === 'scenario' ? ` / ${scenario.timeline.durationSec}s` : ''}`}
          sub={measuring ? <span className="text-sky-300">measuring your change…</span> : d ? <span className="text-sky-300">after your change</span> : undefined}
        />
        <Stat label="Traffic" term="rps" help="Requests per second arriving from users right now" value={`${fmtRps(frame?.legitRps ?? 0)}/s`} sub={frame && frame.blockedRps > 1 ? `${fmtRps(frame.blockedRps)}/s blocked` : undefined} />
        <Stat label="Success" term="success" help="Requests per second answered successfully" value={`${fmtRps(frame?.goodputRps ?? 0)}/s`} sub={d ? <Was before={d.before.goodput} after={d.after.goodput} lowerIsBetter={false} fmt={(n) => `${fmtRps(n)}/s`} /> : undefined} />
        <Stat label="P99" term="p99" help={`99% of requests are faster than this. Target: ${p99t} ms or less`} value={fmtMs(frame?.p99 ?? 0)} tone={frame ? (frame.p99 > p99t ? 'bad' : 'ok') : undefined} sub={d ? <Was before={d.before.p99} after={d.after.p99} lowerIsBetter fmt={fmtMs} /> : `p50 ${fmtMs(frame?.p50 ?? 0)}`} />
        <Stat label="Errors" term="error-rate" help="Share of requests failing right now" value={fmtPct(frame?.errorRate ?? 0, 2)} tone={frame ? (frame.errorRate > 0.01 ? 'bad' : frame.errorRate > 0.001 ? 'warn' : 'ok') : undefined} sub={d ? <Was before={d.before.errorRate} after={d.after.errorRate} lowerIsBetter fmt={(n) => fmtPct(n, 2)} /> : undefined} />
        <Stat label="Cost / month" term="cost" help="What this design would cost per month on a real cloud" value={fmtUsd(cost)} tone={budget && frame ? (cost > budget ? 'bad' : 'ok') : undefined} sub={d ? <Was before={d.before.cost} after={d.after.cost} lowerIsBetter fmt={fmtUsd} /> : budget ? `budget ${fmtUsd(budget)}` : undefined} />
      </div>
      {view === 'scenario' && (
        <Button variant="primary" onClick={() => setPredicting(true)} className="bg-emerald-400 hover:bg-emerald-300">
          <Send size={14} /> Submit for review
        </Button>
      )}
      {predicting && <PredictDialog onClose={() => setPredicting(false)} />}
    </div>
  );
}

function IncidentBanner({ onInvestigate }: { onInvestigate: () => void }) {
  const incident = useSim((s) => s.incident);
  const solved = useGame((s) => !!s.diagnosis.solvedWall);
  const setup = useSim((s) => s.setup);
  if (incident.alertAt === undefined || solved || !setup?.scenario) return null;
  return (
    <div className="absolute left-1/2 top-3 z-10 w-[680px] max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-xl border border-red-500/50 bg-ink-900/95 p-3 shadow-2xl">
      <div className="flex items-start gap-2">
        <Siren className="mt-0.5 shrink-0 text-red-400" size={18} />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-red-200">P0 · {setup.scenario.incident.title}</div>
          <ul className="mt-1 grid grid-cols-2 gap-x-4 font-mono text-[11.5px] text-ink-200">
            {incident.symptoms?.slice(0, 6).map((l) => (
              <li key={l} className="truncate">
                {l}
              </li>
            ))}
          </ul>
        </div>
        <Button variant="danger" onClick={onInvestigate}>
          Investigate
        </Button>
      </div>
    </div>
  );
}

/** The canvas, dock and inspector need a laptop-width window. */
function useWideEnough() {
  const query = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => typeof window === 'undefined' || window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

function NarrowScreen() {
  const view = useGame((s) => s.view);
  const { goHome, setPhase } = useGame.getState();
  return (
    <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <Laptop size={32} className="text-sky-400" />
      <h2 className="text-lg font-semibold text-ink-100">The canvas needs a bigger screen</h2>
      <p className="text-[14px] leading-relaxed text-ink-300">
        Designing means dragging components, connecting them and watching live numbers side by side. That needs a window at least 1024 pixels wide, like a laptop.
      </p>
      <p className="text-[13px] leading-relaxed text-ink-400">On this screen you can still read the guide, browse the levels{view === 'scenario' ? ', read the brief' : ''} and come back to build later. Your work is saved.</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        <Button variant="primary" className="px-4 py-2" onClick={() => useHelp.getState().openGuide('basics')}>
          <BookOpen size={15} /> Read the basics
        </Button>
        {view === 'scenario' && (
          <Button className="px-4 py-2" onClick={() => setPhase('brief')}>
            Read the brief
          </Button>
        )}
        <Button variant="ghost" className="px-4 py-2" onClick={goHome}>
          <Home size={15} /> Home
        </Button>
      </div>
    </div>
  );
}

export function Workbench({ side, hiddenTabs = [], extraTabs = [], defaultTab = 'Metrics' }: WorkbenchProps = {}) {
  useSimDriver();
  useKeyboard();
  const view = useGame((s) => s.view);
  // Scenarios open on their problem statement, like a practice problem.
  const [tab, setTab] = useState<string>(view === 'scenario' ? 'Brief' : defaultTab);
  const tabs = [...(view === 'scenario' ? ['Brief'] : []), ...extraTabs.map((t) => t.id), ...TABS.filter((t) => !hiddenTabs.includes(t))];
  const [dockOpen, setDockOpen] = useState(true);
  const incidentFired = useSim((s) => s.incident.alertAt !== undefined);
  const prevFired = useRef(false);
  useEffect(() => {
    if (incidentFired && !prevFired.current) setDockOpen(true);
    prevFired.current = incidentFired;
  }, [incidentFired]);
  const wide = useWideEnough();
  if (!wide) return <NarrowScreen />;
  return (
    <ReactFlowProvider>
      <div className="flex h-full min-h-0 flex-col">
        <Toolbar />
        <div className="flex min-h-0 flex-1">
          <aside className={cx('shrink-0 border-r border-ink-700 bg-ink-900', side ? 'flex w-80 flex-col' : 'w-56')}>
            {side ? (
              <>
                <div className="min-h-0 flex-1 overflow-y-auto">{side}</div>
                <details className="max-h-[45%] shrink-0 overflow-y-auto border-t border-ink-700">
                  <summary className="cursor-pointer px-3 py-2 text-[12px] text-ink-300 hover:text-ink-100">Add components</summary>
                  <Library allowExternal={false} />
                </details>
              </>
            ) : (
              <Library allowExternal={view === 'sandbox'} />
            )}
          </aside>
          <main className="flex min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1">
              <Canvas />
              <NextStep />
              <StarterTemplates />
              <IncidentBanner
                onInvestigate={() => {
                  setTab('Investigate');
                  setDockOpen(true);
                }}
              />
            </div>
            <div className={cx('shrink-0 border-t border-ink-700 bg-ink-900 transition-[height]', dockOpen ? 'h-[300px]' : 'h-9')}>
              <div className="flex h-9 items-center gap-1 border-b border-ink-700 px-2">
                {tabs.map((t) => (
                  <button
                    key={t}
                    onClick={() => {
                      setTab(t);
                      setDockOpen(true);
                    }}
                    title={TAB_HINT[t]}
                    className={cx(
                      'rounded-md px-3 py-1 text-[12.5px]',
                      tab === t && dockOpen ? 'bg-ink-700 text-ink-100' : 'text-ink-400 hover:text-ink-200',
                      t === 'Investigate' && incidentFired && 'text-red-300',
                    )}
                  >
                    {t}
                    {t === 'Investigate' && incidentFired && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-red-400 align-middle" />}
                  </button>
                ))}
                <button className="ml-auto text-ink-400 hover:text-ink-100" onClick={() => setDockOpen(!dockOpen)} title={dockOpen ? 'Collapse' : 'Expand'}>
                  {dockOpen ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                </button>
              </div>
              {dockOpen && (
                <div className="h-[calc(100%-2.25rem)] min-h-0">
                  {extraTabs.find((x) => x.id === tab)?.render()}
                  {tab === 'Brief' && <BriefTab />}
                  {tab === 'Metrics' && <MetricsTab />}
                  {tab === 'Traffic' && <TrafficTab />}
                  {tab === 'Chaos' && <ChaosTab />}
                  {tab === 'Investigate' && <InvestigateTab />}
                  {tab === 'Cost' && <CostTab />}
                  {tab === 'Versions' && <VersionsTab />}
                </div>
              )}
            </div>
          </main>
          <aside className="w-80 shrink-0 border-l border-ink-700 bg-ink-900">
            <Inspector />
          </aside>
        </div>
      </div>
    </ReactFlowProvider>
  );
}
