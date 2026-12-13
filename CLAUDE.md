# Architecture Lab — working notes for Claude

A browser game for learning system design and distributed systems. The player picks a
scenario, designs an architecture on a canvas and sets the traffic load. A deterministic
simulation then shows the design saturating, failing and recovering. After that come the
incident investigation, the fix, scoring and the postmortem.

Read `docs/` before making non-trivial changes. Start with `docs/03-app-architecture.md`
and `docs/04-simulation-engine.md`.

## Commands
```bash
npm install
npm run dev        # Vite dev server (http://localhost:5173)
npm run test       # Vitest: engine, scenario solvability, lab and on-call tests
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + production build
```
Node 20.17 is installed, so the tooling stays pinned to Vite 6, Vitest 3 and plugin-react 4.
Do not upgrade to Vite 7+ or Vitest 4+ without upgrading Node first.

## Module boundaries (enforced by convention)
| Folder | May import | Notes |
|---|---|---|
| `src/engine/` | nothing outside `engine/` | Pure TS. No React, no DOM, no `Math.random`, no `Date.now`. |
| `src/catalog/` | `engine/` | One file per component kind: behavior, config schema, cost, tradeoffs. |
| `src/scenarios/` | `engine/`, `catalog/` | Scenarios are data plus small optional hooks. |
| `src/scoring/` | `engine/`, `catalog/`, `scenarios/` | Scoring rules, the rule-based reviewer, postmortems. |
| `src/labs/` | `engine/` (only `rng.ts` in practice) | Protocol labs. Same purity and determinism rules as `engine/`. |
| `src/oncall/` | `engine/`, `catalog/`, `scenarios/` | On-call shifts, runbook, deploy drills. Pure and deterministic; plugs into `simStore` via `SimSetup.hooks`. |
| `src/state/`, `src/persistence/` | everything above | Zustand stores, localStorage. Designs from storage/import go through `normalizeDesign`. |
| `src/workers/` | `engine/`, `catalog/`, `scenarios/` | Web Workers (scenario evaluation). Called via `state/evaluateClient.ts`, which falls back to the main thread. |
| `src/ui/` | everything | React components only. Do not put simulation math here. |

## Determinism rules
- All randomness comes from `engine/rng.ts` (seeded mulberry32). Never use `Math.random()` in engine, catalog, scenarios, scoring, labs or oncall code.
- Simulation time is independent of wall time. The engine only advances via `sim.step()`.
- The same design, traffic, seed and failures must always produce identical frames. A test checks this.

## Debugging
- In dev builds, `window.__al` exposes `{ useDesign, useSim, useGame, scenarios }`, e.g. load a scenario's reference design:
  `__al.useDesign.getState().setDesign(structuredClone(__al.scenarios.getScenario('payment').referenceSolution))`.
- To see why a scenario passes or fails, call `evaluate(design, scenario, getComponent)` in a Vitest file and print `checks`, `costBreakdown`, `peakFrame.nodes`.

## Recipes
**Add a component:** create `src/catalog/<kind>.ts` exporting a `ComponentDefinition`, then
register it in `src/catalog/index.ts`. The `configSchema` builds the Inspector UI
automatically. Document it in `docs/05-component-catalog.md`.

**Add a scenario:** create `src/scenarios/<id>.ts` exporting a `Scenario` and register it in
`src/scenarios/index.ts`. It must include a `naiveSolution` that FAILS its requirements and a
`referenceSolution` that PASSES them. `src/scenarios/scenarios.test.ts` checks both
automatically. Add its answer key in `src/scenarios/solutions/<id>.ts` (a `SolutionGuide`:
walkthrough, a note per reference node, alternatives with designs and `expect`, facts) and register it
in `solutions/index.ts`; `src/scenarios/solutions.test.ts` runs every alternative and checks its
`expect`, so quote only numbers the simulator shows. Document it in `docs/06-scenarios.md`.

**Prices:** shared unit prices and volume tiers live in `src/catalog/pricing.ts` (AWS us-east-1 list
prices). After a price change, run the tests: scenario budgets and the numbers quoted in solution
guides are checked against the simulation.

**Random challenges:** `getScenario('random-<seed>')` regenerates a challenge from `src/scenarios/generator.ts`.
New workload families need a reference builder sized from the numbers; `generator.test.ts` checks many seeds.

**Add a lab:** write the model in `src/labs/<id>.ts`, add a `LabDef` (challenges, teaching
text) and an `<id>Achieved()` check to `src/labs/index.ts`, build `src/ui/labs/<Name>Lab.tsx`
inside `LabShell`, and register it in `src/ui/labs/LabView.tsx`. Add a test in
`src/labs/labs.test.ts` that plays through every auto-detected challenge. Document it in
`docs/10-labs.md`.

**Add an on-call shift or deploy drill:** add a `Shift` to `src/oncall/shifts.ts` (or a `Drill`
to `src/oncall/drills.ts`) with a `solution` plan. `src/oncall/oncall.test.ts` checks
automatically that doing nothing fails and the solution passes. Tune numbers with
`runShiftHeadless` / `runDrillHeadless`. Document it in `docs/11-oncall.md`.

**Add a failure / chaos action:** add it to `src/engine/failures.ts` (`FAILURES` registry)
with `apply()`, symptoms and teaching text.

**Add a scoring rule or reviewer question:** see `src/scoring/score.ts` and `src/scoring/reviewer.ts`.

## Conventions
- TypeScript strict mode. Prefer plain functions and data over classes. The `Simulator` is the one exception.
- Units: rates are **per second**, latency is in **ms**, sizes are in **KB** (request/response) or **GB** (storage/memory), cost is **USD/month**.
- Teaching text must explain *why*: what happened, why the architecture allowed it, which signals showed it, the possible fixes and their tradeoffs. Never just "wrong answer".
- Keep the MVP lean. Out-of-scope features belong in `docs/09-roadmap.md`, not in the code.
