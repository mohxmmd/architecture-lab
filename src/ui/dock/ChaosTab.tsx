import { Bomb, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { getComponent } from '../../catalog';
import { FAILURES, failuresForRole } from '../../engine/failures';
import { DEFAULT_REGION, regionOf } from '../../engine/regions';
import { useDesign } from '../../state/designStore';
import { useSim } from '../../state/simStore';
import { Button, NumberField, SectionTitle, Select } from '../common';

export function ChaosTab() {
  const design = useDesign((s) => s.design);
  const failures = useSim((s) => s.failures);
  const t = useSim((s) => s.frame?.t ?? 0);
  const { inject, clearFailure, clearFailures } = useSim.getState();
  const [target, setTarget] = useState<string>('');
  const node = design.nodes.find((n) => n.id === target) ?? design.nodes.find((n) => getComponent(n.kind).role !== 'client') ?? design.nodes[0];
  const role = node ? getComponent(node.kind).role : 'compute';
  const options = useMemo(() => failuresForRole(role), [role]);
  const [kind, setKind] = useState('node_down');
  const def = FAILURES[kind] && options.includes(FAILURES[kind]) ? FAILURES[kind] : options[0];
  const [params, setParams] = useState<Record<string, number>>({});
  const [duration, setDuration] = useState(def?.defaultDurationSec ?? 60);
  useEffect(() => {
    if (def) {
      setParams(Object.fromEntries(def.params.map((p) => [p.key, p.default])));
      setDuration(def.defaultDurationSec);
    }
  }, [def]);
  // Regions that actually hold regional components: a region outage is offered once there are two.
  const regions = Array.from(new Set(design.nodes.filter((n) => !['client', 'dns', 'cdn', 'external'].includes(getComponent(n.kind).role)).map((n) => regionOf(n))));
  const [region, setRegion] = useState(DEFAULT_REGION as string);
  const label = (id: string) => {
    const n = design.nodes.find((x) => x.id === id);
    return n ? (n.label ?? getComponent(n.kind).label) : id;
  };
  if (!node) return <div className="p-3 text-sm text-ink-400">Add components first.</div>;
  return (
    <div className="grid h-full grid-cols-[1.1fr_1fr] gap-4 overflow-y-auto p-3">
      <div>
        <SectionTitle>Break something on purpose</SectionTitle>
        <div className="grid grid-cols-2 gap-2">
          <Select label="Target" value={node.id} onChange={setTarget} options={design.nodes.map((n) => ({ value: n.id, label: label(n.id) }))} />
          <Select label="Failure" value={def?.kind ?? ''} onChange={setKind} options={options.map((f) => ({ value: f.kind, label: f.label }))} />
        </div>
        {def && <p className="my-1 text-[12px] text-ink-400">{def.description}</p>}
        <div className="grid grid-cols-3 gap-2">
          {def?.params.map((p) => (
            <NumberField key={p.key} label={p.label} value={params[p.key] ?? p.default} min={p.min} max={p.max} step={p.step} onChange={(v) => setParams({ ...params, [p.key]: v })} />
          ))}
          <NumberField label="Duration s (0 = until cleared)" value={duration} min={0} max={3600} onChange={setDuration} />
        </div>
        <Button variant="danger" className="mt-2" disabled={!def} onClick={() => def && inject(def.kind, node.id, params, duration)}>
          <Bomb size={14} /> Inject failure
        </Button>
        {regions.length > 1 && (
          <div className="mt-3 flex items-end gap-2 border-t border-ink-700 pt-2">
            <div className="w-40">
              <Select label="Region outage" value={regions.includes(region) ? region : regions[0]} onChange={setRegion} options={regions.map((r) => ({ value: r, label: r }))} />
            </div>
            <Button variant="danger" className="mb-1" onClick={() => inject('region_outage', regions.includes(region) ? region : regions[0], {}, duration)}>
              <Bomb size={14} /> Take the region down
            </Button>
          </div>
        )}
      </div>
      <div>
        <SectionTitle right={failures.length ? <button className="text-[11px] text-sky-300 hover:underline" onClick={clearFailures}>Clear all</button> : null}>Active failures</SectionTitle>
        {failures.length === 0 && <p className="text-[12px] text-ink-400">None. Ask yourself: what happens if each component dies? Then test it.</p>}
        {failures.map((f) => (
          <div key={f.id} className="mb-1 flex items-center justify-between rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[12px]">
            <span>
              <b className="text-red-200">{FAILURES[f.kind]?.label ?? f.kind}</b> {FAILURES[f.kind]?.regional ? 'in' : 'on'} {label(f.target)}
              <span className="ml-2 text-ink-400">
                {f.durationSec > 0 ? `${Math.max(0, Math.round(f.startedAt + f.durationSec - t))}s left` : 'until cleared'}
              </span>
            </span>
            <button className="text-ink-300 hover:text-white" onClick={() => clearFailure(f.id)} title="Clear">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
