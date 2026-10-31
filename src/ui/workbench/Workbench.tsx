import { ReactFlowProvider } from '@xyflow/react';
import { ChevronDown, ChevronUp, Pause, Play, RotateCcw, Send, Siren, SkipForward } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { useSim } from '../../state/simStore';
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
import { PredictDialog } from './PredictDialog';

const TABS = ['Metrics', 'Traffic', 'Chaos', 'Investigate', 'Cost', 'Versions'] as const;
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
        <Stat label="Sim time" value={`${(frame?.t ?? 0).toFixed(0)}s${scenario && mode === 'scenario' ? ` / ${scenario.timeline.durationSec}s` : ''}`} />
        <Stat label="Traffic" value={`${fmtRps(frame?.legitRps ?? 0)}/s`} sub={frame && frame.blockedRps > 1 ? `${fmtRps(frame.blockedRps)}/s blocked` : undefined} />
        <Stat label="Success" value={`${fmtRps(frame?.goodputRps ?? 0)}/s`} />
        <Stat label="P99" value={fmtMs(frame?.p99 ?? 0)} tone={frame ? (frame.p99 > p99t ? 'bad' : 'ok') : undefined} sub={`p50 ${fmtMs(frame?.p50 ?? 0)}`} />
        <Stat label="Errors" value={fmtPct(frame?.errorRate ?? 0, 2)} tone={frame ? (frame.errorRate > 0.01 ? 'bad' : frame.errorRate > 0.001 ? 'warn' : 'ok') : undefined} />
        <Stat label="Cost / month" value={fmtUsd(cost)} tone={budget && frame ? (cost > budget ? 'bad' : 'ok') : undefined} sub={budget ? `budget ${fmtUsd(budget)}` : undefined} />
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
