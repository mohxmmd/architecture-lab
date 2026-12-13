import { design, type EdgeTuple, type NodeTuple } from '../builder';
import type { SolutionGuide } from '../schema';

const obs = { metrics: true, alerting: true };
const C: NodeTuple[] = [['client', 'client']];
const pipeline: EdgeTuple[] = [['storage', 'kafka'], ['kafka', 'workers'], ['workers', 'storage', { timeoutMs: 5000 }], ['workers', 'db', { timeoutMs: 1000 }]];
const control: EdgeTuple[] = [['lb', 'app'], ['app', 'cache', { timeoutMs: 100 }], ['app', 'db', { timeoutMs: 1000 }]];
const layout = (opts: { cdn?: boolean; queue?: NodeTuple; workers?: number }) => [
  C,
  opts.cdn === false ? [['lb', 'loadBalancer'] as NodeTuple] : [['cdn', 'cdn', { hitRatio: 0.92 }] as NodeTuple, ['lb', 'loadBalancer'] as NodeTuple],
  [['app', 'appServer', { instances: 4 }] as NodeTuple],
  [['storage', 'objectStorage'] as NodeTuple, ['cache', 'redis', { replicas: 1 }] as NodeTuple],
  [opts.queue ?? (['kafka', 'kafka', { partitions: 24 }] as NodeTuple), ['db', 'postgres', { readReplicas: 1 }] as NodeTuple],
  [['workers', 'worker', { instances: opts.workers ?? 10, size: 'large' }] as NodeTuple],
];
const presigned: EdgeTuple[] = [['client', 'cdn'], ['client', 'lb'], ['client', 'storage'], ['cdn', 'storage'], ...control, ...pipeline];

export const fileUploadSolution: SolutionGuide = {
  walkthrough: [
    'Peak is ~400 uploads/s of ~1 MB (400 MB/s in) and ~2,500 downloads/s of ~200 KB (500 MB/s out). Bytes, not requests, are the load: on average that is ~513 TB of downloads a month.',
    'Uploads skip the servers. The app checks the user and returns a presigned URL, and the client PUTs the bytes straight to object storage, which absorbs the 2.5× New Year\'s Eve burst without any sizing.',
    'Downloads go through a CDN with object storage as its origin. A 92% hit ratio keeps the bucket quiet and puts photos a few milliseconds from viewers (P99 ~132 ms against 800 ms).',
    'Thumbnails cost ~25× a normal request, so they cannot run on the request path. Each new object raises a storage event onto Kafka, and 10 large workers make the resizes. During the burst the work waits in Kafka instead of failing; the oldest photo waited ~30 s for its thumbnail, against a 5-minute limit.',
    'The app tier only handles metadata and album lists (~2,100 small requests/s at peak), so 4 medium servers run at ~19%. Redis caches album lists; Postgres with one replica stores photo metadata, not bytes.',
    'Cost: ~$36K/month against $40K. 70% of it is CDN bandwidth (~$25K for 513 TB at CloudFront list tiers) plus ~$2.6K of CDN requests. 100 TB of storage is $2,300, and 420M uploads a month cost ~$2,100 in PUT requests.',
  ],
  nodeNotes: {
    cdn: 'Serves 92% of photo downloads from the edge. At 513 TB a month its bandwidth is the largest line on the bill, and it would be even larger as internet egress from the bucket.',
    lb: 'Fronts the API only: metadata, album lists and presigned URL requests. Because no photo bytes pass through it, it needs ~9 capacity units instead of hundreds.',
    app: 'The control plane: authenticates users, hands out presigned upload URLs and serves metadata. 4 medium servers at ~19% CPU.',
    storage: 'Receives uploads directly from clients, is the CDN\'s origin for downloads, and emits an event for every new object. Scales to this traffic without any configuration.',
    cache: 'Caches album lists (a third of all requests) so they do not hit Postgres. Small: 8 GB with one replica.',
    kafka: 'Buffers "new photo" events. When uploads jump 2.5×, the backlog grows here and the workers catch up afterwards, instead of uploads failing.',
    db: 'Photo and album metadata (owner, key, size, status). One read replica takes read load and is a failover target. It never stores image bytes.',
    workers: '10 large workers make thumbnails and resized versions, the CPU-heavy part. They run flat out at peak and catch up within ~30 s of the burst.',
  },
  alternatives: [
    {
      id: 'blobs-through-app',
      title: 'Upload through the app and store photos in Postgres',
      idea: 'The classic first version: clients POST photos to the API, which writes the bytes into the database and serves them back on download.',
      design: design([C, [['lb', 'loadBalancer']], [['app', 'appServer', { instances: 12 }]], [['db', 'postgres', { size: 'xlarge' }]]], [['client', 'lb'], ['lb', 'app'], ['app', 'db']]),
      expect: 'fail',
      pros: ['One place for everything: metadata and bytes in one transaction', 'Easy to build'],
      cons: ['Blob writes exhaust the database and the app tier saturates: 42.5% availability, P99 over 3 s', '~519 TB of internet egress from app servers (~$30K) plus ~1,300 load balancer capacity units (~$7.6K) put it over budget at $40.5K', 'Backups and replicas of a database full of images are slow and expensive'],
      whenToChoose: 'Tiny files at tiny scale (avatars for an internal tool). Otherwise bytes belong in object storage.',
    },
    {
      id: 'proxy-uploads',
      title: 'Proxy uploads through the app into object storage',
      idea: 'Keep the bucket, CDN and workers, but have clients send photos to the API, which forwards them to object storage.',
      design: design(layout({}), [['client', 'cdn'], ['client', 'lb'], ['cdn', 'storage'], ['app', 'storage', { timeoutMs: 5000 }], ...control, ...pipeline], obs),
      expect: 'pass',
      pros: ['The app can validate, scan or resize files before they are stored', 'No presigned URLs or bucket CORS rules to manage'],
      cons: ['Every upload byte crosses the load balancer: ~585 capacity units, ~$3.4K/month more ($39.6K in total, 99% of the budget)', 'App servers spend their network and threads on slow mobile uploads, so a bigger burst needs more of them'],
      whenToChoose: 'When files must be inspected before they are accepted (compliance, malware scanning) and volumes are moderate.',
    },
    {
      id: 'no-cdn',
      title: 'Downloads straight from the bucket',
      idea: 'Presigned uploads and async workers as in the reference, but viewers download photos directly from object storage.',
      design: design(layout({ cdn: false }), [['client', 'lb'], ['client', 'storage'], ...control, ...pipeline], obs),
      expect: 'pass',
      pros: ['One less service and no cache invalidation when photos are deleted', 'Latency still meets the target (P99 ~148 ms)'],
      cons: ['513 TB of S3 egress at its list tiers is ~$30K, about $5K more than the CDN, which leaves the design at 99% of the budget ($39.7K)', 'No edge to absorb a viral photo, and every viewer waits the full distance to one region'],
      whenToChoose: 'Private files that are rarely downloaded twice (document exports, backups), where a CDN would have few hits.',
    },
    {
      id: 'no-pipeline',
      title: 'Presigned uploads with no processing pipeline',
      idea: 'Uploads and downloads exactly as in the reference, but nothing listens to new uploads: no queue, no workers.',
      design: design(layout({}).slice(0, 4).concat([[['db', 'postgres', { readReplicas: 1 }]]]), [['client', 'cdn'], ['client', 'lb'], ['client', 'storage'], ['cdn', 'storage'], ...control], obs),
      expect: 'fail',
      pros: ['Cheaper: no brokers or workers', 'Uploads and downloads are as fast as the reference'],
      cons: ['Thumbnails and resizes are never made: the processing delay is unbounded, far past the 5-minute limit', 'Every gallery view would download full-size originals'],
      whenToChoose: 'Only when files are served exactly as uploaded (backups, attachments). Anything that needs derived files needs a pipeline.',
    },
    {
      id: 'sqs',
      title: 'SQS instead of Kafka for thumbnail jobs',
      idea: 'Storage events go to a managed queue; workers take jobs from it.',
      design: design(layout({ queue: ['kafka', 'sqs'] }), presigned, obs),
      expect: 'pass',
      pros: ['Nothing to run: no brokers or partitions', 'A little cheaper here ($36.0K/month)', 'S3 can publish events to SQS directly'],
      cons: ['One consumer per message: a second pipeline (say, face detection) needs its own queue or a fan-out topic', 'No replay of old events'],
      whenToChoose: 'A single job per upload. Kafka earns its cost when several systems consume the same stream of events.',
    },
    {
      id: 'fewer-workers',
      title: 'Three workers instead of ten',
      idea: 'The reference with three large workers: the async limit is 5 minutes, so let the backlog wait longer.',
      design: design(layout({ workers: 3 }), presigned, obs),
      expect: 'pass',
      pros: ['$35.3K/month: ~$1K cheaper', 'Every requirement still holds'],
      cons: ['After the New Year\'s Eve burst, thumbnails lag ~224 s: three quarters of the 5-minute limit, with no room for a longer or bigger burst', 'Users see grey placeholders for minutes'],
      whenToChoose: 'When the async limit is generous and you autoscale workers on queue depth to cover bigger bursts.',
    },
  ],
  facts: [
    {
      text: 'S3 supports at least 3,500 PUT/COPY/POST/DELETE and 5,500 GET/HEAD requests per second per key prefix, and you can use as many prefixes as you like.',
      source: 'Amazon S3 performance guidelines',
    },
    {
      text: 'A presigned URL carries a signature that grants one operation on one object for a limited time; with Signature Version 4 it can be valid for at most 7 days.',
      source: 'Amazon S3 documentation, presigned URLs',
    },
    {
      text: 'For large files, S3 multipart upload sends parts of 5 MB to 5 GB in parallel and retries only the parts that fail. AWS recommends it above ~100 MB; a single object can be up to 5 TB.',
      source: 'Amazon S3 documentation, multipart upload',
    },
    {
      text: 'Since December 2020, S3 gives strong read-after-write consistency: a worker that reads an object right after its upload event always sees the new bytes.',
      source: 'AWS News Blog, December 2020',
    },
  ],
};
