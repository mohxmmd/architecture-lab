# 01 — Product Vision

## One-liner
**Architecture Lab** turns system design from something engineers draw on a whiteboard
into something they can experiment with.

> Build the system → generate traffic → observe it → break it → investigate it → fix it → scale it → defend your decisions.

## What it feels like
A mix of a system design interview simulator, a cloud architecture playground, a
distributed systems simulator, a chaos-engineering platform, a production incident /
on-call simulator, a capacity-planning tool, an architecture review and a progressive
engineering game.

## Audience
- Engineers preparing for system design interviews (mid → senior → staff).
- Backend engineers who have never operated a system at 100K+ RPS.
- Educators teaching distributed systems (classroom mode is on the roadmap).

## Core principles
1. **Experiment, don't memorize.** The product should never teach "for X use Kafka". It teaches the player to ask *what problem am I solving?* For every technology choice the player should be able to answer:
   - Why? What problem does it solve?
   - What does it cost? What complexity does it add?
   - What happens when it fails?
   - What happens at 10× and at 100× traffic?
2. **The simulation is real, not an animation.** Capacity, queues, connections, hit ratios, retries and failures follow a deterministic model, so failures *emerge* from the model. A retry storm happens because the retry math multiplies load, not because a script says so.
3. **Symptoms before causes.** Incidents show alerts and metrics, never the answer. Players learn to debug, not to recall answers.
4. **Tradeoffs everywhere.** Every component has costs, limits and failure modes. The best architecture is rarely the most expensive one.
5. **Explain every failure.** We never just say "wrong". We say, for example: *"Your architecture works until ~35K RPS. PostgreSQL becomes CPU-bound because all reads hit one primary. Adding app servers does not help because the bottleneck is downstream."*
6. **Observability is a choice.** A system you cannot observe is hard to operate. If you skip metrics, logs or tracing, investigating an incident gets harder.

## Definition of success
After using Architecture Lab, an engineer looks at
```
1M users · 100K RPS · 99.99% availability · <200ms P99
```
and instinctively reasons about capacity, bottlenecks, caching, database scaling,
replication, partitioning, queues and backpressure, failure modes, observability, cost,
consistency, security and operational complexity.

## Non-goals (for now)
- Pixel-accurate cloud pricing. Costs are approximate but proportionally realistic.
- Simulating every request individually at 100M RPS. See ADR-0002 for the flow-level model.
- Accounts, a backend or multiplayer. See the roadmap.
