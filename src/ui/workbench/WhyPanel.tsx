import { AlertTriangle } from 'lucide-react';
import { getComponent } from '../../catalog';
import { adviceFor, explainNode } from '../../engine/analysis';
import { useDesign } from '../../state/designStore';
import { useHelp } from '../../state/helpStore';
import { useSim } from '../../state/simStore';
import { fmtNum, HEALTH_COLOR } from '../common';

const HEADLINE = {
  down: 'Why is it down?',
  failing: 'Why is it failing?',
  saturated: 'Why is it overloaded?',
  warning: 'Why is it busy?',
} as const;

/**
 * "Why is this red?": the limiting resource in plain words, demand against capacity, and the fix.
 * Shown at the top of the inspector while a component is busy, overloaded, failing or down.
 */
export function WhyPanel({ id }: { id: string }) {
  const node = useDesign((s) => s.design.nodes.find((n) => n.id === id));
  const metricsOn = useDesign((s) => s.design.platform.metrics);
  const m = useSim((s) => s.frame?.nodes[id]);
  if (!node || !m) return null;
  const def = getComponent(node.kind);
  if (def.role === 'client' || (!metricsOn && def.role !== 'external')) return null;
  const health = m.health;
  if (health === 'healthy' || health === 'recovering' || (m.inRps <= 0 && health !== 'down')) return null;
  const label = node.label ?? def.label;
  const res = m.resources.find((r) => r.name === m.limitingResource);
  const color = HEALTH_COLOR[health];

  // CPU-bound tiers with an instance count: how many instances would run at a comfortable 70%.
  let sizing: string | null = null;
  const configured = node.config.instances;
  if (res && /cpu/i.test(res.name) && res.capacity > 1 && typeof configured === 'number' && m.instances > 0) {
    const perInstance = res.capacity / m.instances;
    const need = Math.ceil(res.used / (perInstance * 0.7));
    if (need > m.instances)
      sizing = `It needs ${fmtNum(res.used)} units of work per second; one instance handles about ${fmtNum(perInstance)}. At a comfortable 70% that is about ${need} instances, and you have ${m.instances}${node.config.autoscale === true ? ` (autoscaling, up to ${node.config.maxInstances})` : ''}.`;
  }

  const meaning =
    health === 'down'
      ? 'Every request sent to it fails until it comes back. Anything you have only one of is a single point of failure.'
      : m.utilization >= 1
        ? 'Past 100% it cannot keep up: requests wait in a queue, slow down, then time out and fail.'
        : 'Above about 70% busy, waiting time grows quickly. A burst or a neighbour failing would push it over 100%.';
  const fix = health === 'down' ? 'Run more than one: more instances, a replica or a standby, behind health-checked failover.' : adviceFor(m.limitingResource, node.kind);

  return (
    <section className="rounded-lg border p-3" style={{ borderColor: `${color}55`, background: `${color}0d` }} aria-labelledby={`why-${id}`}>
      <h3 id={`why-${id}`} className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold" style={{ color }}>
        <AlertTriangle size={14} /> {HEADLINE[health]}
      </h3>
      <p className="mb-1.5 text-[12.5px] leading-snug text-ink-100">{explainNode(label, m)}</p>
      <p className="mb-1.5 text-[12px] leading-snug text-ink-300">{meaning}</p>
      {sizing && <p className="mb-1.5 text-[12px] leading-snug text-ink-200">{sizing}</p>}
      <p className="text-[12px] leading-snug text-ink-200">
        <span className="font-medium text-ink-100">Fix: </span>
        {fix}
      </p>
      <button onClick={() => useHelp.getState().openGuide('glossary', 'utilization')} className="mt-1.5 text-[11.5px] text-sky-300 hover:underline">
        What does "busy" mean? →
      </button>
    </section>
  );
}
