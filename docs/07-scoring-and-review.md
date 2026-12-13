# 07 — Scoring & Review

## Evaluation
`engine/evaluate.ts` runs the scenario timeline headlessly: warm-up → ramp to peak → hidden
incident → recovery, about 180 simulated seconds. It also runs `findMaxSustainableRps()`.
Scoring then combines the run's metrics with **structural rules** applied to the design graph.

## Requirements (pass / fail)
| Check | Rule |
|---|---|
| Availability | successful legitimate requests ÷ legitimate requests over the whole run ≥ target |
| Latency | p99 measured at peak (outside the incident window) ≤ target |
| Budget | monthly cost ≤ budget (the bill is read in steady state at peak, just before the incident, and scaled to average traffic) |
| Async delay | max async delay ≤ `maxAsyncDelaySec` (when set) |
| Duplicates | duplicate side effects ≤ `maxDuplicates` (payments: 0) |
| Message loss | lost messages ≤ `maxLostMessages` (when set) |

A scenario **passes** when every requirement passes.

## Dimensions (0–100)
| Dimension | Inputs |
|---|---|
| **Scalability** | max sustainable RPS ÷ peak requirement (100 at ≥ 2× headroom, 70 at 1×, falling steeply below) |
| **Availability** | achieved vs target, measured in "nines" (log scale of the error budget used) |
| **Latency** | p99 vs target (100 at ≤ 50% of target, 60 at the target, lower beyond) |
| **Consistency** | penalties for duplicates, lost messages, stale reads (replica lag > 1s), async without DLQ |
| **Cost** | cost vs budget (100 at ≤ 60% of budget, 70 at the budget, falling steeply over), minus a penalty for over-provisioned components (peak utilization < 15% on costly nodes) |
| **Security** | entry through a gateway or LB (not straight to DB or cache), auth enabled, rate limiting when the scenario has abuse, no client edge to a data store |
| **Observability** | metrics / logs / tracing / alerting toggles |
| **Complexity** | penalty for unused components (zero traffic), redundant layers and the number of kinds beyond what the scenario needs. Simpler designs score higher. |

**Overall** = a weighted mean (scenarios may adjust the weights). The default weights are scalability 15,
availability 20, latency 15, consistency 10, cost 15, security 8, observability 7, complexity 10.

## Review page
- **Show the solution** (`ui/phases/SolutionPanel.tsx`): a button reveals the scenario's
  `SolutionGuide`. The reference design is drawn with each component's peak load and monthly cost
  and a note on why it is there; a numbered walkthrough derives it from the numbers. A side-by-side
  table compares your design, the reference and every alternative, each run in the evaluation worker
  (`evaluateQuick`: the scenario run plus capacity search, no test cases). Then: spend by component
  type (yours vs the reference), alternative cards (pros, cons, when to choose, diagram, "Try it in
  the canvas"), the reference's bill line by line with the real product and list price behind each
  line (`ComponentDefinition.pricing`), and "Did you know?" facts. Opening a design in the canvas
  saves yours as a version first and keeps it one undo away.
- **Mission result** (`scoring/result.ts`): 0–3 stars (1 = requirements met, 2 = score 70+,
  3 = score 85+ using ≤ 80% of the budget), a letter grade, budget used, **budget saved per month and
  year**, and a verdict that names idle spend (nodes under 15% load). Next step: the next study-path
  level, or a new random challenge at the same difficulty. The best stars and cheapest passing cost
  are kept per scenario; the home page sums the budget saved.
- **Test cases** (`scoring/testCases.ts`): *Normal load* (no incident; availability and p99) and
  *Incident* (the full run; every requirement) are required and match pass/fail. Two **bonus**
  stress cases go beyond the brief: a 2× peak surge for 30 s and one component dying for 40 s (the
  cache, else the database, else the app tier). They pass when ≥ 99% of requests succeed and never
  fail the level. A failing case names the limiting component, or the components nothing is wired to.
- **Prediction** ("predict before you play"): Submit first asks what breaks first (any component, or
  "nothing"). `judgePrediction` compares it with the component already saturated at peak, else the
  one that saturated in the incident; a passing design "held".
- Requirement checklist with measured values
- Radar or bars of the 8 dimensions + overall
- **Biggest bottleneck** (from the peak-traffic analysis, with numbers)
- **Single points of failure:** nodes on the critical path with 1 instance and no standby/replica
- **Biggest cost item** and over-provisioned nodes
- **"Your architecture works until ~X RPS"**, with the limiting resource
- **Recommended improvement:** the first matching rule from the recommendation list
- **Reviewer questions** (rule-based, 3–5)
- **Postmortem** for the incident

## Rule-based reviewer (MVP stand-in for the AI interviewer)
Questions are triggered by patterns in the design. Each question shows "what a strong answer
covers" after the player writes an answer, so the player can compare. Examples:
| Trigger | Question |
|---|---|
| Postgres with no standby | "Your primary database fails at peak. What's your RTO and RPO? Who promotes the replica?" |
| Postgres with replicas | "A user updates their profile and immediately reloads, but sees the old value. Why? How do you get read-your-writes?" |
| Redis present | "Redis is flushed at peak. What happens to the database in the next 10 seconds?" |
| Kafka present | "How did you choose the partition count and key? What ordering do you guarantee?" |
| Retries without backoff | "Your retries have no backoff. Walk me through what happens when the dependency gets 10× slower." |
| No breaker on external call | "The provider hangs for 30s. What happens to your thread pools?" |
| Single LB/gateway node | "Your load balancer node dies. What happens?" |
| No observability | "How would you have detected this incident? What would page you?" |
| Over budget | "You're 40% over budget. What would you cut first, and what risk does that add?" |
| Autoscaling on | "Traffic goes 10× in 30 seconds. Is your autoscaler fast enough?" |

## Postmortem format
```
Incident · Impact (failed requests %, duration, peak error, users affected estimate)
Timeline (incident start, alert fired, diagnosis submitted)
Root cause · Contributing factors (from design rules) · Detection (time to detect)
Mitigation (design diff between the incident run and the final version)
Permanent fix (scenario teaching) · Lessons (concept tags)
```
