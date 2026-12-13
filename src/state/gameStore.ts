import { create } from 'zustand';
import type { EvaluationResult } from '../engine/evaluate';
import type { Design, RequestType } from '../engine/types';
import type { PhaseTimes } from '../learn/interview';
import { clearDraft, clearPhases, loadDraft, loadPhases, saveDraft, savePhases } from '../persistence/storage';
import { getScenario } from '../scenarios';
import type { Scenario } from '../scenarios/schema';
import { scoreDesign, type ScoreReport } from '../scoring/score';
import type { TestCase } from '../scoring/testCases';
import { emptyDesign, useDesign } from './designStore';
import { evaluateDesign } from './evaluateClient';
import { useOnCall, type OnCallKind } from './oncallStore';
import { useSim, type SimSetup } from './simStore';

export type View = 'home' | 'scenario' | 'sandbox' | 'lab' | 'oncall';
export type Phase = 'brief' | 'clarify' | 'estimate' | 'design' | 'review';
export const PHASES: { id: Phase; label: string; hint: string }[] = [
  { id: 'brief', label: 'Brief', hint: 'Read the problem: what to build and for whom' },
  { id: 'clarify', label: 'Clarify', hint: 'Ask questions to uncover traffic, latency and budget (optional)' },
  { id: 'estimate', label: 'Estimate', hint: 'Guess the scale before you build (optional)' },
  { id: 'design', label: 'Design & Run', hint: 'Build on the canvas and run real traffic through it' },
  { id: 'review', label: 'Review', hint: 'Submit from the canvas to see your score and the solution' },
];

export interface SandboxSettings {
  readShare: number;
  staticShare: number;
  respKB: number;
  hotKeyShare: number;
  asyncWrites: boolean;
  /** Share of API reads that are full-text searches. */
  searchShare: number;
  /** Writes take a distributed lock and need a unique id. */
  writesNeedLock: boolean;
  writesNeedId: boolean;
  workingSetGB: number;
  budget: number;
  p99Target: number;
  connections: number;
}

export const DEFAULT_SANDBOX: SandboxSettings = {
  readShare: 0.8,
  staticShare: 0.1,
  respKB: 2,
  hotKeyShare: 0.05,
  asyncWrites: false,
  searchShare: 0,
  writesNeedLock: false,
  writesNeedId: false,
  workingSetGB: 16,
  budget: 10_000,
  p99Target: 200,
  connections: 0,
};

export function sandboxTypes(s: SandboxSettings): RequestType[] {
  const api = 1 - s.staticShare;
  return [
    { id: 'read', label: 'API read', share: api * s.readShare * (1 - s.searchShare), cls: 'read', reqKB: 0.5, respKB: s.respKB, cacheable: true, hotKeyShare: s.hotKeyShare },
    { id: 'search', label: 'Search query', share: api * s.readShare * s.searchShare, cls: 'read', reqKB: 0.3, respKB: 4, search: true, searchCost: 20 },
    {
      id: 'write',
      label: 'API write',
      share: api * (1 - s.readShare),
      cls: 'write',
      reqKB: 1,
      respKB: 0.5,
      asyncOk: s.asyncWrites,
      hotKeyShare: s.hotKeyShare,
      indexed: s.searchShare > 0,
      needsLock: s.writesNeedLock,
      needsId: s.writesNeedId,
    },
    { id: 'static', label: 'Static asset', share: s.staticShare, cls: 'static', reqKB: 0.3, respKB: 50 },
    { id: 'bot', label: 'Bot traffic', share: 0.02, cls: 'read', reqKB: 0.5, respKB: s.respKB, malicious: true },
  ].filter((t) => t.share > 0) as RequestType[];
}

export function scenarioSetup(s: Scenario): SimSetup {
  return {
    types: s.types,
    context: { ...s.context, avgRps: s.avgRps },
    peakRps: s.peakRps,
    p99Target: s.requirements.p99Ms,
    budget: s.requirements.budget,
    extraTraffic: s.extraTraffic,
    scenario: s,
  };
}

export function sandboxSetup(s: SandboxSettings, rps: number): SimSetup {
  return {
    types: sandboxTypes(s),
    context: { clientRttMs: 40, workingSetGB: s.workingSetGB, storageGB: 1000, concurrentConnections: s.connections, avgRps: 0 },
    peakRps: rps,
    p99Target: s.p99Target,
    budget: s.budget,
  };
}

interface GameState {
  view: View;
  scenarioId: string | null;
  labId: string | null;
  phase: Phase;
  asked: string[];
  clarifyDone: boolean;
  estimates: Record<string, string>;
  estimateDone: boolean;
  diagnosis: { attempts: string[]; solvedWall?: number };
  evaluating: boolean;
  evaluation: EvaluationResult | null;
  tests: TestCase[] | null;
  /** Set when the review evaluation itself failed (a bug, not a failing design). */
  evalError: string | null;
  /** The player's "what breaks first?" answer: a node id, 'none', or null when skipped. */
  prediction: string | null;
  score: ScoreReport | null;
  reviewAnswers: Record<string, string>;
  sandbox: SandboxSettings;
  /** Interview mode for the current scenario run: a wall-clock timer with time per phase. */
  interview: InterviewClock | null;
  startInterview: () => void;
  stopInterview: () => void;
  goHome: () => void;
  openScenario: (id: string) => void;
  openSandbox: () => void;
  openLab: (id: string) => void;
  openOnCall: (kind: OnCallKind, id: string) => void;
  setPhase: (p: Phase) => void;
  ask: (qid: string) => void;
  finishClarify: () => void;
  setEstimate: (id: string, v: string) => void;
  submitEstimates: () => void;
  /** Starts a scenario over from the brief with an empty design. */
  restartScenario: (id: string) => void;
  diagnose: (optionId: string) => void;
  /** Submits the design; `prediction` is the "what breaks first?" answer, if the player gave one. */
  runReview: (prediction?: string | null) => void;
  answerReview: (qid: string, text: string) => void;
  updateSandbox: (patch: Partial<SandboxSettings>) => void;
}

export interface InterviewClock {
  startedAt: number;
  phaseStartedAt: number;
  /** Time already spent per phase, not counting the current stretch. */
  times: PhaseTimes;
}

/** Time per phase including the stretch in progress. */
export function interviewTimes(clock: InterviewClock, phase: Phase, now: number): PhaseTimes {
  return { ...clock.times, [phase]: (clock.times[phase] ?? 0) + Math.max(0, now - clock.phaseStartedAt) };
}

/** Closes the current phase's stretch on the interview clock when the phase changes. */
function clockAfterPhaseChange(clock: InterviewClock | null, from: Phase, to: Phase): InterviewClock | null {
  if (!clock || from === to) return clock;
  const now = Date.now();
  return { ...clock, phaseStartedAt: now, times: interviewTimes(clock, from, now) };
}

export const scope = (g: { view: View; scenarioId: string | null }) => (g.view === 'scenario' && g.scenarioId ? g.scenarioId : 'sandbox');

export const useGame = create<GameState>((set, get) => ({
  view: 'home',
  scenarioId: null,
  labId: null,
  phase: 'brief',
  asked: [],
  clarifyDone: false,
  estimates: {},
  estimateDone: false,
  diagnosis: { attempts: [] },
  evaluating: false,
  evaluation: null,
  tests: null,
  evalError: null,
  prediction: null,
  score: null,
  reviewAnswers: {},
  sandbox: DEFAULT_SANDBOX,
  interview: null,
  startInterview() {
    const now = Date.now();
    set({ interview: { startedAt: now, phaseStartedAt: now, times: {} } });
  },
  stopInterview: () => set({ interview: null }),
  goHome() {
    useSim.getState().pause();
    useOnCall.getState().close();
    setDraftOwner(null);
    set({ view: 'home' });
  },
  openScenario(id) {
    const s = getScenario(id);
    if (!s) return;
    useOnCall.getState().close();
    setDraftOwner(id);
    const draft = loadDraft(id);
    const phases = loadPhases(id);
    useDesign.getState().setDesign(draft ?? structuredClone(s.starter));
    useSim.getState().configure(scenarioSetup(s), 'scenario');
    set({
      view: 'scenario',
      scenarioId: id,
      phase: draft ? 'design' : 'brief',
      asked: phases?.asked ?? [],
      clarifyDone: phases?.clarifyDone ?? false,
      estimates: phases?.estimates ?? {},
      estimateDone: phases?.estimateDone ?? false,
      prediction: phases?.prediction ?? null,
      diagnosis: { attempts: [] },
      evaluation: null,
      score: null,
      reviewAnswers: {},
      interview: null,
    });
  },
  openSandbox() {
    useOnCall.getState().close();
    setDraftOwner('sandbox');
    const draft = loadDraft('sandbox');
    const d = draft ?? emptyDesign();
    if (!draft) {
      const id = 'client';
      d.nodes.push({ id, kind: 'client', config: {}, position: { x: 40, y: 200 }, locked: true });
    }
    useDesign.getState().setDesign(d);
    useSim.getState().configure(sandboxSetup(get().sandbox, 1000), 'free');
    useSim.getState().setTraffic({ baseRps: 1000, pattern: { kind: 'constant' } });
    set({ view: 'sandbox', scenarioId: null, evaluation: null, score: null });
  },
  openLab(id) {
    useSim.getState().pause();
    setDraftOwner(null);
    set({ view: 'lab', labId: id });
  },
  openOnCall(kind, id) {
    // Shifts and drills start from their own architecture every time: never saved as a draft.
    setDraftOwner(null);
    useOnCall.getState().open(kind, id);
    set({ view: 'oncall', scenarioId: null, evaluation: null, score: null });
  },
  setPhase: (p) => set({ phase: p, interview: clockAfterPhaseChange(get().interview, get().phase, p) }),
  ask(qid) {
    const { asked, scenarioId } = get();
    const s = scenarioId ? getScenario(scenarioId) : undefined;
    if (!s || asked.includes(qid) || asked.length >= s.clarify.maxAsks) return;
    set({ asked: [...asked, qid] });
    persistPhases();
  },
  finishClarify: () => (set({ clarifyDone: true }), persistPhases()),
  setEstimate: (id, v) => (set({ estimates: { ...get().estimates, [id]: v } }), persistPhases()),
  submitEstimates: () => (set({ estimateDone: true }), persistPhases()),
  restartScenario(id) {
    clearDraft(id);
    clearPhases(id);
    get().openScenario(id);
  },
  diagnose(optionId) {
    const { diagnosis } = get();
    if (diagnosis.solvedWall) return;
    const s = get().scenarioId ? getScenario(get().scenarioId!) : undefined;
    const correct = s?.incident.diagnosis.find((d) => d.id === optionId)?.correct;
    set({ diagnosis: { attempts: [...diagnosis.attempts, optionId], solvedWall: correct ? Date.now() : undefined } });
  },
  runReview(prediction) {
    const { scenarioId } = get();
    const s = scenarioId ? getScenario(scenarioId) : undefined;
    if (!s) return;
    useSim.getState().pause();
    set({ evaluating: true, phase: 'review', interview: clockAfterPhaseChange(get().interview, get().phase, 'review'), evaluation: null, tests: null, evalError: null, score: null, reviewAnswers: {}, ...(prediction !== undefined ? { prediction } : {}) });
    persistPhases();
    const design = useDesign.getState().design;
    saveDraft(s.id, design);
    // A few seconds of headless simulation run in a Web Worker so the page stays responsive.
    const current = () => get().scenarioId === s.id && get().phase === 'review';
    evaluateDesign(design, s.id).then(
      ({ evaluation, tests }) => {
        // Ignore a result for a review the player already left.
        if (!current()) return;
        set({ evaluating: false, evaluation, tests, score: scoreDesign(design, s, evaluation) });
      },
      (err: unknown) => {
        if (!current()) return;
        console.error('Review evaluation failed', err);
        set({ evaluating: false, evalError: err instanceof Error ? err.message : String(err) });
      },
    );
  },
  answerReview: (qid, text) => set({ reviewAnswers: { ...get().reviewAnswers, [qid]: text } }),
  updateSandbox(patch) {
    const sandbox = { ...get().sandbox, ...patch };
    set({ sandbox });
    // Swap the request mix into the running simulation: no restart, failures and history are kept.
    useSim.getState().updateSetup(sandboxSetup(sandbox, useSim.getState().traffic.baseRps));
  },
}));

function persistPhases() {
  const g = useGame.getState();
  if (g.view !== 'scenario' || !g.scenarioId) return;
  savePhases(g.scenarioId, { asked: g.asked, clarifyDone: g.clarifyDone, estimates: g.estimates, estimateDone: g.estimateDone, prediction: g.prediction });
}

/**
 * Autosave. The design on the canvas belongs to one owner (a scenario id or the sandbox), or to
 * nobody (on-call shifts, labs). Switching owners first flushes the pending save, so an edit is
 * never written into another owner's draft.
 */
let draftOwner: string | null = null;
let pending: { owner: string; design: Design } | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function flushDraft() {
  clearTimeout(saveTimer);
  if (pending) saveDraft(pending.owner, pending.design);
  pending = null;
}

function setDraftOwner(owner: string | null) {
  flushDraft();
  draftOwner = owner;
}

useDesign.subscribe((s, prev) => {
  if (s.design === prev.design || !draftOwner) return;
  pending = { owner: draftOwner, design: s.design };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushDraft, 400);
});
