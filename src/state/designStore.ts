import { create } from 'zustand';
import { canConnect, getComponent } from '../catalog';
import type { Config, Design, EdgeConfig, NodeSpec, PlatformConfig } from '../engine/types';
import { DEFAULT_EDGE_CONFIG, DEFAULT_PLATFORM } from '../engine/types';

export type Selection = { type: 'node'; id: string } | { type: 'edge'; id: string } | null;

interface DesignState {
  design: Design;
  selection: Selection;
  past: Design[];
  future: Design[];
  /** Bumps whenever the design changes, so the simulator can pick it up. */
  revision: number;
  /** Bumps when a whole design is loaded (scenario, version, import) so the canvas can re-fit. */
  loadSeq: number;
  setDesign: (d: Design, resetHistory?: boolean) => void;
  addNode: (kind: string, position: { x: number; y: number }) => string;
  moveNode: (id: string, position: { x: number; y: number }) => void;
  updateNodeConfig: (id: string, patch: Config) => void;
  renameNode: (id: string, label: string) => void;
  setRegion: (id: string, region: string | undefined) => void;
  removeNode: (id: string) => void;
  connect: (source: string, target: string) => { ok: boolean; reason?: string };
  updateEdge: (id: string, patch: Partial<EdgeConfig>) => void;
  removeEdge: (id: string) => void;
  removeElements: (nodeIds: string[], edgeIds: string[]) => void;
  setPlatform: (patch: Partial<PlatformConfig>) => void;
  select: (s: Selection) => void;
  undo: () => void;
  redo: () => void;
}

/** Node moves are not undo steps: undoing a config change must not snap dragged nodes back. */
const keepPositions = (target: Design, current: Design): Design => {
  const pos = new Map(current.nodes.map((n) => [n.id, n.position]));
  return { ...target, nodes: target.nodes.map((n) => (pos.has(n.id) ? { ...n, position: pos.get(n.id)! } : n)) };
};

const validSelection = (s: Selection, d: Design): Selection =>
  !s ? null : s.type === 'node' ? (d.nodes.some((n) => n.id === s.id) ? s : null) : d.edges.some((e) => e.id === s.id) ? s : null;

export const emptyDesign = (): Design => ({ nodes: [], edges: [], platform: { ...DEFAULT_PLATFORM } });

let seq = 0;
const newId = (kind: string, existing: NodeSpec[]) => {
  let id = '';
  do id = `${kind}-${(++seq).toString(36)}`;
  while (existing.some((n) => n.id === id));
  return id;
};

export const useDesign = create<DesignState>((set, get) => {
  /** Applies a change with undo history. */
  const commit = (next: Design) => {
    const { design, past } = get();
    set({ design: next, past: [...past.slice(-40), design], future: [], revision: get().revision + 1 });
  };
  return {
    design: emptyDesign(),
    selection: null,
    past: [],
    future: [],
    revision: 0,
    loadSeq: 0,
    setDesign: (d, resetHistory = true) =>
      set({
        design: d,
        selection: null,
        revision: get().revision + 1,
        loadSeq: get().loadSeq + 1,
        // Loading a version keeps history: the design it replaced is one undo away.
        ...(resetHistory ? { past: [], future: [] } : { past: [...get().past.slice(-40), get().design], future: [] }),
      }),
    addNode(kind, position) {
      const { design } = get();
      const def = getComponent(kind);
      const id = newId(kind, design.nodes);
      commit({ ...design, nodes: [...design.nodes, { id, kind, config: { ...def.defaults }, position }] });
      set({ selection: { type: 'node', id } });
      return id;
    },
    moveNode(id, position) {
      const { design } = get();
      // Moves do not affect the simulation: no revision bump, no undo entry.
      set({ design: { ...design, nodes: design.nodes.map((n) => (n.id === id ? { ...n, position } : n)) } });
    },
    updateNodeConfig(id, patch) {
      const { design } = get();
      commit({ ...design, nodes: design.nodes.map((n) => (n.id === id ? { ...n, config: { ...n.config, ...patch } } : n)) });
    },
    renameNode(id, label) {
      const { design } = get();
      commit({ ...design, nodes: design.nodes.map((n) => (n.id === id ? { ...n, label: label || undefined } : n)) });
    },
    setRegion(id, region) {
      const { design } = get();
      commit({ ...design, nodes: design.nodes.map((n) => (n.id === id ? { ...n, region } : n)) });
    },
    removeNode(id) {
      const { design, selection } = get();
      if (design.nodes.find((n) => n.id === id)?.locked) return;
      commit({ ...design, nodes: design.nodes.filter((n) => n.id !== id), edges: design.edges.filter((e) => e.source !== id && e.target !== id) });
      if (selection?.id === id) set({ selection: null });
    },
    connect(source, target) {
      const { design } = get();
      const s = design.nodes.find((n) => n.id === source);
      const t = design.nodes.find((n) => n.id === target);
      if (!s || !t || source === target) return { ok: false, reason: 'Invalid connection.' };
      if (design.edges.some((e) => e.source === source && e.target === target)) return { ok: false, reason: 'Already connected.' };
      if (!canConnect(s.kind, t.kind)) {
        const sd = getComponent(s.kind);
        const td = getComponent(t.kind);
        return { ok: false, reason: `${sd.label} cannot send traffic to ${td.label}. ${sd.label} connects to: ${sd.connectsTo.join(', ') || 'nothing'}.` };
      }
      const id = `${source}->${target}`;
      commit({ ...design, edges: [...design.edges, { id, source, target, config: { ...DEFAULT_EDGE_CONFIG } }] });
      set({ selection: { type: 'edge', id } });
      return { ok: true };
    },
    updateEdge(id, patch) {
      const { design } = get();
      commit({ ...design, edges: design.edges.map((e) => (e.id === id ? { ...e, config: { ...e.config, ...patch } } : e)) });
    },
    removeElements(nodeIds, edgeIds) {
      const { design, selection } = get();
      const nodes = new Set(nodeIds.filter((id) => !design.nodes.find((n) => n.id === id)?.locked));
      const edges = new Set(edgeIds);
      if (!nodes.size && !edges.size) return;
      // One undo step for the whole deletion, including the edges of deleted nodes.
      commit({
        ...design,
        nodes: design.nodes.filter((n) => !nodes.has(n.id)),
        edges: design.edges.filter((e) => !edges.has(e.id) && !nodes.has(e.source) && !nodes.has(e.target)),
      });
      if (selection && (nodes.has(selection.id) || edges.has(selection.id))) set({ selection: null });
    },
    removeEdge(id) {
      const { design, selection } = get();
      commit({ ...design, edges: design.edges.filter((e) => e.id !== id) });
      if (selection?.id === id) set({ selection: null });
    },
    setPlatform(patch) {
      const { design } = get();
      commit({ ...design, platform: { ...design.platform, ...patch } });
    },
    select: (s) => set({ selection: s }),
    undo() {
      const { past, design, future } = get();
      const prev = past[past.length - 1];
      if (!prev) return;
      const restored = keepPositions(prev, design);
      set({ design: restored, past: past.slice(0, -1), future: [design, ...future], revision: get().revision + 1, selection: validSelection(get().selection, restored) });
    },
    redo() {
      const { past, design, future } = get();
      const next = future[0];
      if (!next) return;
      const restored = keepPositions(next, design);
      set({ design: restored, past: [...past, design], future: future.slice(1), revision: get().revision + 1, selection: validSelection(get().selection, restored) });
    },
  };
});
