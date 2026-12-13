import { ChevronRight, Lightbulb, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { getComponent } from '../../catalog';
import { CLOUDS, cloudName } from '../../catalog/clouds';
import { DEFAULT_REGION, REGIONS } from '../../engine/regions';
import type { Backoff, ConfigField } from '../../engine/types';
import { getScenario } from '../../scenarios';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { useSim } from '../../state/simStore';
import { WhyPanel } from './WhyPanel';
import { Button, fmtMs, fmtNum, fmtPct, fmtRps, fmtUsd, HEALTH_COLOR, NumberField, SectionTitle, Select, Toggle, UtilBar } from '../common';

function FieldEditor({ field, value, onChange, disabled }: { field: ConfigField; value: unknown; onChange: (v: number | boolean | string) => void; disabled?: boolean }) {
  if (disabled) {
    return (
      <div className="flex justify-between py-1 text-sm">
        <span className="text-ink-300">{field.label}</span>
        <span className="font-mono text-ink-100">{String(value)}</span>
      </div>
    );
  }
  if (field.type === 'boolean') return <Toggle label={field.label} help={field.help} checked={value === true} onChange={onChange} />;
  if (field.type === 'select') return <Select label={field.label} help={field.help} value={String(value)} options={field.options} onChange={onChange} />;
  return <NumberField label={field.label} help={field.help} value={Number(value)} min={field.min} max={field.max} step={field.step} onChange={onChange} />;
}

function NodeInspector({ id }: { id: string }) {
  const node = useDesign((s) => s.design.nodes.find((n) => n.id === id));
  const metricsOn = useDesign((s) => s.design.platform.metrics);
  const m = useSim((s) => s.frame?.nodes[id]);
  const sim = useSim((s) => s.sim);
  const cloud = useDesign((s) => s.design.platform.cloud);
  const { updateNodeConfig, renameNode, removeNode, setRegion } = useDesign.getState();
  if (!node) return null;
  const def = getComponent(node.kind);
  const product = cloudName(node.kind, cloud, '');
  // Users, DNS, CDN edges and third-party providers are global; everything else runs in one region.
  const regional = !['client', 'dns', 'cdn', 'external'].includes(def.role);
  const cost = sim?.costBreakdown().find((g) => g.nodeId === id);
  const showMetrics = m && (metricsOn || def.role === 'client' || def.role === 'external');
  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center justify-between">
          <input
            value={node.label ?? ''}
            placeholder={def.label}
            onChange={(e) => renameNode(id, e.target.value)}
            className="w-full bg-transparent text-base font-semibold text-ink-100 outline-none placeholder:text-ink-100"
          />
          {!node.locked && (
            <Button variant="ghost" className="!px-1.5" title="Delete" onClick={() => removeNode(id)}>
              <Trash2 size={15} />
            </Button>
          )}
        </div>
        {product && <p className="mt-0.5 text-[12px] text-sky-300">{product}</p>}
        <p className="mt-1 text-[12px] leading-snug text-ink-400">{def.description}</p>
        {regional && (
          <Select
            label="Region"
            help="Calls between regions add their round trip (us↔eu ~80 ms). A region outage takes down everything placed in it."
            value={node.region ?? DEFAULT_REGION}
            options={REGIONS.map((r) => ({ value: r, label: r === DEFAULT_REGION ? `${r} (default)` : r }))}
            onChange={(v) => setRegion(id, v === DEFAULT_REGION ? undefined : v)}
          />
        )}
      </div>

      <WhyPanel id={id} />

      {showMetrics && m && (
        <div>
          <SectionTitle right={<span className="text-[11px]" style={{ color: HEALTH_COLOR[m.health] }}>{m.health}</span>}>Live</SectionTitle>
          <div className="mb-2 grid grid-cols-3 gap-2 font-mono text-[12px]">
            <div>
              <div className="text-[10px] text-ink-400">IN</div>
              {fmtRps(m.inRps)}/s
            </div>
            <div>
              <div className="text-[10px] text-ink-400">LATENCY</div>
              {fmtMs(m.latencyMs)}
            </div>
            <div>
              <div className="text-[10px] text-ink-400">ERRORS</div>
              <span className={m.errorRate > 0.01 ? 'text-red-300' : ''}>{fmtPct(m.errorRate)}</span>
            </div>
          </div>
          {m.resources.map((r) => (
            <div key={r.name} className="mb-1.5">
              <div className="flex justify-between text-[11px] text-ink-300">
                <span>{r.name}</span>
                <span className="font-mono">{r.capacity === 1 ? fmtPct(r.used, 0) : `${fmtNum(r.used)} / ${fmtNum(r.capacity)}`}</span>
              </div>
              <UtilBar value={r.capacity > 0 ? r.used / r.capacity : 0} height={5} />
            </div>
          ))}
          {Object.entries(m.extra)
            .filter(([k, v]) => v > 0 && !['threadsBusyPct'].includes(k))
            .map(([k, v]) => (
              <div key={k} className="flex justify-between font-mono text-[11px] text-ink-300">
                <span>{k}</span>
                <span>{k.toLowerCase().includes('ratio') || k.toLowerCase().includes('pct') ? fmtPct(v) : fmtNum(v)}</span>
              </div>
            ))}
        </div>
      )}
      {!showMetrics && m && <div className="rounded-md bg-ink-800 px-3 py-2 text-[12px] text-ink-400">No metrics deployed: enable Metrics (Platform settings) to see this component's internals.</div>}

      {def.configSchema.length > 0 && (
        <div>
          <SectionTitle>Configuration</SectionTitle>
          {def.configSchema.map((f) => (
            <FieldEditor key={f.key} field={f} value={node.config[f.key]} disabled={node.locked && def.role === 'external'} onChange={(v) => updateNodeConfig(id, { [f.key]: v })} />
          ))}
        </div>
      )}

      {cost && (
        <div>
          <SectionTitle>Monthly cost</SectionTitle>
          {cost.lines.map((l) => (
            <div key={l.label} className="flex justify-between text-[12px] text-ink-300">
              <span>{l.label}</span>
              <span className="font-mono">{fmtUsd(l.usd)}</span>
            </div>
          ))}
        </div>
      )}

      <div>
        <SectionTitle>Tradeoffs</SectionTitle>
        <ul className="space-y-0.5 text-[12px]">
          {def.tradeoffs.pros.map((p) => (
            <li key={p} className="text-emerald-300/90">+ {p}</li>
          ))}
          {def.tradeoffs.cons.map((p) => (
            <li key={p} className="text-red-300/90">− {p}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function EdgeInspector({ id }: { id: string }) {
  const edge = useDesign((s) => s.design.edges.find((e) => e.id === id));
  const nodes = useDesign((s) => s.design.nodes);
  const em = useSim((s) => s.frame?.edges[id]);
  const { updateEdge, removeEdge } = useDesign.getState();
  if (!edge) return null;
  const name = (nid: string) => {
    const n = nodes.find((x) => x.id === nid);
    return n ? (n.label ?? getComponent(n.kind).label) : nid;
  };
  const c = edge.config;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-base font-semibold">
          {name(edge.source)} → {name(edge.target)}
        </div>
        <Button variant="ghost" className="!px-1.5" title="Delete connection" onClick={() => removeEdge(id)}>
          <Trash2 size={15} />
        </Button>
      </div>
      {em && (
        <div className="grid grid-cols-3 gap-2 font-mono text-[12px]">
          <div>
            <div className="text-[10px] text-ink-400">RPS</div>
            {fmtRps(em.rps)}
          </div>
          <div>
            <div className="text-[10px] text-ink-400">FAILING</div>
            <span className={em.errorRate > 0.01 ? 'text-red-300' : ''}>{fmtPct(em.errorRate)}</span>
          </div>
          <div>
            <div className="text-[10px] text-ink-400">RETRIES</div>
            {fmtRps(em.retryRps)}/s
          </div>
          <div className="col-span-3 text-[11px] text-ink-400">Circuit breaker: {em.breaker}</div>
        </div>
      )}
      <div>
        <SectionTitle>Resilience policy (caller side)</SectionTitle>
        <NumberField label="Timeout (ms)" value={c.timeoutMs} min={10} max={60000} step={50} help="A timed-out call fails, but the callee keeps doing the work." onChange={(v) => updateEdge(id, { timeoutMs: v })} />
        <NumberField label="Retries" value={c.retries} min={0} max={10} help="Each retry multiplies load on a struggling dependency." onChange={(v) => updateEdge(id, { retries: v })} />
        <Select
          label="Backoff"
          value={c.backoff}
          onChange={(v) => updateEdge(id, { backoff: v as Backoff })}
          options={[
            { value: 'none', label: 'None (retry immediately)' },
            { value: 'exponential', label: 'Exponential' },
            { value: 'exponential_jitter', label: 'Exponential + jitter' },
          ]}
        />
        <NumberField label="Retry budget (fraction of traffic, 0 = unlimited)" value={c.retryBudget} min={0} max={1} step={0.05} onChange={(v) => updateEdge(id, { retryBudget: v })} />
        <Toggle label="Circuit breaker" help="Opens when >50% of calls fail: fail fast for 5s, then probe." checked={c.circuitBreaker} onChange={(v) => updateEdge(id, { circuitBreaker: v })} />
      </div>
    </div>
  );
}

function OverviewInspector() {
  const platform = useDesign((s) => s.design.platform);
  const { setPlatform } = useDesign.getState();
  const view = useGame((s) => s.view);
  const scenarioId = useGame((s) => s.scenarioId);
  const asked = useGame((s) => s.asked);
  const s = view === 'scenario' && scenarioId ? getScenario(scenarioId) : undefined;
  const [hints, setHints] = useState(0);
  const settingsSummary = [CLOUDS.find((c) => c.id === (platform.cloud ?? 'generic'))?.label.split(' (')[0], platform.pricingModel === 'onDemand' ? 'on-demand' : '1-yr plan', platform.metrics ? 'metrics on' : 'no metrics'].join(' · ');
  return (
    <div className="space-y-4">
      <p className="rounded-md bg-ink-800/60 px-3 py-2 text-[12px] leading-snug text-ink-300">
        Click a component or a connection to configure it. Delete with Backspace, undo with Ctrl/Cmd+Z.
      </p>
      {s && (
        <div>
          <SectionTitle>Requirements</SectionTitle>
          <div className="space-y-1 text-[12.5px]">
            <Req k="Peak traffic" v={`${fmtRps(s.peakRps)} req/s`} />
            <Req k="Availability" v={`≥ ${(s.requirements.availability * 100).toFixed(2)}%`} />
            <Req k="P99 latency" v={`≤ ${s.requirements.p99Ms} ms`} />
            <Req k="Budget" v={`≤ ${fmtUsd(s.requirements.budget)}/mo`} />
            {s.requirements.maxAsyncDelaySec !== undefined && <Req k="Async delay" v={`≤ ${s.requirements.maxAsyncDelaySec}s`} />}
            {s.requirements.maxDuplicates !== undefined && <Req k="Duplicate side effects" v={`≤ ${s.requirements.maxDuplicates}`} />}
          </div>
          {asked.length > 0 && (
            <div className="mt-3">
              <div className="mb-1 text-[11px] text-ink-400">What you learned while clarifying</div>
              <ul className="space-y-1 text-[12px] text-ink-300">
                {s.clarify.questions
                  .filter((q) => asked.includes(q.id) && q.quality !== 'irrelevant')
                  .map((q) => (
                    <li key={q.id}>• {q.answer}</li>
                  ))}
              </ul>
            </div>
          )}
          <div className="mt-3">
            <div className="mb-1 text-[11px] text-ink-400">Request mix</div>
            {s.types
              .filter((t) => t.share > 0)
              .map((t) => (
                <div key={t.id} className="flex justify-between text-[12px] text-ink-300">
                  <span>{t.label}</span>
                  <span className="font-mono">{Math.round(t.share * 100)}%</span>
                </div>
              ))}
          </div>
        </div>
      )}
      {s && (
        <div>
          <SectionTitle right={hints < s.hints.length ? <button className="text-[11px] text-sky-300 hover:underline" onClick={() => setHints(hints + 1)}>Show hint</button> : null}>Hints</SectionTitle>
          {hints === 0 && <p className="text-[12px] text-ink-400">Try first. Hints are there if you get stuck ({s.hints.length} available).</p>}
          {s.hints.slice(0, hints).map((h) => (
            <p key={h} className="mb-1 flex gap-1.5 text-[12px] text-amber-200/90">
              <Lightbulb size={13} className="mt-0.5 shrink-0" /> {h}
            </p>
          ))}
        </div>
      )}
      <details className="group rounded-lg border border-ink-700" open={!s || undefined}>
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-[12px] text-ink-200 hover:text-ink-100 [&::-webkit-details-marker]:hidden">
          <ChevronRight size={14} className="text-ink-400 transition-transform group-open:rotate-90" />
          <span className="font-semibold uppercase tracking-wider text-ink-300">Settings</span>
          <span className="ml-auto truncate text-[11px] text-ink-400">{settingsSummary}</span>
        </summary>
        <div className="space-y-3 border-t border-ink-700 px-3 pb-3 pt-2">
          <Select
            label="Cloud provider"
            help="Shows each component's closest managed product and indicative price differences. Behavior is the same."
            value={platform.cloud ?? 'generic'}
            options={CLOUDS.map((c) => ({ value: c.id, label: c.label }))}
            onChange={(v) => setPlatform({ cloud: v as (typeof CLOUDS)[number]['id'] })}
          />
          <Select
            label="Server pricing"
            help="How always-on servers are billed: a 1-year Savings Plan, or pay-as-you-go list price (about 1.5× more)."
            value={platform.pricingModel ?? 'committed'}
            options={[
              { value: 'committed', label: '1-year commitment (Savings Plan)' },
              { value: 'onDemand', label: 'On-demand (pay as you go)' },
            ]}
            onChange={(v) => setPlatform({ pricingModel: v === 'onDemand' ? 'onDemand' : 'committed' })}
          />
          <div>
            <div className="text-sm text-ink-100">Observability</div>
            <p className="mb-1 text-[11px] leading-snug text-ink-400">Not free, and not optional in production. What you skip here, you cannot see during an incident.</p>
            <Toggle label="Metrics" help="Per-component load and health ($20/node)" checked={platform.metrics} onChange={(v) => setPlatform({ metrics: v })} />
            <Toggle label="Logs" help="Error messages during incidents ($0.10/GB)" checked={platform.logs} onChange={(v) => setPlatform({ logs: v })} />
            <Toggle label="Tracing" help="Where slow requests spend time" checked={platform.tracing} onChange={(v) => setPlatform({ tracing: v })} />
            <Toggle label="Alerting" help="Page on SLO breach (needs metrics)" checked={platform.alerting} onChange={(v) => setPlatform({ alerting: v })} />
          </div>
        </div>
      </details>
    </div>
  );
}

const Req = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between">
    <span className="text-ink-300">{k}</span>
    <span className="font-mono text-ink-100">{v}</span>
  </div>
);

export function Inspector() {
  const selection = useDesign((s) => s.selection);
  return (
    <div key={selection ? `${selection.type}:${selection.id}` : 'overview'} className="h-full overflow-y-auto px-4 py-3">
      {selection?.type === 'node' ? <NodeInspector id={selection.id} /> : selection?.type === 'edge' ? <EdgeInspector id={selection.id} /> : <OverviewInspector />}
    </div>
  );
}
