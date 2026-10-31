import { CheckCircle2, Siren, XCircle } from 'lucide-react';
import { useState } from 'react';
import { getComponent } from '../../catalog';
import { getScenario } from '../../scenarios';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { useOnCall } from '../../state/oncallStore';
import { useSim } from '../../state/simStore';
import { cx, fmtMs, SectionTitle } from '../common';

const SUB = ['Overview', 'Logs', 'Traces', 'Diagnose'] as const;
type Sub = (typeof SUB)[number];

const levelColor: Record<string, string> = { INFO: 'text-sky-300', WARN: 'text-amber-300', ERROR: 'text-red-300', FATAL: 'text-red-400 font-bold', DEBUG: 'text-ink-400' };

export function InvestigateTab() {
  const [sub, setSub] = useState<Sub>('Overview');
  const platform = useDesign((s) => s.design.platform);
  const design = useDesign((s) => s.design);
  const incident = useSim((s) => s.incident);
  const logs = useSim((s) => s.logs);
  const traces = useSim((s) => s.traces);
  const alerts = useSim((s) => s.alerts);
  const mode = useSim((s) => s.mode);
  const t = useSim((s) => s.frame?.t ?? 0);
  const scenarioId = useGame((s) => s.scenarioId);
  const view = useGame((s) => s.view);
  const diagnosis = useGame((s) => s.diagnosis);
  const diagnose = useGame((s) => s.diagnose);
  const s = view === 'scenario' && scenarioId ? getScenario(scenarioId) : undefined;
  const label = (id: string) => {
    const n = design.nodes.find((x) => x.id === id);
    return n ? (n.label ?? getComponent(n.kind).label) : id;
  };
  const onCall = useOnCall((st) => (st.active?.kind === 'shift' ? st.active.session.shift : null));
  const changes = (onCall ? onCall.changes : s && mode === 'scenario' ? s.incident.changes : []).filter((c) => c.atSec <= t);
  const [filter, setFilter] = useState<'ALL' | 'WARN+'>('WARN+');
  const shownLogs = logs.filter((l) => filter === 'ALL' || l.level !== 'INFO').slice(-200).reverse();

  return (
    <div className="flex h-full">
      <div className="flex w-36 shrink-0 flex-col gap-0.5 border-r border-ink-700 p-2">
        {SUB.map((x) => (
          <button key={x} onClick={() => setSub(x)} className={cx('rounded-md px-2 py-1.5 text-left text-[12.5px]', sub === x ? 'bg-ink-700 text-ink-100' : 'text-ink-400 hover:text-ink-200')}>
            {x}
            {x === 'Logs' && !platform.logs && <span className="ml-1 text-[10px] text-ink-500">(off)</span>}
            {x === 'Traces' && !platform.tracing && <span className="ml-1 text-[10px] text-ink-500">(off)</span>}
          </button>
        ))}
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto p-3">
        {sub === 'Overview' && (
          <div className="grid grid-cols-2 gap-4">
            <div>
              <SectionTitle>Alert</SectionTitle>
              {incident.alertAt !== undefined && incident.symptoms ? (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-red-200">
                    <Siren size={15} /> {s?.incident.title ?? 'Incident'}
                  </div>
                  <ul className="space-y-0.5 font-mono text-[12px] text-ink-200">
                    {incident.symptoms.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                  <p className="mt-2 text-[12px] text-ink-300">What would you look at first? Use Logs and Traces, check the canvas, then Diagnose.</p>
                </div>
              ) : alerts.length ? (
                <ul className="space-y-1 text-[12.5px]">
                  {alerts.map((a) => (
                    <li key={a.id} className="text-red-300">
                      [{a.severity}] {a.title}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12.5px] text-ink-400">No active alerts. {onCall ? 'Nothing is firing right now.' : mode === 'scenario' ? 'Run the scenario test; an incident will hit partway through.' : 'Inject a failure from the Chaos tab to practice.'}</p>
              )}
              {!platform.alerting && <p className="mt-2 text-[11px] text-amber-300/80">Alerting is off: incidents surface late, via "customer complaints".</p>}
            </div>
            <div>
              <SectionTitle>Recent deploys & changes</SectionTitle>
              {changes.length ? (
                <ul className="space-y-1 font-mono text-[12px] text-ink-300">
                  {changes.map((c) => (
                    <li key={c.text}>
                      <span className="text-ink-500">T+{c.atSec}s</span> {c.text}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[12.5px] text-ink-400">Nothing recorded yet.</p>
              )}
            </div>
          </div>
        )}
        {sub === 'Logs' &&
          (!platform.logs ? (
            <Gated what="Logs" />
          ) : (
            <div>
              <div className="mb-2 flex gap-2 text-[11px]">
                {(['WARN+', 'ALL'] as const).map((f) => (
                  <button key={f} onClick={() => setFilter(f)} className={cx('rounded px-2 py-0.5', filter === f ? 'bg-ink-700 text-ink-100' : 'text-ink-400')}>
                    {f}
                  </button>
                ))}
              </div>
              <div className="font-mono text-[11.5px] leading-relaxed">
                {shownLogs.length === 0 && <p className="text-ink-400">No log lines yet.</p>}
                {shownLogs.map((l, i) => (
                  <div key={i} className="truncate">
                    <span className="text-ink-500">{l.t.toFixed(0).padStart(4, ' ')}s </span>
                    <span className={levelColor[l.level]}>{l.level.padEnd(5, ' ')}</span> <span className="text-violet-300">[{l.source}]</span> <span className="text-ink-200">{l.msg}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        {sub === 'Traces' &&
          (!platform.tracing ? (
            <Gated what="Distributed tracing" />
          ) : (
            <div className="space-y-3">
              {traces.length === 0 && <p className="text-[12.5px] text-ink-400">No traces sampled yet. Press play.</p>}
              {traces.slice(0, 4).map((tr, i) => {
                const total = Math.max(tr.totalMs, 1);
                return (
                  <div key={i}>
                    <div className="mb-1 text-[12px] text-ink-300">
                      {tr.type} · <span className={tr.error ? 'text-red-300' : 'text-ink-100'}>{fmtMs(tr.totalMs)}</span> {tr.error && <span className="text-red-300">error</span>}
                    </div>
                    {tr.spans.slice(0, 10).map((sp, j) => (
                      <div key={j} className="flex items-center gap-2 text-[11px]">
                        <span className="w-32 shrink-0 truncate text-ink-300" style={{ paddingLeft: sp.depth * 8 }}>
                          {label(sp.nodeId)}
                        </span>
                        <div className="relative h-3 flex-1 rounded bg-ink-800">
                          <div
                            className="absolute h-3 rounded"
                            style={{
                              left: `${(sp.start / total) * 100}%`,
                              width: `${Math.max(0.5, (Math.min(sp.duration, total - sp.start) / total) * 100)}%`,
                              background: sp.error || sp.timeout ? '#f87171' : '#38bdf8',
                              opacity: 0.8,
                            }}
                          />
                        </div>
                        <span className="w-16 shrink-0 text-right font-mono text-ink-400">
                          {sp.timeout ? `${fmtMs(sp.duration)} ⏱` : fmtMs(sp.duration)}
                        </span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          ))}
        {sub === 'Diagnose' &&
          (onCall ? (
            <p className="text-[12.5px] text-ink-400">During an on-call shift, pick the root cause in the panel on the left.</p>
          ) : !s || mode !== 'scenario' ? (
            <p className="text-[12.5px] text-ink-400">Diagnosis is part of the scenario test. Switch to "Scenario test" in the Traffic tab.</p>
          ) : !incident.fired ? (
            <p className="text-[12.5px] text-ink-400">No incident yet. Keep the scenario test running.</p>
          ) : (
            <div className="max-w-3xl">
              <SectionTitle>What is the root cause?</SectionTitle>
              <div className="space-y-1.5">
                {s.incident.diagnosis.map((d) => {
                  const tried = diagnosis.attempts.includes(d.id);
                  return (
                    <button
                      key={d.id}
                      disabled={!!diagnosis.solvedWall || tried}
                      onClick={() => diagnose(d.id)}
                      className={cx(
                        'block w-full rounded-lg border px-3 py-2 text-left text-[13px]',
                        tried && d.correct ? 'border-emerald-500/50 bg-emerald-500/10' : tried ? 'border-red-500/40 bg-red-500/10' : 'border-ink-600 hover:bg-ink-800',
                      )}
                    >
                      <span className="flex items-start gap-2">
                        {tried && (d.correct ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-300" /> : <XCircle size={15} className="mt-0.5 shrink-0 text-red-300" />)}
                        <span>
                          {d.text}
                          {tried && <span className="mt-0.5 block text-[12px] text-ink-300">{d.feedback}</span>}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {diagnosis.solvedWall && (
                <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-[12.5px]">
                  <div className="mb-1 font-semibold text-emerald-200">Root cause</div>
                  <p className="text-ink-200">{s.incident.rootCause}</p>
                  <p className="mt-2 text-ink-300">Now fix the design (changes apply live), then Reset and run the scenario test again, or Submit for review.</p>
                </div>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}

function Gated({ what }: { what: string }) {
  return (
    <div className="max-w-md rounded-lg border border-ink-600 bg-ink-800 p-3 text-[12.5px] text-ink-300">
      <b className="text-ink-100">{what} not deployed.</b> You cannot see this data during the incident. Enable it under Platform settings (click empty canvas → right panel). This is the real-world lesson: a system you cannot observe is hard to operate.
    </div>
  );
}
