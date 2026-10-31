import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  useReactFlow,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react';
import { getComponent } from '../../catalog';
import { useDesign } from '../../state/designStore';
import { ComponentNode } from './ComponentNode';
import { TrafficEdge } from './TrafficEdge';

const nodeTypes = { component: ComponentNode };
const edgeTypes = { traffic: TrafficEdge };

export const DRAG_MIME = 'application/x-al-kind';

export function Canvas() {
  const design = useDesign((s) => s.design);
  const selection = useDesign((s) => s.selection);
  const { moveNode, select, removeElements, connect, addNode } = useDesign.getState();
  const { screenToFlowPosition, fitView } = useReactFlow();
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const nodes: Node[] = useMemo(
    () =>
      design.nodes.map((n) => ({
        id: n.id,
        type: 'component',
        position: n.position,
        data: { nodeId: n.id },
        selected: selection?.type === 'node' && selection.id === n.id,
        deletable: !n.locked,
      })),
    [design.nodes, selection],
  );
  const edges: Edge[] = useMemo(
    () =>
      design.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'traffic',
        data: { edgeId: e.id },
        selected: selection?.type === 'edge' && selection.id === e.id,
      })),
    [design.edges, selection],
  );

  // Deletions arrive through onDelete as one batch (nodes plus their edges), so they are one undo step.
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    for (const c of changes) {
      if (c.type === 'position' && c.position) moveNode(c.id, c.position);
      else if (c.type === 'select' && c.selected) select({ type: 'node', id: c.id });
    }
  }, [moveNode, select]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    for (const c of changes) if (c.type === 'select' && c.selected) select({ type: 'edge', id: c.id });
  }, [select]);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const kind = e.dataTransfer.getData(DRAG_MIME);
    if (!kind) return;
    const pos = screenToFlowPosition({ x: e.clientX - 100, y: e.clientY - 30 });
    addNode(kind, pos);
  };

  const loadSeq = useDesign((s) => s.loadSeq);
  useEffect(() => {
    const t = setTimeout(() => fitView({ padding: 0.2, maxZoom: 1.1 }), 60);
    return () => clearTimeout(t);
  }, [loadSeq, fitView]);

  return (
    <div className="relative h-full w-full" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onDelete={({ nodes: ns, edges: es }) => removeElements(ns.map((n) => n.id), es.map((e) => e.id))}
        onConnect={(c) => {
          if (!c.source || !c.target) return;
          const r = connect(c.source, c.target);
          if (!r.ok && r.reason) setToast(r.reason);
        }}
        onPaneClick={() => select(null)}
        deleteKeyCode={['Backspace', 'Delete']}
        fitView
        minZoom={0.2}
        maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="#283247" />
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap
          position="bottom-right"
          pannable
          zoomable
          nodeColor={(n) => {
            const node = design.nodes.find((x) => x.id === n.id);
            return node ? getComponent(node.kind).color : '#555';
          }}
          maskColor="rgb(7 10 16 / 0.7)"
          style={{ width: 150, height: 96 }}
        />
      </ReactFlow>
      {design.nodes.length <= 2 && (
        <div className="pointer-events-none absolute left-1/2 top-6 -translate-x-1/2 rounded-lg border border-ink-600 bg-ink-850/90 px-4 py-2 text-center text-sm text-ink-300">
          Drag components from the left onto the canvas, then drag from a node's right handle to another node to connect them.
        </div>
      )}
      {toast && (
        <div className="absolute bottom-16 left-1/2 max-w-lg -translate-x-1/2 rounded-lg border border-amber-500/40 bg-ink-850 px-4 py-2 text-sm text-amber-200 shadow-xl">{toast}</div>
      )}
    </div>
  );
}
