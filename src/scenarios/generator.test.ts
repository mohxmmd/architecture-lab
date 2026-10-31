import { getComponent } from '../catalog';
import { evaluate } from '../engine/evaluate';
import { DIFFICULTIES, generatedId, generateScenario, parseGeneratedId } from './generator';
import { getScenario } from './index';

const seeds = Array.from({ length: 12 }, (_, i) => i + 1);
const cases = DIFFICULTIES.flatMap((d) => seeds.map((seed) => [d, seed] as const));

describe('scenario generator', () => {
  it('is deterministic and reachable by id', () => {
    expect(generateScenario(5)).toBe(getScenario('random-5'));
    expect(JSON.stringify(generateScenario(7).requirements)).toBe(JSON.stringify(getScenario('random-7')!.requirements));
    expect(generateScenario(9, 'hard')).toBe(getScenario('random-hard-9'));
    expect(parseGeneratedId(generatedId(42, 'expert'))).toEqual({ seed: 42, difficulty: 'expert' });
    expect(parseGeneratedId('random-42')).toEqual({ seed: 42, difficulty: 'medium' });
    expect(parseGeneratedId('random-silly-42')).toBeNull();
  });

  it('gets harder with difficulty', () => {
    for (const seed of seeds) {
      const [easy, medium, hard, expert] = DIFFICULTIES.map((d) => generateScenario(seed, d));
      expect(easy.peakRps).toBeLessThan(medium.peakRps);
      expect(hard.peakRps).toBeGreaterThan(medium.peakRps);
      expect(expert.requirements.availability).toBeGreaterThanOrEqual(hard.requirements.availability);
      expect(easy.clarify.maxAsks).toBeGreaterThan(expert.clarify.maxAsks);
    }
  });

  test.each(cases)('%s seed %i: reference passes, naive fails', (difficulty, seed) => {
    const s = generateScenario(seed, difficulty);
    const ref = evaluate(s.referenceSolution, s, getComponent, { capacitySearch: false });
    if (process.env.VERBOSE) console.log(s.id, s.title, ref.checks.map((c) => `${c.pass ? '✓' : '✗'}${c.id}=${c.actual}`).join(' '));
    expect(ref.checks.filter((c) => !c.pass).map((c) => `${c.id}: ${c.actual} (target ${c.target})`)).toEqual([]);
    expect(evaluate(s.naiveSolution, s, getComponent, { capacitySearch: false }).passed).toBe(false);
  });
});
