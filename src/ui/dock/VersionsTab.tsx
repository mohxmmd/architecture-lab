import { Download, FolderOpen, Save, Trash2, Upload } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { getComponent } from '../../catalog';
import { evaluate } from '../../engine/evaluate';
import { diffDesigns } from '../../persistence/diff';
import { deleteVersion, exportDesign, importDesign, loadVersions, saveVersion, type SavedVersion, type VersionSummary } from '../../persistence/storage';
import { getScenario } from '../../scenarios';
import { scoreDesign } from '../../scoring/score';
import { useDesign } from '../../state/designStore';
import { scope, useGame } from '../../state/gameStore';
import { Button, fmtMs, fmtPct, fmtRps, fmtUsd, SectionTitle, Select } from '../common';

export function summarize(design: SavedVersion['design'], scenarioId: string | null): VersionSummary | undefined {
  const s = scenarioId ? getScenario(scenarioId) : undefined;
  if (!s) return undefined;
  const ev = evaluate(design, s, getComponent);
  const sc = scoreDesign(design, s, ev);
  return {
    passed: ev.passed,
    overall: sc.overall,
    availability: ev.availability,
    p99: ev.p99Peak,
    cost: ev.cost,
    maxRps: ev.maxSustainableRps,
    timeline: ev.timeline.map((p) => ({ t: p.t, rps: p.rps, goodput: p.goodput, errorRate: p.errorRate, p99: p.p99 })),
  };
}

export function VersionsTab() {
  const game = useGame();
  const sc = scope(game);
  const [versions, setVersions] = useState<SavedVersion[]>(() => loadVersions(sc));
  const [busy, setBusy] = useState(false);
  const [a, setA] = useState<string>('');
  const [b, setB] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const refresh = () => setVersions(loadVersions(sc));
  const va = versions.find((v) => v.id === a) ?? versions[versions.length - 2];
  const vb = versions.find((v) => v.id === b) ?? versions[versions.length - 1];
  const diff = useMemo(() => (va && vb && va !== vb ? diffDesigns(va.design, vb.design) : []), [va, vb]);

  const save = () => {
    setBusy(true);
    setTimeout(() => {
      const design = useDesign.getState().design;
      saveVersion(sc, structuredClone(design), summarize(design, game.view === 'scenario' ? game.scenarioId : null));
      refresh();
      setBusy(false);
    }, 30);
  };

  const chartData = useMemo(() => {
    if (!va?.summary || !vb?.summary) return [];
    return va.summary.timeline.map((p, i) => ({ t: p.t, aP99: p.p99, bP99: vb.summary!.timeline[i]?.p99, aErr: p.errorRate, bErr: vb.summary!.timeline[i]?.errorRate }));
  }, [va, vb]);

  return (
    <div className="grid h-full grid-cols-[340px_1fr] gap-4 overflow-hidden p-3">
      <div className="flex min-h-0 flex-col">
        <div className="mb-2 flex flex-wrap gap-1.5">
          <Button variant="primary" onClick={save} disabled={busy}>
            <Save size={14} /> {busy ? 'Evaluating…' : 'Save version'}
          </Button>
          <Button
            onClick={() => {
              const blob = new Blob([exportDesign(useDesign.getState().design)], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const el = document.createElement('a');
              el.href = url;
              el.download = `${sc}-design.json`;
              el.click();
              URL.revokeObjectURL(url);
            }}
          >
            <Download size={14} /> Export
          </Button>
          <Button onClick={() => fileRef.current?.click()}>
            <Upload size={14} /> Import
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                useDesign.getState().setDesign(importDesign(await f.text()), false);
                setError(null);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Import failed');
              }
              e.target.value = '';
            }}
          />
        </div>
        {error && <p className="mb-2 text-[12px] text-red-300">{error}</p>}
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {versions.length === 0 && <p className="text-[12px] text-ink-400">No saved versions. Save v1, change something, save v2, then compare what it bought you.</p>}
          {[...versions].reverse().map((v) => (
            <div key={v.id} className="rounded-md border border-ink-700 px-2 py-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold">
                  {v.name} <span className="text-[11px] font-normal text-ink-400">{new Date(v.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                </span>
                <span className="flex gap-1">
                  <button title="Load into canvas" className="text-ink-300 hover:text-white" onClick={() => useDesign.getState().setDesign(structuredClone(v.design), false)}>
                    <FolderOpen size={14} />
                  </button>
                  <button
                    title="Delete"
                    className="text-ink-300 hover:text-red-300"
                    onClick={() => {
                      deleteVersion(sc, v.id);
                      refresh();
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </span>
              </div>
              {v.summary && (
                <div className="font-mono text-[11px] text-ink-300">
                  <span className={v.summary.passed ? 'text-emerald-300' : 'text-red-300'}>{v.summary.passed ? 'PASS' : 'FAIL'}</span> · score {v.summary.overall} · p99 {fmtMs(v.summary.p99)} · {fmtPct(v.summary.availability, 2)} · {fmtUsd(v.summary.cost)}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="min-h-0 overflow-y-auto">
        <SectionTitle>Compare</SectionTitle>
        {versions.length < 2 ? (
          <p className="text-[12px] text-ink-400">Save at least two versions to compare them.</p>
        ) : (
          <div className="grid grid-cols-[1fr_1.3fr] gap-4">
            <div>
              <div className="grid grid-cols-2 gap-2">
                <Select label="A" value={va?.id ?? ''} onChange={setA} options={versions.map((v) => ({ value: v.id, label: v.name }))} />
                <Select label="B" value={vb?.id ?? ''} onChange={setB} options={versions.map((v) => ({ value: v.id, label: v.name }))} />
              </div>
              {va?.summary && vb?.summary && (
                <table className="mt-2 w-full font-mono text-[12px]">
                  <thead>
                    <tr className="text-left text-[10px] uppercase text-ink-400">
                      <th></th>
                      <th>{va.name}</th>
                      <th>{vb.name}</th>
                    </tr>
                  </thead>
                  <tbody className="text-ink-200">
                    <Row k="Score" a={va.summary.overall} b={vb.summary.overall} f={(x) => `${x}`} higher />
                    <Row k="P99" a={va.summary.p99} b={vb.summary.p99} f={fmtMs} />
                    <Row k="Availability" a={va.summary.availability} b={vb.summary.availability} f={(x) => fmtPct(x, 3)} higher />
                    <Row k="Cost/mo" a={va.summary.cost} b={vb.summary.cost} f={fmtUsd} />
                    <Row k="Max RPS" a={va.summary.maxRps} b={vb.summary.maxRps} f={fmtRps} higher />
                  </tbody>
                </table>
              )}
              <div className="mt-3 text-[11px] uppercase tracking-wider text-ink-400">What changed {va?.name} → {vb?.name}</div>
              <ul className="mt-1 space-y-0.5 font-mono text-[11.5px] text-ink-300">
                {diff.length ? diff.map((d) => <li key={d}>{d}</li>) : <li>No differences.</li>}
              </ul>
            </div>
            {chartData.length > 0 && (
              <div className="h-56">
                <div className="mb-1 text-[11px] text-ink-400">Replay: P99 over the scenario run (A dashed, B solid)</div>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData} margin={{ top: 4, right: 6, left: -12, bottom: 0 }}>
                    <CartesianGrid stroke="#1c2536" vertical={false} />
                    <XAxis dataKey="t" stroke="#66728c" fontSize={10} tickFormatter={(t) => `${Math.round(t)}s`} />
                    <YAxis stroke="#66728c" fontSize={10} tickFormatter={(v) => fmtMs(v)} scale="log" domain={['auto', 'auto']} allowDataOverflow />
                    <Tooltip contentStyle={{ background: '#0f1520', border: '1px solid #283247', fontSize: 11 }} formatter={(v) => fmtMs(Number(v))} />
                    <Line dataKey="aP99" name={`${va?.name} p99`} stroke="#94a3b8" strokeDasharray="4 3" dot={false} isAnimationActive={false} />
                    <Line dataKey="bP99" name={`${vb?.name} p99`} stroke="#38bdf8" dot={false} isAnimationActive={false} strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ k, a, b, f, higher }: { k: string; a: number; b: number; f: (x: number) => string; higher?: boolean }) {
  const better = higher ? b > a : b < a;
  const same = Math.abs(a - b) < 1e-9;
  return (
    <tr>
      <td className="text-ink-400">{k}</td>
      <td>{f(a)}</td>
      <td className={same ? '' : better ? 'text-emerald-300' : 'text-red-300'}>{f(b)}</td>
    </tr>
  );
}
