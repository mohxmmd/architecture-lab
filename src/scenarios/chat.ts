import type { Design, Flow } from '../engine/types';
import { design } from './builder';
import { STANDARD_TIMELINE, type Scenario } from './schema';

const CONNECTIONS = 2_000_000;
const PEAK = 50_000;

/** Without WebSockets, every connected client polls for new messages every 2 seconds. */
function pollingLoad(d: Design, baseRps: number): Flow {
  const ws = d.nodes.some((n) => n.kind === 'appServer' && n.config.websocket === true);
  if (ws) return {};
  return { poll: (CONNECTIONS / 2) * (baseRps / PEAK) };
}

export const chat: Scenario = {
  id: 'chat',
  tier: 3,
  title: 'Chat System',
  tagline: 'Millions of persistent connections, real-time fanout and a reconnect storm.',
  brief: 'Build a chat app like WhatsApp or Slack DMs.',
  concepts: ['websockets', 'pub-sub', 'connection-limits', 'async-persistence', 'sharding', 'thundering-herd'],
  clarify: {
    maxAsks: 7,
    questions: [
      { id: 'concurrent', q: 'How many users are online at the same time?', quality: 'critical', answer: '~2 million concurrent connections at peak.' },
      { id: 'messages', q: 'How many messages per second?', quality: 'critical', answer: '~30K messages/s at peak, plus history loads: ~50K req/s total.' },
      { id: 'latency', q: 'How fast must messages be delivered?', quality: 'critical', answer: 'Send-to-receive P99 under 250ms.' },
      { id: 'push', q: 'Is polling acceptable, or must messages be pushed?', quality: 'critical', answer: 'Messages should feel instant. Polling every 2s would mean ~1M req/s of mostly empty polls.' },
      { id: 'ordering', q: 'Do messages need to be ordered?', quality: 'useful', answer: 'Yes, within a conversation.' },
      { id: 'history', q: 'How long is history kept?', quality: 'useful', answer: 'Forever; loaded when a chat is opened.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$24,000/month, including ~30 TB of message history.' },
      { id: 'group', q: 'How big can groups get?', quality: 'useful', answer: 'Up to 256 members in this version.' },
      { id: 'stickers', q: 'Should we support animated stickers?', quality: 'irrelevant', answer: 'Product question.' },
      { id: 'font', q: 'Which font should the app use?', quality: 'irrelevant', answer: 'Not architecture.' },
    ],
  },
  estimation: [
    { id: 'polls', label: 'Polling load if clients poll every 2s', unit: 'req/s', truth: 1_000_000, steps: ['2,000,000 connections ÷ 2s', '= 1,000,000 polls/s, almost all returning nothing'] },
    { id: 'servers', label: 'WebSocket servers needed (100K conns each, 70% target)', unit: 'servers', truth: 29, steps: ['2,000,000 ÷ (100,000 × 0.7) ≈ 29 servers'] },
    { id: 'writes', label: 'Message writes per second', unit: 'writes/s', truth: 30_000, steps: ['~60% of 50K req/s are sends ≈ 30K/s', 'Too many for one Postgres primary: persist asynchronously and shard'] },
    { id: 'storage', label: 'Message storage per day (200 B each)', unit: 'GB', truth: 300, steps: ['~1.5B messages/day × 200 B ≈ 300 GB/day'] },
  ],
  types: [
    { id: 'send', label: 'send message', share: 0.6, cls: 'realtime', reqKB: 0.3, respKB: 0.1, hotKeyShare: 0.02 },
    { id: 'history', label: 'load history', share: 0.35, cls: 'read', reqKB: 0.2, respKB: 2, cacheable: true },
    { id: 'connect', label: 'connect / auth', share: 0.05, cls: 'read', reqKB: 0.5, respKB: 0.2, cacheable: true },
    { id: 'poll', label: 'poll for new messages', share: 0, cls: 'read', reqKB: 0.2, respKB: 0.1 },
  ],
  peakRps: PEAK,
  avgRps: 20_000,
  context: { clientRttMs: 40, workingSetGB: 40, storageGB: 30_000, concurrentConnections: CONNECTIONS },
  extraTraffic: pollingLoad,
  timeline: STANDARD_TIMELINE,
  requirements: { availability: 0.999, p99Ms: 250, budget: 24000, maxAsyncDelaySec: 60 },
  starter: design([[['client', 'client', {}, 'Mobile apps']]], [], {}, ['client']),
  incident: {
    atSec: 70,
    durationSec: 30,
    failure: 'reconnect_storm',
    target: 'role:client',
    params: { factor: 30 },
    title: 'Connection errors after the edge network blipped',
    changes: [{ atSec: 68, text: 'Network: edge provider BGP flap (2s), all clients disconnected' }],
    rootCause: 'Every client reconnected after the blip. Clients that retry on a fixed schedule reconnect in lockstep: connect/auth requests spike ~30×, saturating the tier that handles the handshake. Jittered backoff spreads the same reconnects out (~10×).',
    diagnosis: [
      { id: 'herd', text: 'A synchronized reconnect storm (thundering herd of connect/auth requests)', correct: true, feedback: 'Yes. Clients need jittered reconnect backoff, and the tier needs headroom.' },
      { id: 'msgs', text: 'Users are sending far more messages', correct: false, feedback: 'Sends are flat. Look at which request type spiked.' },
      { id: 'db', text: 'The message database is failing', correct: false, feedback: 'Writes are queued and the DB looks fine.' },
      { id: 'leak', text: 'Memory leak in the WebSocket servers', correct: false, feedback: 'No gradual growth; it was a sudden spike right after the network blip.' },
    ],
  },
  teaching: {
    whatHappened: 'A brief network blip disconnected every client, and they all reconnected. Clients without jitter came back in lockstep (~30× the normal connect rate); with jittered backoff the same reconnects arrived spread out (~10×).',
    why: 'Clients with fixed retry timing synchronize, so a 2-second blip becomes a thundering herd.',
    signals: ['Spike of connect/auth requests', 'Open-connection count dropping then surging', 'Errors only on connect paths'],
    fixes: [
      { fix: 'Jittered exponential reconnect backoff in clients', tradeoff: 'Some users wait a few seconds longer to reconnect.' },
      { fix: 'Headroom on the connection tier + cached sessions', tradeoff: 'Idle capacity costs money.' },
      { fix: 'Admission control (shed connects with 503 + Retry-After)', tradeoff: 'Some users see temporary errors.' },
    ],
    seniorView: 'Persistent-connection systems fail differently: what matters is connection count and churn, not just RPS. Always design client reconnect behaviour.',
  },
  hints: ['How many requests do 2M clients make if each polls every 2s?', 'WebSocket servers hold ~100K connections each.', 'Should a chat message wait for the database write?'],
  naiveSolution: design(
    [[['client', 'client', {}, 'Mobile apps']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 20 }]], [['db', 'postgres', { size: 'xlarge', readReplicas: 2 }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db']],
  ),
  referenceSolution: design(
    [
      [['client', 'client', {}, 'Mobile apps']],
      [['lb', 'loadBalancer', { nodes: 2 }]],
      [['app', 'appServer', { instances: 34, websocket: true, dbPoolSize: 5 }]],
      [['cache', 'redis', { shards: 4, replicas: 1, memoryGB: 12 }], ['kafka', 'kafka', { partitions: 24, partitionKey: 'fine' }]],
      [['workers', 'worker', { instances: 4 }]],
      [['db', 'postgres', { shards: 4, partitionKey: 'fine', readReplicas: 1 }]],
    ],
    [
      ['client', 'lb', { retries: 1, backoff: 'exponential_jitter' }],
      ['lb', 'app'],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'kafka', { timeoutMs: 500 }],
      ['app', 'db', { timeoutMs: 1000 }],
      ['kafka', 'workers'],
      ['workers', 'db', { timeoutMs: 2000 }],
    ],
    { metrics: true, alerting: true },
  ),
};
