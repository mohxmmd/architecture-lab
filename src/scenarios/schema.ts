import type { EvalSpec, IncidentSpec } from '../engine/evaluate';
import type { Design } from '../engine/types';

export type Tier = 1 | 2 | 3 | 4;

export const TIER_LABEL: Record<Tier, string> = {
  1: 'Fundamentals',
  2: 'Scaling',
  3: 'Distributed systems',
  4: 'Large scale / Staff',
};

export interface ClarifyQuestion {
  id: string;
  q: string;
  quality: 'critical' | 'useful' | 'irrelevant';
  answer: string;
}

export interface EstimationItem {
  id: string;
  label: string;
  unit: string;
  truth: number;
  steps: string[];
}

export interface DiagnosisOption {
  id: string;
  text: string;
  correct: boolean;
  feedback: string;
}

export interface ScenarioIncident extends IncidentSpec {
  title: string;
  /** Recent deploys / config changes shown in the investigation panel. */
  changes: { atSec: number; text: string }[];
  rootCause: string;
  diagnosis: DiagnosisOption[];
}

export interface Teaching {
  whatHappened: string;
  why: string;
  signals: string[];
  fixes: { fix: string; tradeoff: string }[];
  seniorView: string;
}

/** Study-path lessons: a short contract-first briefing instead of the interview loop. */
export interface LessonGuide {
  /** The one sentence the player should leave with. */
  insight: string;
  /** Component kinds introduced in this lesson ("Meet your components", recommended in the library). */
  components: string[];
}

/**
 * Another way to build the same system, shown with the reference solution after the review.
 * With a `design`, the review page runs it so the player sees its real numbers.
 */
export interface AlternativeDesign {
  id: string;
  title: string;
  /** The idea in one or two sentences. */
  idea: string;
  design?: Design;
  /** What the simulation shows for `design`. `solutions.test.ts` keeps the text honest. */
  expect?: 'pass' | 'fail';
  pros: string[];
  cons: string[];
  /** When a real team would pick this design. */
  whenToChoose: string;
}

export interface Fact {
  text: string;
  /** Where it comes from (an engineering blog, paper or price list), so the player can read more. */
  source?: string;
}

/** The answer key: why the reference design looks the way it does, and the other ways to build it. */
export interface SolutionGuide {
  /** How the reference follows from the numbers, one step per entry. */
  walkthrough: string[];
  /** Why each reference node is there and sized as it is, keyed by node id. */
  nodeNotes: Record<string, string>;
  alternatives: AlternativeDesign[];
  /** Real systems, incidents and numbers related to this problem. */
  facts: Fact[];
}

export interface Scenario extends EvalSpec {
  id: string;
  tier: Tier;
  title: string;
  tagline: string;
  /** Deliberately vague opening prompt. */
  brief: string;
  concepts: string[];
  clarify: { maxAsks: number; questions: ClarifyQuestion[] };
  estimation: EstimationItem[];
  /** Pre-placed nodes (clients, external providers). */
  starter: Design;
  incident: ScenarioIncident;
  teaching: Teaching;
  hints: string[];
  naiveSolution: Design;
  referenceSolution: Design;
  guide?: LessonGuide;
  /** Generated scenarios carry their guide; hand-written ones are registered in `solutions/index.ts`. */
  solution?: SolutionGuide;
}

/** Standard 3-minute timeline: ramp to peak, hold (incident lands mid-run), taper. */
export const STANDARD_TIMELINE: Scenario['timeline'] = {
  durationSec: 180,
  keyframes: [
    [0, 0.35],
    [20, 1],
    [160, 1],
    [180, 0.7],
  ],
};
