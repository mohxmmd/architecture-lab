import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Lock } from 'lucide-react';
import { memo } from 'react';
import { getComponent } from '../../catalog';
import { cloudName } from '../../catalog/clouds';
import { DEFAULT_REGION, regionOf } from '../../engine/regions';
import { useDesign } from '../../state/designStore';
import { useSim } from '../../state/simStore';
import { cx, fmtMs, fmtNum, fmtRps, HEALTH_COLOR, ICONS, UtilBar } from '../common';
import { useCoach } from './NextStep';

export type ComponentNodeData = { nodeId: string };

function ComponentNodeImpl({ data, selected }: NodeProps & { data: ComponentNodeData }) {
  const node = useDesign((s) => s.design.nodes.find((n) => n.id === data.nodeId));
  const metricsOn = useDesign((s) => s.design.platform.metrics);
  const m = useSim((s) => s.frame?.nodes[data.nodeId]);
  const isBottleneck = useSim((s) => s.bottleneck?.nodeId === data.nodeId);
  const cloud = useDesign((s) => s.design.platform.cloud);
  const multiRegion = useDesign((s) => s.design.nodes.some((n) => n.region && n.region !== DEFAULT_REGION));
  const coach = useCoach();
  if (!node) return null;
  const def = getComponent(node.kind);
  const Icon = ICONS[def.icon] ?? ICONS.Server;
  const isClient = def.role === 'client';
  const visible = metricsOn || isClient || def.role === 'external';
  const health = m && visible ? m.health : undefined;
  const lag = m?.extra.lag;
  const hit = m?.extra.hitRatio;
  const troubled = !!health && health !== 'healthy' && health !== 'recovering' && !isClient && (m?.inRps ?? 0) + (health === 'down' ? 1 : 0) > 0;
  return (
    <div
      className={cx(
        'relative w-[200px] rounded-xl border bg-ink-850/95 shadow-lg backdrop-blur transition-colors',
        selected ? 'border-sky-400 ring-2 ring-sky-400/30' : 'border-ink-600',
        isBottleneck && visible && 'pulse-bad border-red-400',
      )}
    >
      {!isClient && (
        <Handle type="target" position={Position.Left} className={cx(coach.handleTargets.has(node.id) && '!border-sky-200 !bg-sky-400')}>
          {coach.handleTargets.has(node.id) && <Beacon />}
        </Handle>
      )}
      {def.connectsTo.length > 0 && (
        <Handle type="source" position={Position.Right} className={cx(coach.handleSources.has(node.id) && '!border-sky-200 !bg-sky-400')} title={coach.handleSources.has(node.id) ? 'Drag from here to the next component' : undefined}>
          {coach.handleSources.has(node.id) && <Beacon />}
        </Handle>
      )}
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: `${def.color}26`, color: def.color }}>
          <Icon size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 truncate text-[13px] font-semibold leading-tight text-ink-100">
            {node.label ?? def.label}
            {node.locked && <Lock size={10} className="text-ink-400" />}
          </div>
          <div className="truncate text-[10.5px] text-ink-400" title={cloudName(node.kind, cloud, def.label)}>
            {multiRegion && !['client', 'dns', 'cdn', 'external'].includes(def.role) && <span className="mr-1 rounded bg-violet-500/20 px-1 text-violet-200">{regionOf(node)}</span>}
            {cloud && cloud !== 'generic' ? cloudName(node.kind, cloud, def.label) : (def.summary?.(node.config) ?? def.label)}
          </div>
        </div>
        {health && <span className="h-2.5 w-2.5 shrink-0 rounded-full" title={health} style={{ background: HEALTH_COLOR[health] }} />}
      </div>
      <div className="px-2.5 pb-2 pt-1.5">
        {isClient ? (
          <div className="font-mono text-[11px] text-ink-300">{m ? `${fmtRps(m.inRps)} req/s` : 'idle'}</div>
        ) : visible && m ? (
          <>
            <div className="mb-1 flex items-center justify-between font-mono text-[10.5px] text-ink-300">
              <span className="truncate" title={m.limitingResource}>
                {m.inRps > 0 ? m.limitingResource : 'no traffic'}
              </span>
              <span className="ml-1 tabular-nums" style={{ color: m.utilization >= 1 ? '#f87171' : undefined }}>
                {m.utilization > 9.99 ? '999%+' : `${Math.round(m.utilization * 100)}%`}
              </span>
            </div>
            <UtilBar value={m.utilization} />
            <div className="mt-1 flex justify-between font-mono text-[10.5px] tabular-nums text-ink-400">
              <span>{fmtRps(m.inRps)}/s</span>
              {lag !== undefined && lag > 0 ? <span className="text-amber-300">lag {fmtNum(lag)}</span> : hit !== undefined && m.inRps > 0 ? <span>hit {Math.round(hit * 100)}%</span> : null}
              <span>{fmtMs(m.latencyMs)}</span>
            </div>
            {(m.errorRate > 0.01 || troubled) && (
              <div className="mt-1 flex items-center justify-between gap-2">
                <span className="font-mono text-[10.5px] text-red-300">{m.errorRate > 0.01 ? `${(m.errorRate * 100).toFixed(1)}% errors` : ''}</span>
                {troubled && (
                  <button
                    className="nodrag rounded-full border px-1.5 py-px text-[10px] font-medium hover:bg-ink-700"
                    style={{ color: HEALTH_COLOR[health!], borderColor: `${HEALTH_COLOR[health!]}66` }}
                    onClick={(e) => {
                      e.stopPropagation();
                      useDesign.getState().select({ type: 'node', id: node.id });
                    }}
                    title="Why is this component struggling? Opens the explanation on the right."
                  >
                    Why?
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="font-mono text-[10.5px] text-ink-500">{visible ? 'not running' : 'no metrics deployed'}</div>
        )}
      </div>
      {isBottleneck && visible && (
        <div className="absolute -top-2.5 right-2 rounded-full bg-red-500 px-2 py-0.5 text-[9px] font-bold tracking-wider text-white">BOTTLENECK</div>
      )}
      {health === 'down' && <div className="absolute -top-2.5 left-2 rounded-full bg-zinc-200 px-2 py-0.5 text-[9px] font-bold tracking-wider text-zinc-900">DOWN</div>}
    </div>
  );
}

export const ComponentNode = memo(ComponentNodeImpl);

/** A pulsing ring around a handle the guided lesson wants you to drag (static with reduced motion). */
function Beacon() {
  return <span className="pointer-events-none absolute -inset-1.5 rounded-full border-2 border-sky-400 motion-safe:animate-ping" aria-hidden />;
}
