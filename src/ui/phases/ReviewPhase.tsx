import { AlertTriangle, ArrowLeft, ArrowRight, BookOpen, CheckCircle2, CircleDollarSign, Dices, Gauge, Home, Loader2, Save, ShieldAlert, Sparkles, Star, XCircle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { diffDesigns } from '../../persistence/diff';
import { saveVersion } from '../../persistence/storage';
import { getScenario, STUDY_PATH } from '../../scenarios';
import { DIFFICULTY_LABEL, parseGeneratedId, randomChallengeId } from '../../scenarios/generator';
import { getSolution } from '../../scenarios/solutions';
import { clarifyScore, estimateScore } from '../../scoring/interview';
import { buildPostmortem } from '../../scoring/postmortem';
import { judgePrediction, missionResult, STAR_RULES, type MissionResult } from '../../scoring/result';
import { wiringHint, type TestCase } from '../../scoring/testCases';
import { getComponent } from '../../catalog';
import { reviewQuestions } from '../../scoring/reviewer';
import { DIMENSION_LABEL, DIMENSIONS } from '../../scoring/score';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { useProgress } from '../../state/progressStore';
import { useSim } from '../../state/simStore';
import type { Design } from '../../engine/types';
import { Button, Card, cx, fmtMs, fmtRps, fmtUsd, SectionTitle } from '../common';
import { LeaderboardCard } from '../account/Leaderboard';
import { ShareButton } from '../account/Share';
import { InterviewSummary } from '../learn/Interview';
import { SolutionPanel } from './SolutionPanel';

const scoreColor = (v: number) => (v >= 80 ? '#34d399' : v >= 60 ? '#fbbf24' : '#f87171');

export function ReviewPhase() {
  const id = useGame((s) => s.scenarioId);
  const evaluating = useGame((s) => s.evaluating);
  const ev = useGame((s) => s.evaluation);
  const score = useGame((s) => s.score);
  const asked = useGame((s) => s.asked);
  const clarifyDone = useGame((s) => s.clarifyDone);
  const estimates = useGame((s) => s.estimates);
  const estimateDone = useGame((s) => s.estimateDone);
  const diagnosis = useGame((s) => s.diagnosis);
  const answers = useGame((s) => s.reviewAnswers);
  const tests = useGame((s) => s.tests);
  const evalError = useGame((s) => s.evalError);
  const prediction = useGame((s) => s.prediction);
  const interview = useGame((s) => !!s.interview);
  const { setPhase, answerReview, goHome, runReview } = useGame.getState();
  const design = useDesign((s) => s.design);
  const incident = useSim((s) => s.incident);
  const record = useProgress((s) => s.record);
  const [gained, setGained] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [showSolution, setShowSolution] = useState(false);
  const solutionRef = useRef<HTMLDivElement>(null);
  const recordedFor = useRef<unknown>(null);
  const s = id ? getScenario(id) : undefined;

  useEffect(() => {
    if (!s || !ev || !score || recordedFor.current === ev) return;
    recordedFor.current = ev;
    const correct = s.incident.diagnosis.find((d) => d.correct)?.id;
    const r = record(s.id, {
      score: score.overall,
      passed: ev.passed,
      concepts: s.concepts,
      clarifyScore: clarifyDone ? clarifyScore(s, asked).score : undefined,
      estimateScore: estimateDone ? estimateScore(s, estimates).score : undefined,
      diagnosedFirstTry: diagnosis.attempts[0] === correct,
      solvedIncident: !!diagnosis.solvedWall,
      maxRps: ev.maxSustainableRps,
      availability: ev.availability,
      cost: ev.cost,
      stars: missionResult(s, ev, score).stars,
    });
    setGained(r.pointsGained);
  }, [s, ev, score, record, clarifyDone, asked, estimateDone, estimates, diagnosis]);

  const questions = useMemo(() => (ev ? reviewQuestions(design, ev) : []), [design, ev]);
  const postmortem = useMemo(() => {
    if (!s || !ev) return null;
    const changes = incident.designAtIncident ? diffDesigns(incident.designAtIncident, design) : [];
    const diagnoseSeconds = diagnosis.solvedWall && incident.alertWall ? (diagnosis.solvedWall - incident.alertWall) / 1000 : undefined;
    return buildPostmortem(s, ev, { alertAt: incident.alertAt, attempts: diagnosis.attempts, diagnoseSeconds, changes }, design.platform.alerting && design.platform.metrics);
  }, [s, ev, incident, design, diagnosis]);

  const result = useMemo(() => (s && ev && score ? missionResult(s, ev, score) : null), [s, ev, score]);

  if (!s) return null;
  if (evalError) {
    return (
      <div className="mx-auto flex h-full max-w-lg flex-col items-center justify-center gap-3 text-center">
        <XCircle className="text-red-300" size={28} />
        <div className="text-ink-100">The review could not run.</div>
        <p className="text-[13px] text-ink-400">This is a bug in the simulator, not a problem with your design. Your design is saved. Error: {evalError}</p>
        <div className="flex gap-2">
          <Button variant="primary" onClick={() => runReview()}>
            Try again
          </Button>
          <Button onClick={() => setPhase('design')}>
            <ArrowLeft size={14} /> Back to design
          </Button>
        </div>
      </div>
    );
  }
  if (evaluating || !ev || !score || !result) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-ink-300">
        <Loader2 className="animate-spin" size={28} />
        <div>Running the test cases: normal load, the hidden incident, a 2× surge and a component failure, plus a capacity search…</div>
      </div>
    );
  }
  const inc = s.incident;
  const guide = getSolution(s);
  const saveMine = () => {
    if (saved) return;
    saveVersion(s.id, structuredClone(design), {
      passed: ev.passed,
      overall: score.overall,
      availability: ev.availability,
      p99: ev.p99Peak,
      cost: ev.cost,
      maxRps: ev.maxSustainableRps,
      timeline: ev.timeline.map((p) => ({ t: p.t, rps: p.rps, goodput: p.goodput, errorRate: p.errorRate, p99: p.p99 })),
    });
    setSaved(true);
  };
  /** Loads a solution design into the canvas. Yours is saved as a version first and stays one undo away. */
  const openDesign = (d: Design) => {
    saveMine();
    useDesign.getState().setDesign(structuredClone(d), false);
    setPhase('design');
  };
  const revealSolution = () => {
    setShowSolution(true);
    requestAnimationFrame(() => solutionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const chart = ev.timeline.map((p) => ({ ...p, errPct: p.errorRate * 100 }));
  return (
    <div className="mx-auto max-w-6xl px-6 py-6">
      <div className="mb-4 flex items-center justify-between">
        <Button variant="ghost" onClick={() => setPhase('design')}>
          <ArrowLeft size={15} /> Back to design
        </Button>
        <div className="flex gap-2">
          <ShareButton design={design} scenarioId={s.id} title={`${s.title}: ${ev.passed ? 'passing' : 'work in progress'}, ${fmtUsd(ev.cost)}/month`} />
          <Button disabled={saved} onClick={saveMine}>
            <Save size={14} /> {saved ? 'Saved' : 'Save as version'}
          </Button>
          <Button onClick={goHome}>
            <Home size={14} /> Scenarios
          </Button>
        </div>
      </div>

      {/* Headline */}
      <Card className="mb-4 flex items-center gap-6 p-5">
        <div className="flex h-24 w-24 shrink-0 flex-col items-center justify-center rounded-full border-4" style={{ borderColor: scoreColor(score.overall) }}>
          <div className="font-mono text-3xl font-bold">{score.overall}</div>
          <div className="text-[10px] uppercase tracking-wider text-ink-400">score</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className={cx('mb-1 flex items-center gap-2 text-xl font-bold', ev.passed ? 'text-emerald-300' : 'text-red-300')}>
            {ev.passed ? <CheckCircle2 /> : <XCircle />} {ev.passed ? 'Requirements met' : 'Requirements not met'}
          </div>
          <p className="text-[14px] text-ink-200">
            Your architecture sustains about <b>{fmtRps(ev.maxSustainableRps)} req/s</b> ({(ev.maxSustainableRps / s.peakRps).toFixed(1)}× the {fmtRps(s.peakRps)} peak).
            {ev.limitedBy && <> Beyond that: {ev.limitedBy.explanation}</>}
          </p>
          {gained !== null && gained > 0 && <p className="mt-1 text-[13px] text-sky-300">+{gained} progression points</p>}
        </div>
      </Card>

      <MissionCard
        r={result}
        actions={
          <>
            <NextActions scenarioId={s.id} passed={ev.passed} />
            {guide && !showSolution && (
              <Button className="px-4 py-2" onClick={revealSolution}>
                <BookOpen size={15} /> Show the solution
              </Button>
            )}
          </>
        }
      />

      <div className={cx('mb-4 grid grid-cols-1 gap-4', (prediction || interview) && 'lg:grid-cols-[2fr_1fr]')}>
        {tests && <TestCasesCard tests={tests} />}
        {(prediction || interview) && (
          <div className="flex flex-col gap-4">
            {prediction && <PredictionCard prediction={prediction} />}
            <InterviewSummary />
          </div>
        )}
      </div>

      <div className="mb-4 empty:hidden">
        <LeaderboardCard scenarioId={s.id} design={design} reviewKey={ev} />
      </div>

      {guide && (
        <div ref={solutionRef} className="mb-4 scroll-mt-4">
          {showSolution ? (
            <SolutionPanel scenario={s} guide={guide} yours={ev} yourDesign={design} onOpen={openDesign} />
          ) : (
            <Card className="flex flex-wrap items-center gap-4 border-sky-500/30 bg-sky-500/5 p-4">
              <BookOpen className="shrink-0 text-sky-300" size={22} />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-ink-100">See how it could be built</div>
                <p className="text-[12.5px] text-ink-300">
                  The reference design and why each part is there, {guide.alternatives.length} other ways to build it (each one simulated against this brief), what it all costs at real cloud prices, and some real-world facts.
                  {!ev.passed && ' Want one more try first? Go back to the design; the solution stays here.'}
                </p>
              </div>
              <Button variant="primary" className="px-4 py-2" onClick={revealSolution}>
                <BookOpen size={15} /> Show the solution
              </Button>
            </Card>
          )}
        </div>
      )}

      <div className="mb-4 grid grid-cols-[1fr_1fr] gap-4">
        <Card className="p-4">
          <SectionTitle>Requirements</SectionTitle>
          <table className="w-full text-[13px]">
            <tbody>
              {ev.checks.map((c) => (
                <tr key={c.id} className="border-b border-ink-800 last:border-0">
                  <td className="py-1.5">{c.pass ? <CheckCircle2 size={15} className="text-emerald-300" /> : <XCircle size={15} className="text-red-300" />}</td>
                  <td className="py-1.5 text-ink-200">{c.label}</td>
                  <td className="py-1.5 text-right font-mono text-ink-400">{c.target}</td>
                  <td className={cx('py-1.5 text-right font-mono', c.pass ? 'text-ink-100' : 'text-red-300')}>{c.actual}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card className="p-4">
          <SectionTitle>Architecture review</SectionTitle>
          <div className="space-y-1.5">
            {DIMENSIONS.map((d) => (
              <div key={d} className="group">
                <div className="flex items-center gap-2 text-[12.5px]">
                  <span className="w-28 text-ink-300">{DIMENSION_LABEL[d]}</span>
                  <div className="h-2 flex-1 rounded bg-ink-700">
                    <div className="h-2 rounded" style={{ width: `${score.dims[d]}%`, background: scoreColor(score.dims[d]) }} />
                  </div>
                  <span className="w-8 text-right font-mono">{score.dims[d]}</span>
                </div>
                <div className="hidden pl-[7.5rem] text-[11.5px] text-ink-400 group-hover:block">{score.notes[d].join(' ')}</div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-ink-500">Hover a dimension for details.</p>
        </Card>
      </div>

      <div className="mb-4 grid grid-cols-4 gap-3">
        <Insight icon={<Gauge size={15} />} title="Biggest bottleneck" body={ev.bottleneck ? ev.bottleneck.explanation : 'Nothing above 70% at peak.'} />
        <Insight icon={<AlertTriangle size={15} />} title="During the incident" body={ev.incidentBottleneck ? ev.incidentBottleneck.explanation : 'The design absorbed the incident.'} />
        <Insight icon={<ShieldAlert size={15} />} title="Single points of failure" body={score.spofs.length ? score.spofs.map((x) => x.label).join(', ') : 'None on the traffic path.'} />
        <Insight icon={<CircleDollarSign size={15} />} title="Biggest cost" body={score.biggestCost ? `${score.biggestCost.label} (${fmtUsd(score.biggestCost.usd)}/mo)` : '—'} />
      </div>
      <Card className="mb-4 border-sky-500/30 bg-sky-500/5 p-4">
        <div className="mb-1 flex items-center gap-1.5 text-[13px] font-semibold text-sky-200">
          <Sparkles size={15} /> Recommended next improvement
        </div>
        <p className="text-[14px] text-ink-100">{score.recommendation}</p>
      </Card>

      <Card className="mb-4 p-4">
        <SectionTitle>The full run (replay)</SectionTitle>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chart} margin={{ top: 6, right: 10, left: -6, bottom: 0 }}>
              <CartesianGrid stroke="#1c2536" vertical={false} />
              <XAxis dataKey="t" stroke="#66728c" fontSize={10} tickFormatter={(t) => `${Math.round(t)}s`} />
              <YAxis yAxisId="r" stroke="#66728c" fontSize={10} tickFormatter={(v) => fmtRps(v)} />
              <YAxis yAxisId="l" orientation="right" stroke="#66728c" fontSize={10} tickFormatter={(v) => fmtMs(v)} />
              <Tooltip contentStyle={{ background: '#0f1520', border: '1px solid #283247', fontSize: 11 }} labelFormatter={(t) => `t=${t}s`} />
              <ReferenceArea yAxisId="r" x1={inc.atSec} x2={inc.atSec + inc.durationSec} fill="#f87171" fillOpacity={0.08} label={{ value: 'incident', fill: '#f87171', fontSize: 10, position: 'insideTop' }} />
              <Area yAxisId="r" dataKey="rps" name="offered" stroke="#94a3b8" fill="#94a3b8" fillOpacity={0.08} isAnimationActive={false} />
              <Area yAxisId="r" dataKey="goodput" name="success" stroke="#34d399" fill="#34d399" fillOpacity={0.15} isAnimationActive={false} />
              <Line yAxisId="l" dataKey="p99" name="p99" stroke="#fb923c" dot={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </Card>

      <div className="mb-4 grid grid-cols-2 gap-4">
        <Card className="p-4">
          <SectionTitle>What happened and why</SectionTitle>
          <p className="mb-2 text-[13.5px] text-ink-200">{s.teaching.whatHappened}</p>
          <p className="mb-2 text-[13.5px] text-ink-300">{s.teaching.why}</p>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-ink-400">Signals that revealed it</div>
          <ul className="mb-2 list-disc pl-5 text-[13px] text-ink-300">
            {s.teaching.signals.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <div className="mb-1 text-[11px] uppercase tracking-wider text-ink-400">Options and their tradeoffs</div>
          <ul className="space-y-1 text-[13px]">
            {s.teaching.fixes.map((f) => (
              <li key={f.fix}>
                <span className="text-ink-100">{f.fix}</span> <span className="text-ink-400">: {f.tradeoff}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 rounded-md bg-ink-900 p-3 text-[13px] text-amber-100/90">
            <b>What a senior engineer also considers:</b> {s.teaching.seniorView}
          </div>
        </Card>
        {postmortem && (
          <Card className="p-4">
            <SectionTitle>Postmortem</SectionTitle>
            <div className="space-y-2 text-[13px]">
              <PM k="Incident" v={postmortem.incident} />
              <PM k="Impact" v={postmortem.impact} />
              <PM k="Timeline" v={postmortem.timeline} />
              <PM k="Root cause" v={postmortem.rootCause} />
              {postmortem.contributing.length > 0 && <PM k="Contributing factors" v={postmortem.contributing} />}
              <PM k="Detection" v={postmortem.detection} />
              <PM k="Mitigation (your changes since the incident)" v={postmortem.mitigation} />
            </div>
          </Card>
        )}
      </div>

      <Card className="mb-10 p-4">
        <SectionTitle>Staff engineer review: defend your design</SectionTitle>
        <p className="mb-3 text-[12.5px] text-ink-400">Write your answer first, then compare it with what a strong answer covers.</p>
        <div className="space-y-4">
          {questions.map((q) => (
            <div key={q.id}>
              <div className="mb-1 text-[14px] text-ink-100">“{q.question}”</div>
              <textarea
                value={answers[q.id] ?? ''}
                onChange={(e) => answerReview(q.id, e.target.value)}
                rows={2}
                placeholder="Your answer…"
                className="w-full rounded-md border border-ink-600 bg-ink-900 px-3 py-2 text-[13px] outline-none focus:border-sky-500"
              />
              {revealed[q.id] ? (
                <ul className="mt-1 list-disc pl-5 text-[12.5px] text-emerald-200/90">
                  {q.strongAnswer.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              ) : (
                <button className="mt-1 text-[12px] text-sky-300 hover:underline disabled:opacity-40" disabled={!(answers[q.id] ?? '').trim()} onClick={() => setRevealed({ ...revealed, [q.id]: true })}>
                  Compare with a strong answer
                </button>
              )}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

function TestCasesCard({ tests }: { tests: TestCase[] }) {
  const required = tests.filter((t) => t.required);
  const passed = required.filter((t) => t.pass).length;
  const bonus = tests.filter((t) => !t.required);
  return (
    <Card className="p-4">
      <SectionTitle right={<span className="font-mono text-[12px] text-ink-300">{passed}/{required.length} required passed</span>}>Test cases</SectionTitle>
      <ul className="space-y-2">
        {tests.map((t) => (
          <li key={t.id} className="flex gap-2">
            {t.pass ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-300" /> : <XCircle size={16} className={cx('mt-0.5 shrink-0', t.required ? 'text-red-300' : 'text-amber-300')} />}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="text-[13.5px] text-ink-100">
                  {t.title} {!t.required && <span className="ml-1 rounded bg-ink-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-ink-400">bonus</span>}
                </span>
                <span className="font-mono text-[12px] text-ink-300">{t.measured}</span>
              </div>
              <div className="text-[12px] text-ink-400">{t.description}</div>
              {t.why && <div className="mt-0.5 text-[12px] text-ink-300">{t.why}</div>}
            </div>
          </li>
        ))}
      </ul>
      {bonus.length > 0 && <p className="mt-2 text-[11.5px] text-ink-500">Bonus cases go beyond the brief. Failing them does not fail the level; they show how the design degrades.</p>}
    </Card>
  );
}

function PredictionCard({ prediction }: { prediction: string }) {
  const ev = useGame((s) => s.evaluation)!;
  const design = useDesign((s) => s.design);
  const labelOf = (id: string) => {
    const n = design.nodes.find((x) => x.id === id);
    return n ? (n.label ?? getComponent(n.kind).label) : id;
  };
  const o = judgePrediction(prediction, ev, labelOf, wiringHint(design));
  return (
    <Card className={cx('p-4', o.correct ? 'border-emerald-500/40' : 'border-amber-500/40')}>
      <SectionTitle>Your prediction</SectionTitle>
      <div className={cx('mb-1 text-lg font-semibold', o.correct ? 'text-emerald-300' : 'text-amber-200')}>{o.correct ? 'Called it' : 'Not quite'}</div>
      <div className="mb-2 text-[12.5px] text-ink-400">
        You said: <span className="text-ink-200">{prediction === 'none' ? 'nothing breaks' : labelOf(prediction)}</span>
      </div>
      <p className="text-[13px] leading-snug text-ink-200">{o.explanation}</p>
    </Card>
  );
}

function MissionCard({ r, actions }: { r: MissionResult; actions: React.ReactNode }) {
  const over = r.saved < 0;
  const pct = Math.round(r.budgetUsed * 100);
  const barColor = over ? '#f87171' : r.budgetUsed <= 0.8 ? '#34d399' : '#fbbf24';
  return (
    <Card className="mb-4 p-5">
      <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
        <div>
          <SectionTitle>Mission rating</SectionTitle>
          <div className="mb-2 flex gap-1">
            {[0, 1, 2].map((i) => (
              <Star key={i} size={30} className={i < r.stars ? 'fill-amber-300 text-amber-300' : 'text-ink-600'} />
            ))}
          </div>
          <ul className="space-y-0.5 text-[12px]">
            {STAR_RULES.map((rule, i) => (
              <li key={rule} className={i < r.stars ? 'text-ink-200' : 'text-ink-500'}>
                {i < r.stars ? '★' : '☆'} {rule}
              </li>
            ))}
          </ul>
        </div>
        <div className="min-w-[280px] flex-1">
          <SectionTitle right={<span className="font-mono text-[12px] text-ink-300">grade {r.grade}</span>}>Budget</SectionTitle>
          <div className="mb-1 flex items-baseline justify-between text-[13px]">
            <span className="text-ink-300">
              Spent <b className="font-mono text-ink-100">{fmtUsd(r.cost)}</b> of <span className="font-mono">{fmtUsd(r.budget)}</span>/month
            </span>
            <span className="font-mono" style={{ color: barColor }}>
              {pct}% used
            </span>
          </div>
          <div className="relative mb-2 h-3 w-full rounded bg-ink-700">
            <div className="h-3 rounded" style={{ width: `${Math.min(100, pct)}%`, background: barColor }} />
            <div className="absolute top-[-3px] h-[18px] w-px bg-ink-300" style={{ left: '80%' }} title="80% of the budget: the three-star line" />
          </div>
          <div className={cx('text-2xl font-bold', over ? 'text-red-300' : 'text-emerald-300')}>
            {over ? `Over by ${fmtUsd(-r.saved)}/month` : `Saved ${fmtUsd(r.saved)}/month`}
          </div>
          <div className="text-[12px] text-ink-400">{over ? `${fmtUsd(-r.saved * 12)} a year over budget` : `${fmtUsd(r.saved * 12)} a year left in the budget`}</div>
        </div>
        <div className="flex flex-col gap-2 self-center">{actions}</div>
      </div>
      <p className="mt-3 text-[13.5px] leading-snug text-ink-200">{r.verdict}</p>
    </Card>
  );
}

/** Where to go next: the next study-path level, another random challenge, or back to the design. */
function NextActions({ scenarioId, passed }: { scenarioId: string; passed: boolean }) {
  const { openScenario, setPhase } = useGame.getState();
  const idx = STUDY_PATH.indexOf(scenarioId);
  const next = idx >= 0 ? getScenario(STUDY_PATH[idx + 1] ?? '') : undefined;
  const gen = parseGeneratedId(scenarioId);
  return (
    <>
      {passed && next && (
        <Button variant="primary" className="px-4 py-2" onClick={() => openScenario(next.id)}>
          Level {idx + 2}: {next.title} <ArrowRight size={15} />
        </Button>
      )}
      {passed && idx === STUDY_PATH.length - 1 && <div className="text-[13px] text-emerald-300">Study path complete.</div>}
      {gen && (
        <Button variant={passed ? 'primary' : 'subtle'} className="px-4 py-2" onClick={() => openScenario(randomChallengeId(1 + Math.floor(Math.random() * 999_999), gen.difficulty))}>
          <Dices size={15} /> New {DIFFICULTY_LABEL[gen.difficulty]} challenge
        </Button>
      )}
      {!passed && (
        <Button className="px-4 py-2" onClick={() => setPhase('design')}>
          <ArrowLeft size={15} /> Fix the design
        </Button>
      )}
    </>
  );
}

function Insight({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <Card className="p-3">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-300">
        {icon} {title}
      </div>
      <p className="text-[12.5px] leading-snug text-ink-200">{body}</p>
    </Card>
  );
}

function PM({ k, v }: { k: string; v: string | string[] }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wider text-ink-400">{k}</div>
      {Array.isArray(v) ? (
        <ul className="list-disc pl-5 text-ink-200">
          {v.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      ) : (
        <p className="text-ink-200">{v}</p>
      )}
    </div>
  );
}
