import type { Design } from '../engine/types';
import { getScenario } from '../scenarios';
import type { Drill } from './drill';

const base = (): Design => {
  const d = structuredClone(getScenario('url-shortener')!.referenceSolution);
  return { ...d, platform: { ...d.platform, metrics: true, alerting: true, logs: true } };
};

const SLO = { errorRate: 0.01, p99Ms: 200 };

export const DRILLS: Drill[] = [
  {
    id: 'npe-release',
    title: 'Ship v2.5.0',
    tagline: 'A new link-preview feature. Something in it is broken.',
    concepts: ['canary releases', 'blast radius'],
    scenarioId: 'url-shortener',
    trafficScale: 0.6,
    design: base,
    target: 'app',
    version: 'v2.5.0',
    releaseNotes: ['Link previews: fetch title and image for new short links', 'Refactor redirect handler', 'Bump HTTP client library'],
    bug: { errorRate: 0.2, latency: 1, leakPerMin: 0 },
    baselineErrorRate: 0.001,
    slo: SLO,
    durationSec: 180,
    budgetShare: 0.005,
    lesson: {
      verdict: 'v2.5.0 throws on links without a preview image: 20% of its requests fail. The size of the blast radius is set by the rollout strategy: 1% of traffic on a canary versus 20% on the first batch of a rolling update.',
      followUps: ['Automated canary analysis: roll back on error-rate regression without a human', 'Error budget policy: freeze releases when the budget is spent'],
    },
    solution: [
      { atSec: 10, command: { kind: 'start', strategy: 'canary' } },
      { atSec: 40, command: { kind: 'rollback' } },
    ],
  },
  {
    id: 'slow-release',
    title: 'Ship v2.5.1',
    tagline: 'Adds click analytics. No errors anywhere. Is it fine?',
    concepts: ['latency regressions', 'canary analysis'],
    scenarioId: 'url-shortener',
    trafficScale: 0.6,
    design: base,
    target: 'app',
    version: 'v2.5.1',
    releaseNotes: ['Record a click event for every redirect (analytics team request)', 'Minor logging changes'],
    bug: { errorRate: 0, latency: 6, leakPerMin: 0 },
    baselineErrorRate: 0.001,
    slo: SLO,
    durationSec: 180,
    budgetShare: 0.005,
    lesson: {
      verdict: 'v2.5.1 writes the click event synchronously on the redirect path, so every redirect waits for an extra write. There are no errors at all, only a p99 regression. Canary analysis has to compare latency as well as errors.',
      followUps: ['Move analytics writes off the hot path (queue them)', 'Include p99 latency in the automated canary verdict'],
    },
    solution: [
      { atSec: 10, command: { kind: 'start', strategy: 'canary' } },
      { atSec: 45, command: { kind: 'rollback' } },
    ],
  },
  {
    id: 'clean-release',
    title: 'Ship v2.6.0',
    tagline: 'A small, well-tested change. The canary graph wiggles anyway.',
    concepts: ['statistical noise', 'confidence before rollback'],
    scenarioId: 'url-shortener',
    trafficScale: 0.6,
    design: base,
    target: 'app',
    version: 'v2.6.0',
    releaseNotes: ['Update copyright year in footer', 'Upgrade logging library (patch release)'],
    bug: null,
    baselineErrorRate: 0.003,
    slo: SLO,
    durationSec: 180,
    budgetShare: 0.005,
    lesson: {
      verdict: 'v2.6.0 was healthy. At 1% of traffic the canary sees a few hundred requests per second, so a handful of background errors swings its error rate a lot. Compare with the baseline over enough requests before deciding.',
      followUps: ['Statistical canary analysis (e.g. Kayenta) instead of eyeballing graphs', 'Hold each stage long enough to collect a meaningful sample'],
    },
    solution: [
      { atSec: 10, command: { kind: 'start', strategy: 'canary' } },
      { atSec: 30, command: { kind: 'promote' } },
      { atSec: 50, command: { kind: 'promote' } },
      { atSec: 70, command: { kind: 'promote' } },
      { atSec: 90, command: { kind: 'promote' } },
    ],
  },
  {
    id: 'leaky-release',
    title: 'Ship v2.7.0',
    tagline: 'Looks perfect for the first minute.',
    concepts: ['bake time', 'progressive delivery'],
    scenarioId: 'url-shortener',
    trafficScale: 0.6,
    design: base,
    target: 'app',
    version: 'v2.7.0',
    releaseNotes: ['New in-memory rate-limit table per client', 'Faster JSON serializer'],
    bug: { errorRate: 0, latency: 1, leakPerMin: 4 },
    baselineErrorRate: 0.001,
    slo: SLO,
    durationSec: 240,
    budgetShare: 0.005,
    lesson: {
      verdict: 'v2.7.0 never evicts entries from its rate-limit table, so latency grows the longer it runs. Promoting every few seconds reaches 100% before the problem shows; a canary that bakes for a few minutes catches it at 1%.',
      followUps: ['Minimum bake time per canary stage', 'Soak tests and heap-growth alerts'],
    },
    solution: [
      { atSec: 10, command: { kind: 'start', strategy: 'canary' } },
      { atSec: 100, command: { kind: 'rollback' } },
    ],
  },
];

export const getDrill = (id: string) => DRILLS.find((d) => d.id === id);
