import { Lightbulb, X } from 'lucide-react';
import { useState } from 'react';
import { getComponent } from '../../catalog';
import type { Design } from '../../engine/types';
import { store } from '../../persistence/storage';
import { getScenario } from '../../scenarios';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { useHelp } from '../../state/helpStore';
import { useSim } from '../../state/simStore';
import { cx } from '../common';

const HIDDEN_KEY = 'al.coachHidden';

interface Step {
  title: string;
  how: string;
  done: boolean;
}

const labelOf = (d: Design, id: string) => {
  const n = d.nodes.find((x) => x.id === id);
  return n ? (n.label ?? getComponent(n.kind).label) : id;
};

/** Node ids traffic can reach from the clients, following edges. */
function reachable(d: Design): Set<string> {
  const seen = new Set(d.nodes.filter((n) => getComponent(n.kind).role === 'client').map((n) => n.id));
  const queue = [...seen];
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of d.edges) if (e.source === id && !seen.has(e.target)) (seen.add(e.target), queue.push(e.target));
  }
  return seen;
}

export interface Coach {
  /** Components (not clients or providers) on the canvas. */
  parts: number;
  /** Ids of components no traffic reaches. */
  lost: string[];
  wired: boolean;
  /** Guided lessons only: component kinds still to place, and handles to drag between. */
  lessonKinds: string[];
  handleSources: Set<string>;
  handleTargets: Set<string>;
  /** Guided lessons only: the connections to make, as "Clients → App Server". */
  lessonPath: string[];
  isLesson: boolean;
}

/** Where a player is in add → connect, plus what a guided lesson should highlight next. */
export function useCoach(): Coach {
  const design = useDesign((s) => s.design);
  const scenarioId = useGame((s) => (s.view === 'scenario' ? s.scenarioId : null));
  const s = scenarioId ? getScenario(scenarioId) : undefined;
  const parts = design.nodes.filter((n) => !['client', 'external'].includes(getComponent(n.kind).role));
  const seen = reachable(design);
  const lost = parts.filter((n) => !seen.has(n.id)).map((n) => n.id);
  const wired = parts.length > 0 && lost.length === 0;
  const isLesson = !!s?.guide;
  // A guided lesson tells the player what to build, so the coach can name the reference's parts.
  const lessonKinds = isLesson ? [...new Set(s!.referenceSolution.nodes.map((n) => n.kind))].filter((k) => getComponent(k).role !== 'client' && !design.nodes.some((n) => n.kind === k)) : [];
  const handleSources = new Set<string>();
  const handleTargets = new Set<string>();
  if (isLesson && lessonKinds.length === 0 && !wired) {
    for (const n of design.nodes) {
      if (!seen.has(n.id) || getComponent(n.kind).connectsTo.length === 0) continue;
      if (!design.edges.some((e) => e.source === n.id)) handleSources.add(n.id);
    }
    for (const id of lost) handleTargets.add(id);
  }
  const ref = s?.referenceSolution;
  const lessonPath = isLesson && ref ? ref.edges.map((e) => `${labelOf(ref, e.source)} → ${labelOf(ref, e.target)}`) : [];
  return { parts: parts.length, lost, wired, lessonKinds, handleSources, handleTargets, lessonPath, isLesson };
}

/**
 * "What do I do now?" for the canvas: add → connect → run → submit, with the current step
 * spelled out. Guided lessons name the exact parts and connections. Hidden while an incident
 * banner is showing, and dismissible.
 */
export function NextStep() {
  const view = useGame((s) => s.view);
  const design = useDesign((s) => s.design);
  const frame = useSim((s) => s.frame);
  const runComplete = useSim((s) => s.runComplete);
  const running = useSim((s) => s.running);
  const [expanded, setExpanded] = useState(false);
  const alerted = useSim((s) => s.incident.alertAt !== undefined);
  const solved = useGame((s) => !!s.diagnosis.solvedWall);
  const coach = useCoach();
  const [hidden, setHidden] = useState(() => store.get<boolean>(HIDDEN_KEY, false));
  if (view !== 'scenario' && view !== 'sandbox') return null;

  const { parts, lost, wired, lessonKinds, lessonPath, isLesson } = coach;
  const ran = runComplete || (frame?.t ?? 0) >= 20;
  const lostNames = lost.map((id) => labelOf(design, id));
  const addHow = isLesson
    ? lessonKinds.length
      ? `Drag ${lessonKinds.map((k) => getComponent(k).label).join(' and ')} from the highlighted ${lessonKinds.length === 1 ? 'item' : 'items'} on the left onto the canvas (or click ${lessonKinds.length === 1 ? 'it' : 'them'}).`
      : 'All the parts for this lesson are on the canvas.'
    : view === 'sandbox' || parts === 0
      ? 'Drag a component from the list on the left onto the canvas, or click it. You can also start from a template (top right). Not sure which parts? The Brief tab has the problem and hints.'
      : 'Drag a component from the list on the left onto the canvas, or click it.';
  const connectHow = isLesson
    ? `Drag from the glowing dot on a component's right edge to the next component. Make these connections: ${lessonPath.join(', ')}.`
    : `${lostNames.length ? `${lostNames.join(', ')} ${lostNames.length === 1 ? 'gets' : 'get'} no traffic yet. ` : ''}Drag from the dot on a component's right edge to the next one, in the order a request travels: Clients → … → database.`;
  const steps: Step[] = [
    { title: 'Add components', how: addHow, done: isLesson ? lessonKinds.length === 0 && parts > 0 : parts > 0 },
    { title: 'Connect them', how: connectHow, done: wired },
    {
      title: 'Run the test',
      how: 'Press Run (or the space bar). Each component shows how busy it is: green is fine, orange or red means it is overloaded. Click a component to see why and to change its size or count while it runs.',
      done: ran,
    },
    ...(view === 'scenario'
      ? [{ title: 'Submit for review', how: 'Happy with the numbers, or stuck? Press Submit for review (top right). You get your score, what broke and why, and the reference solution.', done: false }]
      : []),
  ];
  const at = steps.findIndex((s) => !s.done);
  if (at === -1 || (alerted && !solved)) return null;
  if (hidden)
    return (
      <button
        onClick={() => (setHidden(false), store.set(HIDDEN_KEY, false))}
        className="absolute left-3 top-3 z-10 flex items-center gap-1.5 rounded-full border border-ink-600 bg-ink-850/95 px-3 py-1 text-[12px] text-ink-300 hover:text-ink-100"
      >
        <Lightbulb size={13} className="text-amber-300" /> Show tips
      </button>
    );
  const step = steps[at];
  // While traffic runs, the card would cover the components you are watching: keep it to one line.
  if (running && at >= 2 && !expanded)
    return (
      <button
        onClick={() => setExpanded(true)}
        className="absolute left-3 top-3 z-10 flex items-center gap-2 rounded-full border border-ink-600 bg-ink-850/95 px-3 py-1 text-[12px] text-ink-200 hover:text-ink-100"
        title="Show the tip"
      >
        <Lightbulb size={13} className="text-amber-300" />
        <span className="text-sky-300">
          Step {at + 1} of {steps.length}
        </span>
        {step.title}
      </button>
    );
  return (
    <div className="absolute left-3 top-3 z-10 w-80 rounded-xl border border-ink-600 bg-ink-850/95 p-3.5 shadow-xl" role="status" aria-live="polite">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wider text-sky-300">
          Step {at + 1} of {steps.length}
        </span>
        <button onClick={() => (setHidden(true), store.set(HIDDEN_KEY, true))} className="rounded p-0.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100" aria-label="Hide tips" title="Hide tips">
          <X size={14} />
        </button>
      </div>
      <ol className="mb-2.5 flex gap-1" aria-hidden>
        {steps.map((s, i) => (
          <li key={s.title} className={cx('h-1 flex-1 rounded-full', s.done ? 'bg-emerald-400' : i === at ? 'bg-sky-400' : 'bg-ink-600')} />
        ))}
      </ol>
      <div className="mb-1 text-[14px] font-semibold text-ink-100">{step.title}</div>
      <p className="text-[12.5px] leading-snug text-ink-300">{step.how}</p>
      <button onClick={() => useHelp.getState().openGuide('canvas')} className="mt-2.5 text-[12px] text-sky-300 hover:underline">
        How the canvas works →
      </button>
    </div>
  );
}
