import { getComponent } from '../catalog';
import { evaluate } from '../engine/evaluate';
import { getScenario } from '../scenarios';
import { missionResult } from './result';
import { scoreDesign } from './score';

const run = (id: string, which: 'naiveSolution' | 'referenceSolution') => {
  const s = getScenario(id)!;
  const ev = evaluate(s[which], s, getComponent, { capacitySearch: false });
  return { s, ev, r: missionResult(s, ev, scoreDesign(s[which], s, ev)) };
};

describe('mission result', () => {
  test('a passing design earns stars and reports the budget it saved', () => {
    const { s, ev, r } = run('lesson-request-path', 'referenceSolution');
    expect(ev.passed).toBe(true);
    expect(r.stars).toBeGreaterThanOrEqual(1);
    expect(r.budget).toBe(s.requirements.budget);
    expect(r.saved).toBeCloseTo(s.requirements.budget - ev.cost, 6);
    expect(r.verdict).toMatch(/saving \$/);
  });
  test('a failing design earns no stars, even when it is cheap', () => {
    const { ev, r } = run('lesson-request-path', 'naiveSolution');
    expect(ev.passed).toBe(false);
    expect(r.stars).toBe(0);
    expect(r.verdict).toMatch(/cheap does not count/);
  });
  test('an over-budget design is told by how much', () => {
    const { r } = run('lesson-static-site', 'naiveSolution');
    expect(r.saved).toBeLessThan(0);
    expect(r.verdict).toMatch(/^Over budget by \$/);
  });
});
