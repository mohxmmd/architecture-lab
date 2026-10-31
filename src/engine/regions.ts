import type { NodeSpec } from './types';

/** Regions a node can be placed in. A design that never sets a region is single-region. */
export const REGIONS = ['us-east', 'eu-west', 'ap-south'] as const;
export type Region = (typeof REGIONS)[number];
export const DEFAULT_REGION: Region = 'us-east';

/** Round-trip time between regions, ms. */
const RTT: Record<string, number> = {
  'us-east|eu-west': 80,
  'us-east|ap-south': 200,
  'eu-west|ap-south': 130,
};

export const regionOf = (n: Pick<NodeSpec, 'region'> | undefined): string => n?.region ?? DEFAULT_REGION;

export function rttMs(a: string, b: string): number {
  if (a === b) return 0;
  return RTT[`${a}|${b}`] ?? RTT[`${b}|${a}`] ?? 150;
}

/** Average RTT to `target` for users spread over `users`, counting only users outside it. */
export function remoteRtt(users: Record<string, number>, target: string): { share: number; ms: number } {
  let share = 0;
  let weighted = 0;
  for (const [r, s] of Object.entries(users)) {
    if (r === target) continue;
    share += s;
    weighted += s * rttMs(r, target);
  }
  return { share, ms: share > 0 ? weighted / share : 0 };
}
