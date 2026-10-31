import { useState } from 'react';
import { getScenario } from '../../scenarios';
import { useGame } from '../../state/gameStore';
import { fmtPct, fmtRps, fmtUsd, SectionTitle } from '../common';

/**
 * The problem statement next to the canvas. Lessons show their contract; interview scenarios
 * only show what the player found out in Clarify, so the hidden requirements stay hidden.
 */
export function BriefTab() {
  const id = useGame((s) => s.scenarioId);
  const asked = useGame((s) => s.asked);
  const setPhase = useGame((s) => s.setPhase);
  const [hints, setHints] = useState(0);
  const s = id ? getScenario(id) : undefined;
  if (!s) return null;
  const req = s.requirements;
  const answers = s.clarify.questions.filter((q) => asked.includes(q.id) && q.quality !== 'irrelevant');
  return (
    <div className="grid h-full grid-cols-[1.3fr_1fr] gap-4 overflow-y-auto p-3 text-[13px]">
      <div>
        <SectionTitle>{s.title}</SectionTitle>
        <p className="mb-3 text-ink-200">{s.guide ? s.brief : `“${s.brief}”`}</p>
        {s.guide ? (
          <>
            <div className="mb-2 grid grid-cols-4 gap-3">
              <Req k="Availability" v={`≥ ${fmtPct(req.availability, req.availability >= 0.999 ? 2 : 1)}`} />
              <Req k="P99" v={`≤ ${req.p99Ms} ms`} />
              <Req k="Budget" v={`${fmtUsd(req.budget)}/mo`} />
              <Req k="Peak" v={`${fmtRps(s.peakRps)} req/s`} />
            </div>
            <p className="text-ink-300">{s.guide.insight}</p>
          </>
        ) : answers.length ? (
          <ul className="space-y-1">
            {answers.map((q) => (
              <li key={q.id}>
                <span className="text-ink-400">{q.q}</span> <span className="text-ink-100">{q.answer}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-400">
            The requirements are hidden until you ask for them.{' '}
            <button className="text-sky-300 hover:underline" onClick={() => setPhase('clarify')}>
              Ask clarifying questions
            </button>
            , or design from the toolbar's P99 and budget targets.
          </p>
        )}
      </div>
      <div>
        <SectionTitle>Hints</SectionTitle>
        <ol className="mb-2 list-decimal space-y-1 pl-5 text-ink-200">
          {s.hints.slice(0, hints).map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ol>
        {hints < s.hints.length && (
          <button className="text-[12.5px] text-sky-300 hover:underline" onClick={() => setHints(hints + 1)}>
            Show a hint ({s.hints.length - hints} left)
          </button>
        )}
      </div>
    </div>
  );
}

const Req = ({ k, v }: { k: string; v: string }) => (
  <div>
    <div className="text-[10.5px] uppercase tracking-wider text-ink-400">{k}</div>
    <div className="font-mono text-ink-100">{v}</div>
  </div>
);
