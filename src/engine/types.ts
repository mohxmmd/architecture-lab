import type { Cloud } from './clouds';

// Core types for the Architecture Lab simulation engine.
// Units: rates per second, latency in ms, request/response sizes in KB, memory/storage in GB, cost in USD/month.

export type ReqClass = 'read' | 'write' | 'static' | 'media' | 'upload' | 'realtime';

export interface RequestType {
  id: string;
  label: string;
  /** Share of legitimate client traffic (shares of non-malicious types sum to 1). */
  share: number;
  cls: ReqClass;
  reqKB: number;
  respKB: number;
  /** Can be served from Redis (cache-aside). */
  cacheable?: boolean;
  /** Can be served from a CDN edge. Defaults to true for static/media. */
  cdnCacheable?: boolean;
  /** Max CDN hit ratio achievable for this type (long tail of content). */
  cdnMaxHit?: number;
  /** An app server may hand it off to a queue and reply immediately. */
  asyncOk?: boolean;
  /** Must call the external service (payment/SMS/email provider). */
  external?: boolean;
  /** Non-idempotent side effect: duplicated if retried after a timeout without idempotency keys. */
  sideEffect?: boolean;
  /** DB operations per request (default 1). */
  dbOps?: number;
  /** Writes to followers' timelines per message when fanout-on-write is used. */
  fanoutWrite?: number;
  /** Extra DB reads per request when fanout-on-read is used (merge followees' posts). */
  fanoutRead?: number;
  /** Share of this type's traffic that targets the single hottest key (coarse partition key). */
  hotKeyShare?: number;
  /** Hottest-key share when partitioned by a fine-grained key. */
  fineHotKeyShare?: number;
  /** CPU cost multiplier for workers processing this type (e.g. thumbnails, transcoding). */
  processingCost?: number;
  /**
   * The request leaves background work that only a worker does (thumbnails, transcoding). With no
   * worker processing this type, the work never happens and the async delay is reported as 3600 s.
   */
  needsWorker?: boolean;
  /** Attack traffic: counted separately, blocked by rate limiting. Its `share` is relative to legit traffic. */
  malicious?: boolean;
  /** Belongs to a single large tenant (noisy neighbor). */
  tenant?: string;
  /** Posts by celebrity accounts: hybrid fanout skips write-fanout for these. */
  celebrity?: boolean;
  /** Full-text / faceted query: served by a search index when one is connected. */
  search?: boolean;
  /** DB operations per search query when no search index exists (LIKE '%term%' scans). */
  searchCost?: number;
  /** Writes of this type must also update the search index. */
  indexed?: boolean;
  /** Needs a distributed lock around the operation (acquire + release). */
  needsLock?: boolean;
  /** Creates an entity that needs a globally unique id. */
  needsId?: boolean;
}

export type Flow = Record<string, number>;

export type ConfigValue = number | boolean | string;
export type Config = Record<string, ConfigValue>;

export interface NodeSpec {
  id: string;
  kind: string;
  label?: string;
  config: Config;
  position: { x: number; y: number };
  /** Placed by the scenario; cannot be deleted. */
  locked?: boolean;
  /** Region the node runs in (multi-region designs). Unset = the default region. */
  region?: string;
}

export type Backoff = 'none' | 'exponential' | 'exponential_jitter';

export interface EdgeConfig {
  timeoutMs: number;
  retries: number;
  backoff: Backoff;
  /** Max retry traffic as a fraction of base traffic (0 = unlimited). */
  retryBudget: number;
  circuitBreaker: boolean;
}

export interface EdgeSpec {
  id: string;
  source: string;
  target: string;
  config: EdgeConfig;
}

export interface PlatformConfig {
  metrics: boolean;
  logs: boolean;
  tracing: boolean;
  alerting: boolean;
  /** Provider whose names and indicative prices are shown. */
  cloud?: Cloud;
  /** How always-on compute is bought: a 1-year commitment (default) or on-demand list price. */
  pricingModel?: 'committed' | 'onDemand';
}

export interface Design {
  nodes: NodeSpec[];
  edges: EdgeSpec[];
  platform: PlatformConfig;
}

export const DEFAULT_EDGE_CONFIG: EdgeConfig = {
  timeoutMs: 3000,
  retries: 0,
  backoff: 'exponential_jitter',
  retryBudget: 0,
  circuitBreaker: false,
};

export const DEFAULT_PLATFORM: PlatformConfig = { metrics: true, logs: false, tracing: false, alerting: false };

// ---------- Component behavior contract ----------

export type Role =
  | 'client'
  | 'cdn'
  | 'lb'
  | 'gateway'
  | 'compute'
  | 'worker'
  | 'cache'
  | 'db'
  | 'queue'
  | 'storage'
  | 'external'
  | 'dns'
  | 'waf'
  | 'search'
  | 'coord'
  | 'idgen';

export type ForwardMode = 'split' | 'call' | 'async';

export interface Forward {
  target: string;
  type: string;
  /** Rate per second sent to the target. */
  rate: number;
  mode: ForwardMode;
  /** For 'split': probability weight; for 'call': expected calls per served request. Filled by engine. */
  k?: number;
  /** Failure of an optional call does not fail the parent (e.g. cache lookup falls back to DB). */
  optional?: boolean;
  /** This forward is part of the retried portion (tagged for duplicate detection). */
  retried?: number;
}

/** Runtime modifiers set by failures/chaos each tick. */
export interface Modifiers {
  down: boolean;
  latencyMult: number;
  capacityMult: number;
  errorRate: number;
  hotKeyExpired: boolean;
  hotKeyBoost: number;
  warmness: number; // 0..1, cold cache multiplies hit ratio
  trafficMult: number;
  typeMult: Record<string, number>;
  replicaApplyMult: number;
  badDeploy: boolean;
  /** Memory-leak growth (0 = none); drives GC-pressure logs. */
  leak: number;
  /** Pods are being OOMKilled and restarted (Kubernetes memory limits). */
  oomKills: boolean;
  /** Share of this node's instances that are dead (a load balancer without health checks keeps sending them traffic). */
  deadShare: number;
}

export const neutralMods = (): Modifiers => ({
  down: false,
  latencyMult: 1,
  capacityMult: 1,
  errorRate: 0,
  hotKeyExpired: false,
  hotKeyBoost: 0,
  warmness: 1,
  trafficMult: 1,
  typeMult: {},
  replicaApplyMult: 1,
  badDeploy: false,
  leak: 0,
  oomKills: false,
  deadShare: 0,
});

export interface Neighbor {
  id: string;
  kind: string;
  role: Role;
  config: Config;
  edge: EdgeSpec;
}

export interface ResourceUse {
  name: string;
  used: number;
  capacity: number;
  /** Informational (memory, connections): only counts toward utilization once exceeded. */
  info?: boolean;
}

export interface ProcessResult {
  /** Requests accepted for processing per type (after drops). */
  served: Flow;
  /** Requests rejected by capacity/connection limits per type (errors). */
  dropped: Flow;
  /** Requests intentionally rejected by policy (rate limit / quota) per type. */
  blocked?: Flow;
  /** New backlog to carry into next tick. */
  backlog?: Flow;
  forwards: Forward[];
  /** Own processing latency in ms (median, including queueing). */
  latencyMs: number;
  /** Optional per-type override of own latency. */
  latencyByType?: Record<string, number>;
  /** Own failure probability for served requests (error modifiers etc). */
  failProb?: number;
  resources: ResourceUse[];
  /** Parallelism used for queueing approximation / display. */
  instances: number;
  /** Extra metrics for display (lag, hitRatio, connections...). */
  extra?: Record<string, number>;
  /** Log lines hints: key -> count. */
  events?: string[];
  /** Duplicate side effects per second created at this node. */
  duplicates?: number;
  /** Messages lost per second at this node. */
  lost?: number;
  /** Stale reads per second served by this node. */
  staleReads?: number;
}

export interface NodeRuntime {
  backlog: Flow;
  instances: number;
  scaleCooldown: number;
  /** Per-node free-form state (lag, replication lag, dlq...). */
  state: Record<string, number>;
  mods: Modifiers;
  /** Previous-tick downstream-inclusive mean latency (ms) per type, for Little's law. */
  prevDownLatencyMs: number;
  prevHealthDown: boolean;
  recoveringTicks: number;
}

export interface ProcessContext {
  t: number;
  dt: number;
  node: NodeSpec;
  def: ComponentDefinition;
  runtime: NodeRuntime;
  out: Neighbor[];
  inEdges: EdgeSpec[];
  types: Record<string, RequestType>;
  scenario: SimScenarioContext;
  /** Read another node's previous-tick view (for hit ratios, consumer capacity...). */
  peek: (nodeId: string) => PeekView | undefined;
  /** Traffic emitted by clients this tick (per type), for connection shares and quotas. */
  clientFlow: Flow;
  /** Upstream nodes connected to this node (for connection demand). */
  upstream: { node: NodeSpec; def: ComponentDefinition; runtime: NodeRuntime }[];
}

export interface PeekView {
  node: NodeSpec;
  def: ComponentDefinition;
  runtime: NodeRuntime;
  lastMetrics?: NodeMetrics;
}

export interface SimScenarioContext {
  clientRttMs: number;
  workingSetGB: number;
  storageGB: number;
  /**
   * Data held by the system-of-record database, when most of `storageGB` is files in object storage
   * (photos, video, archived history). Unset = the database holds all of `storageGB`.
   */
  dbStorageGB?: number;
  concurrentConnections: number;
  /** Average rps used for usage-based cost. */
  avgRps: number;
  /** Where users are, by region share (multi-region scenarios). Unset = users are next to the default region. */
  userRegions?: Record<string, number>;
}

export type ConfigField =
  | { key: string; label: string; type: 'number'; min: number; max: number; step?: number; help?: string }
  | { key: string; label: string; type: 'boolean'; help?: string }
  | { key: string; label: string; type: 'select'; options: { value: string; label: string }[]; help?: string };

export interface CostLine {
  label: string;
  usd: number;
}

export interface ComponentDefinition {
  kind: string;
  role: Role;
  label: string;
  category: 'Edge' | 'Networking' | 'Compute' | 'Storage' | 'Messaging' | 'Coordination' | 'External';
  icon: string;
  color: string;
  description: string;
  defaults: Config;
  configSchema: ConfigField[];
  /** Kinds that may be connected as downstream targets. */
  connectsTo: Role[];
  instances: (cfg: Config) => number;
  process: (inflow: Flow, ctx: ProcessContext) => ProcessResult;
  cost: (cfg: Config, usage: UsageContext) => CostLine[];
  tradeoffs: { pros: string[]; cons: string[] };
  /** Beginner briefing shown when a lesson introduces this component. */
  learn?: { why: string; scaling: string; realWorld: string; pairsWith: string };
  /** How the cost lines map to a real product and its list price (shown with the reference solution). */
  pricing?: string;
  failureModes: string[];
  /** Whether this node is redundant (no single point of failure) for SPOF detection. */
  redundant: (cfg: Config) => boolean;
  /** Short status line shown on the canvas card. */
  summary?: (cfg: Config) => string;
}

export interface UsageContext {
  /** Average rps per type arriving at this node, retries included. */
  avgFlow: Flow;
  /** Average rps per type this node actually served (excludes rejected and throttled requests). */
  servedFlow: Flow;
  /** Average inflow split by the role of the sending node (for egress pricing). */
  fromRoles: Partial<Record<Role, Flow>>;
  types: Record<string, RequestType>;
  scenario: SimScenarioContext;
  /** Instances to bill: configured count, or for autoscaled nodes the average count scaled to average traffic. */
  instances: number;
  /** How always-on compute is bought (see `PlatformConfig.pricingModel`). */
  pricingModel: 'committed' | 'onDemand';
}

// ---------- Outputs ----------

export type Health = 'healthy' | 'warning' | 'saturated' | 'failing' | 'down' | 'recovering';

export interface NodeMetrics {
  inRps: number;
  servedRps: number;
  droppedRps: number;
  blockedRps: number;
  utilization: number;
  limitingResource: string;
  resources: ResourceUse[];
  latencyMs: number;
  errorRate: number;
  health: Health;
  instances: number;
  queue: number;
  extra: Record<string, number>;
  events: string[];
}

export interface EdgeMetrics {
  rps: number;
  errorRate: number;
  retryRps: number;
  breaker: 'closed' | 'open' | 'half_open';
}

export interface TraceSpan {
  nodeId: string;
  start: number;
  duration: number;
  depth: number;
  error?: boolean;
  timeout?: boolean;
}

export interface Trace {
  type: string;
  totalMs: number;
  error: boolean;
  spans: TraceSpan[];
}

export interface SimFrame {
  t: number;
  offeredRps: number;
  legitRps: number;
  /** Legit requests not intentionally blocked by policy (denominator of availability). */
  attemptedRps: number;
  goodputRps: number;
  errorRate: number;
  blockedRps: number;
  p50: number;
  p95: number;
  p99: number;
  asyncDelaySec: number;
  duplicatesPerSec: number;
  lostPerSec: number;
  staleReadRate: number;
  costPerMonth: number;
  nodes: Record<string, NodeMetrics>;
  edges: Record<string, EdgeMetrics>;
  activeFailures: string[];
}

export interface ActiveFailure {
  id: string;
  kind: string;
  target: string;
  params: Record<string, number | string>;
  startedAt: number;
  durationSec: number; // 0 = until cleared
}
