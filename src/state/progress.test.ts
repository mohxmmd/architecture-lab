import { budgetSaved, sanitizeProgress } from './progressStore';

describe('saved progress', () => {
  test('garbage in storage loads as empty progress', () => {
    for (const raw of [null, 'oops', 42, [], { scenarios: 'x', labs: [1], stats: null }]) {
      const p = sanitizeProgress(raw);
      expect(p.scenarios).toEqual({});
      expect(p.concepts).toEqual([]);
      expect(p.stats.systemsDesigned).toBe(0);
    }
  });
  test('valid entries survive, bad fields get defaults, stars are clamped', () => {
    const p = sanitizeProgress({
      scenarios: { a: { bestScore: 80, passed: true, attempts: 2, bestCost: 300, stars: 7, points: 120 }, b: 'nope', c: { passed: 'yes' } },
      labs: { raft: ['c1', 3, 'c2'] },
      concepts: ['caching', null],
    });
    expect(p.scenarios.a).toMatchObject({ bestScore: 80, passed: true, bestCost: 300, stars: 3, points: 120 });
    expect(p.scenarios.b).toBeUndefined();
    expect(p.scenarios.c).toMatchObject({ passed: false, bestScore: 0, stars: 0 });
    expect(p.labs.raft).toEqual(['c1', 'c2']);
    expect(p.concepts).toEqual(['caching']);
  });
  test('budget saved sums passed scenarios only', () => {
    const p = sanitizeProgress({ scenarios: { a: { passed: true, bestCost: 300 }, b: { passed: false, bestCost: 10 }, c: { passed: true, bestCost: 900 } } });
    expect(budgetSaved(p.scenarios, (id) => ({ a: 500, b: 500, c: 800 })[id])).toBe(200);
  });
});
