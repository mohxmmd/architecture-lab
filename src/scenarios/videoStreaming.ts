import { design } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

export const videoStreaming: Scenario = {
  id: 'video-streaming',
  tier: 3,
  title: 'Video Streaming',
  tagline: 'Bandwidth is the product: CDNs, origin protection and egress cost.',
  brief: 'Design the playback path for a video streaming service.',
  concepts: ['cdn', 'origin-shield', 'bandwidth', 'egress-cost', 'cold-cache', 'object-storage'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'viewers', q: 'How many concurrent viewers, and what bitrate?', quality: 'critical', answer: '~80K concurrent viewers at peak; ~2 Mbps each, fetched as 4-second segments (~500 KB).' },
      { id: 'rps', q: 'How many segment requests per second?', quality: 'critical', answer: '~19K segment requests/s plus ~1K API calls/s at peak.' },
      { id: 'catalog', q: 'How big is the catalog? How skewed is viewing?', quality: 'critical', answer: 'Large catalog, very skewed: new releases dominate. Edge hit ratios can reach ~97%.' },
      { id: 'budget', q: 'Budget?', quality: 'critical', answer: '$310,000/month. Bandwidth is the main cost.' },
      { id: 'releases', q: 'What happens on release days?', quality: 'useful', answer: 'New episodes drop at a fixed time; edges have not cached them yet.' },
      { id: 'latency', q: 'Startup / segment latency target?', quality: 'useful', answer: 'P99 segment fetch under 400ms.' },
      { id: 'drm', q: 'Do we need DRM?', quality: 'useful', answer: 'Yes, licenses come from a separate service (out of scope here).' },
      { id: 'player', q: 'Which video player library?', quality: 'irrelevant', answer: 'Client detail.' },
      { id: 'thumbs', q: 'Should thumbnails be animated?', quality: 'irrelevant', answer: 'Product detail.' },
    ],
  },
  estimation: [
    { id: 'bandwidth', label: 'Peak egress bandwidth', unit: 'GB/s', truth: 9.5, steps: ['19,000 segments/s × 500 KB ≈ 9.5 GB/s (≈ 76 Gbps)'] },
    { id: 'appBoxes', label: 'App servers needed just for bandwidth (10 Gbps NIC)', unit: 'servers', truth: 8, steps: ['76 Gbps ÷ 10 Gbps ≈ 8 servers at 100%, more with headroom: bytes should not flow through app servers'] },
    { id: 'monthly', label: 'Monthly egress (avg 7.6K segments/s)', unit: 'PB', truth: 10, steps: ['7,600 × 500 KB × 2.63M s ≈ 10 PB/month'] },
    { id: 'cdnCost', label: 'Monthly CDN egress cost (list volume tiers)', unit: 'USD', truth: 240_000, steps: ['10 PB/month crosses every CloudFront tier: $0.085/GB for the first 10 TB down to $0.02/GB beyond 5 PB', '≈ $240K, a blended ~$0.024/GB (vs ~$500K for the same bytes as cloud internet egress)'] },
  ],
  types: [
    { id: 'segment', label: 'GET video segment', share: 0.95, cls: 'media', reqKB: 0.4, respKB: 500, cdnMaxHit: 0.97 },
    { id: 'api', label: 'GET /title, /manifest', share: 0.05, cls: 'read', reqKB: 0.3, respKB: 5, cacheable: true },
  ],
  peakRps: 20_000,
  avgRps: 8_000,
  context: { clientRttMs: 120, workingSetGB: 10, storageGB: 1_000_000, dbStorageGB: 50, concurrentConnections: 0 },
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.995, p99Ms: 400, budget: 310_000 },
  starter: design([[['client', 'client', {}, 'Viewers (global)']]], [], {}, ['client']),
  incident: {
    atSec: 70,
    durationSec: 60,
    failure: 'cache_flush',
    target: 'role:cdn|role:cache',
    params: { recoverySec: 60 },
    title: 'Season premiere: buffering complaints worldwide',
    changes: [
      { atSec: 69, text: 'Release: Season 3 Episode 1 published' },
      { atSec: 69, text: 'CDN: purge of /manifests/* requested by deploy pipeline' },
    ],
    rootCause: 'The premiere segments were not cached at the edge, so the hit ratio collapsed and every edge fetched from the origin at once. Origins that run through the app tier could not take the miss traffic.',
    diagnosis: [
      { id: 'cold', text: 'A cold CDN cache sent a miss storm to the origin', correct: true, feedback: 'Yes: protect the origin (origin shield, object storage origin, pre-warming).' },
      { id: 'viewers', text: 'Far more viewers than usual are watching', correct: false, feedback: 'Viewer count is flat; what changed is where the bytes come from.' },
      { id: 'isp', text: 'An ISP routing problem', correct: false, feedback: 'Errors are global and correlate with the release, not one network.' },
      { id: 'encoding', text: 'The new episode was encoded at too high a bitrate', correct: false, feedback: 'Segment sizes are normal.' },
    ],
  },
  teaching: {
    whatHappened: 'The premiere was uncached at the edges. For a minute the origin had to serve a large share of the traffic.',
    why: 'CDN economics depend on the hit ratio. Your origin must survive the moments when the hit ratio is low: releases, purges, new edges.',
    signals: ['CDN hit ratio drop', 'Origin RPS and bandwidth surge', 'Errors concentrated on new content'],
    fixes: [
      { fix: 'Object storage as the origin (not app servers)', tradeoff: 'Requires signed URLs/tokens at the edge for access control.' },
      { fix: 'Origin shield (mid-tier cache) collapses misses from all edges', tradeoff: 'Extra hop; shield cost.' },
      { fix: 'Pre-warm edges before releases', tradeoff: 'Operational process; wasted bandwidth if mispredicted.' },
    ],
    seniorView: 'For media, bandwidth and egress dominate cost and capacity. Keep bytes on the CDN → object storage path and treat the app tier as a control plane.',
  },
  hints: ['20K × 500 KB segments is ~10 GB/s. Can app servers move that?', 'At 10 PB/month, internet egress averages ~$0.05/GB; a CDN averages ~$0.024/GB.', 'What is the CDN origin for video segments?'],
  naiveSolution: design(
    [[['client', 'client', {}, 'Viewers (global)']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 10 }]], [['storage', 'objectStorage'], ['db', 'postgres']]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'storage'], ['app', 'db']],
  ),
  referenceSolution: design(
    [
      [['client', 'client', {}, 'Viewers (global)']],
      [['cdn', 'cdn', { hitRatio: 0.97, originShield: true }], ['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 3 }]],
      [['storage', 'objectStorage'], ['cache', 'redis', { replicas: 1 }], ['db', 'postgres', { readReplicas: 1 }]],
    ],
    [
      ['client', 'cdn'],
      ['client', 'lb'],
      ['cdn', 'storage'],
      ['lb', 'app'],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'db', { timeoutMs: 1000 }],
    ],
    { metrics: true, alerting: true },
  ),
};
