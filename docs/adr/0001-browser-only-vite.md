# ADR-0001: Browser-only app with Vite + React + TypeScript

**Status:** Accepted (2026-10-30)

## Context
The spec suggests Next.js plus a backend (Postgres, Redis, BullMQ, WebSockets). None of the
MVP features need a server: the simulation, scenarios, scoring, saving, replay and the
rule-based reviewer can all run on the client.

## Decision
Build a single-page app with Vite 6, React 19 and TypeScript. Persistence uses localStorage
with JSON import and export. There is no backend.

## Consequences
- Iteration is fast, deployment is trivial (static hosting) and the app works offline.
- Sharing, leaderboards, classroom mode and the LLM interviewer will need a backend later.
  The engine is pure TS, so it can run unchanged on a Node server (for example to verify
  submitted scores).
- Node 20.17 limits the tooling to Vite 6, Vitest 3 and @vitejs/plugin-react 4.
