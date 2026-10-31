/**
 * Indicative list-price differences between providers, relative to the generic
 * catalog prices (which follow AWS on-demand list prices). Real bills depend on
 * discounts, commitments and region; these only show that the choice matters.
 */
export type Cloud = 'generic' | 'aws' | 'gcp' | 'azure';

const FACTORS: Record<Cloud, Record<string, number>> = {
  generic: {},
  aws: {},
  gcp: { appServer: 0.92, worker: 0.92, postgres: 0.95, redis: 1.1, memcached: 1.05, kafka: 1.15, dynamodb: 1.1, cdn: 0.9, objectStorage: 0.9, elasticsearch: 1.05 },
  azure: { appServer: 1.0, worker: 1.0, postgres: 1.05, redis: 0.95, dynamodb: 1.3, sqs: 1.1, cdn: 1.05, waf: 1.1, default: 1.02 },
};

export function cloudCostFactor(cloud: Cloud | undefined, kind: string): number {
  const f = FACTORS[cloud ?? 'generic'] ?? {};
  return f[kind] ?? f.default ?? 1;
}
