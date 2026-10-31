import { getComponent } from '../catalog';
import { evaluate } from '../engine/evaluate';
import { getScenario, SCENARIOS, STUDY_PATH } from './index';

const summary = (r: ReturnType<typeof evaluate>) =>
  r.checks.map((c) => `${c.pass ? '✓' : '✗'} ${c.id}=${c.actual}`).join('  ') + `  maxRPS=${Math.round(r.maxSustainableRps)} bottleneck=${r.bottleneck?.label ?? '-'}:${r.bottleneck?.resource ?? ''} inc=${r.incidentBottleneck?.label ?? '-'}`;

describe.each(SCENARIOS.map((s) => [s.id, s] as const))('%s', (_id, s) => {
  test('naive solution fails its requirements', () => {
    const r = evaluate(s.naiveSolution, s, getComponent, { capacitySearch: false });
    if (process.env.VERBOSE) console.log(`[${s.id}] NAIVE  `, summary(r));
    expect(r.passed).toBe(false);
  });
  test('reference solution passes its requirements', () => {
    const r = evaluate(s.referenceSolution, s, getComponent, { capacitySearch: !!process.env.VERBOSE });
    if (process.env.VERBOSE) console.log(`[${s.id}] REF    `, summary(r));
    expect(r.checks.filter((c) => !c.pass).map((c) => `${c.id}: ${c.actual} (target ${c.target})`)).toEqual([]);
  });
  test('scenario data is consistent', () => {
    const legit = s.types.filter((t) => !t.malicious).reduce((a, t) => a + t.share, 0);
    expect(Math.abs(legit - 1)).toBeLessThan(0.011);
    expect(s.clarify.questions.filter((q) => q.quality === 'critical').length).toBeGreaterThanOrEqual(3);
    expect(s.incident.diagnosis.filter((d) => d.correct).length).toBe(1);
  });
});

describe('study path', () => {
  test('covers every scenario once, guided lessons first', () => {
    expect(new Set(STUDY_PATH).size).toBe(STUDY_PATH.length);
    expect([...STUDY_PATH].sort()).toEqual(SCENARIOS.map((s) => s.id).sort());
    const firstInterview = STUDY_PATH.findIndex((id) => !getScenario(id)!.guide);
    expect(STUDY_PATH.slice(firstInterview).every((id) => !getScenario(id)!.guide)).toBe(true);
    const tiers = STUDY_PATH.slice(firstInterview).map((id) => getScenario(id)!.tier);
    expect(tiers).toEqual([...tiers].sort((a, b) => a - b));
  });
  test.each(SCENARIOS.filter((s) => s.guide).map((s) => [s.id, s] as const))('%s introduces components with a briefing', (_id, s) => {
    for (const kind of s.guide!.components) expect(getComponent(kind).learn, kind).toBeDefined();
  });
});
