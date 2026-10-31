import { AlertTriangle } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { getComponent } from '../../catalog';
import { useDesign } from '../../state/designStore';
import { useSim } from '../../state/simStore';
import { fmtMs, fmtRps, UtilBar } from '../common';

export const axis = { stroke: '#66728c', fontSize: 10, tickLine: false, axisLine: false } as const;
export const tooltipStyle = { background: '#0f1520', border: '1px solid #283247', borderRadius: 8, fontSize: 11 };

export function ChartCard({ title, children, legend }: { title: string; children: React.ReactNode; legend?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-ink-700 bg-ink-900/60 p-2">
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 px-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-300">{title}</span>
        <span className="flex flex-wrap gap-2 text-[10px] text-ink-400">{legend}</span>
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

export const Key = ({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) => (
  <span className="flex items-center gap-1">
    <span className="inline-block h-0.5 w-3" style={{ background: dashed ? undefined : color, borderTop: dashed ? `2px dashed ${color}` : undefined }} />
    {label}
  </span>
);

export function MetricsTab() {
  const history = useSim((s) => s.history);
  const setup = useSim((s) => s.setup);
  const bottleneck = useSim((s) => s.bottleneck);
  const frame = useSim((s) => s.frame);
  const design = useDesign((s) => s.design);
  const data = history.slice(-150);
  const p99Target = setup?.p99Target ?? 200;
  const util = frame
    ? design.nodes
        .filter((n) => getComponent(n.kind).role !== 'client')
        .map((n) => ({ n, m: frame.nodes[n.id] }))
        .filter((x) => x.m)
        .sort((a, b) => b.m.utilization - a.m.utilization)
    : [];
  return (
    <div className="grid h-full grid-cols-[1fr_1fr_1fr_280px] gap-2 p-2">
      <ChartCard title="Throughput" legend={<><Key color="#94a3b8" label="offered" /><Key color="#34d399" label="success" /><Key color="#f87171" label="blocked" /></>}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="t" {...axis} tickFormatter={(t) => `${Math.round(t)}s`} minTickGap={30} />
            <YAxis {...axis} tickFormatter={(v) => fmtRps(v)} width={48} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => fmtRps(Number(v))} labelFormatter={(t) => `t=${t}s`} />
            <Area type="monotone" dataKey="rps" stroke="#94a3b8" fill="#94a3b8" fillOpacity={0.08} isAnimationActive={false} name="offered" />
            <Area type="monotone" dataKey="goodput" stroke="#34d399" fill="#34d399" fillOpacity={0.15} isAnimationActive={false} name="success" />
            <Area type="monotone" dataKey="blocked" stroke="#f87171" fill="#f87171" fillOpacity={0.1} isAnimationActive={false} name="blocked" />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>
      <ChartCard title="Latency" legend={<><Key color="#38bdf8" label="p50" /><Key color="#a78bfa" label="p95" /><Key color="#fb923c" label="p99" /><Key color="#f87171" label="SLO" dashed /></>}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="t" {...axis} tickFormatter={(t) => `${Math.round(t)}s`} minTickGap={30} />
            <YAxis {...axis} tickFormatter={(v) => fmtMs(v)} width={48} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => fmtMs(Number(v))} labelFormatter={(t) => `t=${t}s`} />
            <ReferenceLine y={p99Target} stroke="#f87171" strokeDasharray="4 4" />
            <Line type="monotone" dataKey="p50" stroke="#38bdf8" dot={false} isAnimationActive={false} strokeWidth={1.5} />
            <Line type="monotone" dataKey="p95" stroke="#a78bfa" dot={false} isAnimationActive={false} strokeWidth={1.5} />
            <Line type="monotone" dataKey="p99" stroke="#fb923c" dot={false} isAnimationActive={false} strokeWidth={2} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>
      <ChartCard title="Errors & async delay" legend={<><Key color="#f87171" label="error %" /><Key color="#fbbf24" label="async delay (s)" /></>}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="t" {...axis} tickFormatter={(t) => `${Math.round(t)}s`} minTickGap={30} />
            <YAxis yAxisId="e" {...axis} tickFormatter={(v) => `${Math.round(v * 100)}%`} width={40} domain={[0, (max: number) => Math.max(0.02, max)]} />
            <YAxis yAxisId="d" orientation="right" {...axis} width={30} />
            <Tooltip contentStyle={tooltipStyle} labelFormatter={(t) => `t=${t}s`} formatter={(v, name) => (name === 'error %' ? `${(Number(v) * 100).toFixed(2)}%` : `${Number(v).toFixed(1)}s`)} />
            <Line yAxisId="e" type="monotone" dataKey="errorRate" stroke="#f87171" dot={false} isAnimationActive={false} strokeWidth={2} name="error %" />
            <Line yAxisId="d" type="monotone" dataKey="asyncDelaySec" stroke="#fbbf24" dot={false} isAnimationActive={false} strokeWidth={1.5} name="async delay" />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>
      <div className="flex min-h-0 flex-col rounded-lg border border-ink-700 bg-ink-900/60 p-2">
        <div className="mb-1 px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-300">Utilization</div>
        {!design.platform.metrics ? (
          <p className="px-1 text-[12px] text-ink-400">No metrics deployed. You only see client-side symptoms.</p>
        ) : (
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-1">
            {bottleneck && (
              <div className="mb-2 rounded-md border border-red-500/30 bg-red-500/10 p-2 text-[11.5px] leading-snug text-red-200">
                <div className="mb-0.5 flex items-center gap-1 font-semibold">
                  <AlertTriangle size={12} /> Bottleneck
                </div>
                {bottleneck.explanation}
                <div className="mt-1 text-red-200/70">{bottleneck.advice}</div>
              </div>
            )}
            {util.map(({ n, m }) => (
              <div key={n.id}>
                <div className="flex justify-between text-[11px]">
                  <span className="truncate text-ink-200">{n.label ?? getComponent(n.kind).label}</span>
                  <span className="font-mono text-ink-300">{m.utilization > 9.99 ? '999%+' : `${Math.round(m.utilization * 100)}%`}</span>
                </div>
                <UtilBar value={m.utilization} height={5} />
              </div>
            ))}
            {!util.length && <p className="text-[12px] text-ink-400">Press play to start the simulation.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
