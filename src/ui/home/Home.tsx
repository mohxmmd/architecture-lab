import { BellRing, BookOpen, Boxes, Brain, CircleDollarSign, CheckCircle2, ClipboardList, Dices, GraduationCap, Lock, Microscope, Play, RotateCcw, Shuffle, Sparkles, Star } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { LABS } from '../../labs';
import { DRILLS } from '../../oncall/drills';
import { SHIFTS } from '../../oncall/shifts';
import { hasDraft, store } from '../../persistence/storage';
import { getScenario, SCENARIOS, STUDY_PATH } from '../../scenarios';
import { COST_CHALLENGES } from '../../scenarios/costChallenges';
import { DIFFICULTIES, DIFFICULTY_LABEL, parseGeneratedId, randomChallengeId, type Difficulty } from '../../scenarios/generator';
import { TIER_LABEL, type Tier } from '../../scenarios/schema';
import { useGame } from '../../state/gameStore';
import { useHelp } from '../../state/helpStore';
import { useDueConcepts, useReview } from '../../state/reviewStore';
import { ConceptReview } from '../learn/ConceptReview';
import { budgetSaved, rankFor, RANKS, totalPoints, useProgress, type ScenarioProgress } from '../../state/progressStore';
import { Button, Card, cx, fmtPct, fmtRps, fmtUsd, NumberField, Pill } from '../common';
import { downloadSaveData } from '../ErrorBoundary';

type Mode = 'path' | 'random';
const MODE_KEY = 'al.homeMode';
const budgetOf = (id: string) => getScenario(id)?.requirements.budget;

/** A level is open once the one before it has passed (or once it has been played from the grid). */
function pathState(scenarios: Record<string, ScenarioProgress>) {
  const levels = STUDY_PATH.map((id, i) => {
    const p = scenarios[id];
    const unlocked = i === 0 || !!scenarios[STUDY_PATH[i - 1]]?.passed || !!p;
    return { id, level: i + 1, p, unlocked, passed: !!p?.passed };
  });
  const current = levels.find((l) => l.unlocked && !l.passed) ?? levels[levels.length - 1];
  return { levels, current };
}

const ALL_CONCEPTS = Array.from(new Set([...SCENARIOS.flatMap((s) => s.concepts), ...LABS.flatMap((l) => l.concepts), ...SHIFTS.flatMap((s) => s.concepts), ...DRILLS.flatMap((d) => d.concepts)]));

export function Home() {
  const { openScenario, openLab, openOnCall, restartScenario } = useGame.getState();
  const progress = useProgress();
  const points = totalPoints(progress);
  const { rank, next, progress: rankProgress } = rankFor(points);
  const tiers = [1, 2, 3, 4] as Tier[];
  const [mode, setModeState] = useState<Mode>(() => store.get<Mode>(MODE_KEY, 'path'));
  const setMode = (m: Mode) => (setModeState(m), store.set(MODE_KEY, m));
  const path = pathState(progress.scenarios);
  const current = getScenario(path.current.id)!;
  const saved = budgetSaved(progress.scenarios, budgetOf);
  const [reviewing, setReviewing] = useState(false);
  const syncReview = useReview((s) => s.sync);
  useEffect(() => syncReview(), [syncReview, progress.concepts]);
  const due = useDueConcepts().length;
  if (reviewing) return <ConceptReview onExit={() => setReviewing(false)} />;
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="mb-8 grid grid-cols-1 gap-6 lg:grid-cols-[1.4fr_1fr]">
        <div>
          <h1 className="mb-2 text-3xl sm:text-4xl font-bold tracking-tight">
            Design it. Run it. <span className="text-sky-400">Break it.</span> Fix it.
          </h1>
          <p className="max-w-2xl text-[15px] leading-relaxed text-ink-300">
            A flight simulator for system design. Build a backend from real parts (servers, databases, caches, queues), send real traffic through it, and watch what slows down, what breaks and what it costs. No experience needed: the first levels teach you step by step.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button variant="primary" className="whitespace-nowrap px-4 py-2" onClick={() => openScenario(current.id)}>
              <Play size={15} /> {path.current.p ? 'Continue' : 'Start'} level {path.current.level}: {current.title}
            </Button>
            <Button variant="ghost" className="px-3 py-2" onClick={() => useHelp.getState().openGuide('start')}>
              <BookOpen size={15} className="text-sky-400" /> Read the guide
            </Button>
          </div>
        </div>
        <Card className="p-5">
          <div className="text-[11px] uppercase tracking-wider text-ink-400">Your rank</div>
          <div className="mb-2 text-xl font-semibold">{rank.name}</div>
          <div className="mb-1 h-2 w-full rounded bg-ink-700">
            <div className="h-2 rounded bg-sky-400" style={{ width: `${rankProgress * 100}%` }} />
          </div>
          <div className="mb-3 text-[12px] text-ink-400">{next ? `${points} / ${next.points} pts to ${next.name}` : 'Top rank reached'}</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-[12px]">
            <MiniStat k="Systems designed" v={progress.stats.systemsDesigned} />
            <MiniStat k="Incidents solved" v={progress.stats.incidentsSolved} />
            <MiniStat k="Max RPS survived" v={progress.stats.maxRps ? fmtRps(progress.stats.maxRps) : '—'} />
            <MiniStat k="Budget saved / mo" v={saved ? fmtUsd(saved) : '—'} />
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-[11px] uppercase tracking-wider text-ink-400 hover:text-ink-200">
              Concept mastery {progress.concepts.length}/{ALL_CONCEPTS.length}
            </summary>
            <div className="mt-1 flex max-h-56 flex-wrap gap-1 overflow-y-auto">
              {ALL_CONCEPTS.map((c) => (
                <span key={c} className={`rounded px-1.5 py-0.5 text-[10.5px] ${progress.concepts.includes(c) ? 'bg-emerald-500/15 text-emerald-300' : 'bg-ink-800 text-ink-500'}`}>
                  {c}
                </span>
              ))}
            </div>
          </details>
          {progress.concepts.length > 0 && (
            <button onClick={() => setReviewing(true)} className="mt-3 flex w-full items-center justify-between rounded-md border border-ink-700 px-3 py-2 text-left text-[12.5px] hover:border-ink-500">
              <span className="flex items-center gap-1.5 text-ink-200">
                <Brain size={14} className="text-sky-400" /> Concept review
              </span>
              <span className={due > 0 ? 'text-sky-300' : 'text-ink-400'}>{due > 0 ? `${due} due →` : 'all caught up'}</span>
            </button>
          )}
        </Card>
      </div>

      {!Object.values(progress.scenarios).some((p) => p.passed) && <HowItWorks />}

      <div className="mb-4 flex gap-1 rounded-lg border border-ink-700 bg-ink-900 p-1" role="tablist">
        {(
          [
            ['path', <GraduationCap key="i" size={15} />, 'Study path', 'Linear: one idea per level, unlocks as you pass'],
            ['random', <Shuffle key="i" size={15} />, 'Random challenge', 'A new system to design, at the difficulty you pick'],
          ] as const
        ).map(([m, icon, label, sub]) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            onClick={() => setMode(m)}
            className={cx('flex flex-1 items-center gap-2 rounded-md px-3 py-2 text-left', mode === m ? 'bg-ink-700 text-ink-100' : 'text-ink-400 hover:text-ink-200')}
          >
            {icon}
            <span>
              <span className="block text-[14px] font-semibold">{label}</span>
              <span className="block text-[11.5px] text-ink-400">{sub}</span>
            </span>
          </button>
        ))}
      </div>
      {mode === 'path' ? <StudyPath onOpen={openScenario} /> : <RandomChallenge onOpen={openScenario} />}

      <KeepPractising due={due} earned={progress.concepts.length} onReview={() => setReviewing(true)} onOpen={openScenario} />

      <h2 className="mb-1 mt-10 text-[15px] font-semibold text-ink-100">All scenarios</h2>
      <p className="mb-4 text-[13px] text-ink-400">Free choice, in any order. Each one is a full interview: clarify, estimate, design, survive the incident, review.</p>
      {tiers.map((tier) => {
        const list = SCENARIOS.filter((s) => s.tier === tier);
        if (!list.length) return null;
        return (
          <section key={tier} className="mb-8">
            <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wider text-ink-300">
              Tier {tier} · {TIER_LABEL[tier]}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {list.map((s) => {
                const p = progress.scenarios[s.id];
                return (
                  <Card key={s.id} className="flex flex-col p-4 transition-colors hover:border-ink-500">
                    <div className="mb-1 flex items-start justify-between gap-2">
                      <h3 className="text-[16px] font-semibold">{s.title}</h3>
                      {p?.passed ? (
                        <Pill tone="ok">
                          <CheckCircle2 size={11} /> {p.bestScore}
                        </Pill>
                      ) : p ? (
                        <Pill tone="warn">best {p.bestScore}</Pill>
                      ) : null}
                    </div>
                    <p className="mb-3 flex-1 text-[13px] leading-snug text-ink-300">{s.tagline}</p>
                    <div className="mb-3 flex flex-wrap gap-1 text-[11px] text-ink-400">
                      <span className="font-mono">{fmtRps(s.peakRps)} rps</span>·<span className="font-mono">{fmtPct(s.requirements.availability, s.requirements.availability >= 0.999 ? 2 : 1)}</span>·
                      <span className="font-mono">p99 {s.requirements.p99Ms}ms</span>
                    </div>
                    <div className="flex gap-2">
                      <Button variant="primary" className="flex-1" onClick={() => openScenario(s.id)}>
                        {p || hasDraft(s.id) ? 'Continue' : 'Start'}
                      </Button>
                      {(p || hasDraft(s.id)) && (
                        <Button title="Restart from the brief with an empty design" onClick={() => restartScenario(s.id)}>
                          <RotateCcw size={14} />
                        </Button>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>
        );
      })}
      <section id="oncall" className="mb-8 scroll-mt-4">
        <h2 className="mb-1 flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wider text-ink-300">
          <BellRing size={14} /> On-call & deploys
        </h2>
        <p className="mb-3 text-[13px] text-ink-400">
          You do not design these systems, you inherit them while they are running. Get paged, find the cause, mitigate with the runbook or live changes, and keep the SLO. Or ship a release and decide when to promote or roll back.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[...SHIFTS.map((x) => ({ kind: 'shift' as const, x })), ...DRILLS.map((x) => ({ kind: 'drill' as const, x }))].map(({ kind, x }) => {
            const p = progress.oncall[`${kind}:${x.id}`];
            return (
              <Card key={`${kind}:${x.id}`} className="flex flex-col p-4 transition-colors hover:border-ink-500">
                <div className="mb-1 flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[10.5px] uppercase tracking-wider text-ink-400">{kind === 'shift' ? 'On-call shift' : 'Deploy drill'}</div>
                    <h3 className="text-[16px] font-semibold">{x.title}</h3>
                  </div>
                  {p?.passed ? (
                    <Pill tone="ok">
                      <CheckCircle2 size={11} /> {p.bestScore}
                    </Pill>
                  ) : p ? (
                    <Pill tone="warn">best {p.bestScore}</Pill>
                  ) : null}
                </div>
                <p className="mb-3 flex-1 text-[13px] leading-snug text-ink-300">{x.tagline}</p>
                <Button variant="primary" onClick={() => openOnCall(kind, x.id)}>
                  {kind === 'shift' ? 'Take the shift' : 'Start the drill'}
                </Button>
              </Card>
            );
          })}
        </div>
      </section>
      <section id="labs" className="mb-8 scroll-mt-4">
        <h2 className="mb-1 flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wider text-ink-300">
          <Microscope size={14} /> Distributed systems labs
        </h2>
        <p className="mb-3 text-[13px] text-ink-400">Small, step-by-step simulations of one mechanism each. Provoke the failure, then fix it.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {LABS.map((l) => {
            const done = progress.labs[l.id]?.length ?? 0;
            const all = done === l.challenges.length;
            return (
              <Card key={l.id} className="flex flex-col p-4 transition-colors hover:border-ink-500">
                <div className="mb-1 flex items-start justify-between gap-2">
                  <h3 className="text-[16px] font-semibold">{l.title}</h3>
                  {done > 0 && (
                    <Pill tone={all ? 'ok' : 'warn'}>
                      {all && <CheckCircle2 size={11} />} {done}/{l.challenges.length}
                    </Pill>
                  )}
                </div>
                <p className="mb-3 flex-1 text-[13px] leading-snug text-ink-300">{l.tagline}</p>
                <Button variant="primary" onClick={() => openLab(l.id)}>
                  {done ? 'Continue' : 'Open lab'}
                </Button>
              </Card>
            );
          })}
        </div>
      </section>
      <p className="text-[12px] text-ink-500">
        Ranks: {RANKS.map((r) => r.name).join(' → ')}. Points come from demonstrated understanding (passing, diagnosis, clarification, estimation, lab challenges, on-call shifts and deploy drills), not from clicking through levels.
      </p>
      <div className="flex flex-wrap items-center gap-3 pb-6 pt-2 text-[12px] text-ink-500">
        <span>Progress and designs are saved in this browser only.</span>
        <button className="text-ink-400 underline-offset-2 hover:text-ink-200 hover:underline" onClick={downloadSaveData}>
          Download my data
        </button>
        <button
          className="text-ink-400 underline-offset-2 hover:text-red-300 hover:underline"
          onClick={() => {
            if (window.confirm('Reset rank, stars, points and stats? Saved designs and versions are kept. This cannot be undone.')) useProgress.getState().resetProgress();
          }}
        >
          Reset progress
        </button>
      </div>
    </div>
  );
}

const MiniStat = ({ k, v }: { k: string; v: number | string }) => (
  <div>
    <div className="font-mono text-base text-ink-100">{v}</div>
    <div className="text-[10.5px] text-ink-400">{k}</div>
  </div>
);

const Stars = ({ n, size = 13 }: { n: number; size?: number }) => (
  <span className="inline-flex gap-0.5" aria-label={`${n} of 3 stars`}>
    {[0, 1, 2].map((i) => (
      <Star key={i} size={size} className={i < n ? 'fill-amber-300 text-amber-300' : 'text-ink-600'} />
    ))}
  </span>
);

function StudyPath({ onOpen }: { onOpen: (id: string) => void }) {
  const scenarios = useProgress((s) => s.scenarios);
  const { levels, current } = pathState(scenarios);
  const passed = levels.filter((l) => l.passed).length;
  const stars = levels.reduce((a, l) => a + (l.p?.stars ?? 0), 0);
  const groups: { label: string; levels: typeof levels }[] = [];
  for (const l of levels) {
    const s = getScenario(l.id)!;
    const label = s.guide ? 'Guided lessons' : `Tier ${s.tier} · ${TIER_LABEL[s.tier]}`;
    if (groups[groups.length - 1]?.label !== label) groups.push({ label, levels: [] });
    groups[groups.length - 1].levels.push(l);
  }
  return (
    <section>
      <div className="mb-4 flex items-center gap-4">
        <div className="flex-1">
          <div className="mb-1 flex justify-between text-[12px] text-ink-400">
            <span>
              {passed} of {levels.length} levels passed
            </span>
            <span className="flex items-center gap-1">
              <Star size={12} className="fill-amber-300 text-amber-300" /> {stars} / {levels.length * 3}
            </span>
          </div>
          <div className="h-2 w-full rounded bg-ink-700">
            <div className="h-2 rounded bg-emerald-400" style={{ width: `${(passed / levels.length) * 100}%` }} />
          </div>
        </div>
      </div>
      {groups.map((g) => (
        <div key={g.label} className="mb-5">
          <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wider text-ink-300">{g.label}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {g.levels.map((l) => {
              const s = getScenario(l.id)!;
              const isCurrent = l.id === current.id;
              const save = l.passed && l.p?.bestCost !== undefined ? s.requirements.budget - l.p.bestCost : undefined;
              return (
                <button
                  key={l.id}
                  disabled={!l.unlocked}
                  onClick={() => onOpen(l.id)}
                  title={l.unlocked ? undefined : `Pass level ${l.level - 1} to unlock`}
                  className={cx(
                    'flex flex-col rounded-xl border p-3 text-left transition-colors',
                    isCurrent ? 'border-sky-400/70 bg-sky-500/10' : l.passed ? 'border-emerald-500/30 bg-ink-850 hover:border-emerald-400/60' : 'border-ink-700 bg-ink-850 hover:enabled:border-ink-500',
                    !l.unlocked && 'cursor-not-allowed opacity-45',
                  )}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span className="font-mono text-[11px] text-ink-400">LVL {l.level}</span>
                    {l.passed ? <CheckCircle2 size={14} className="text-emerald-300" /> : !l.unlocked ? <Lock size={13} className="text-ink-500" /> : isCurrent ? <Play size={13} className="text-sky-300" /> : null}
                  </div>
                  <div className="text-[14px] font-semibold leading-tight text-ink-100">{s.title}</div>
                  <p className="mt-1 line-clamp-2 flex-1 text-[12px] leading-snug text-ink-400">{s.tagline}</p>
                  <div className="mt-2 flex items-center justify-between text-[11px]">
                    <Stars n={l.p?.stars ?? 0} size={12} />
                    {save !== undefined ? (
                      <span className="font-mono text-emerald-300">saved {fmtUsd(save)}/mo</span>
                    ) : isCurrent ? (
                      <span className="text-sky-300">{l.p ? 'Continue' : 'Start'} →</span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

const DIFFICULTY_INFO: Record<Difficulty, string> = {
  easy: 'Small traffic, loose targets, 60% budget slack. A hint names the parts of a passing design.',
  medium: 'Tens of thousands of req/s, real latency targets, 30% budget slack.',
  hard: '2× the traffic, 99.9% availability, tighter latency, 15% slack and a 45% traffic spike.',
  expert: '3.5× the traffic, 99.95%, the tightest latency, 8% slack and a 60% spike. Every dollar counts.',
};

function RandomChallenge({ onOpen }: { onOpen: (id: string) => void }) {
  const [seed, setSeed] = useState(1);
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const id = useMemo(() => randomChallengeId(seed, difficulty), [seed, difficulty]);
  const s = useMemo(() => getScenario(id)!, [id]);
  const scenarios = useProgress((st) => st.scenarios);
  const p = scenarios[s.id];
  const record = useMemo(() => {
    const out: Record<Difficulty, { played: number; passed: number }> = { easy: { played: 0, passed: 0 }, medium: { played: 0, passed: 0 }, hard: { played: 0, passed: 0 }, expert: { played: 0, passed: 0 } };
    for (const id in scenarios) {
      const g = parseGeneratedId(id);
      if (!g) continue;
      out[g.difficulty].played++;
      if (scenarios[id].passed) out[g.difficulty].passed++;
    }
    return out;
  }, [scenarios]);
  const roll = () => setSeed(1 + Math.floor(Math.random() * 999_999));
  const req = s.requirements;
  return (
    <section>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {DIFFICULTIES.map((d) => (
          <button
            key={d}
            onClick={() => setDifficulty(d)}
            className={cx('rounded-lg border p-3 text-left', difficulty === d ? 'border-sky-400/70 bg-sky-500/10' : 'border-ink-700 bg-ink-850 hover:border-ink-500')}
          >
            <div className="flex items-center justify-between">
              <span className="text-[14px] font-semibold text-ink-100">{DIFFICULTY_LABEL[d]}</span>
              {record[d].played > 0 && (
                <span className="font-mono text-[11px] text-ink-400">
                  {record[d].passed}/{record[d].played} passed
                </span>
              )}
            </div>
            <p className="mt-1 text-[11.5px] leading-snug text-ink-400">{DIFFICULTY_INFO[d]}</p>
          </button>
        ))}
      </div>
      <Card className="flex flex-wrap items-center gap-4 p-4">
        <div className="w-32">
          <NumberField label="Seed" value={seed} min={1} max={999_999} onChange={(v) => setSeed(Math.round(v))} />
        </div>
        <Button className="mt-5" title="New seed, same difficulty" onClick={roll}>
          <Dices size={14} /> Roll
        </Button>
        <Button
          className="mt-5"
          title="Random seed and random difficulty"
          onClick={() => {
            setDifficulty(DIFFICULTIES[Math.floor(Math.random() * DIFFICULTIES.length)]);
            roll();
          }}
        >
          <Shuffle size={14} /> Surprise me
        </Button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[15px] font-semibold">
            {s.title}
            {p?.passed && (
              <Pill tone="ok">
                <CheckCircle2 size={11} /> {p.bestScore}
              </Pill>
            )}
          </div>
          <p className="text-[13px] text-ink-300">{s.tagline}</p>
          <p className="mt-0.5 font-mono text-[11.5px] text-ink-400">
            {fmtRps(s.peakRps)} rps · {fmtPct(req.availability, req.availability >= 0.999 ? 2 : 1)} · p99 {req.p99Ms}ms · budget {fmtUsd(req.budget)}/mo · {s.clarify.maxAsks} questions
          </p>
          <p className="text-[11.5px] text-ink-500">Same seed and difficulty, same challenge: share “{DIFFICULTY_LABEL[difficulty]} #{seed}” with a friend and compare designs and budgets.</p>
        </div>
        <Button variant="primary" className="px-4 py-2" onClick={() => onOpen(id)}>
          <Play size={15} /> {p ? 'Continue' : 'Start'}
        </Button>
      </Card>
    </section>
  );
}

const HOW: { icon: React.ReactNode; title: string; body: string }[] = [
  { icon: <ClipboardList size={18} />, title: 'Read the brief', body: 'What to build, how much traffic, how fast and for how much money.' },
  { icon: <Boxes size={18} />, title: 'Build it', body: 'Drag servers, databases and caches onto a canvas and connect them.' },
  { icon: <Play size={18} />, title: 'Run real traffic', body: 'Watch each part get busy. Then something breaks on purpose.' },
  { icon: <Sparkles size={18} />, title: 'Learn from the review', body: 'See what failed and why, plus the solution and other ways to build it.' },
];

/** First-visit orientation: the loop in four steps, and where to learn the basics. */
function HowItWorks() {
  return (
    <section className="mb-8" aria-labelledby="how-title">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="how-title" className="text-[15px] font-semibold text-ink-100">
          How it works
        </h2>
        <button onClick={() => useHelp.getState().openGuide('basics')} className="text-[13px] text-sky-300 hover:underline">
          New to system design? Read the basics (5 min) →
        </button>
      </div>
      <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {HOW.map((h, i) => (
          <li key={h.title} className="rounded-xl border border-ink-700 bg-ink-900 p-4">
            <div className="mb-2 flex items-center gap-2 text-sky-300">
              {h.icon}
              <span className="font-mono text-[11px] text-ink-400">{i + 1}</span>
            </div>
            <div className="mb-1 text-[14px] font-semibold text-ink-100">{h.title}</div>
            <p className="text-[12.5px] leading-snug text-ink-400">{h.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Practice beyond the levels: concept review (spaced repetition) and cost-cutting challenges. */
function KeepPractising({ due, earned, onReview, onOpen }: { due: number; earned: number; onReview: () => void; onOpen: (id: string) => void }) {
  const scenarios = useProgress((s) => s.scenarios);
  if (earned === 0 && COST_CHALLENGES.length === 0) return null;
  return (
    <section className="mt-10" aria-labelledby="practise-title">
      <h2 id="practise-title" className="mb-1 text-[15px] font-semibold text-ink-100">
        Keep practising
      </h2>
      <p className="mb-4 text-[13px] text-ink-400">Short sessions that keep what you learned, and challenges that sharpen one skill.</p>
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[1fr_2fr]">
        <Card className="flex flex-col p-4">
          <div className="mb-1 flex items-center gap-2 text-[15px] font-semibold text-ink-100">
            <Brain size={16} className="text-sky-400" /> Concept review
          </div>
          <p className="mb-3 text-[12.5px] leading-snug text-ink-400">
            {earned === 0 ? 'Pass a level to earn concepts. Each one comes back as a short question a day, then a few days, then weeks later.' : `${earned} concepts earned. A few questions a day keep them fresh.`}
          </p>
          <Button className="self-start px-3 py-1.5" disabled={earned === 0} onClick={onReview}>
            {due > 0 ? `Review ${due} due` : 'Practise'}
          </Button>
        </Card>
        {COST_CHALLENGES.length > 0 && (
          <Card className="p-4">
            <div className="mb-1 flex items-center gap-2 text-[15px] font-semibold text-ink-100">
              <CircleDollarSign size={16} className="text-emerald-300" /> Cut the bill
            </div>
            <p className="mb-3 text-[12.5px] leading-snug text-ink-400">You start from a design that works but costs too much. Cut it under the budget without breaking the brief.</p>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {COST_CHALLENGES.map((c) => {
                const p = scenarios[c.id];
                return (
                  <li key={c.id}>
                    <button onClick={() => onOpen(c.id)} className="h-full w-full rounded-lg border border-ink-700 bg-ink-900 p-3 text-left hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[13.5px] font-medium text-ink-100">{c.title}</span>
                        {p?.passed && <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-300" aria-label="Passed" />}
                      </div>
                      <p className="mt-0.5 text-[12px] leading-snug text-ink-400">{c.tagline}</p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>
    </section>
  );
}
