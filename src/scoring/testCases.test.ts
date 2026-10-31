import { getComponent } from '../catalog';
import { evaluate } from '../engine/evaluate';
import { getScenario } from '../scenarios';
import { judgePrediction } from './result';
import { runTestCases, wiringHint } from './testCases';

const setup = (id: string, which: 'naiveSolution' | 'referenceSolution') => {
  const s = getScenario(id)!;
  const design = s[which];
  const ev = evaluate(design, s, getComponent, { capacitySearch: false });
  return { s, design, ev };
};
const label = (id: string) => id;

describe('test cases', () => {
  test('a reference design passes both required cases; each case reports a measurement', () => {
    const { s, design, ev } = setup('lesson-cache', 'referenceSolution');
    const cases = runTestCases(design, s, ev);
    expect(cases.map((c) => c.id)).toEqual(['normal', 'incident', 'surge', 'failure']);
    expect(cases.filter((c) => c.required).every((c) => c.pass)).toBe(true);
    for (const c of cases) expect(c.measured).toMatch(/success · p99/);
    expect(cases.find((c) => c.id === 'failure')!.title).toMatch(/Redis/);
  });
  test('a failing design fails the incident case and says why', () => {
    const { s, design, ev } = setup('lesson-request-path', 'naiveSolution');
    const incident = runTestCases(design, s, ev).find((c) => c.id === 'incident')!;
    expect(incident.pass).toBe(false);
    expect(incident.why).toMatch(/Availability/);
  });
  test('the normal-load case passes when only the incident breaks the design', () => {
    const { s, design, ev } = setup('lesson-request-path', 'naiveSolution');
    expect(runTestCases(design, s, ev).find((c) => c.id === 'normal')!.pass).toBe(true);
  });
});

describe('prediction', () => {
  test('"it holds" is right for a passing design', () => {
    const { ev } = setup('lesson-request-path', 'referenceSolution');
    expect(judgePrediction('none', ev, label).correct).toBe(true);
    expect(judgePrediction('app', ev, label).correct).toBe(false);
  });
  test('naming the saturated component is right for a failing design', () => {
    const { ev } = setup('lesson-load-balancer', 'naiveSolution');
    const o = judgePrediction('app', ev, label);
    expect(o.actual).toBe('app');
    expect(o.correct).toBe(true);
    expect(judgePrediction('db', ev, label).explanation).toMatch(/but app broke first/);
  });
});

describe('wiring', () => {
  test('components that traffic cannot reach are named', () => {
    const s = getScenario('lesson-request-path')!;
    const design = structuredClone(s.referenceSolution);
    expect(wiringHint(design)).toBe('');
    design.edges = design.edges.filter((e) => e.target !== 'db');
    expect(wiringHint(design)).toMatch(/^PostgreSQL is not connected/);
    design.edges = [];
    expect(wiringHint(design)).toMatch(/^App Server, PostgreSQL are not connected/);
  });
});
