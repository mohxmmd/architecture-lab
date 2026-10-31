import type { Cloud } from '../engine/clouds';

export const CLOUDS: { id: Cloud; label: string }[] = [
  { id: 'generic', label: 'Generic (vendor-neutral names)' },
  { id: 'aws', label: 'AWS' },
  { id: 'gcp', label: 'Google Cloud' },
  { id: 'azure', label: 'Microsoft Azure' },
];

/** The closest managed product per component kind. Behavior and capacity stay those of the generic component. */
const NAMES: Record<Exclude<Cloud, 'generic'>, Record<string, string>> = {
  aws: {
    dns: 'Route 53',
    waf: 'AWS WAF',
    cdn: 'CloudFront',
    loadBalancer: 'Application Load Balancer',
    apiGateway: 'API Gateway',
    appServer: 'EC2 / ECS service',
    worker: 'ECS workers',
    redis: 'ElastiCache for Redis',
    memcached: 'ElastiCache for Memcached',
    postgres: 'RDS for PostgreSQL',
    cassandra: 'Cassandra on EC2',
    dynamodb: 'DynamoDB',
    elasticsearch: 'OpenSearch Service',
    objectStorage: 'S3',
    kafka: 'MSK (Kafka)',
    sqs: 'SQS',
    zookeeper: 'etcd on EC2',
    idGenerator: 'ID service on Lambda',
  },
  gcp: {
    dns: 'Cloud DNS',
    waf: 'Cloud Armor',
    cdn: 'Cloud CDN',
    loadBalancer: 'Cloud Load Balancing',
    apiGateway: 'API Gateway',
    appServer: 'GKE / Compute Engine',
    worker: 'GKE workers',
    redis: 'Memorystore for Redis',
    memcached: 'Memorystore for Memcached',
    postgres: 'Cloud SQL for PostgreSQL',
    cassandra: 'Cassandra on GCE (or Bigtable)',
    dynamodb: 'Firestore',
    elasticsearch: 'Elastic Cloud on GCP',
    objectStorage: 'Cloud Storage',
    kafka: 'Managed Kafka',
    sqs: 'Pub/Sub',
    zookeeper: 'etcd on GKE',
    idGenerator: 'ID service on Cloud Run',
  },
  azure: {
    dns: 'Azure DNS',
    waf: 'Azure WAF (Front Door)',
    cdn: 'Azure Front Door',
    loadBalancer: 'Application Gateway',
    apiGateway: 'API Management',
    appServer: 'AKS / VM Scale Sets',
    worker: 'AKS workers',
    redis: 'Azure Cache for Redis',
    memcached: 'Memcached on VMs',
    postgres: 'Azure Database for PostgreSQL',
    cassandra: 'Managed Instance for Cassandra',
    dynamodb: 'Cosmos DB',
    elasticsearch: 'Elastic on Azure',
    objectStorage: 'Blob Storage',
    kafka: 'Event Hubs (Kafka API)',
    sqs: 'Service Bus',
    zookeeper: 'etcd on AKS',
    idGenerator: 'ID service on Functions',
  },
};

export function cloudName(kind: string, cloud: Cloud | undefined, fallback: string): string {
  if (!cloud || cloud === 'generic') return fallback;
  return NAMES[cloud][kind] ?? fallback;
}
