# 02 — Game Design

## Core loop (each scenario)
```
Brief → Clarify → Estimate → Design → Run (choose traffic) → Observe → System breaks
  → Incident (symptoms only) → Investigate → Diagnose → Fix → Re-run → Review → Postmortem → Save version
```

| Phase | What the player does | What we measure |
|---|---|---|
| **Brief** | Reads a deliberately vague prompt ("Build a URL shortener"). | — |
| **Clarify** | Asks questions from a bank of critical, useful and irrelevant questions, with a limited number of asks. Each good question reveals a hidden requirement. | Clarification score: critical questions asked vs wasted asks. |
| **Estimate** | Enters peak/avg RPS, storage, bandwidth and cache size. Sees their numbers next to the true values, with a worked back-of-the-envelope breakdown. | Estimation accuracy (log error, within 2× counts as good). |
| **Design** | Drags components and connects them. Configures instances, pools, replicas, shards, partitions, TTLs, retries and timeouts. A live cost meter shows the monthly cost against the budget. | — |
| **Run** | Free run: choose any traffic load or pattern. Scenario test: plays the scenario timeline, including its hidden incident. | Live metrics. |
| **Incident** | An alert fires with symptoms only. The player investigates with Metrics, Logs, Traces, Service Map and Recent Deploys (limited by the observability they deployed), then submits a diagnosis. | Diagnosis correctness and time to diagnose. |
| **Fix & re-run** | Edits the design. Changes apply live while the simulation runs. | — |
| **Review** | Headless evaluation: 8 dimension scores, requirement pass/fail, bottleneck, SPOF, cost issues, max sustainable RPS, reviewer questions. | Architecture score. |
| **Postmortem** | Generated: impact, root cause, detection, mitigation, permanent fix, lessons. | — |
| **Versions** | Saves v1, v2, v3. Shows a diff and the metric delta, and replays A vs B. | — |

## Modes
| Mode | MVP? | Description |
|---|---|---|
| **Scenarios (Build)** | ✅ | The 10 guided scenarios with the full loop. |
| **Sandbox** | ✅ | Free canvas with all components, custom traffic and chaos controls. |
| **Chaos** | ✅ (panel) | Kill node, add latency, cut capacity, hot key, cold cache, stampede, dependency slowdown, bad deploy, traffic spike. |
| **Scale** | ✅ (via traffic presets) | Push the same design from 100 RPS to 100M and evolve it. |
| **On-Call** | Roadmap | Inherit a design you didn't build and resolve a P0. |
| **Study path** | ✅ | Linear mode: five guided lessons, then every scenario by tier; each level unlocks the next. See [06-scenarios.md](06-scenarios.md#study-path-linear). |
| **Random challenge** | ✅ | Seeded generated scenarios at Easy / Medium / Hard / Expert, or "Surprise me" for a random difficulty. |
| **Learn (component labs)** | Roadmap | Interactive single-technology lessons ("Learn Redis"). |
| **Interview (AI)** | Roadmap | An AI Staff Engineer who challenges your decisions. The MVP has a rule-based reviewer. |

## Feedback rules ("never just wrong")
Every failure explanation must cover:
1. **What happened.** "p99 rose from 120ms to 4.8s and errors reached 17%."
2. **Why it happened.** "All cache misses for the viral key hit PostgreSQL at the same moment."
3. **Why the architecture allowed it.** "No request coalescing, and the DB has no read headroom."
4. **Which signals revealed it.** DB CPU at 99%, a cache hit-ratio dip, "too many clients" log lines.
5. **Possible solutions and their tradeoffs.** Coalescing, jittered TTLs, stale-while-revalidate, read replicas.
6. **What a senior engineer would also consider.** Capacity headroom policy, load shedding, alerting on hit ratio.

## Progression
The rank depends on **demonstrated understanding** (concept mastery), not on how many levels are done.

| Rank | Points |
|---|---|
| Junior Engineer | 0 |
| Backend Engineer | 150 |
| Senior Engineer | 450 |
| Staff Engineer | 900 |
| Principal Engineer | 1500 |
| Distributed Systems Architect | 2400 |

Points come from: passing a scenario (score-weighted), a correct diagnosis (bonus for the
first try), good clarification and estimation, and surviving the incident within SLA.
Each scenario awards **concept tags** (caching, sharding, idempotency, backpressure …).
Concept mastery is the share of concept tags earned.

Tracked stats: systems designed, incidents solved, failures survived, max RPS survived, best
availability, lowest passing cost, best architecture score.

## Difficulty tiers
1. **Fundamentals:** client/server, load balancing, caching, databases.
2. **Scaling:** horizontal scaling, queues, workers, rate limiting.
3. **Distributed systems:** replication, partitioning, ordering, idempotency, fanout.
4. **Large scale / staff:** multi-tenant isolation, noisy neighbors, cascading failures.

## Concept review (spaced repetition)
Passing a level earns its concept tags. `src/learn/questions.ts` holds 2–4 questions per concept
("choice" and "predict what happens"), each with a why-explanation; `learn.test.ts` checks that every
concept a scenario awards has at least two. `src/learn/schedule.ts` is a Leitner scheduler: a right
answer moves the concept up a box (next review in 1, 2, 4, 8, 16, 32 days), a wrong one resets it
to tomorrow. State lives in `state/reviewStore.ts` (`al.review` in localStorage), synced from the
concepts in progress. Home shows "Review (N due)" in the rank card and a "Keep practising" section;
the review screen (`ui/learn/ConceptReview.tsx`) asks up to 8 due concepts, or the weakest ones for
extra practice. Option order is shuffled deterministically per question and attempt.

## Interview mode
A switch on a scenario's brief starts a 45-minute wall clock (`gameStore.interview`). Time is
accumulated per phase on every phase change; the suggested split is brief 2, clarify 6, estimate 5,
design 25, review 7 minutes (`src/learn/interview.ts`). Brief, Clarify and Estimate show "Say it out
loud" prompts with the timer (`ui/learn/Interview.tsx`). `InterviewTimer` and `InterviewSummary`
render nothing outside interview mode, so they can be mounted anywhere (header, workbench, review).
Opening a scenario again resets the clock.

## Cost challenges
`cost-<scenarioId>` levels (`scenarios/costChallenges.ts`) start from a working but bloated design;
Home lists them under "Keep practising → Cut the bill".
