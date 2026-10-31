# 11 — On-call shifts and deploy drills

Scenarios teach you to design a system. On-call teaches you to **operate one you did not
design**, while it is breaking. Both modes reuse the normal workbench (canvas, metrics, logs,
traces, inspector) with the Traffic, Chaos and Versions tabs hidden, so you cannot "fix"
an incident by turning traffic down or clearing the failure.

## Module layout
| Part | Where | Notes |
|---|---|---|
| Shift model | `src/oncall/shift.ts` | `Shift` data type, session state, `shiftBeforeTick` / `shiftAfterSecond`, scoring. |
| Runbook | `src/oncall/runbook.ts` | Rollback, restart, failover: duration, side effects, what each cures. |
| Shifts | `src/oncall/shifts.ts` | The five shifts (data). |
| Drill model | `src/oncall/drill.ts` | Strategies, rollout controller, per-version observed metrics, error budget, scoring. |
| Drills | `src/oncall/drills.ts` | The four drills (data). |
| Headless runner | `src/oncall/headless.ts` | Plays a shift or drill with a fixed plan, no UI. Same functions as the live game. |
| Store | `src/state/oncallStore.ts` | Wires a session into `simStore` through `SimSetup.hooks`, logs live design edits, records progress. |
| UI | `src/ui/oncall/OnCallView.tsx` | Side panel (page, SLO, runbook, root cause, log), Rollout dock tab, result overlay. |

`oncall/` may import `engine/`, `catalog/` and `scenarios/` (it borrows a scenario's request
mix and reference architecture). Like the engine, it is deterministic: the same plan always
gives the same result.

**Sim hooks.** `SimSetup.hooks` (`beforeTick`, `afterSecond`, `onReset`) let a session inject
scripted failures, complete runbook actions and record per-second samples on the live
simulator. `afterSecond` returning `'stop'` ends the run.

## Shifts
A shift has a starting design, constant traffic, scripted failure events, an SLO, a
duration and a hold window. **Pass:** the last `holdSec` seconds of the shift are within the SLO.
**Score:** 50 for passing, up to 25 for a fast time-to-mitigate, up to 15 for low failed-request
share, and 10 for naming the root cause on the first try (5 later).

| Shift | What breaks | Fix | Lesson |
|---|---|---|---|
| The Friday deploy | `bad_deploy` 18% errors | Roll back the app | Roll back first, debug later |
| The slow leak | `memory_leak` from a deploy hours ago | Roll back (a restart only buys ~100 s) | Restart vs rollback |
| Cache down, database melting | Redis `node_down`, no replica | Restart Redis (comes back cold) or add a replica | Cache as a hidden dependency |
| Retry storm | Postgres disk `slow`; app retries 3× immediately with 150 ms timeout | Fewer retries + backoff + budget/breaker | **Metastable failure**: failover alone removes the trigger, the storm continues |
| Gone viral | `traffic_spike` 2.6× | Scale the app tier | Capacity, autoscaling lag, load shedding |
| The campaign backlog | notifications ×2 with 5 workers; SLO includes 60 s delivery delay | Workers up to the partition count (24) | Consumers ≤ partitions; idle extra workers still hold DB connections |
| The recommendations widget | external `provider_degraded` 40× on a non-critical feature | **Kill switch** (feature flag off) | Graceful degradation; a breaker alone still fails the widget's requests |
| Concert night | `hot_key` 0.6 on a city-keyed Redis | Finer key (geohash) | More shards cannot fix one hot key |
| Region down | primary region LB down; DNS failover without health checks | Enable health checks | Failover = detection + TTL, gradual |
| Double trouble | bad deploy, then Redis crash | Rollback, then restart Redis | Two incidents, two investigations |
| Cluster upgrade | `node_drain` every 45 s on 3 pods without a PDB | PDB **and** more replicas | Voluntary disruptions; PDB alone overloads, more pods alone still all evicted |
| The 3 a.m. page | 25 s Postgres slowdown (autovacuum) | **Do nothing** | Alert fatigue; acting turns a blip into an outage |

**Shift features.**
- `types` replaces the borrowed scenario's request mix.
- `slo.asyncDelaySec` adds a queue-delay objective.
- `flags` are kill switches: turning one off injects the hidden `feature_off` failure on the client, so that request type stops.
- `morePages` raises later pages for multi-incident shifts.
- `expectNoAction` marks a false alarm: any runbook action, kill switch or design change fails the shift.

Runbook actions take time and can hurt. A rolling restart or rollback takes one instance out
at a time for 20 s. Restarting Redis empties it. Restarting Postgres takes it down for 20 s.
Live design edits (instances, replicas, retry policy) are also mitigations and appear in the
shift log.

## Deploy drills
Ship `vX` of the app servers with a **rolling update** (20% every 15 s), **blue/green** (20 s
to boot green, then switch everything; switch back instantly), or **canary** (1 → 5 → 25 → 50 →
100% on each promote; roll back instantly). The new version is a `bad_deploy` failure whose
`fraction` the rollout moves live; a good release has no bug.

The Rollout tab compares old and new versions per second. Observed error rates are
binomially sampled from the requests each version actually served, so a 1% canary is
noisy. That noise is part of the lesson.

**Error budget:** requests that v2 made fail or made slower than the SLO latency, compared with
v1. **Pass:** the right decision (ship a good release, roll back a bad one) is in effect at the
end, within budget.

| Drill | Release | Right call | What it teaches |
|---|---|---|---|
| Ship v2.5.0 | 20% errors | Roll back | Blast radius: canary vs rolling |
| Ship v2.5.1 | p99 ×6, no errors | Roll back | Canary analysis must include latency |
| Ship v2.6.0 | healthy, noisy baseline | Ship | Do not roll back on noise |
| Ship v2.7.0 | latency grows with uptime | Roll back | Bake time between canary stages |

## Tests
`src/oncall/oncall.test.ts` checks, for every shift: doing nothing fails, the reference
mitigation passes, and there is exactly one correct diagnosis. For every drill: the
reference plan passes, the wrong decision fails, and doing nothing is unfinished. Lesson tests
cover these cases:
- a restart alone loses the leak shift
- failover alone loses the retry storm
- restarting the wrong component does not help
- a rolling update burns more than 10× the error budget of a canary
- blue/green switches only once green is ready
- a 1% canary is noisier than the baseline
