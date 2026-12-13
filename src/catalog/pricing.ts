/**
 * Real-world unit prices, in one place so they can be checked against a price list.
 *
 * Basis: AWS us-east-1 public list prices (stable through 2025–26). Managed, usage-billed services
 * (CDN, egress, load balancer capacity units, DynamoDB, S3, SQS, WAF, API Gateway) use the
 * on-demand list price with AWS's volume tiers. Always-on compute (app servers, workers) uses
 * Graviton instances with a 1-year Savings Plan, which is what most teams pay for steady load
 * (on-demand list is ~1.5× higher). Big customers negotiate private pricing below these numbers,
 * especially for bandwidth.
 */

/** A volume tier: the first `upTo` units of the month (cumulative) cost `usd` each. */
export type Tier = [upTo: number, usd: number];

/** Cost of `units` under cumulative volume tiers. */
export function tiered(units: number, tiers: Tier[]): number {
  let usd = 0;
  let prev = 0;
  for (const [upTo, price] of tiers) {
    if (units <= prev) break;
    usd += (Math.min(units, upTo) - prev) * price;
    prev = upTo;
  }
  return usd;
}

const TB = 1024;

/** Data transfer out to the internet from EC2, S3 or a load balancer, per GB/month. */
export const INTERNET_EGRESS: Tier[] = [
  [10 * TB, 0.09],
  [50 * TB, 0.085],
  [150 * TB, 0.07],
  [Infinity, 0.05],
];

/** CloudFront data transfer out (US, Europe), per GB/month. */
export const CDN_EGRESS: Tier[] = [
  [10 * TB, 0.085],
  [50 * TB, 0.08],
  [150 * TB, 0.06],
  [500 * TB, 0.04],
  [1024 * TB, 0.03],
  [5120 * TB, 0.025],
  [Infinity, 0.02],
];

/** CloudFront HTTPS requests, per million (US, Europe: $0.0100 per 10,000). */
export const CDN_PER_M_REQUESTS = 1.0;

/** API Gateway REST API requests, per million. */
export const API_GATEWAY_PER_M: Tier[] = [
  [333, 3.5],
  [1000, 2.8],
  [20_000, 2.38],
  [Infinity, 1.51],
];

/** Application Load Balancer: hourly charge per load balancer and per LCU, as a month (730 h). */
export const ALB_HOURLY_MONTH = 0.0225 * 730;
export const LCU_MONTH = 0.008 * 730;

/**
 * Load balancer capacity units for an average load. An LCU covers 1 GB/hour processed or
 * 25 new connections/s (among others); you pay for whichever dimension is highest. Assumes
 * ~5% of requests open a new connection (keep-alive reuses the rest).
 */
export function lcus(rps: number, kbPerSec: number): number {
  const gbPerHour = (kbPerSec * 3600) / 1e6;
  const newConnPerSec = rps * 0.05;
  return Math.max(gbPerHour, newConnPerSec / 25);
}

/** ElastiCache (Redis OSS / Valkey) memory, per GB per node per month: cache.r7g.large is 13 GB for $0.219/h ≈ $12.2/GB. */
export const REDIS_PER_GB = 13;
/** ElastiCache for Memcached on the same node types, per GB per node per month. */
export const MEMCACHED_PER_GB = 12;

/** DynamoDB on-demand after the November 2024 price cut, per million request units. */
export const DYNAMO_WRITE_PER_M = 0.625;
export const DYNAMO_READ_PER_M = 0.125;

/** "830 GB", "12.4 TB" or "1.2 PB" for cost line labels. */
export function fmtTB(gb: number): string {
  if (gb >= 1024 * TB) return `${(gb / TB / 1024).toFixed(1)} PB`;
  if (gb >= TB) return `${(gb / TB).toFixed(1)} TB`;
  return `${Math.round(gb)} GB`;
}

/**
 * Always-on EC2 compute (app servers, workers, coordination, ID generators) defaults to a 1-year
 * Savings Plan; on-demand list price is about 1.5× that. Managed services (RDS, ElastiCache,
 * OpenSearch, MSK) are already priced on demand.
 */
export const ON_DEMAND_FACTOR = 1.5;
/** Self-managed Cassandra on i4i.2xlarge: ~$500/month on demand vs ~$450 with a commitment. */
export const CASSANDRA_ON_DEMAND_FACTOR = 500 / 450;

/** Monthly compute price under the platform's pricing model, and a label suffix for the cost line. */
export function computePrice(committedUsd: number, model: 'committed' | 'onDemand', factor = ON_DEMAND_FACTOR): { usd: number; note: string } {
  return model === 'onDemand' ? { usd: committedUsd * factor, note: ' (on-demand)' } : { usd: committedUsd, note: '' };
}

/** RDS gp3 storage, per GB-month for each copy (primary, Multi-AZ standby, every read replica). */
export const GP3_PER_GB = 0.115;
/** DynamoDB standard table storage, per GB-month (per region for global tables). */
export const DYNAMO_STORAGE_PER_GB = 0.25;

/**
 * Data transfer between availability zones: $0.01/GB out of one AZ plus $0.01/GB into the other.
 * Billed for self-managed clusters spread over AZs (Cassandra replicating every write to replicas in
 * other zones). Not billed: RDS Multi-AZ replication, MSK in-cluster replication, S3, and traffic to
 * an ALB, so those components have no cross-AZ line.
 */
export const CROSS_AZ_PER_GB = 0.02;
