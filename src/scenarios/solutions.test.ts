import { getComponent } from '../catalog';
import { evaluate } from '../engine/evaluate';
import { getScenario, SCENARIOS } from './index';
import { generatedId, DIFFICULTIES } from './generator';
import { getSolution } from './solutions';

const generated = DIFFICULTIES.flatMap((d) => [1, 2, 3, 4, 5, 6].map((seed) => generatedId(seed, d)));
const withGuide = [...SCENARIOS.map((s) => s.id), ...generated].map((id) => getScenario(id)!).filter((s) => getSolution(s));

describe.each(withGuide.map((s) => [s.id, s] as const))('%s solution guide', (_id, s) => {
  const g = getSolution(s)!;
  test('explains every reference node and nothing else', () => {
    const ids = s.referenceSolution.nodes.filter((n) => n.kind !== 'client').map((n) => n.id);
    expect(Object.keys(g.nodeNotes).sort()).toEqual([...ids].sort());
    expect(g.walkthrough.length).toBeGreaterThanOrEqual(3);
    expect(g.alternatives.length).toBeGreaterThanOrEqual(2);
    expect(g.facts.length).toBeGreaterThanOrEqual(2);
  });
  test.each(g.alternatives.filter((a) => a.design && a.expect).map((a) => [a.id, a] as const))('alternative %s behaves as described', (_a, a) => {
    for (const e of a.design!.edges) {
      const src = a.design!.nodes.find((n) => n.id === e.source)!;
      const dst = a.design!.nodes.find((n) => n.id === e.target)!;
      expect(getComponent(src.kind).connectsTo, `${e.id}`).toContain(getComponent(dst.kind).role);
    }
    const r = evaluate(a.design!, s, getComponent, { capacitySearch: false });
    expect({ passed: r.passed, failed: r.checks.filter((c) => !c.pass).map((c) => `${c.id}=${c.actual}`) }).toMatchObject({ passed: a.expect === 'pass' });
  });
});
