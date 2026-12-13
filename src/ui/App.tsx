import { BellRing, BookOpen, Boxes, ChevronRight, FlaskConical, Microscope } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { store } from '../persistence/storage';
import { ErrorBoundary } from './ErrorBoundary';
import { getLab } from '../labs';
import { useOnCall } from '../state/oncallStore';
import { getScenario, STUDY_PATH } from '../scenarios';
import { PHASES, useGame } from '../state/gameStore';
import { rankFor, totalPoints, useProgress } from '../state/progressStore';
import { useHelp } from '../state/helpStore';
import { cx } from './common';
import { GuideDrawer, useGuideShortcut } from './help/GuideDrawer';
import { Home } from './home/Home';
import { AccountMenu } from './account/AccountMenu';
import { InterviewTimer } from './learn/Interview';
import { BriefPhase } from './phases/BriefPhase';
import { ClarifyPhase } from './phases/ClarifyPhase';
import { EstimatePhase } from './phases/EstimatePhase';

// Heavy screens are separate chunks, so the home page loads fast: the canvas (React Flow, charts),
// the review (charts, solution panel), on-call and the labs.
const LabView = lazy(() => import('./labs/LabView').then((m) => ({ default: m.LabView })));
const Workbench = lazy(() => import('./workbench/Workbench').then((m) => ({ default: m.Workbench })));
const ReviewPhase = lazy(() => import('./phases/ReviewPhase').then((m) => ({ default: m.ReviewPhase })));
const OnCallView = lazy(() => import('./oncall/OnCallView').then((m) => ({ default: m.OnCallView })));
const SharePreview = lazy(() => import('./account/Share').then((m) => ({ default: m.SharePreview })));

/** `?share=<id>` or `#/share/<id>` in the address bar (read once at startup). */
const SHARE_ID = (() => {
  const q = new URLSearchParams(location.search).get('share');
  if (q && /^[A-Za-z0-9_-]{6,32}$/.test(q)) return q;
  return /^#\/share\/([A-Za-z0-9_-]{6,32})$/.exec(location.hash)?.[1] ?? null;
})();

const Loading = ({ what }: { what: string }) => <p className="p-6 text-ink-400">Loading {what}…</p>;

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
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-ink-700 bg-ink-950 px-3 sm:gap-4 sm:px-4">
      <button onClick={goHome} aria-label="Architecture Lab home" className="flex shrink-0 items-center gap-2 whitespace-nowrap font-semibold tracking-tight text-ink-100">
        <Boxes size={20} className="text-sky-400" />
        {/* Away from home, small screens keep only the logo so the breadcrumb and phases fit. */}
        <span className={cx(view !== 'home' && 'hidden md:inline')}>Architecture Lab</span>
      </button>
      {view === 'scenario' && s && (
        <>
          <ChevronRight size={14} className="hidden shrink-0 text-ink-500 sm:block" />
          {STUDY_PATH.includes(s.id) && <span className="hidden shrink-0 font-mono text-[11px] text-ink-400 lg:inline">LVL {STUDY_PATH.indexOf(s.id) + 1}</span>}
          <span className="min-w-0 truncate text-sm text-ink-200" title={s.title}>
            {s.title}
          </span>
          {/* Narrow screens: the five steps as one compact menu. */}
          <label className="shrink-0 min-[1400px]:hidden">
            <span className="sr-only">Step</span>
            <select
              value={phase}
              onChange={(e) => setPhase(e.target.value as (typeof PHASES)[number]['id'])}
              className="rounded-full border border-sky-500/30 bg-sky-500/10 py-1 pl-2.5 pr-1 text-[12px] text-sky-200 outline-none focus:border-sky-400"
            >
              {PHASES.map((p, i) => (
                <option key={p.id} value={p.id} disabled={p.id === 'review' && phase !== 'review'}>
                  {i + 1}/{PHASES.length} {p.label}
                </option>
              ))}
            </select>
          </label>
          <nav className="ml-4 hidden shrink-0 items-center gap-1 min-[1400px]:flex" aria-label="Steps">
            {PHASES.map((p, i) => (
              <button
                key={p.id}
                onClick={() => setPhase(p.id)}
                disabled={p.id === 'review'}
                title={p.hint}
                aria-current={phase === p.id ? 'step' : undefined}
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
          <ChevronRight size={14} className="shrink-0 text-ink-500" />
          <span className="flex min-w-0 items-center gap-1.5 truncate text-sm text-ink-200">
            <FlaskConical size={14} /> Sandbox
          </span>
        </>
      )}
      {view === 'lab' && labId && (
        <>
          <ChevronRight size={14} className="hidden shrink-0 text-ink-500 sm:block" />
          <span className="hidden shrink-0 items-center gap-1.5 text-sm text-ink-200 sm:flex">
            <Microscope size={14} /> Labs
          </span>
          <ChevronRight size={14} className="shrink-0 text-ink-500" />
          <span className="min-w-0 truncate text-sm text-ink-200">{getLab(labId)?.title}</span>
        </>
      )}
      {view === 'oncall' && onCall && (
        <>
          <ChevronRight size={14} className="hidden shrink-0 text-ink-500 sm:block" />
          <span className="hidden shrink-0 items-center gap-1.5 text-sm text-ink-200 sm:flex">
            <BellRing size={14} /> {onCall.kind === 'shift' ? 'On-call' : 'Deploy drill'}
          </span>
          <ChevronRight size={14} className="shrink-0 text-ink-500" />
          <span className="min-w-0 truncate text-sm text-ink-200">{onCall.kind === 'shift' ? onCall.session.shift.title : onCall.session.drill.title}</span>
        </>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
        {view === 'scenario' && <InterviewTimer />}
        <button onClick={() => useHelp.getState().openGuide()} className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] text-ink-200 hover:bg-ink-800 hover:text-ink-100" title="How to play, the basics and a glossary (?)" aria-label="Guide">
          <BookOpen size={14} className="text-sky-400" /> <span className="hidden sm:inline">Guide</span>
        </button>
        {view !== 'home' && (
          <button onClick={() => (goHome(), setTimeout(() => document.getElementById('labs')?.scrollIntoView({ behavior: 'smooth' }), 0))} className="hidden text-[12.5px] text-ink-300 hover:text-ink-100 md:inline">
            Labs
          </button>
        )}
        {view !== 'sandbox' && (
          <button onClick={openSandbox} className={cx('text-[12.5px] text-ink-300 hover:text-ink-100', view !== 'home' && 'hidden sm:inline')}>
            Sandbox
          </button>
        )}
        <AccountMenu />
        <span className="hidden whitespace-nowrap rounded-full border border-ink-600 px-3 py-1 text-[12px] text-ink-200 lg:inline">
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
  useGuideShortcut();
  return (
    <div className="flex h-full flex-col">
      <GuideDrawer />
      {SHARE_ID && (
        <Suspense fallback={null}>
          <SharePreview id={SHARE_ID} />
        </Suspense>
      )}
      <SmallScreenNotice />
      <TopBar />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ErrorBoundary resetKey={`${view}:${phase}:${scenarioId}:${labId}`} onHome={() => useGame.getState().goHome()}>
          {view === 'home' && <Home />}
          {view === 'sandbox' && (
            <Suspense fallback={<Loading what="the canvas" />}>
              <Workbench />
            </Suspense>
          )}
          {view === 'oncall' && (
            <Suspense fallback={<Loading what="the on-call shift" />}>
              <OnCallView />
            </Suspense>
          )}
          {view === 'lab' && (
            <Suspense fallback={<Loading what="the lab" />}>
              <LabView />
            </Suspense>
          )}
          {view === 'scenario' && (
            <>
              {phase === 'brief' && <BriefPhase />}
              {phase === 'clarify' && <ClarifyPhase />}
              {phase === 'estimate' && <EstimatePhase />}
              {phase === 'design' && (
                <Suspense fallback={<Loading what="the canvas" />}>
                  <Workbench />
                </Suspense>
              )}
              {phase === 'review' && (
                <Suspense fallback={<Loading what="the review" />}>
                  <ReviewPhase />
                </Suspense>
              )}
            </>
          )}
        </ErrorBoundary>
      </div>
    </div>
  );
}
