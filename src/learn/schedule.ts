/**
 * Spaced repetition for earned concepts: Leitner boxes. A right answer moves a concept up one box
 * and pushes its next review further out; a wrong answer sends it back to box 0 for tomorrow.
 * Pure and deterministic: callers pass "today" as a day number.
 */

/** Days until the next review, by box. Box 0 is new or just missed. */
export const INTERVALS = [1, 2, 4, 8, 16, 32] as const;
export const MAX_BOX = INTERVALS.length - 1;
/** At most this many concepts per review session. */
export const SESSION_SIZE = 8;

export interface CardState {
  box: number;
  /** Day number the concept is next due (see `dayNumber`). */
  due: number;
  reviews: number;
  correct: number;
  lastDay?: number;
}

export type Cards = Record<string, CardState>;

const DAY_MS = 86_400_000;

/** Whole days since the epoch in local time, so "tomorrow" starts at local midnight. */
export const dayNumber = (ms: number, tzOffsetMin = 0): number => Math.floor((ms - tzOffsetMin * 60_000) / DAY_MS);

/** Adds a card, due today, for every earned concept that has questions and no card yet. */
export function syncCards(cards: Cards, earned: string[], reviewable: Set<string>, today: number): Cards {
  let next = cards;
  for (const c of earned) {
    if (!reviewable.has(c) || next[c]) continue;
    if (next === cards) next = { ...cards };
    next[c] = { box: 0, due: today, reviews: 0, correct: 0 };
  }
  return next;
}

/** Concepts due today or earlier: the most overdue first, then the weakest (lowest box). */
export function dueConcepts(cards: Cards, today: number): string[] {
  return Object.entries(cards)
    .filter(([, c]) => c.due <= today)
    .sort(([a, x], [b, y]) => x.due - y.due || x.box - y.box || a.localeCompare(b))
    .map(([k]) => k);
}

/** The next card state after an answer. */
export function grade(card: CardState, correct: boolean, today: number): CardState {
  const box = correct ? Math.min(MAX_BOX, card.box + 1) : 0;
  return { box, due: today + (correct ? INTERVALS[box] : INTERVALS[0]), reviews: card.reviews + 1, correct: card.correct + (correct ? 1 : 0), lastDay: today };
}

/** Which of a concept's questions to ask: rotates with the number of reviews so repeats are spread out. */
export const pickIndex = (card: CardState | undefined, count: number): number => (count <= 0 ? -1 : (card?.reviews ?? 0) % count);

/** The day the next concept becomes due, or null when there are no cards. */
export function nextDue(cards: Cards): number | null {
  const days = Object.values(cards).map((c) => c.due);
  return days.length ? Math.min(...days) : null;
}

/** Share of concepts in the top two boxes: "well remembered". */
export function mastery(cards: Cards): number {
  const all = Object.values(cards);
  return all.length ? all.filter((c) => c.box >= MAX_BOX - 1).length / all.length : 0;
}
