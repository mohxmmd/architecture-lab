import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { memo } from 'react';
import { useSim } from '../../state/simStore';
import { fmtRps } from '../common';

export type TrafficEdgeData = { edgeId: string };

function TrafficEdgeImpl({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: EdgeProps & { data?: TrafficEdgeData }) {
  const em = useSim((s) => (data ? s.frame?.edges[data.edgeId] : undefined));
  const running = useSim((s) => s.running);
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const rps = em?.rps ?? 0;
  const err = em?.errorRate ?? 0;
  const open = em?.breaker === 'open';
  const color = open ? '#f87171' : err > 0.05 ? '#f87171' : err > 0.01 ? '#fbbf24' : rps > 0 ? '#38bdf8' : '#3a4660';
  const width = rps > 0 ? Math.min(5, 1.2 + Math.log10(rps + 1) * 0.6) : 1.2;
  const dots = rps > 0 ? Math.min(6, Math.max(1, Math.round(Math.log10(rps + 1)))) : 0;
  const dur = 1.8;
  return (
    <>
      <BaseEdge id={id} path={path} style={{ stroke: selected ? '#e6eaf2' : color, strokeWidth: width, strokeOpacity: rps > 0 ? 0.55 : 0.6, strokeDasharray: open ? '6 5' : undefined }} />
      {running &&
        Array.from({ length: dots }).map((_, i) => (
          <circle key={i} r={2.6} fill={color}>
            <animateMotion dur={`${dur}s`} repeatCount="indefinite" begin={`${(i * dur) / dots}s`} path={path} />
          </circle>
        ))}
      {(rps > 0 || open) && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-none absolute rounded bg-ink-900/90 px-1.5 py-0.5 font-mono text-[10px] text-ink-200 ring-1 ring-ink-600"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {open ? 'breaker OPEN' : `${fmtRps(rps)}/s`}
            {em && em.retryRps > 1 && <span className="ml-1 text-amber-300">+{fmtRps(em.retryRps)} retry</span>}
            {err > 0.01 && !open && <span className="ml-1 text-red-300">{Math.round(err * 100)}% err</span>}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const TrafficEdge = memo(TrafficEdgeImpl);
