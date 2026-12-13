import { BookOpen, CheckCircle2, ExternalLink, Lightbulb, Loader2, Minus, Plus, Trophy, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { getComponent } from '../../catalog';
import { cloudName } from '../../catalog/clouds';
import type { EvaluationResult } from '../../engine/evaluate';
import type { Design } from '../../engine/types';
import type { Scenario, SolutionGuide } from '../../scenarios/schema';
import { evaluateQuick } from '../../state/evaluateClient';
import { Button, Card, cx, fmtMs, fmtPct, fmtRps, fmtUsd, ICONS, SectionTitle, utilColor } from '../common';
import { DesignDiagram } from './DesignDiagram';

type Outcome = EvaluationResult | 'error' | undefined;

/** Finished quick evaluations, by scenario and design key, so reopening the panel is instant. */
const done = new Map<string, EvaluationResult | 'error'>();

/** In-flight quick evaluations, so a remount does not start the same run twice. */
const pending = new Map<string, Promise<EvaluationResult | 'error'>>();

/**
 * Runs every design at once on the evaluation worker pool (the reference is queued first) and
 * returns each result as it lands.
 */
function useQuickEvaluations(scenarioId: string, designs: { key: string; design: Design }[]): Record<string, Outcome> {
  const [results, setResults] = useState<Record<string, Outcome>>(() => Object.fromEntries(designs.map((d) => [d.key, done.get(`${scenarioId}:${d.key}`)])));
  useEffect(() => {
    let cancelled = false;
    for (const { key, design } of designs) {
      const k = `${scenarioId}:${key}`;
      const cached = done.get(k);
      if (cached) {
        setResults((prev) => ({ ...prev, [key]: cached }));
        continue;
      }
      let p = pending.get(k);
      if (!p) {
        p = evaluateQuick(design, scenarioId).catch(() => 'error' as const);
        pending.set(k, p);
        void p.then((r) => (done.set(k, r), pending.delete(k)));
      }
      void p.then((r) => {
        if (!cancelled) setResults((prev) => ({ ...prev, [key]: r }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [scenarioId, designs]);
  return results;
}

const labelOf = (d: Design, id: string) => {
  const n = d.nodes.find((x) => x.id === id);
  return n ? (n.label ?? getComponent(n.kind).label) : id;
};

/** Monthly cost per component kind (observability and other platform lines under their own label). */
function spendByKind(d: Design, ev: EvaluationResult): Map<string, number> {
  const m = new Map<string, number>();
  for (const g of ev.costBreakdown) {
    const node = d.nodes.find((n) => n.id === g.nodeId);
    const key = node ? getComponent(node.kind).label : g.label;
    m.set(key, (m.get(key) ?? 0) + g.lines.reduce((a, l) => a + l.usd, 0));
  }
  return m;
}

export function SolutionPanel({ scenario: s, guide, yours, yourDesign, onOpen }: { scenario: Scenario; guide: SolutionGuide; yours: EvaluationResult; yourDesign: Design; onOpen: (d: Design) => void }) {
  const ref = s.referenceSolution;
  const designs = useMemo(() => [{ key: 'reference', design: ref }, ...guide.alternatives.filter((a) => a.design).map((a) => ({ key: a.id, design: a.design! }))], [ref, guide]);
  const results = useQuickEvaluations(s.id, designs);
  const refEv = results.reference;
  const [selected, setSelected] = useState<string | null>(null);
  const cloud = yourDesign.platform.cloud && yourDesign.platform.cloud !== 'generic' ? yourDesign.platform.cloud : 'aws';
  const refNodes = ref.nodes.filter((n) => n.kind !== 'client');

  return (
    <div className="space-y-4">
      <Card className="border-sky-500/30 p-4">
        <SectionTitle
          right={
            <Button onClick={() => onOpen(ref)}>
              <ExternalLink size={14} /> Open in the canvas
            </Button>
          }
        >
          <span className="flex items-center gap-1.5 text-sky-200">
            <BookOpen size={14} /> The reference solution
          </span>
        </SectionTitle>
        <p className="mb-3 text-[13px] text-ink-300">
          One design that meets every requirement. It is not the only answer: compare it with yours and with the alternatives below. Click a component to see why it is there.
          {refEv && refEv !== 'error' && (
            <>
              {' '}
              Measured: <b className="text-ink-100">{fmtUsd(refEv.cost)}/month</b>, p99 <b className="text-ink-100">{fmtMs(refEv.p99Peak)}</b>, {fmtPct(refEv.availability, 2)} of requests served, about{' '}
              <b className="text-ink-100">{fmtRps(refEv.maxSustainableRps)} req/s</b> before something saturates.
            </>
          )}
        </p>
        <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
          <div className="self-start rounded-lg border border-ink-700 bg-ink-900 p-2">
            <DesignDiagram design={ref} utils={refEv && refEv !== 'error' ? refEv.peakNodeUtil : undefined} selected={selected} onSelect={setSelected} />
            <p className="px-1 pt-1 text-[11px] text-ink-500">Percentages are each component's load at peak traffic.</p>
          </div>
          <ul className="max-h-110 space-y-2 overflow-y-auto pr-1">
            {refNodes.map((n) => {
              const def = getComponent(n.kind);
              const Icon = ICONS[def.icon] ?? ICONS.Server;
              const util = refEv && refEv !== 'error' ? refEv.peakNodeUtil[n.id] : undefined;
              const cost = refEv && refEv !== 'error' ? refEv.costBreakdown.find((g) => g.nodeId === n.id)?.lines.reduce((a, l) => a + l.usd, 0) : undefined;
              return (
                <li key={n.id}>
                  <button
                    onClick={() => setSelected(selected === n.id ? null : n.id)}
                    className={cx('w-full rounded-lg border p-2.5 text-left transition-colors', selected === n.id ? 'border-sky-500/60 bg-sky-500/10' : 'border-ink-700 bg-ink-900 hover:border-ink-500')}
                  >
                    <div className="mb-0.5 flex items-center gap-2">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md" style={{ background: `${def.color}26`, color: def.color }}>
                        <Icon size={13} />
                      </span>
                      <span className="text-[13px] font-medium text-ink-100">{labelOf(ref, n.id)}</span>
                      <span className="truncate text-[11px] text-ink-400">{def.summary?.(n.config)}</span>
                      <span className="ml-auto flex shrink-0 gap-2 font-mono text-[11px]">
                        {util !== undefined && <span style={{ color: utilColor(util) }}>{Math.round(util * 100)}%</span>}
                        {cost !== undefined && <span className="text-ink-300">{fmtUsd(cost)}/mo</span>}
                      </span>
                    </div>
                    <p className="text-[12.5px] leading-snug text-ink-300">{guide.nodeNotes[n.id]}</p>
                    {selected === n.id && <p className="mt-1 text-[11.5px] text-ink-400">In the real world: {cloudName(n.kind, cloud, def.label)}.</p>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </Card>

      <Card className="p-4">
        <SectionTitle>How the reference follows from the numbers</SectionTitle>
        <ol className="space-y-2">
          {guide.walkthrough.map((step, i) => (
            <li key={i} className="flex gap-3 text-[13.5px] leading-snug text-ink-200">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-500/15 font-mono text-[11px] text-sky-300">{i + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      </Card>

      <ComparisonCard scenario={s} guide={guide} yours={yours} results={results} />

      {refEv && refEv !== 'error' && <SpendCard yourDesign={yourDesign} yours={yours} refDesign={ref} reference={refEv} />}

      <Card className="p-4">
        <SectionTitle>Other ways to build it</SectionTitle>
        <p className="mb-3 text-[12.5px] text-ink-400">Each alternative was run against the same traffic, incident and requirements as yours. The result is measured, not guessed.</p>
        <div className="grid gap-3 md:grid-cols-2">
          {guide.alternatives.map((a) => (
            <AlternativeCard key={a.id} alt={a} outcome={a.design ? results[a.id] : undefined} reference={refEv} onOpen={onOpen} />
          ))}
        </div>
      </Card>

      {refEv && refEv !== 'error' && <RealPricesCard design={ref} ev={refEv} cloud={cloud} />}

      <Card className="mb-4 border-amber-500/20 p-4">
        <SectionTitle>
          <span className="flex items-center gap-1.5 text-amber-200">
            <Lightbulb size={14} /> Did you know?
          </span>
        </SectionTitle>
        <ul className="space-y-2.5">
          {guide.facts.map((f) => (
            <li key={f.text} className="text-[13px] leading-snug text-ink-200">
              {f.text}
              {f.source && <span className="ml-1 text-[11.5px] italic text-ink-400">({f.source})</span>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function ResultChip({ ev }: { ev: Outcome }) {
  if (ev === undefined)
    return (
      <span className="flex items-center gap-1 text-[11.5px] text-ink-400">
        <Loader2 size={12} className="animate-spin" /> running…
      </span>
    );
  if (ev === 'error') return <span className="text-[11.5px] text-red-300">could not run</span>;
  return ev.passed ? (
    <span className="flex items-center gap-1 text-[12px] font-medium text-emerald-300">
      <CheckCircle2 size={13} /> passes
    </span>
  ) : (
    <span className="flex items-center gap-1 text-[12px] font-medium text-red-300">
      <XCircle size={13} /> fails: {ev.checks.filter((c) => !c.pass).map((c) => c.label.toLowerCase()).join(', ')}
    </span>
  );
}

function ComparisonCard({ scenario: s, guide, yours, results }: { scenario: Scenario; guide: SolutionGuide; yours: EvaluationResult; results: Record<string, Outcome> }) {
  const ref = results.reference;
  const refCost = ref && ref !== 'error' ? ref.cost : undefined;
  const rows: { key: string; name: string; ev: Outcome; mine?: boolean }[] = [
    { key: 'yours', name: 'Your design', ev: yours, mine: true },
    { key: 'reference', name: 'Reference', ev: ref },
    ...guide.alternatives.filter((a) => a.design).map((a) => ({ key: a.id, name: a.title, ev: results[a.id] })),
  ];
  return (
    <Card className="p-4">
      <SectionTitle right={<span className="font-mono text-[11.5px] text-ink-400">budget {fmtUsd(s.requirements.budget)}/mo · p99 ≤ {s.requirements.p99Ms} ms</span>}>Side by side</SectionTitle>
      <div className="overflow-x-auto">
        <table className="w-full min-w-160 text-[12.5px]">
          <thead>
            <tr className="border-b border-ink-700 text-left text-[11px] uppercase tracking-wider text-ink-400">
              <th className="py-1.5 font-medium">Design</th>
              <th className="py-1.5 font-medium">Result</th>
              <th className="py-1.5 pl-4 text-right font-medium">p99 at peak</th>
              <th className="py-1.5 pl-4 text-right font-medium">Served</th>
              <th className="py-1.5 pl-4 text-right font-medium">Capacity</th>
              <th className="py-1.5 pl-4 text-right font-medium">Cost / month</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const ev = r.ev && r.ev !== 'error' ? r.ev : null;
              const delta = ev && refCost !== undefined && r.key !== 'reference' ? ev.cost - refCost : null;
              const beats = ev?.passed && delta !== null && delta < -refCost! * 0.02;
              return (
                <tr key={r.key} className={cx('border-b border-ink-800 last:border-0', r.mine && 'bg-sky-500/5')}>
                  <td className="py-1.5 pr-2 text-ink-100">
                    {r.name}
                    {beats && (
                      <span className="ml-1.5 inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300" title="Meets every requirement for less than the reference">
                        <Trophy size={10} /> cheaper than the reference
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 pr-2">
                    <ResultChip ev={r.ev} />
                  </td>
                  <td className={cx('py-1.5 pl-4 text-right font-mono', ev && ev.p99Peak > s.requirements.p99Ms ? 'text-red-300' : 'text-ink-200')}>{ev ? fmtMs(ev.p99Peak) : '—'}</td>
                  <td className={cx('py-1.5 pl-4 text-right font-mono', ev && ev.availability < s.requirements.availability ? 'text-red-300' : 'text-ink-200')}>{ev ? fmtPct(ev.availability, 2) : '—'}</td>
                  <td className="py-1.5 pl-4 text-right font-mono text-ink-200">{ev ? `${fmtRps(ev.maxSustainableRps)}/s` : '—'}</td>
                  <td className={cx('py-1.5 pl-4 text-right font-mono', ev && ev.cost > s.requirements.budget ? 'text-red-300' : 'text-ink-100')}>
                    {ev ? fmtUsd(ev.cost) : '—'}
                    {delta !== null && Math.abs(delta) >= 1 && <span className={cx('ml-1 text-[11px]', delta > 0 ? 'text-ink-400' : 'text-emerald-300')}>({delta > 0 ? '+' : '−'}{fmtUsd(Math.abs(delta))})</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11.5px] text-ink-500">Capacity is the steady load each design sustains before its first component saturates. Differences in brackets are against the reference.</p>
    </Card>
  );
}

/** Where your money went compared with the reference, by component type. */
function SpendCard({ yourDesign, yours, refDesign, reference }: { yourDesign: Design; yours: EvaluationResult; refDesign: Design; reference: EvaluationResult }) {
  const mine = spendByKind(yourDesign, yours);
  const theirs = spendByKind(refDesign, reference);
  const rows = [...new Set([...mine.keys(), ...theirs.keys()])]
    .map((k) => ({ k, mine: mine.get(k) ?? 0, ref: theirs.get(k) ?? 0 }))
    .filter((r) => r.mine >= 1 || r.ref >= 1)
    .sort((a, b) => Math.max(b.mine, b.ref) - Math.max(a.mine, a.ref));
  const max = Math.max(1, ...rows.map((r) => Math.max(r.mine, r.ref)));
  const gap = [...rows].sort((a, b) => Math.abs(b.mine - b.ref) - Math.abs(a.mine - a.ref))[0];
  return (
    <Card className="p-4">
      <SectionTitle
        right={
          <span className="flex gap-3 text-[11.5px] text-ink-400">
            <span className="flex items-center gap-1">
              <span className="h-2 w-3 rounded-sm bg-sky-400" /> yours {fmtUsd(yours.cost)}
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-3 rounded-sm bg-ink-400" /> reference {fmtUsd(reference.cost)}
            </span>
          </span>
        }
      >
        Where the money goes
      </SectionTitle>
      {gap && Math.abs(gap.mine - gap.ref) >= 1 && (
        <p className="mb-3 text-[13px] text-ink-200">
          The biggest difference is <b>{gap.k}</b>: you spend {fmtUsd(gap.mine)}/month, the reference {fmtUsd(gap.ref)}.
        </p>
      )}
      <div className="space-y-1.5">
        {rows.map((r) => (
          <div key={r.k} className="grid grid-cols-[9rem_1fr_4.5rem] items-center gap-2 text-[12px]">
            <span className="truncate text-ink-300">{r.k}</span>
            <div className="space-y-0.5">
              <div className="h-2 rounded-sm bg-sky-400" style={{ width: `${(r.mine / max) * 100}%` }} />
              <div className="h-2 rounded-sm bg-ink-400" style={{ width: `${(r.ref / max) * 100}%` }} />
            </div>
            <span className="text-right font-mono text-[11px] leading-tight text-ink-300">
              {fmtUsd(r.mine)}
              <br />
              <span className="text-ink-500">{fmtUsd(r.ref)}</span>
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}

function AlternativeCard({ alt, outcome, reference, onOpen }: { alt: SolutionGuide['alternatives'][number]; outcome: Outcome; reference: Outcome; onOpen: (d: Design) => void }) {
  const [showDiagram, setShowDiagram] = useState(false);
  const ev = outcome && outcome !== 'error' ? outcome : null;
  const refEv = reference && reference !== 'error' ? reference : null;
  return (
    <div className="flex flex-col rounded-lg border border-ink-700 bg-ink-900 p-3">
      <div className="mb-1 flex items-start justify-between gap-2">
        <div className="text-[14px] font-semibold text-ink-100">{alt.title}</div>
        {alt.design && (
          <div className="shrink-0">
            <ResultChip ev={outcome} />
          </div>
        )}
      </div>
      <p className="mb-2 text-[12.5px] leading-snug text-ink-300">{alt.idea}</p>
      {ev && (
        <div className="mb-2 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11.5px] text-ink-400">
          <span>
            {fmtUsd(ev.cost)}/mo{refEv && <> ({ev.cost >= refEv.cost ? '+' : '−'}{fmtUsd(Math.abs(ev.cost - refEv.cost))} vs reference)</>}
          </span>
          <span>p99 {fmtMs(ev.p99Peak)}</span>
          <span>{fmtPct(ev.availability, 2)} served</span>
        </div>
      )}
      {showDiagram && alt.design && (
        <div className="mb-2 rounded-md border border-ink-700 bg-ink-950 p-1.5">
          <DesignDiagram design={alt.design} utils={ev?.peakNodeUtil} compact />
        </div>
      )}
      <ul className="mb-2 space-y-0.5 text-[12.5px]">
        {alt.pros.map((p) => (
          <li key={p} className="flex gap-1.5 text-ink-200">
            <Plus size={13} className="mt-0.5 shrink-0 text-emerald-300" /> {p}
          </li>
        ))}
        {alt.cons.map((c) => (
          <li key={c} className="flex gap-1.5 text-ink-300">
            <Minus size={13} className="mt-0.5 shrink-0 text-red-300" /> {c}
          </li>
        ))}
      </ul>
      <p className="mb-2 text-[12.5px] text-ink-300">
        <span className="text-ink-400">When to choose it: </span>
        {alt.whenToChoose}
      </p>
      {alt.design && (
        <div className="mt-auto flex gap-3 pt-1 text-[12px]">
          <button className="text-sky-300 hover:underline" onClick={() => setShowDiagram(!showDiagram)}>
            {showDiagram ? 'Hide diagram' : 'Show diagram'}
          </button>
          <button className="text-sky-300 hover:underline" onClick={() => onOpen(alt.design!)}>
            Try it in the canvas
          </button>
        </div>
      )}
    </div>
  );
}

/** The reference's bill line by line, with the real product and list price each line stands for. */
function RealPricesCard({ design, ev, cloud }: { design: Design; ev: EvaluationResult; cloud: Parameters<typeof cloudName>[1] }) {
  const groups = ev.costBreakdown.map((g) => ({ ...g, total: g.lines.reduce((a, l) => a + l.usd, 0), node: design.nodes.find((n) => n.id === g.nodeId) })).filter((g) => g.total >= 0.5);
  return (
    <Card className="p-4">
      <SectionTitle right={<span className="font-mono text-[12px] text-ink-200">{fmtUsd(ev.cost)}/month</span>}>What the reference costs in the real world</SectionTitle>
      <p className="mb-3 text-[12.5px] text-ink-400">
        Prices follow AWS us-east-1 list prices with their volume tiers; always-on servers assume a 1-year Savings Plan. Big customers negotiate lower prices, especially for bandwidth. Average traffic (not peak) drives the usage-based lines.
      </p>
      <div className="space-y-3">
        {groups.map((g) => {
          const def = g.node ? getComponent(g.node.kind) : undefined;
          return (
            <div key={g.nodeId} className="border-b border-ink-800 pb-3 last:border-0 last:pb-0">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13px] font-medium text-ink-100">
                  {g.label}
                  {def && <span className="ml-2 text-[11.5px] font-normal text-ink-400">{cloudName(g.node!.kind, cloud, def.label)}</span>}
                </span>
                <span className="font-mono text-[12.5px] text-ink-100">{fmtUsd(g.total)}</span>
              </div>
              <ul className="mt-0.5 text-[12px] text-ink-300">
                {g.lines.map((l) => (
                  <li key={l.label} className="flex justify-between gap-3">
                    <span>{l.label}</span>
                    <span className="font-mono text-ink-400">{fmtUsd(l.usd)}</span>
                  </li>
                ))}
              </ul>
              {def?.pricing && <p className="mt-1 text-[11.5px] leading-snug text-ink-400">{def.pricing}</p>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
