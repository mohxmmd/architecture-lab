import { getComponent } from '../catalog';
import { evaluate } from '../engine/evaluate';
import { DIFFICULTIES, FAMILIES, FAMILY_LABEL, generatedId, generateScenario, parseGeneratedId, randomChallengeId, type Family } from './generator';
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
    expect(parseGeneratedId('random-search-hard-12')).toEqual({ seed: 12, difficulty: 'hard', family: 'search' });
    expect(parseGeneratedId(generatedId(3, 'medium', 'jobs'))).toEqual({ seed: 3, difficulty: 'medium', family: 'jobs' });
    expect(getScenario('random-jobs-easy-4')!.id).toBe('random-jobs-easy-4');
  });

  it('names the family a seed already draws without changing its numbers', () => {
    for (const seed of seeds) {
      const implicit = generateScenario(seed);
      const family = FAMILIES.find((f) => implicit.title.includes(FAMILY_LABEL[f]))!;
      expect(generateScenario(seed, 'medium', family).peakRps).toBe(implicit.peakRps);
      expect(generateScenario(seed, 'medium', family).requirements).toEqual(implicit.requirements);
    }
  });

  it('rolls new challenges from every family', () => {
    const ids = Array.from({ length: 60 }, (_, i) => randomChallengeId(i + 1, 'medium'));
    for (const f of ['search', 'jobs', 'read', 'ingest', 'media']) expect(ids.some((id) => id.startsWith(`random-${f}-`))).toBe(true);
    expect(Array.from({ length: 60 }, (_, i) => randomChallengeId(i + 1, 'easy')).every((id) => !/random-(jobs|ingest)-/.test(id))).toBe(true);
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

  const familyCases = (['search', 'jobs'] as Family[]).flatMap((f) => DIFFICULTIES.flatMap((d) => [1, 2, 3, 4, 5, 6].map((seed) => [f, d, seed] as const)));
  test.each(familyCases)('%s %s seed %i: reference passes, naive fails', (family, difficulty, seed) => {
    const s = generateScenario(seed, difficulty, family);
    const ref = evaluate(s.referenceSolution, s, getComponent, { capacitySearch: false });
    expect(ref.checks.filter((c) => !c.pass).map((c) => `${c.id}: ${c.actual} (target ${c.target})`)).toEqual([]);
    expect(evaluate(s.naiveSolution, s, getComponent, { capacitySearch: false }).passed).toBe(false);
    const ids = s.referenceSolution.nodes.filter((n) => n.kind !== 'client').map((n) => n.id).sort();
    expect(Object.keys(s.solution!.nodeNotes).sort()).toEqual(ids);
  });
});
