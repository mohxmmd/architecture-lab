import { BellRing, Boxes, ChevronRight, FlaskConical, Microscope } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { store } from '../persistence/storage';
import { ErrorBoundary } from './ErrorBoundary';
import { getLab } from '../labs';
import { useOnCall } from '../state/oncallStore';
import { getScenario, STUDY_PATH } from '../scenarios';
import { PHASES, useGame } from '../state/gameStore';
import { rankFor, totalPoints, useProgress } from '../state/progressStore';
import { cx } from './common';
import { Home } from './home/Home';
import { OnCallView } from './oncall/OnCallView';
import { BriefPhase } from './phases/BriefPhase';
import { ClarifyPhase } from './phases/ClarifyPhase';
import { EstimatePhase } from './phases/EstimatePhase';
import { ReviewPhase } from './phases/ReviewPhase';
import { Workbench } from './workbench/Workbench';

// Labs are a separate chunk: most sessions start with scenarios.
const LabView = lazy(() => import('./labs/LabView').then((m) => ({ default: m.LabView })));

function TopBar() {
  const view = useGame((s) => s.view);
  const phase = useGame((s) => s.phase);
  const scenarioId = useGame((s) => s.scenarioId);
  const labId = useGame((s) => s.labId);
  const onCall = useOnCall((s) => s.active);
  const { goHome, openSandbox, setPhase } = useGame.getState();
  const scenarios = useProgress((s) => s.scenarios);
  const labs = useProgress((s) => s.labs);
  const oncall = useProgress((s) => s.oncall);
  const points = totalPoints({ scenarios, labs, oncall });
  const { rank } = rankFor(points);
  const s = scenarioId ? getScenario(scenarioId) : undefined;
  return (
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-ink-700 bg-ink-950 px-4">
      <button onClick={goHome} className="flex items-center gap-2 font-semibold tracking-tight text-ink-100">
        <Boxes size={20} className="text-sky-400" />
        Architecture Lab
      </button>
      {view === 'scenario' && s && (
        <>
          <ChevronRight size={14} className="text-ink-500" />
          {STUDY_PATH.includes(s.id) && <span className="font-mono text-[11px] text-ink-400">LVL {STUDY_PATH.indexOf(s.id) + 1}</span>}
          <span className="text-sm text-ink-200">{s.title}</span>
          <nav className="ml-4 flex items-center gap-1">
            {PHASES.map((p, i) => (
              <button
                key={p.id}
                onClick={() => setPhase(p.id)}
                disabled={p.id === 'review'}
                className={cx(
                  'flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px]',
                  phase === p.id ? 'bg-sky-500/15 text-sky-200' : 'text-ink-400 hover:enabled:text-ink-200',
                  'disabled:cursor-default',
                )}
              >
                <span className={cx('flex h-4 w-4 items-center justify-center rounded-full text-[10px]', phase === p.id ? 'bg-sky-400 text-ink-950' : 'bg-ink-700')}>{i + 1}</span>
                {p.label}
              </button>
            ))}
          </nav>
        </>
      )}
      {view === 'sandbox' && (
        <>
          <ChevronRight size={14} className="text-ink-500" />
          <span className="flex items-center gap-1.5 text-sm text-ink-200">
            <FlaskConical size={14} /> Sandbox
          </span>
        </>
      )}
      {view === 'lab' && labId && (
        <>
          <ChevronRight size={14} className="text-ink-500" />
          <span className="flex items-center gap-1.5 text-sm text-ink-200">
            <Microscope size={14} /> Labs
          </span>
          <ChevronRight size={14} className="text-ink-500" />
          <span className="text-sm text-ink-200">{getLab(labId)?.title}</span>
        </>
      )}
      {view === 'oncall' && onCall && (
        <>
          <ChevronRight size={14} className="text-ink-500" />
          <span className="flex items-center gap-1.5 text-sm text-ink-200">
            <BellRing size={14} /> {onCall.kind === 'shift' ? 'On-call' : 'Deploy drill'}
          </span>
          <ChevronRight size={14} className="text-ink-500" />
          <span className="text-sm text-ink-200">{onCall.kind === 'shift' ? onCall.session.shift.title : onCall.session.drill.title}</span>
        </>
      )}
      <div className="ml-auto flex items-center gap-3">
        {view !== 'home' && (
          <button onClick={() => (goHome(), setTimeout(() => document.getElementById('labs')?.scrollIntoView({ behavior: 'smooth' }), 0))} className="text-[12.5px] text-ink-300 hover:text-ink-100">
            Labs
          </button>
        )}
        {view !== 'sandbox' && (
          <button onClick={openSandbox} className="text-[12.5px] text-ink-300 hover:text-ink-100">
            Sandbox
          </button>
        )}
        <span className="rounded-full border border-ink-600 px-3 py-1 text-[12px] text-ink-200">
          {rank.name} · <span className="font-mono">{points}</span> pts
        </span>
      </div>
    </header>
  );
}

const SMALL_SCREEN_KEY = 'al.smallScreenOk';

/** The canvas, dock and inspector need a laptop-sized screen; say so instead of failing silently. */
function SmallScreenNotice() {
  const [dismissed, setDismissed] = useState(() => store.get<boolean>(SMALL_SCREEN_KEY, false));
  if (dismissed) return null;
  return (
    <div className="flex items-center gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-[13px] text-amber-100 lg:hidden">
      <span className="flex-1">Architecture Lab is built for a laptop or desktop screen. On a phone or a narrow window, the canvas and panels will be cramped.</span>
      <button className="shrink-0 rounded px-2 py-1 text-amber-200 hover:bg-amber-500/20" onClick={() => (setDismissed(true), store.set(SMALL_SCREEN_KEY, true))}>
        Got it
      </button>
    </div>
  );
}

export function App() {
  const view = useGame((s) => s.view);
  const phase = useGame((s) => s.phase);
  const scenarioId = useGame((s) => s.scenarioId);
  const labId = useGame((s) => s.labId);
  return (
    <div className="flex h-full flex-col">
      <SmallScreenNotice />
      <TopBar />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ErrorBoundary resetKey={`${view}:${phase}:${scenarioId}:${labId}`} onHome={() => useGame.getState().goHome()}>
          {view === 'home' && <Home />}
          {view === 'sandbox' && <Workbench />}
          {view === 'oncall' && <OnCallView />}
          {view === 'lab' && (
            <Suspense fallback={<p className="p-6 text-ink-400">Loading lab…</p>}>
              <LabView />
            </Suspense>
          )}
          {view === 'scenario' && (
            <>
              {phase === 'brief' && <BriefPhase />}
              {phase === 'clarify' && <ClarifyPhase />}
              {phase === 'estimate' && <EstimatePhase />}
              {phase === 'design' && <Workbench />}
              {phase === 'review' && <ReviewPhase />}
            </>
          )}
        </ErrorBoundary>
      </div>
    </div>
  );
}
