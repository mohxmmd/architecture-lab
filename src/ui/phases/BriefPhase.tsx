import { ArrowRight, Lightbulb, MessageSquareQuote } from 'lucide-react';
import { getComponent } from '../../catalog';
import { getScenario, STUDY_PATH } from '../../scenarios';
import { TIER_LABEL, type Scenario } from '../../scenarios/schema';
import { useGame } from '../../state/gameStore';
import { Button, Card, fmtPct, fmtRps, fmtUsd, ICONS, Pill, SectionTitle } from '../common';
import { InterviewToggle, TalkItThrough } from '../learn/Interview';

export function BriefPhase() {
  const id = useGame((s) => s.scenarioId);
  const setPhase = useGame((s) => s.setPhase);
  const s = id ? getScenario(id) : undefined;
  if (!s) return null;
  if (s.guide) return <LessonBrief s={s} />;
  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <TalkItThrough phase="brief" />
      <div className="mb-2 flex flex-wrap gap-2">
        <Pill tone="accent">Tier {s.tier} · {TIER_LABEL[s.tier]}</Pill>
        {s.concepts.slice(0, 4).map((c) => (
          <Pill key={c}>{c}</Pill>
        ))}
      </div>
      <h1 className="mb-6 text-3xl font-bold tracking-tight">{s.title}</h1>
      <Card className="p-6">
        <div className="mb-3 flex items-center gap-2 text-[12px] uppercase tracking-wider text-ink-400">
          <MessageSquareQuote size={15} /> The interviewer says
        </div>
        <p className="text-xl leading-relaxed text-ink-100">“{s.brief}”</p>
      </Card>
      <div className="mt-6 space-y-2 text-[14px] leading-relaxed text-ink-300">
        <p>That is all you get. Real requirements are hidden: you have to ask for them. You have {s.clarify.maxAsks} questions, so choose them well.</p>
        <p>Then you will estimate the scale, design the architecture, run real traffic through it and survive a production incident.</p>
      </div>
      <div className="mt-6">
        <InterviewToggle />
      </div>
      <div className="mt-8 flex gap-2">
        <Button variant="primary" className="px-5 py-2 text-base" onClick={() => setPhase('clarify')}>
          Ask clarifying questions <ArrowRight size={16} />
        </Button>
        <Button variant="ghost" onClick={() => setPhase('design')}>
          Skip to design
        </Button>
      </div>
    </div>
  );
}

/** The traffic curve of the scenario timeline, as a small area chart. */
function TrafficShape({ s }: { s: Scenario }) {
  const W = 240;
  const H = 56;
  const { durationSec, keyframes } = s.timeline;
  const pts = keyframes.map(([t, m]) => `${(t / durationSec) * W},${H - m * (H - 6)}`);
  return (
    <svg width={W} height={H} className="block" aria-label="Traffic over the run">
      <polygon points={`0,${H} ${pts.join(' ')} ${W},${H}`} fill="#38bdf8" fillOpacity={0.12} />
      <polyline points={pts.join(' ')} fill="none" stroke="#38bdf8" strokeWidth={1.5} />
    </svg>
  );
}

/** Study-path lessons: the contract up front, then the components this lesson introduces. */
function LessonBrief({ s }: { s: Scenario }) {
  const setPhase = useGame((g) => g.setPhase);
  const level = STUDY_PATH.indexOf(s.id) + 1;
  const req = s.requirements;
  const guide = s.guide!;
  return (
    <div className="mx-auto max-w-5xl px-6 py-10">
      <div className="mb-2 flex gap-2">
        {level > 0 && (
          <Pill tone="accent">
            Level {level} of {STUDY_PATH.length}
          </Pill>
        )}
        {s.concepts.map((c) => (
          <Pill key={c}>{c}</Pill>
        ))}
      </div>
      <h1 className="mb-1 text-3xl font-bold tracking-tight">{s.title}</h1>
      <p className="mb-6 text-[15px] text-ink-300">{s.brief}</p>
      <div className="mb-6 grid grid-cols-[1.2fr_1fr] gap-4">
        <Card className="p-5">
          <SectionTitle>The contract</SectionTitle>
          <div className="grid grid-cols-3 gap-3">
            <Term k="Availability" v={`≥ ${fmtPct(req.availability, req.availability >= 0.999 ? 2 : 1)}`} />
            <Term k="P99 latency" v={`≤ ${req.p99Ms} ms`} />
            <Term k="Budget" v={`${fmtUsd(req.budget)}/mo`} />
            {req.maxAsyncDelaySec !== undefined && <Term k="Processed within" v={`${req.maxAsyncDelaySec} s`} />}
          </div>
          <div className="mt-4 flex items-end gap-4">
            <TrafficShape s={s} />
            <div className="text-[12px] text-ink-400">
              Peak <span className="font-mono text-ink-100">{fmtRps(s.peakRps)} req/s</span>
              <br />
              {s.types.map((t) => `${Math.round(t.share * 100)}% ${t.label}`).join(' · ')}
              <br />
              Something will go wrong mid-run.
            </div>
          </div>
        </Card>
        <Card className="border-sky-500/30 bg-sky-500/5 p-5">
          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wider text-sky-200">
            <Lightbulb size={14} /> Key insight
          </div>
          <p className="text-[15px] leading-relaxed text-ink-100">{guide.insight}</p>
          <ul className="mt-3 list-disc pl-5 text-[12.5px] text-ink-300">
            {s.hints.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        </Card>
      </div>

      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wider text-ink-300">Meet your components</h2>
      <div className="mb-8 grid grid-cols-2 gap-4">
        {guide.components.map((kind) => {
          const def = getComponent(kind);
          const Icon = ICONS[def.icon] ?? ICONS.Server;
          return (
            <Card key={kind} className="p-5">
              <div className="mb-2 flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-md" style={{ background: `${def.color}22`, color: def.color }}>
                  <Icon size={17} />
                </span>
                <div>
                  <div className="text-[15px] font-semibold">{def.label}</div>
                  <div className="text-[11px] uppercase tracking-wider text-ink-400">{def.category}</div>
                </div>
              </div>
              <p className="mb-3 text-[13px] text-ink-200">{def.description}</p>
              {def.learn && (
                <dl className="space-y-2 text-[12.5px]">
                  <Learn k="Why it matters" v={def.learn.why} />
                  <Learn k="Scaling behavior" v={def.learn.scaling} />
                  <Learn k="Real world" v={def.learn.realWorld} />
                  <Learn k="Pairs well with" v={def.learn.pairsWith} />
                </dl>
              )}
            </Card>
          );
        })}
      </div>
      <div className="flex gap-2">
        <Button variant="primary" className="px-5 py-2 text-base" onClick={() => setPhase('design')}>
          Design the stack <ArrowRight size={16} />
        </Button>
        <Button variant="ghost" onClick={() => setPhase('clarify')}>
          Ask clarifying questions first
        </Button>
      </div>
    </div>
  );
}

const Term = ({ k, v }: { k: string; v: string }) => (
  <div>
    <div className="text-[11px] uppercase tracking-wider text-ink-400">{k}</div>
    <div className="font-mono text-lg text-ink-100">{v}</div>
  </div>
);

const Learn = ({ k, v }: { k: string; v: string }) => (
  <div>
    <dt className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-400">{k}</dt>
    <dd className="text-ink-300">{v}</dd>
  </div>
);
