import { design } from './builder';
import type { Scenario } from './schema';

export const iotTelemetry: Scenario = {
  id: 'iot-telemetry',
  tier: 3,
  title: 'IoT Telemetry',
  tagline: '60,000 sensor writes per second, all day. Where do they go?',
  brief: 'Collect readings from millions of smart meters and show them on customer dashboards.',
  concepts: ['write-heavy', 'wide-column-stores', 'partition-keys', 'queues-as-buffers'],
  clarify: {
    maxAsks: 6,
    questions: [
      { id: 'devices', q: 'How many devices, and how often do they report?', quality: 'critical', answer: '~3 million meters, each sending a reading every ~60 s; peaks of ~60,000 readings/s when they sync on the hour.' },
      { id: 'reads', q: 'How is the data read?', quality: 'critical', answer: 'Customers view dashboards for their own meter over a time range (~2,000 requests/s). No cross-device joins.' },
      { id: 'loss', q: 'Can we lose readings or show them late?', quality: 'critical', answer: 'Not lose them. Dashboards can be up to a minute behind.' },
      { id: 'retention', q: 'How long do we keep raw readings?', quality: 'critical', answer: '13 months raw (year-over-year comparison), then downsampled.' },
      { id: 'size', q: 'How big is one reading?', quality: 'useful', answer: '~300 bytes: device id, timestamp, a few metrics.' },
      { id: 'latency', q: 'What latency does the device API need?', quality: 'useful', answer: 'P99 under 200 ms to acknowledge a reading.' },
      { id: 'budget', q: 'Budget?', quality: 'useful', answer: '$14,000/month.' },
      { id: 'protocol', q: 'MQTT or HTTP?', quality: 'irrelevant', answer: 'The gateway vendor handles that; we receive HTTPS.' },
    ],
  },
  estimation: [
    { id: 'writes', label: 'Peak readings per second', unit: 'req/s', truth: 60_000, steps: ['3M devices syncing within ~50 s of the hour', '≈ 60,000 readings/s'] },
    { id: 'daily', label: 'Raw data per day', unit: 'GB', truth: 1300, steps: ['3M devices × 1,440 readings/day × 300 B', '≈ 1.3 TB/day (before replication)'] },
    { id: 'stored', label: 'Raw data kept (13 months, RF=3)', unit: 'TB', truth: 1500, steps: ['1.3 TB/day × 395 days ≈ 510 TB', '× 3 replicas ≈ 1.5 PB on disk'] },
  ],
  types: [
    { id: 'reading', label: 'POST /readings', share: 0.97, cls: 'write', reqKB: 0.3, respKB: 0.1, asyncOk: true, hotKeyShare: 0.3, fineHotKeyShare: 0.0005 },
    { id: 'dashboard', label: 'GET /meters/:id/usage', share: 0.03, cls: 'read', reqKB: 0.3, respKB: 8, cacheable: true, dbOps: 3, fineHotKeyShare: 0.001 },
  ],
  peakRps: 60_000,
  avgRps: 30_000,
  context: { clientRttMs: 60, workingSetGB: 20, storageGB: 500_000, concurrentConnections: 0 },
  timeline: {
    durationSec: 180,
    keyframes: [
      [0, 0.5],
      [20, 1],
      [160, 1],
      [180, 0.6],
    ],
  },
  requirements: { availability: 0.999, p99Ms: 200, budget: 14000, maxAsyncDelaySec: 60, maxLostMessages: 0 },
  starter: design([[['client', 'client', {}, 'Smart meters']]], [], {}, ['client']),
  incident: {
    atSec: 70,
    durationSec: 30,
    failure: 'traffic_spike',
    target: 'role:client',
    params: { factor: 1.7 },
    title: 'A firmware update made every meter resend its buffer',
    changes: [
      { atSec: 66, text: 'Firmware 4.2 rolled out to all meters: flushes locally buffered readings after reboot' },
    ],
    rootCause: 'After the firmware update, meters rebooted and uploaded their buffered readings at once: ingest jumped ~1.7× for half a minute.',
    diagnosis: [
      { id: 'burst', text: 'A synchronized burst of device uploads after the firmware rollout', correct: true, feedback: 'Yes. Ingest jumped right after the rollout. With a queue in front of the writers, the burst becomes consumer lag that drains afterwards instead of write errors.' },
      { id: 'node', text: 'A database node died', correct: false, feedback: 'All storage nodes are up. Ingest volume changed, not capacity.' },
      { id: 'dashboards', text: 'Customers opened many dashboards', correct: false, feedback: 'Dashboard traffic is a small share and only rose in proportion. The readings are what spiked.' },
      { id: 'ddos', text: 'A DDoS attack from compromised devices', correct: false, feedback: 'The requests are authenticated readings from your own meters, triggered by your rollout.' },
    ],
  },
  teaching: {
    whatHappened: 'Tens of thousands of small writes per second, forever, overwhelm a single-primary relational database. A wide-column store spreads writes across many nodes, and a log (Kafka) in front absorbs bursts so storage writes at a steady pace.',
    why: 'Postgres writes go to one primary per shard and every write updates B-tree indexes in place. LSM-based stores (Cassandra, ScyllaDB) append sequentially and spread partitions over the ring, so write capacity grows with nodes.',
    signals: ['Primary CPU at 100% on writes while reads are tiny', 'With Kafka: consumer lag grows during the burst and drains after', 'Hot partition logs when the partition key is coarse (e.g. by day)'],
    fixes: [
      { fix: 'Cassandra / ScyllaDB with partition key (device_id, day) and RF=3 at QUORUM', tradeoff: 'Query-first modeling; no ad-hoc queries; operational effort.' },
      { fix: 'Kafka in front of the writers to buffer bursts', tradeoff: 'Readings show up on dashboards with a delay.' },
      { fix: 'A time-series database (TimescaleDB, InfluxDB) with downsampling', tradeoff: 'Great for this access pattern; another specialized system.' },
      { fix: 'DynamoDB', tradeoff: 'No servers, but 60K sustained writes/s needs a quota raise and costs far more than self-hosted at this volume.' },
    ],
    seniorView: 'For write-heavy telemetry, the partition key is the design: it decides hot spots, query efficiency and how data ages out (time-bucketed partitions + TTL).',
  },
  hints: [
    '60K writes/s is ~10× what a large Postgres primary can do. Sharding it means managing 10+ primaries yourself.',
    'Readings are only read per device over time: a natural partition key.',
    'Device uploads come in bursts. What would absorb them?',
  ],
  naiveSolution: design(
    [[['client', 'client', {}, 'Smart meters']], [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 16 }]], [['db', 'postgres', { size: 'xlarge', readReplicas: 1 }]]],
    [['client', 'lb'], ['lb', 'app'], ['app', 'db', { timeoutMs: 1000 }]],
  ),
  referenceSolution: design(
    [
      [['client', 'client', {}, 'Smart meters']],
      [['lb', 'loadBalancer']],
      [['app', 'appServer', { instances: 20 }]],
      [['kafka', 'kafka', { brokers: 3, partitions: 24, replicationFactor: 3, partitionKey: 'fine' }], ['cache', 'redis', { memoryGB: 24 }]],
      [['workers', 'worker', { instances: 18, size: 'large', concurrency: 200 }]],
      [['cas', 'cassandra', { nodes: 10, replicationFactor: 3, consistency: 'quorum', partitionKey: 'fine' }]],
    ],
    [
      ['client', 'lb'],
      ['lb', 'app'],
      ['app', 'kafka', { timeoutMs: 500 }],
      ['app', 'cache', { timeoutMs: 100 }],
      ['app', 'cas', { timeoutMs: 1000 }],
      ['kafka', 'workers'],
      ['workers', 'cas', { timeoutMs: 1000, retries: 2 }],
    ],
    { metrics: true, alerting: true },
  ),
};
