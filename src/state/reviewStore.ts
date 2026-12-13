import { create } from 'zustand';
import { REVIEWABLE } from '../learn/questions';
import { dayNumber, dueConcepts, grade, syncCards, type CardState, type Cards } from '../learn/schedule';
import { store } from '../persistence/storage';
import { useProgress } from './progressStore';

const KEY = 'al.review';

/** Today's day number in the player's local time zone. */
export const today = () => dayNumber(Date.now(), new Date().getTimezoneOffset());

function load(): Cards {
  const raw = store.get<unknown>(KEY, {});
  const cards: Cards = {};
  if (typeof raw !== 'object' || raw === null) return cards;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'object' || v === null) continue;
    const c = v as Partial<CardState>;
    const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    cards[k] = { box: Math.max(0, Math.min(5, Math.round(n(c.box)))), due: n(c.due), reviews: n(c.reviews), correct: n(c.correct), lastDay: typeof c.lastDay === 'number' ? c.lastDay : undefined };
  }
  return cards;
}

interface ReviewState {
  cards: Cards;
  /** Adds cards for concepts earned since the last sync. */
  sync: () => void;
  answer: (concept: string, correct: boolean) => void;
}

/** Spaced-repetition state for earned concepts (see learn/schedule.ts), kept in localStorage. */
export const useReview = create<ReviewState>((set, get) => ({
  cards: load(),
  sync() {
    const cards = syncCards(get().cards, useProgress.getState().concepts, REVIEWABLE, today());
    if (cards !== get().cards) {
      set({ cards });
      store.set(KEY, cards);
    }
  },
  answer(concept, correct) {
    const card = get().cards[concept];
    if (!card) return;
    const cards = { ...get().cards, [concept]: grade(card, correct, today()) };
    set({ cards });
    store.set(KEY, cards);
  },
}));

/** Concepts due for review today. */
export const useDueConcepts = () => {
  const cards = useReview((s) => s.cards);
  return dueConcepts(cards, today());
};
