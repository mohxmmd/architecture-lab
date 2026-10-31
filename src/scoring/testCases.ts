import { getComponent } from '../catalog';
import { evaluate, fmtPct, resolveTarget, type EvalSpec, type EvaluationResult } from '../engine/evaluate';
import type { Design } from '../engine/types';
import type { Scenario } from '../scenarios/schema';

/**
 * Named test cases, judged like a practice problem's test suite. The two required cases are the
 * scenario's own requirements, split into "normal day" and "with the incident". The two stress
 * cases go beyond the brief (a 2× surge, a component dying) and are a bonus: a design passes them
 * when it degrades gracefully, keeping at least 99% of requests successful.
 */
export interface TestCase {
  id: 'normal' | 'incident' | 'surge' | 'failure';
  title: string;
  description: string;
  required: boolean;
  pass: boolean;
  /** What was measured, e.g. "99.98% success · p99 84 ms". */
  measured: string;
  /** Why it failed (the limiting component), when it did. */
  why?: string;
}

const GRACEFUL = 0.99;

const labelOf = (design: Design, id: string) => {
  const n = design.nodes.find((x) => x.id === id);
  return n ? (n.label ?? getComponent(n.kind).label) : id;
};

/** Components no request can reach: not wired, directly or through others, to the users. The classic first mistake. */
export function unreachable(design: Design): string[] {
  const reached = new Set(design.nodes.filter((n) => getComponent(n.kind).role === 'client').map((n) => n.id));
  const queue = [...reached];
  while (queue.length) {
    const id = queue.pop()!;
    for (const e of design.edges) if (e.source === id && !reached.has(e.target)) (reached.add(e.target), queue.push(e.target));
  }
  return design.nodes.filter((n) => !reached.has(n.id)).map((n) => labelOf(design, n.id));
}

/** A sentence telling the player to wire up the parts traffic never reaches, or '' when everything is connected. */
export function wiringHint(design: Design): string {
  const lost = unreachable(design);
  if (!lost.length) return '';
  return `${lost.join(', ')} ${lost.length === 1 ? 'is' : 'are'} not connected to the traffic path, so no request reaches ${lost.length === 1 ? 'it' : 'them'}. Drag from a node's right handle to the next node (Users → … → database).`;
}

const SURGE = 2;

const measured = (ev: EvaluationResult) => `${fmtPct(ev.availability, 2)} success · p99 ${Math.round(ev.p99Peak)} ms`;

/** The component a reviewer would pull the plug on: the cache, else the database, else the app tier. */
function failureTarget(design: Design): string | null {
  for (const sel of ['role:cache', 'role:db', 'role:compute']) {
    const id = resolveTarget(design, sel, getComponent);
    if (id) return id;
  }
  return null;
}

export function runTestCases(design: Design, s: Scenario, main: EvaluationResult): TestCase[] {
  const req = s.requirements;
  const wiring = wiringHint(design);
  const quick = { capacitySearch: false };
  const normal = evaluate(design, s, getComponent, { ...quick, withIncident: false });
  const normalPass = normal.availability >= req.availability && normal.p99Peak <= req.p99Ms;
  const failedChecks = main.checks.filter((c) => !c.pass);
  const cases: TestCase[] = [
    {
      id: 'normal',
      title: 'Normal load',
      description: `The day's traffic up to the ${Math.round(s.peakRps).toLocaleString('en-US')} req/s peak, everything healthy. Must meet availability and p99.`,
      required: true,
      pass: normalPass,
      measured: measured(normal),
      why: normalPass ? undefined : wiring || (normal.bottleneck?.explanation ?? 'Latency or errors exceed the target even without an incident.'),
    },
    {
      id: 'incident',
      title: `Incident: ${s.incident.title}`,
      description: 'The full run with the hidden incident. Must meet every requirement, including cost.',
      required: true,
      pass: main.passed,
      measured: measured(main),
      why: main.passed ? undefined : [wiring, failedChecks.map((c) => `${c.label} ${c.actual} (target ${c.target})`).join('; '), main.incidentBottleneck?.explanation].filter(Boolean).map((x) => x!.replace(/\.$/, '')).join('. ') + '.',
    },
  ];

  const stress = (id: 'surge' | 'failure', title: string, description: string, incident: NonNullable<EvalSpec['incident']>): TestCase => {
    const ev = evaluate(design, { ...s, incident }, getComponent, quick);
    const pass = ev.availability >= GRACEFUL;
    return { id, title, description, required: false, pass, measured: measured(ev), why: pass ? undefined : (ev.incidentBottleneck?.explanation ?? ev.bottleneck?.explanation) };
  };
  cases.push(
    stress('surge', `Traffic surge (${SURGE}× peak)`, `Twice the peak for 30 s, like a launch or a viral post. Bonus: keep ≥ ${fmtPct(GRACEFUL, 0)} of requests successful.`, {
      atSec: 70,
      durationSec: 30,
      failure: 'traffic_spike',
      target: 'role:client',
      params: { factor: SURGE },
    }),
  );
  const target = failureTarget(design);
  if (target) {
    const label = labelOf(design, target);
    cases.push(
      stress('failure', `Component failure: ${label}`, `One ${label} node dies for 40 s at peak. Bonus: keep ≥ ${fmtPct(GRACEFUL, 0)} of requests successful.`, {
        atSec: 70,
        durationSec: 40,
        failure: 'node_down',
        target,
      }),
    );
  }
  return cases;
}
