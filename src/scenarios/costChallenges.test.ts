import { getComponent } from '../catalog';
import { evaluate } from '../engine/evaluate';
import { COST_CHALLENGES } from './costChallenges';
import { getScenario } from './index';

const failed = (r: ReturnType<typeof evaluate>) => r.checks.filter((c) => !c.pass).map((c) => c.id);

describe.each(COST_CHALLENGES.map((c) => [c.id, c] as const))('%s', (id, c) => {
  const s = getScenario(id)!;
  test('resolves by id and keeps its base scenario\'s brief', () => {
    expect(s.id).toBe(id);
    expect(getScenario(c.baseScenarioId)!.peakRps).toBe(s.peakRps);
    expect(s.requirements.budget).toBeLessThan(getScenario(c.baseScenarioId)!.requirements.budget + 1);
  });
  test('the starting design fails only on budget, at about the quoted cost', () => {
    const r = evaluate(s.starter, s, getComponent, { capacitySearch: false });
    expect(failed(r)).toEqual(['budget']);
    expect(s.brief).toContain(`$${Math.round(r.cost / 100) * 100}`.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
  });
  test('the reference passes under the tight budget', () => {
    const r = evaluate(s.referenceSolution, s, getComponent, { capacitySearch: false });
    expect(failed(r)).toEqual([]);
    expect(r.cost / s.requirements.budget).toBeGreaterThan(0.75);
  });
  test('the over-cut design fails on something other than cost', () => {
    const a = s.solution!.alternatives.find((x) => x.id === 'overcut')!;
    const r = evaluate(a.design!, s, getComponent, { capacitySearch: false });
    expect(failed(r).filter((x) => x !== 'budget').length).toBeGreaterThan(0);
  });
});
