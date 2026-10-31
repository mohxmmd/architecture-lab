import { getComponent } from '../catalog';
import type { Config, Design, EdgeConfig, PlatformConfig } from '../engine/types';
import { DEFAULT_EDGE_CONFIG, DEFAULT_PLATFORM } from '../engine/types';

export type NodeTuple = [id: string, kind: string, config?: Config, label?: string, region?: string];
export type EdgeTuple = [source: string, target: string, config?: Partial<EdgeConfig>];

/**
 * Compact design builder. Nodes are laid out in columns by their order in `columns`
 * (each inner array is one column, left → right).
 */
export function design(columns: NodeTuple[][], edges: EdgeTuple[], platform: Partial<PlatformConfig> = {}, locked: string[] = []): Design {
  const nodes = columns.flatMap((col, ci) =>
    col.map(([id, kind, config, label, region], ri) => ({
      id,
      kind,
      label,
      config: { ...getComponent(kind).defaults, ...(config ?? {}) },
      position: { x: 40 + ci * 230, y: 60 + ri * 150 + (col.length === 1 ? 120 : 0) },
      locked: locked.includes(id) || undefined,
      region,
    })),
  );
  return {
    nodes,
    edges: edges.map(([source, target, cfg]) => ({
      id: `${source}->${target}`,
      source,
      target,
      config: { ...DEFAULT_EDGE_CONFIG, ...(cfg ?? {}) },
    })),
    platform: { ...DEFAULT_PLATFORM, ...platform },
  };
}
