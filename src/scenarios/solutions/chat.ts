import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const M = { metrics: true, alerting: true };
const client: NodeTuple = ['client', 'client', {}, 'Mobile apps'];
const shardedPg: NodeTuple = ['db', 'postgres', { shards: 4, partitionKey: 'fine', readReplicas: 1 }];

/** The reference shape with one part swapped out. */
function chatDesign(o: { app?: Record<string, number | boolean>; store?: NodeTuple; queue?: boolean } = {}) {
  const store = o.store ?? shardedPg;
  const queue = o.queue ?? true;
  return design(
    [
      [client],
      [['lb', 'loadBalancer', { nodes: 2 }]],
      [['app', 'appServer', { instances: 34, websocket: true, dbPoolSize: 5, ...o.app }]],
      [['cache', 'redis', { shards: 4, replicas: 1, memoryGB: 12 }], ...(queue ? [['kafka', 'kafka', { partitions: 24, partitionKey: 'fine' }] as NodeTuple] : [])],
      ...(queue ? [[['workers', 'worker', { instances: 4 }] as NodeTuple]] : []),
      [store],
    ],
    [
      ['client', 'lb', { retries: 1, backoff: 'exponential_jitter' }],
      ['lb', 'app'],
      ['app', 'cache', { timeoutMs: 100 }],
      ...(queue ? ([['app', 'kafka', { timeoutMs: 500 }], ['kafka', 'workers'], ['workers', store[0], { timeoutMs: 2000 }]] as EdgeTuple[]) : []),
      ['app', store[0], { timeoutMs: 1000 }],
    ],
    M,
  );
}

export const chatSolution: SolutionGuide = {
  walkthrough: [
    '2M users are online at once and send ~30K messages/s at peak; with history loads and connects the API sees ~50K req/s.',
    'Messages must feel instant. If 2M clients poll every 2 s, that is ~1M requests/s of mostly empty answers: 20× the real traffic. Instead each client keeps one WebSocket open and the server pushes messages down it.',
    'A WebSocket server holds ~100K connections. 2M ÷ (100K × 70%) ≈ 29 servers; 34 leaves room for a lost instance and the reconnect storm. They run at ~59% CPU at peak.',
    'A message must reach the other user\'s connection, which may sit on any of the 34 servers. Redis pub/sub routes it: the sender\'s server publishes to the conversation channel, and the server holding the recipient\'s socket delivers it.',
    '30K message writes/s is too many for one Postgres primary, and delivery should not wait for the disk. The app appends each message to Kafka (keyed by conversation, which keeps order within a chat); workers persist it in batches within the 60 s limit.',
    'History is stored forever (~300 GB/day), so Postgres is sharded 4 ways by conversation, each shard with a read replica for history loads.',
    'The incident is a reconnect storm: every client reconnects at once after a network blip. Clients retry with exponential backoff and jitter, which spreads the herd over a few seconds. Total ~$18.5K/month against $24K, of which ~$6.9K is storage: 30 TB of history on gp3, stored by each primary and its replica.',
  ],
  nodeNotes: {
    lb: 'Terminates 2M long-lived connections and spreads them over the WebSocket servers. Two nodes: losing the only LB would drop every user at once.',
    app: 'WebSocket servers: each holds ~60K open connections, receives messages and pushes them to recipients. Small DB pools (5 each) keep 34 servers × 4 shards within connection limits.',
    cache: 'Redis pub/sub for cross-server delivery, plus presence and session data so reconnects are cheap. 4 shards spread the channels; replicas keep delivery working if a shard dies.',
    kafka: 'Durable log of every message, partitioned by conversation so messages in one chat stay in order. It decouples delivery (fast) from storage (batched).',
    workers: 'Persist messages from Kafka into Postgres. They run flat out at peak and catch up afterwards; the worst storage delay is ~37 s.',
    db: '4 shards by conversation id so one chat\'s history lives on one shard. Each shard has a read replica that serves history loads.',
  },
  alternatives: [
    {
      id: 'polling',
      title: 'HTTP polling with more servers',
      idea: 'No WebSockets: clients ask "anything new?" every 2 s. Scale to 80 app servers to carry the polls.',
      design: chatDesign({ app: { websocket: false, instances: 80 } }),
      expect: 'fail',
      pros: ['Plain HTTP: works through every proxy and is easy to cache and debug', 'Stateless servers'],
      cons: ['~1M polls/s, almost all empty, crush the app tier and then the database: ~6% availability, p99 over 6 s', 'Messages arrive up to 2 s late even on a good day'],
      whenToChoose: 'Small apps, or notifications that can be minutes late. Long polling or Server-Sent Events are the middle ground.',
    },
    {
      id: 'sync-writes',
      title: 'Write each message to Postgres before delivering it',
      idea: 'No Kafka or workers: the app writes every message to the sharded database synchronously.',
      design: chatDesign({ queue: false }),
      expect: 'fail',
      pros: ['A delivered message is always already stored', 'Fewer moving parts and ~$1K/month cheaper'],
      cons: ['30K writes/s on the request path saturate the shards: p99 rises to ~1.1 s, far over the 250 ms target', 'Any database hiccup stops chat delivery'],
      whenToChoose: 'Low message rates, or when strong durability before acknowledgement matters more than latency (e.g. trading).',
    },
    {
      id: 'cassandra',
      title: 'Cassandra for message history',
      idea: 'Keep the WebSocket tier, pub/sub and Kafka, but store messages in a 6-node Cassandra cluster partitioned by conversation.',
      design: chatDesign({ store: ['db', 'cassandra', { nodes: 6 }] }),
      expect: 'pass',
      pros: ['Built for append-heavy, time-ordered writes: add nodes to add write capacity, no manual resharding', '~$7K/month cheaper here (~$11.5K): Cassandra nodes store data on local NVMe that is included in the node price, while the Postgres shards pay for 30 TB of gp3 twice'],
      cons: ['Queries must follow the partition key: no joins or ad-hoc SQL', 'Tombstones from deletes and large partitions (huge group chats) need care', 'A new system for the team to operate'],
      whenToChoose: 'Message volume that keeps growing past what a handful of Postgres shards can take. Discord and others store chat history this way.',
    },
    {
      id: 'single-primary',
      title: 'One big Postgres instead of shards',
      idea: 'Replace the 4 shards with one XLarge primary and two read replicas.',
      design: chatDesign({ store: ['db', 'postgres', { size: 'xlarge', readReplicas: 2 }] }),
      expect: 'pass',
      pros: ['No sharding logic: every query and transaction works', 'Passes today because Kafka smooths the write rate'],
      cons: ['~$4.9K/month more than the sharded design: each XLarge copy (primary and two replicas) stores all 30 TB', 'One primary is a hard write ceiling: the next growth step means sharding under pressure', 'A bigger blast radius when it fails'],
      whenToChoose: 'Early on. Shard when you can see the write ceiling coming, not after you hit it.',
    },
  ],
  facts: [
    { text: 'In 2012 WhatsApp showed a single FreeBSD server running its Erlang chat service with more than 2 million concurrent TCP connections.', source: 'WhatsApp blog, 1 million is so 2011 (2012)' },
    { text: 'The Phoenix web framework (Elixir) held 2 million WebSocket connections on one large server in a 2015 benchmark.', source: 'Phoenix blog, The Road to 2 Million Websocket Connections in Phoenix (2015)' },
    {
      text: 'Discord started on MongoDB, moved its messages to Cassandra within its first year, and in 2022 moved trillions of messages to ScyllaDB, going from 177 Cassandra nodes to 72 ScyllaDB nodes.',
      source: 'Discord engineering blog, How Discord Stores Trillions of Messages (2023)',
    },
    { text: 'WebSockets start as an HTTP request that "upgrades" the connection, so they pass through ports 80 and 443 and most proxies.', source: 'RFC 6455' },
  ],
};
