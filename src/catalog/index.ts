import type { ComponentDefinition } from '../engine/types';
import { apiGateway } from './apiGateway';
import { appServer } from './appServer';
import { cdn } from './cdn';
import { client } from './client';
import { externalService } from './externalService';
import { kafka } from './kafka';
import { loadBalancer } from './loadBalancer';
import { objectStorage } from './objectStorage';
import { postgres } from './postgres';
import { redis } from './redis';
import { worker } from './worker';
import { cassandra } from './cassandra';
import { coordination } from './coordination';
import { dns } from './dns';
import { dynamodb } from './dynamodb';
import { elasticsearch } from './elasticsearch';
import { idGenerator } from './idGenerator';
import { memcached } from './memcached';
import { sqs } from './sqs';
import { vectorDb } from './vectorDb';
import { waf } from './waf';

export const COMPONENTS: ComponentDefinition[] = [
  client,
  dns,
  waf,
  cdn,
  loadBalancer,
  apiGateway,
  appServer,
  worker,
  redis,
  memcached,
  postgres,
  cassandra,
  dynamodb,
  elasticsearch,
  vectorDb,
  objectStorage,
  kafka,
  sqs,
  coordination,
  idGenerator,
  externalService,
];

const BY_KIND: Record<string, ComponentDefinition> = Object.fromEntries(COMPONENTS.map((c) => [c.kind, c]));

export function getComponent(kind: string): ComponentDefinition {
  const def = BY_KIND[kind];
  if (!def) throw new Error(`Unknown component kind: ${kind}`);
  return def;
}

export const hasComponent = (kind: string): boolean => kind in BY_KIND;

/** Whether an edge from `sourceKind` to `targetKind` is allowed. */
export function canConnect(sourceKind: string, targetKind: string): boolean {
  if (!hasComponent(sourceKind) || !hasComponent(targetKind)) return false;
  return getComponent(sourceKind).connectsTo.includes(getComponent(targetKind).role);
}

/** Monthly cost of a component with its default config and no traffic: the "from $X/mo" price in the library. */
export function baseMonthlyCost(def: ComponentDefinition): number {
  try {
    const usage = {
      avgFlow: {},
      servedFlow: {},
      pricingModel: 'committed' as const,
      fromRoles: {},
      types: {},
      scenario: { clientRttMs: 40, workingSetGB: 0, storageGB: 0, concurrentConnections: 0, avgRps: 0 },
      instances: def.instances(def.defaults),
    };
    return def.cost(def.defaults, usage).reduce((a, l) => a + l.usd, 0);
  } catch {
    return 0;
  }
}
