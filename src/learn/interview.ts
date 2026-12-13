/**
 * Interview mode: a 45-minute clock, a suggested time per phase, and what a strong candidate says
 * out loud at each step. Pure data and arithmetic; the clock itself lives in gameStore.
 */

export type InterviewPhase = 'brief' | 'clarify' | 'estimate' | 'design' | 'review';

export const INTERVIEW_MINUTES = 45;

/** Suggested minutes per phase in a 45-minute system design interview. */
export const PHASE_BUDGET_MIN: Record<InterviewPhase, number> = { brief: 2, clarify: 6, estimate: 5, design: 25, review: 7 };

export const PHASE_NAME: Record<InterviewPhase, string> = { brief: 'Brief', clarify: 'Clarify', estimate: 'Estimate', design: 'Design & Run', review: 'Review' };

/** What to say out loud in each phase. Interviewers score your reasoning, not only the diagram. */
export const TALK_PROMPTS: Record<InterviewPhase, string[]> = {
  brief: [
    'Restate the problem in your own words: who uses it and what is the core action?',
    'Name the two or three features you will design for, and say what you are leaving out.',
    'Say that you will clarify scale and constraints before choosing any technology.',
  ],
  clarify: [
    'Ask about scale first: users, requests per day, read/write ratio, peak vs average.',
    'Ask for the latency and availability targets, and what "down" costs the business.',
    'Ask about constraints: budget, data size, consistency needs, regions.',
    'Summarise what you learned in one sentence before moving on.',
  ],
  estimate: [
    'Convert daily numbers to per-second: divide by ~86,400 (or ~100K for quick maths).',
    'Multiply by the peak factor; size for the peak, not the average.',
    'Estimate storage per year and the hot set that must fit in a cache.',
    'Say which number will drive the design ("40K reads/s means one database is not enough").',
  ],
  design: [
    'Start with the simplest design that works for one user, then scale the bottleneck.',
    'Walk one request through the diagram, hop by hop.',
    'For each component, say why it is there and what it costs you (the trade-off).',
    'Name the single points of failure and how you remove them.',
    'Say what you would monitor and what would page you.',
  ],
  review: [
    'Say what broke first and why, with the number that shows it.',
    'Propose the next improvement and its trade-off.',
    'Say what you would do differently with 10× the traffic or half the budget.',
  ],
};

export type PhaseTimes = Partial<Record<InterviewPhase, number>>;

export interface InterviewSummaryRow {
  phase: InterviewPhase;
  name: string;
  spentMs: number;
  budgetMs: number;
  over: boolean;
}

/** Time per phase against the suggested budget, in phase order. */
export function interviewSummary(times: PhaseTimes): { rows: InterviewSummaryRow[]; totalMs: number; overall: 'on-time' | 'over' } {
  const phases = Object.keys(PHASE_BUDGET_MIN) as InterviewPhase[];
  const rows = phases.map((phase) => {
    const spentMs = times[phase] ?? 0;
    const budgetMs = PHASE_BUDGET_MIN[phase] * 60_000;
    return { phase, name: PHASE_NAME[phase], spentMs, budgetMs, over: spentMs > budgetMs * 1.25 };
  });
  const totalMs = rows.reduce((a, r) => a + r.spentMs, 0);
  return { rows, totalMs, overall: totalMs > INTERVIEW_MINUTES * 60_000 ? 'over' : 'on-time' };
}

/** "12:05" from milliseconds. */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
