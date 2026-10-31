import { BellRing, CheckCircle2, RotateCcw, Siren, XCircle } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { getComponent } from '../../catalog';
import { drillOptions, STRATEGIES, type DrillSession } from '../../oncall/drill';
import { ACTIONS } from '../../oncall/runbook';
import { meetsSlo, type LogEntry, type ShiftSession, type Slo } from '../../oncall/shift';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { useOnCall } from '../../state/oncallStore';
import { useSim } from '../../state/simStore';
import { axis, ChartCard, Key, tooltipStyle } from '../dock/MetricsTab';
import { Button, Card, cx, fmtMs, fmtNum, fmtPct, Pill, SectionTitle } from '../common';
import { Workbench } from '../workbench/Workbench';

/** Seconds after the first event before the page reaches you (alert evaluation + pager delay). */
const PAGE_DELAY = 6;

export function OnCallView() {
  const active = useOnCall((s) => s.active);
  useOnCall((s) => s.tick);
  if (!active) return <p className="p-6 text-ink-400">Nothing selected.</p>;
  return (
    <div className="relative h-full">
      {active.kind === 'shift' ? (
        <Workbench key={active.session.shift.id} side={<ShiftPanel s={active.session} />} hiddenTabs={['Traffic', 'Chaos', 'Versions']} defaultTab="Metrics" />
      ) : (
        <Workbench
          key={active.session.drill.id}
          side={<DrillPanel s={active.session} />}
          hiddenTabs={['Traffic', 'Chaos', 'Versions']}
          extraTabs={[{ id: 'Rollout', render: () => <RolloutTab s={active.session} /> }]}
          defaultTab="Rollout"
        />
      )}
      <ResultOverlay />
    </div>
  );
}

function Clock({ t, duration }: { t: number; duration: number }) {
  return (
    <div className="mb-1 flex items-center justify-between text-[12px] text-ink-400">
      <span>Shift clock</span>
      <span className="font-mono text-ink-200">
        {Math.floor(t)}s / {duration}s
      </span>
    </div>
  );
}

function SloStatus({ errorRate, p99, asyncDelaySec, slo }: { errorRate: number; p99: number; asyncDelaySec: number; slo: Slo }) {
  const ok = meetsSlo({ errorRate, p99, asyncDelaySec }, slo);
  return (
    <div className={cx('rounded-lg border p-2 text-[12px]', ok ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-red-500/40 bg-red-500/10')}>
      <div className="mb-1 flex items-center justify-between">
        <span className="font-semibold text-ink-200">SLO</span>
        {ok ? <Pill tone="ok">within SLO</Pill> : <Pill tone="bad">breached</Pill>}
      </div>
      <div className="grid grid-cols-2 gap-2 font-mono">
        <span className={errorRate > slo.errorRate ? 'text-red-300' : 'text-ink-200'}>
          errors {fmtPct(errorRate, 2)} <span className="text-ink-500">≤ {fmtPct(slo.errorRate, 0)}</span>
        </span>
        <span className={p99 > slo.p99Ms ? 'text-red-300' : 'text-ink-200'}>
          p99 {fmtMs(p99)} <span className="text-ink-500">≤ {fmtMs(slo.p99Ms)}</span>
        </span>
        {slo.asyncDelaySec !== undefined && (
          <span className={cx('col-span-2', asyncDelaySec > slo.asyncDelaySec ? 'text-red-300' : 'text-ink-200')}>
            delivery delay {Math.round(asyncDelaySec)}s <span className="text-ink-500">≤ {slo.asyncDelaySec}s</span>
          </span>
        )}
      </div>
    </div>
  );
}

function ShiftLog({ log }: { log: LogEntry[] }) {
  const tone = { info: 'text-ink-300', good: 'text-emerald-300', warn: 'text-amber-200', bad: 'text-red-300' };
  return (
    <ul className="space-y-1 font-mono text-[11px] leading-snug">
      {log.length === 0 && <li className="text-ink-500">No actions yet.</li>}
      {[...log].reverse().map((l, i) => (
        <li key={i} className={tone[l.tone]}>
          <span className="text-ink-500">{Math.round(l.t)}s </span>
          {l.text}
        </li>
      ))}
    </ul>
  );
}

function ShiftPanel({ s }: { s: ShiftSession }) {
  const frame = useSim((st) => st.frame);
  const design = useDesign((st) => st.design);
  const { act, diagnose } = useOnCall.getState();
  const shift = s.shift;
  const t = frame?.t ?? 0;
  const paged = s.incidentAt !== null && t >= s.incidentAt + PAGE_DELAY;
  const runbookNodes = design.nodes.filter((n) => ACTIONS.some((a) => a.roles.includes(getComponent(n.kind).role)));
  const solved = s.diagnosisAttempts.some((id) => shift.diagnosis.find((d) => d.id === id)?.correct);
  const streak = (() => {
    let n = 0;
    for (let i = s.samples.length - 1; i >= 0 && s.samples[i].healthy; i--) n++;
    return n;
  })();
  return (
    <div className="space-y-3 p-3">
      <div>
        <div className="text-[11px] uppercase tracking-wider text-ink-400">On-call shift</div>
        <div className="text-[15px] font-semibold">{shift.title}</div>
      </div>
      <Clock t={t} duration={shift.durationSec} />
      {paged ? (
        <div className="rounded-lg border border-red-500/50 bg-red-500/10 p-2.5">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-red-200">
            <Siren size={14} /> {shift.page.title}
          </div>
          <p className="mt-1 text-[12px] text-ink-200">{shift.page.body}</p>
        </div>
      ) : (
        <div className="rounded-lg border border-ink-600 bg-ink-850 p-2.5 text-[12px] text-ink-300">
          <BellRing size={14} className="mb-1 text-ink-400" />
          {frame ? 'All quiet. Keep an eye on the dashboards.' : 'You are on call for this system. Press Run to start your shift; the pager will tell you when something is wrong.'}
        </div>
      )}
      {(shift.morePages ?? [])
        .filter((p) => t >= p.atSec + PAGE_DELAY)
        .map((p) => (
          <div key={p.atSec} className="rounded-lg border border-red-500/50 bg-red-500/10 p-2.5">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-red-200">
              <Siren size={14} /> {p.title}
            </div>
            <p className="mt-1 text-[12px] text-ink-200">{p.body}</p>
          </div>
        ))}
      {frame && <SloStatus errorRate={frame.errorRate} p99={frame.p99} asyncDelaySec={frame.asyncDelaySec} slo={shift.slo} />}
      {paged && (
        <p className="text-[11.5px] text-ink-400">
          Restore the SLO and keep it there: the last {shift.holdSec} s of the shift must be healthy. {streak > 0 && <span className="text-emerald-300">Healthy for {streak}s.</span>}
        </p>
      )}

      {shift.flags && shift.flags.length > 0 && (
        <div>
          <SectionTitle>Kill switches</SectionTitle>
          {shift.flags.map((f) => {
            const off = s.flagsOff.includes(f.id);
            return (
              <div key={f.id} className="flex items-center justify-between gap-2 rounded-md border border-ink-700 p-1.5 text-[12px]">
                <span title={f.help}>
                  <span className="text-ink-200">{f.label}</span>
                  <span className="block text-[10.5px] text-ink-400">{f.help}</span>
                </span>
                <button
                  disabled={!frame}
                  onClick={() => useOnCall.getState().flag(f.id)}
                  className={cx('shrink-0 rounded border px-1.5 py-0.5 text-[11px] disabled:opacity-40', off ? 'border-amber-500/50 text-amber-200' : 'border-ink-600 text-ink-200 hover:bg-ink-700')}
                >
                  {off ? 'Turn back on' : 'Turn off'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div>
        <SectionTitle>Runbook</SectionTitle>
        <div className="space-y-1.5">
          {runbookNodes.map((n) => {
            const role = getComponent(n.kind).role;
            const busy = s.pending.find((p) => p.nodeId === n.id);
            return (
              <div key={n.id} className="rounded-md border border-ink-700 p-1.5">
                <div className="mb-1 flex items-center justify-between text-[12px]">
                  <span className="text-ink-200">{n.label ?? getComponent(n.kind).label}</span>
                  {busy && <span className="text-[10.5px] text-amber-300">{busy.kind} · {Math.max(0, Math.ceil(busy.completesAt - t))}s</span>}
                </div>
                <div className="flex flex-wrap gap-1">
                  {ACTIONS.filter((a) => a.roles.includes(role)).map((a) => (
                    <button
                      key={a.kind}
                      disabled={!frame || !!busy}
                      title={a.help(role)}
                      onClick={() => act(a.kind, n.id)}
                      className="rounded border border-ink-600 px-1.5 py-0.5 text-[11px] text-ink-200 hover:bg-ink-700 disabled:opacity-40"
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-1.5 text-[11px] text-ink-400">You can also change the design live: select a node or edge and edit it in the inspector. Every change is logged.</p>
      </div>

      {paged && (
        <div>
          <SectionTitle>Root cause</SectionTitle>
          <div className="space-y-1">
            {shift.diagnosis.map((d) => {
              const tried = s.diagnosisAttempts.includes(d.id);
              return (
                <button
                  key={d.id}
                  disabled={solved || tried}
                  onClick={() => diagnose(d.id)}
                  className={cx(
                    'block w-full rounded-md border px-2 py-1.5 text-left text-[12px]',
                    tried && d.correct ? 'border-emerald-500/50 bg-emerald-500/10' : tried ? 'border-red-500/40 bg-red-500/10' : 'border-ink-600 hover:bg-ink-800',
                  )}
                >
                  <span className="flex items-start gap-1.5">
                    {tried && (d.correct ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-300" /> : <XCircle size={13} className="mt-0.5 shrink-0 text-red-300" />)}
                    <span>
                      {d.text}
                      {tried && <span className="mt-0.5 block text-[11px] text-ink-300">{d.feedback}</span>}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div>
        <SectionTitle>Shift log</SectionTitle>
        <ShiftLog log={s.log} />
      </div>
    </div>
  );
}

function DrillPanel({ s }: { s: DrillSession }) {
  const frame = useSim((st) => st.frame);
  const { command } = useOnCall.getState();
  const drill = s.drill;
  const t = frame?.t ?? 0;
  const can = drillOptions(s, t);
  const expectedTotal = (frame?.attemptedRps ?? 0) * drill.durationSec;
  const budget = drill.budgetShare * Math.max(expectedTotal, 1);
  const used = s.badRequests / Math.max(budget, 1);
  return (
    <div className="space-y-3 p-3">
      <div>
        <div className="text-[11px] uppercase tracking-wider text-ink-400">Deploy drill</div>
        <div className="text-[15px] font-semibold">{drill.title}</div>
      </div>
      <Clock t={t} duration={drill.durationSec} />
      <Card className="p-2.5">
        <div className="mb-1 text-[12px] text-ink-300">
          Release <span className="font-mono text-ink-100">{drill.version}</span> of the app servers
        </div>
        <ul className="list-disc space-y-0.5 pl-4 text-[12px] text-ink-300">
          {drill.releaseNotes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        <p className="mt-2 text-[11.5px] text-ink-400">
          Ship it (100% on {drill.version}) or roll it back (0%) before the clock runs out. Releases that hurt users spend the error budget.
        </p>
      </Card>

      {s.strategy === null ? (
        <div className="space-y-1.5">
          <SectionTitle>Choose a rollout strategy</SectionTitle>
          {STRATEGIES.map((st) => (
            <button key={st.id} onClick={() => command({ kind: 'start', strategy: st.id })} className="block w-full rounded-lg border border-ink-600 p-2 text-left hover:border-sky-400 hover:bg-ink-800">
              <div className="text-[13px] font-semibold text-ink-100">{st.label}</div>
              <div className="text-[11.5px] text-ink-300">{st.how}</div>
              <div className="text-[11px] text-ink-400">{st.rollback}</div>
            </button>
          ))}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[12px]">
            <span className="text-ink-300">{STRATEGIES.find((x) => x.id === s.strategy)?.label}</span>
            <span className="font-mono text-ink-100">{Math.round(s.fraction * 100)}% on {drill.version}</span>
          </div>
          <div className="h-2.5 rounded bg-ink-700">
            <div className={cx('h-2.5 rounded transition-[width]', s.rollingBack ? 'bg-amber-400' : 'bg-sky-400')} style={{ width: `${s.fraction * 100}%` }} />
          </div>
          {s.strategy === 'bluegreen' && s.greenReadyAt !== null && t < s.greenReadyAt && <p className="text-[11.5px] text-ink-400">Green fleet booting… {Math.ceil(s.greenReadyAt - t)} s</p>}
          <div className="flex flex-wrap gap-1.5">
            {s.strategy !== 'rolling' && (
              <Button variant="primary" disabled={!can.promote} onClick={() => command({ kind: 'promote' })}>
                {s.strategy === 'bluegreen' ? 'Switch to green' : 'Promote'}
              </Button>
            )}
            {s.strategy === 'rolling' && (can.pause || can.resume) && (
              <Button onClick={() => command({ kind: can.pause ? 'pause' : 'resume' })}>{can.pause ? 'Pause rollout' : 'Resume rollout'}</Button>
            )}
            <Button variant="danger" disabled={!can.rollback} onClick={() => command({ kind: 'rollback' })}>
              Roll back
            </Button>
          </div>
        </div>
      )}

      <div>
        <SectionTitle right={<span className={cx('font-mono text-[11px]', used > 1 ? 'text-red-300' : used > 0.5 ? 'text-amber-300' : 'text-ink-300')}>{fmtPct(Math.min(used, 9.99), 0)}</span>}>Error budget used</SectionTitle>
        <div className="h-2 rounded bg-ink-700">
          <div className={cx('h-2 rounded', used > 1 ? 'bg-red-400' : used > 0.5 ? 'bg-amber-400' : 'bg-emerald-400')} style={{ width: `${Math.min(100, used * 100)}%` }} />
        </div>
        <p className="mt-1 text-[11px] text-ink-400">
          {fmtNum(s.badRequests)} requests failed or slower than {fmtMs(drill.slo.p99Ms)} because of {drill.version}. Budget: {fmtNum(budget)}.
        </p>
      </div>

      <div>
        <SectionTitle>Deploy log</SectionTitle>
        <ShiftLog log={s.log} />
      </div>
    </div>
  );
}

function RolloutTab({ s }: { s: DrillSession }) {
  useOnCall((st) => st.tick);
  const data = s.samples.slice(-150);
  const last = s.samples[s.samples.length - 1];
  return (
    <div className="grid h-full grid-cols-[1fr_1fr_260px] gap-2 p-2">
      <ChartCard title="Error rate by version" legend={<><Key color="#38bdf8" label="old (v1)" /><Key color="#fbbf24" label={`new (${s.drill.version})`} /></>}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="t" {...axis} tickFormatter={(t) => `${t}s`} minTickGap={30} />
            <YAxis {...axis} tickFormatter={(v) => `${(v * 100).toFixed(1)}%`} width={44} domain={[0, (max: number) => Math.max(0.01, max)]} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => fmtPct(Number(v), 2)} labelFormatter={(t) => `t=${t}s`} />
            <Line type="monotone" dataKey="v1Err" name="old" stroke="#38bdf8" dot={false} isAnimationActive={false} strokeWidth={1.5} connectNulls={false} />
            <Line type="monotone" dataKey="v2Err" name="new" stroke="#fbbf24" dot={false} isAnimationActive={false} strokeWidth={2} connectNulls={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>
      <ChartCard title="p99 latency by version" legend={<><Key color="#38bdf8" label="old (v1)" /><Key color="#fbbf24" label={`new (${s.drill.version})`} /><Key color="#f87171" label="SLO" dashed /></>}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="t" {...axis} tickFormatter={(t) => `${t}s`} minTickGap={30} />
            <YAxis {...axis} tickFormatter={(v) => fmtMs(v)} width={48} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => fmtMs(Number(v))} labelFormatter={(t) => `t=${t}s`} />
            <ReferenceLine y={s.drill.slo.p99Ms} stroke="#f87171" strokeDasharray="4 4" />
            <Line type="monotone" dataKey="v1P99" name="old" stroke="#38bdf8" dot={false} isAnimationActive={false} strokeWidth={1.5} connectNulls={false} />
            <Line type="monotone" dataKey="v2P99" name="new" stroke="#fbbf24" dot={false} isAnimationActive={false} strokeWidth={2} connectNulls={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>
      <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-2 text-[12px]">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-300">Canary analysis</div>
        {!last || last.v2Err === null ? (
          <p className="text-ink-400">No traffic on {s.drill.version} yet.</p>
        ) : (
          <table className="w-full">
            <thead className="text-left text-[10.5px] text-ink-400">
              <tr>
                <th />
                <th>old</th>
                <th>new</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              <tr>
                <td className="text-ink-400">traffic</td>
                <td>{fmtPct(1 - last.fraction, 0)}</td>
                <td>{fmtPct(last.fraction, 0)}</td>
              </tr>
              <tr>
                <td className="text-ink-400">errors</td>
                <td>{last.v1Err === null ? '–' : fmtPct(last.v1Err, 2)}</td>
                <td>{fmtPct(last.v2Err, 2)}</td>
              </tr>
              <tr>
                <td className="text-ink-400">p99</td>
                <td>{last.v1P99 === null ? '–' : fmtMs(last.v1P99)}</td>
                <td>{last.v2P99 === null ? '–' : fmtMs(last.v2P99)}</td>
              </tr>
            </tbody>
          </table>
        )}
        <p className="mt-2 text-[11px] leading-snug text-ink-400">Per-second samples. With little traffic on a version, its numbers jump around: look at the trend over many seconds, not one spike.</p>
      </div>
    </div>
  );
}

function ResultOverlay() {
  const result = useOnCall((s) => s.result);
  const active = useOnCall((s) => s.active);
  const gained = useOnCall((s) => s.pointsGained);
  const goHome = useGame((s) => s.goHome);
  if (!result || !active) return null;
  const restart = () => useOnCall.getState().restart();
  const passed = result.r.passed;
  return (
    <div className="absolute inset-0 z-20 flex items-start justify-center overflow-y-auto bg-ink-950/80 p-8">
      <Card className="w-full max-w-2xl p-5">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {passed ? <CheckCircle2 className="text-emerald-300" /> : <XCircle className="text-red-300" />}
            <h2 className="text-xl font-semibold">{passed ? (result.kind === 'shift' ? 'Incident resolved' : 'Good call') : result.kind === 'shift' ? (result.r.actedOnFalseAlarm ? 'You acted on a false alarm' : 'Shift ended with the SLO breached') : 'Drill failed'}</h2>
          </div>
          <span className="font-mono text-2xl">{result.r.score}</span>
        </div>
        {gained > 0 && <p className="mb-3 text-[13px] text-sky-300">+{gained} progression points</p>}
        {result.kind === 'shift' && active.kind === 'shift' ? (
          <>
            <div className="mb-4 grid grid-cols-4 gap-3 text-[12px]">
              <Metric k="Time to mitigate" v={result.r.mttrSec === null ? '—' : `${result.r.mttrSec}s`} />
              <Metric k="Seconds in breach" v={`${result.r.breachSec}s`} />
              <Metric k="Failed requests" v={`${fmtNum(result.r.failedRequests)} (${fmtPct(result.r.failedShare, 1)})`} />
              <Metric k="Root cause" v={result.r.diagnosedFirstTry ? 'first try' : result.r.diagnosed ? 'found' : 'not found'} />
            </div>
            {result.r.actedOnFalseAlarm && (
              <p className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[13px] text-amber-200">
                This was a self-resolving blip. Acting on it put production at risk for nothing: the shift counts as failed even though the system recovered.
              </p>
            )}
            <Section title="What happened">{active.session.shift.rootCause}</Section>
            <Section title="Mitigation">{active.session.shift.lesson.mitigation}</Section>
            <Section title="Follow-ups for the postmortem">
              <ul className="list-disc pl-5">
                {active.session.shift.lesson.followUps.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </Section>
            <Section title="Your timeline">
              <ShiftLog log={active.session.log} />
            </Section>
          </>
        ) : result.kind === 'drill' && active.kind === 'drill' ? (
          <>
            <div className="mb-4 grid grid-cols-3 gap-3 text-[12px]">
              <Metric k="Outcome" v={result.r.outcome} />
              <Metric k="Right decision" v={result.r.correct ? 'yes' : 'no'} />
              <Metric k="Error budget used" v={fmtPct(result.r.budgetUsed, 0)} />
            </div>
            <Section title="Verdict">{result.r.verdict}</Section>
            <Section title="What was in the release">{active.session.drill.lesson.verdict}</Section>
            <Section title="Follow-ups">
              <ul className="list-disc pl-5">
                {active.session.drill.lesson.followUps.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </Section>
          </>
        ) : null}
        <div className="mt-4 flex gap-2">
          <Button variant="primary" onClick={restart}>
            <RotateCcw size={14} /> Try again
          </Button>
          <Button onClick={goHome}>Back to home</Button>
        </div>
      </Card>
    </div>
  );
}

const Metric = ({ k, v }: { k: string; v: string }) => (
  <div className="rounded-lg border border-ink-700 p-2">
    <div className="text-[10.5px] uppercase tracking-wider text-ink-400">{k}</div>
    <div className="font-mono text-[14px] text-ink-100">{v}</div>
  </div>
);

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="mb-3">
    <SectionTitle>{title}</SectionTitle>
    <div className="text-[13px] leading-relaxed text-ink-200">{children}</div>
  </div>
);
