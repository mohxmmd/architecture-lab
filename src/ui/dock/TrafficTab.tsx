import { PATTERN_PRESETS, TRAFFIC_PRESETS, type TrafficPattern } from '../../engine/traffic';
import { useGame } from '../../state/gameStore';
import { useSim } from '../../state/simStore';
import { Button, cx, fmtRps, NumberField, SectionTitle, Toggle } from '../common';

function Slider({ label, value, min, max, step, onChange, fmt }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt: (v: number) => string }) {
  return (
    <label className="block py-1">
      <div className="flex justify-between text-[12px]">
        <span className="text-ink-200">{label}</span>
        <span className="font-mono text-ink-300">{fmt(value)}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-sky-400" />
    </label>
  );
}

export function TrafficTab() {
  const mode = useSim((s) => s.mode);
  const traffic = useSim((s) => s.traffic);
  const scale = useSim((s) => s.scenarioScale);
  const setup = useSim((s) => s.setup);
  const { setTraffic, setScenarioScale, setMode } = useSim.getState();
  const view = useGame((s) => s.view);
  const sandbox = useGame((s) => s.sandbox);
  const updateSandbox = useGame((s) => s.updateSandbox);
  const scenario = setup?.scenario;
  const patternId = (p: TrafficPattern) => PATTERN_PRESETS.find((x) => x.pattern.kind === p.kind)?.id;

  return (
    <div className="grid h-full grid-cols-[1.2fr_1fr_1fr] gap-4 overflow-y-auto p-3">
      <div>
        {scenario && (
          <div className="mb-3 flex gap-1 rounded-lg bg-ink-900 p-1">
            {(['scenario', 'free'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={cx('flex-1 rounded-md px-3 py-1.5 text-[12.5px]', mode === m ? 'bg-ink-700 text-ink-100' : 'text-ink-400 hover:text-ink-200')}
              >
                {m === 'scenario' ? 'Scenario test (with hidden incident)' : 'Free run (choose any load)'}
              </button>
            ))}
          </div>
        )}
        {mode === 'scenario' && scenario ? (
          <>
            <SectionTitle>Scenario traffic profile</SectionTitle>
            <p className="mb-2 text-[12.5px] text-ink-300">
              Ramps to <b className="text-ink-100">{fmtRps(scenario.peakRps * scale)} req/s</b> peak, holds for ~{scenario.timeline.durationSec}s. Something will go wrong partway through.
            </p>
            <div className="mb-1 text-[11px] text-ink-400">What if traffic grows? Scale the whole profile:</div>
            <div className="flex flex-wrap gap-1">
              {[0.5, 1, 2, 5, 10, 100].map((k) => (
                <Button key={k} variant={scale === k ? 'primary' : 'subtle'} className="!px-2.5 !py-1 text-xs" onClick={() => setScenarioScale(k)}>
                  {k}×
                </Button>
              ))}
            </div>
          </>
        ) : (
          <>
            <SectionTitle>Load</SectionTitle>
            <div className="mb-2 flex flex-wrap gap-1">
              {TRAFFIC_PRESETS.map((p) => (
                <Button key={p.label} variant={traffic.baseRps === p.rps ? 'primary' : 'subtle'} className="!px-2.5 !py-1 font-mono text-xs" onClick={() => setTraffic({ ...traffic, baseRps: p.rps })}>
                  {p.label}
                </Button>
              ))}
            </div>
            <NumberField label="Custom base req/s" value={traffic.baseRps} min={1} max={1_000_000_000} onChange={(v) => setTraffic({ ...traffic, baseRps: v })} />
          </>
        )}
      </div>
      {mode === 'free' || !scenario ? (
        <div>
          <SectionTitle>Pattern</SectionTitle>
          <div className="space-y-1">
            {PATTERN_PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => setTraffic({ ...traffic, pattern: p.pattern })}
                className={cx(
                  'block w-full rounded-md border px-2.5 py-1.5 text-left',
                  patternId(traffic.pattern) === p.id ? 'border-sky-500/60 bg-sky-500/10' : 'border-ink-700 hover:bg-ink-800',
                )}
              >
                <span className="text-[12.5px] text-ink-100">{p.label}</span>
                <span className="ml-2 text-[11px] text-ink-400">{p.description}</span>
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-ink-500">Patterns start when you press Reset + Play.</p>
        </div>
      ) : (
        <div className="text-[12px] text-ink-400">
          <SectionTitle>How the test works</SectionTitle>
          <p className="mb-1">1. Traffic ramps to peak. Watch for saturation.</p>
          <p className="mb-1">2. A production incident happens. You will see symptoms, not causes.</p>
          <p className="mb-1">3. Investigate (dock → Investigate), diagnose, fix the design live.</p>
          <p>4. Submit for review to get scored on the full run.</p>
        </div>
      )}
      {view === 'sandbox' ? (
        <div>
          <SectionTitle>Request mix (sandbox)</SectionTitle>
          <Slider label="Reads vs writes" value={sandbox.readShare} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}% reads`} onChange={(v) => updateSandbox({ readShare: v })} />
          <Slider label="Static assets" value={sandbox.staticShare} min={0} max={0.9} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateSandbox({ staticShare: v })} />
          <Slider label="Response size" value={sandbox.respKB} min={0.5} max={500} step={0.5} fmt={(v) => `${v} KB`} onChange={(v) => updateSandbox({ respKB: v })} />
          <Slider label="Hot-key share" value={sandbox.hotKeyShare} min={0} max={0.9} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateSandbox({ hotKeyShare: v })} />
          <Slider label="Cache working set" value={sandbox.workingSetGB} min={1} max={512} step={1} fmt={(v) => `${v} GB`} onChange={(v) => updateSandbox({ workingSetGB: v })} />
          <Toggle label="Writes can be processed async" checked={sandbox.asyncWrites} onChange={(v) => updateSandbox({ asyncWrites: v })} />
          <Slider label="Search queries (of reads)" value={sandbox.searchShare} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => updateSandbox({ searchShare: v })} />
          <Toggle label="Writes take a distributed lock" help="Uses a coordination service, else Redis, else a row lock." checked={sandbox.writesNeedLock} onChange={(v) => updateSandbox({ writesNeedLock: v })} />
          <Toggle label="Writes need a unique id" help="Calls an ID generator if one is connected." checked={sandbox.writesNeedId} onChange={(v) => updateSandbox({ writesNeedId: v })} />
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="Budget $/mo" value={sandbox.budget} min={0} onChange={(v) => updateSandbox({ budget: v })} />
            <NumberField label="P99 target ms" value={sandbox.p99Target} min={1} onChange={(v) => updateSandbox({ p99Target: v })} />
          </div>
        </div>
      ) : (
        <div className="text-[12px] text-ink-400">
          <SectionTitle>Request mix</SectionTitle>
          {setup?.types
            .filter((t) => t.share > 0 && !t.malicious)
            .map((t) => (
              <div key={t.id} className="flex justify-between">
                <span className="text-ink-300">{t.label}</span>
                <span className="font-mono">
                  {Math.round(t.share * 100)}% · {t.respKB >= 100 ? `${Math.round(t.respKB)}KB` : `${t.respKB}KB`}
                </span>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
