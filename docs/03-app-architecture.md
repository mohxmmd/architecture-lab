# 03 — App Architecture

## Stack
Vite 6 + React 19 + TypeScript (strict) · `@xyflow/react` (canvas) · Zustand (state) ·
Tailwind CSS v4 · Recharts (charts) · lucide-react (icons) · Vitest (tests).
The app works fully without a backend (ADR-0001): persistence uses localStorage, with JSON export
and import. An **optional** API server (`server/`, Fastify + Postgres) adds accounts, cloud save,
server-verified submissions, leaderboards and share links. The client (`src/net/api.ts`) probes
`/api/health` once at startup; when it fails, every account control hides itself and nothing is
logged. In development, Vite proxies `/api` to `localhost:8787` (`npm run dev:server`).

## Module map
```
src/
  engine/        Pure simulation core (no React/DOM). Deterministic.
    types.ts       Design, NodeSpec, EdgeSpec, RequestType, Flow, SimFrame, ComponentDefinition…
    rng.ts         Seeded PRNG (mulberry32) + lognormal/normal helpers
    graph.ts       Topological order, cycle handling, neighbor lookup
    queueing.ts    Utilization → queueing delay (Sakasegawa M/M/c approx), tail widening
    traffic.ts     Traffic patterns → rps(t); presets
    simulator.ts   The Simulator class: step(), runtime state, retries, breakers, e2e math
    failures.ts    Failure/chaos registry (apply → node modifiers, symptoms, teaching)
    telemetry.ts   Synthetic logs + alerts from node state (gated by observability)
    analysis.ts    Bottleneck detection, explanations, max-sustainable-RPS search
    evaluate.ts    Headless run of a scenario timeline → EvaluationResult
  catalog/       ComponentDefinition per kind + registry (index.ts)
  scenarios/     Scenario data (schema.ts + one file per scenario + index.ts)
  scoring/       score.ts (8 dimensions), reviewer.ts (question bank), postmortem.ts
  oncall/        On-call shifts, runbook, deploy drills, headless runner (pure TS; hooks into simStore)
  labs/          Protocol labs (pure TS): raft, quorum, hashring, ratelimit, consistency, lock, clocks, transactions + index.ts registry
  workers/       evaluate.worker.ts: scenario evaluation off the main thread (state/evaluateClient.ts)
  state/         Zustand stores: design, sim, game (scenario phase), progress
  persistence/   storage.ts (versions/progress), diff.ts (architecture diff)
  ui/
    App.tsx        Routes: Home · Scenario (phases) · Sandbox · On-call · Lab (lazy-loaded chunk)
    oncall/        OnCallView: shift / drill side panel, Rollout tab, result overlay (inside Workbench)
    home/          Scenario picker, rank card, "How it works" strip (until the first pass)
    help/          Guide drawer ("?" or the header's Guide button): how to play, canvas, basics, numbers, glossary
    phases/        Brief, Clarify, Estimate, Review (+ Postmortem)
    labs/          LabShell (challenges, theory), Swimlanes timeline, one component per lab, LabView switch
    workbench/     Canvas + Library + Inspector + bottom dock (Metrics/Traffic/Chaos/Investigate/Versions)
    canvas/        Custom node + animated edge
    common/        Small shared UI bits
```

## Data flow
```
            ┌────────────── designStore (nodes, edges, platform) ◄── Canvas / Inspector edits
            │                                   │
            ▼                                   ▼
   Simulator(design, traffic, seed)   ← simStore drives step() on an animation loop
            │  step() → SimFrame                (speed 1×/5×/20×, pause, single-step)
            ▼
   simStore.frames (ring buffer) ──► Charts, node badges, animated edges, alerts, investigation
```
- **Live editing:** when the design changes while running, `sim.setDesign(design)` rebuilds
  the topology but **keeps runtime state per node id** (backlogs, lag, breakers). This lets the
  player fix a burning system without restarting it.
- **Evaluation** (`engine/evaluate.ts`) is headless and synchronous. It runs the scenario
  timeline (~180 simulated seconds = 1,800 ticks), which takes milliseconds. Review and the
  tests both use it.
- **Review** runs `state/reviewEvaluation.ts` (the full evaluation plus four test-case runs, a few
  seconds) in `workers/evaluate.worker.ts`. `evaluateClient.ts` falls back to the main thread if the
  worker cannot start, crashes or takes over 60 s; if the evaluation itself throws, the review shows
  an error with Retry instead of spinning.
- **Errors:** `ui/ErrorBoundary.tsx` wraps each screen (cleared on navigation) and the whole app; it
  offers Home, Reload and "Download my data". After a redeploy, a stale lazy chunk triggers one reload.
- **Saved data** is validated on load (`sanitizeProgress`, `loadPhases`, `normalizeDesign`), so old or
  hand-edited storage cannot crash the app.
- The engine is cheap per tick (a graph of fewer than 50 nodes), so it runs on the main
  thread. Because it is pure, moving it to a Web Worker later is mechanical.

## Evaluation and tests
- `state/evaluateClient.ts` keeps a pool of up to 3 evaluation workers, so the solution panel runs
  the reference and its alternatives in parallel; it falls back to the main thread.
- `src/test/yieldBetweenTests.ts` (Vitest setup) yields a macrotask after every test: long files of
  synchronous simulation tests otherwise starve Vitest's worker RPC ("Timeout calling onTaskUpdate").

## State stores
| Store | Holds |
|---|---|
| `designStore` | nodes, edges, platform (observability toggles), selection; add/remove/connect/update actions |
| `simStore` | simulator instance, running/speed, frames ring buffer, traffic settings, active failures, incident state |
| `gameStore` | current view (home/scenario/sandbox/lab), scenario, lab, phase, clarify answers, estimates, diagnosis, evaluation results |
| `oncallStore` | active shift or drill session, its result; wires session hooks into simStore |
| `helpStore` | the Guide drawer: open/closed, section, glossary term to highlight |
| `accountStore` | API server reachability, the signed-in user, cloud sync state; merges local and server progress on sign-in, then pushes changes (debounced) |
| `reviewStore` | concept-review cards (Leitner boxes, due dates), persisted as `al.review` |
| `progressStore` | per-scenario best score, completed lab challenges, on-call results, concepts earned, stats, rank (persisted) |

## Persistence keys (localStorage)
- `al.versions.<scenarioId|sandbox>`: `[{ id, name, createdAt, design, summary }]`
- `al.progress`: progress store
- `al.draft.<scenarioId|sandbox>`: current unsaved design (autosave)
- `al.review`: concept-review schedule

Every read and write is wrapped in try/catch. The app must work when storage is unavailable.
