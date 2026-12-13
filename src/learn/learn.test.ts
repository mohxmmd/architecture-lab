import { SCENARIOS } from '../scenarios';
import { fmtClock, interviewSummary } from './interview';
import { QUESTIONS, questionsFor, REVIEWABLE } from './questions';
import { dueConcepts, grade, INTERVALS, MAX_BOX, mastery, nextDue, pickIndex, syncCards, type Cards } from './schedule';
import { optionOrder } from './shuffle';

describe('spaced repetition', () => {
  const today = 20_000;
  test('earned concepts with questions get a card due today; others are ignored', () => {
    const cards = syncCards({}, ['caching', 'not-a-concept'], REVIEWABLE, today);
    expect(Object.keys(cards)).toEqual(['caching']);
    expect(cards.caching).toEqual({ box: 0, due: today, reviews: 0, correct: 0 });
    expect(syncCards(cards, ['caching'], REVIEWABLE, today + 5)).toBe(cards);
  });
  test('a right answer moves up a box and waits longer; a wrong one resets to tomorrow', () => {
    let c = syncCards({}, ['caching'], REVIEWABLE, today).caching;
    c = grade(c, true, today);
    expect(c).toMatchObject({ box: 1, due: today + INTERVALS[1], reviews: 1, correct: 1 });
    c = grade(c, true, c.due);
    expect(c.box).toBe(2);
    c = grade(c, false, c.due);
    expect(c).toMatchObject({ box: 0, reviews: 3, correct: 2 });
    expect(c.due).toBe(c.lastDay! + INTERVALS[0]);
  });
  test('boxes cap at the top', () => {
    let c = { box: MAX_BOX, due: today, reviews: 9, correct: 9 };
    c = grade(c, true, today);
    expect(c.box).toBe(MAX_BOX);
    expect(c.due).toBe(today + INTERVALS[MAX_BOX]);
  });
  test('due concepts come most overdue first, then weakest', () => {
    const cards: Cards = {
      a: { box: 4, due: today - 1, reviews: 3, correct: 3 },
      b: { box: 0, due: today, reviews: 1, correct: 0 },
      c: { box: 1, due: today - 1, reviews: 1, correct: 1 },
      d: { box: 2, due: today + 2, reviews: 2, correct: 2 },
    };
    expect(dueConcepts(cards, today)).toEqual(['c', 'a', 'b']);
    expect(nextDue(cards)).toBe(today - 1);
    expect(nextDue({})).toBeNull();
    expect(mastery(cards)).toBe(0.25);
  });
  test('question choice rotates with reviews', () => {
    expect(pickIndex(undefined, 3)).toBe(0);
    expect(pickIndex({ box: 0, due: 0, reviews: 4, correct: 0 }, 3)).toBe(1);
    expect(pickIndex(undefined, 0)).toBe(-1);
  });
});

describe('question bank', () => {
  test('every concept a scenario awards has at least two questions', () => {
    const missing = [...new Set(SCENARIOS.flatMap((s) => s.concepts))].filter((c) => questionsFor(c).length < 2);
    expect(missing).toEqual([]);
  });
  test('questions are well formed', () => {
    const ids = new Set<string>();
    for (const q of QUESTIONS) {
      expect(ids.has(q.id), q.id).toBe(false);
      ids.add(q.id);
      expect(q.options.length, q.id).toBeGreaterThanOrEqual(3);
      expect(q.answer, q.id).toBeGreaterThanOrEqual(0);
      expect(q.answer, q.id).toBeLessThan(q.options.length);
      expect(new Set(q.options).size, q.id).toBe(q.options.length);
      expect(q.why.length, q.id).toBeGreaterThan(60);
    }
  });
  test('option order is a deterministic permutation that varies between attempts', () => {
    const a = optionOrder('cache-1', 0, 4);
    expect([...a].sort()).toEqual([0, 1, 2, 3]);
    expect(optionOrder('cache-1', 0, 4)).toEqual(a);
    const positions = new Set(QUESTIONS.map((q) => optionOrder(q.id, 0, q.options.length).indexOf(q.answer)));
    expect(positions.size).toBeGreaterThanOrEqual(3);
  });
});

describe('interview mode', () => {
  test('summary compares time per phase with the suggested budget', () => {
    const s = interviewSummary({ brief: 60_000, clarify: 10 * 60_000, design: 20 * 60_000 });
    expect(s.rows.find((r) => r.phase === 'clarify')!.over).toBe(true);
    expect(s.rows.find((r) => r.phase === 'design')!.over).toBe(false);
    expect(s.totalMs).toBe(31 * 60_000);
    expect(s.overall).toBe('on-time');
    expect(fmtClock(65_000)).toBe('1:05');
  });
});
