"use client";
// ERD canvas: React Flow surface, bottom control bar, sample banner, empty state.
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MiniMap,
  Panel,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  type Connection,
  type EdgeTypes,
  type NodeChangeset,
  type NodeTypes,
  type OnConnectStart,
  type OnSelectionChangeFunc,
} from "@xyflow/react";
import { useErdStore } from "./store";
import { useDiagramStore } from "./app-stores";
import { useNotationStore } from "./notation";
import { useT } from "./i18n";
import { estimateNodeSize } from "./node-size";
import { EntityNode } from "./nodes/EntityNode";
import { MemoNode } from "./nodes/MemoNode";
import { RelationshipEdge } from "./edges/RelationshipEdge";
import { ExclusiveArcs } from "./edges/ExclusiveArcs";
import { RelationshipTypePicker } from "./RelationshipTypePicker";
import { ContextMenu } from "./ContextMenu";
import { FIT_VIEW_OPTIONS, useCanvasActions } from "./canvas-actions";
import { confirmDeleteEntity, confirmDeleteMemo, confirmDeleteRelationship } from "./actions";
import type { ErdFlowNode, RelationshipFlowEdge } from "./flow-types";
import { LockBanner } from "./workbench/LockBanner";

export const nodeTypes: NodeTypes = { entity: EntityNode, memo: MemoNode };
export const edgeTypes: EdgeTypes = { relationship: RelationshipEdge };

/** Subtype handles are named `st:<subtypeId>:<side>` (see EntityNode). */
const subtypeOfHandle = (h: string | null | undefined) => (h?.startsWith("st:") ? h.split(":")[1] : undefined);

function CanvasControls({
  isFullscreen,
  onToggleFullscreen,
}: {
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}) {
  const t = useT();
  const { zoom } = useViewport();
  const { fit, zoomIn, zoomOut, runLayout, exportPng, exportSql } = useCanvasActions();
  const entityCount = useErdStore((s) => s.entities.length);
  const collapsedCount = useErdStore((s) => s.collapsedEntityIds.length);
  const setAllEntitiesCollapsed = useErdStore((s) => s.setAllEntitiesCollapsed);
  const attrSymbols = useNotationStore((s) => s.attrSymbols);
  const toggleAttrSymbols = useNotationStore((s) => s.toggleAttrSymbols);
  const allCollapsed = entityCount > 0 && collapsedCount >= entityCount;
  const btn =
    "w-7 h-7 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-variant hover:text-on-surface transition-colors cursor-pointer";

  return (
    <Panel position="bottom-left">
      <div className="glass-toolbar rounded-md border border-outline-variant p-0.5 flex flex-wrap items-center gap-0.5 shadow-md">
        <button className={btn} title={t("canvas.zoomOut")} onClick={zoomOut}>
          <span className="material-symbols-outlined text-[17px]">zoom_out</span>
        </button>
        <span className="font-mono text-[11px] text-on-surface-variant px-2 min-w-12 text-center select-none">
          {Math.round(zoom * 100)}%
        </span>
        <button className={btn} title={t("canvas.zoomIn")} onClick={zoomIn}>
          <span className="material-symbols-outlined text-[17px]">zoom_in</span>
        </button>
        <div className="w-px h-4 bg-outline-variant mx-0.5" />
        <button className={btn} title={t("canvas.fitView")} onClick={fit}>
          <span className="material-symbols-outlined text-[17px]">fit_screen</span>
        </button>
        <div className="w-px h-4 bg-outline-variant mx-0.5" />
        <button
          className={btn}
          title={t(allCollapsed ? "canvas.expandAll" : "canvas.collapseAll")}
          data-testid="collapse-all-toggle"
          onClick={() => setAllEntitiesCollapsed(!allCollapsed)}
        >
          <span className="material-symbols-outlined text-[17px]">{allCollapsed ? "unfold_more" : "unfold_less"}</span>
        </button>
        <button
          className={`${btn} ${attrSymbols ? "bg-surface-variant text-primary" : ""}`}
          title={t(attrSymbols ? "notation.iconsOn" : "notation.symbolsOn")}
          data-testid="attr-symbols-toggle"
          onClick={toggleAttrSymbols}
        >
          <span className="material-symbols-outlined text-[17px]">tag</span>
        </button>
        <div className="w-px h-4 bg-outline-variant mx-0.5" />
        <button className={btn} title={t("canvas.autoLayout")} onClick={runLayout}>
          <span className="material-symbols-outlined text-[17px]">account_tree</span>
        </button>
        <button className={btn} title={t("canvas.exportPng")} onClick={exportPng}>
          <span className="material-symbols-outlined text-[17px]">photo_camera</span>
        </button>
        <button className={btn} title={t("canvas.exportSql")} onClick={exportSql}>
          <span className="material-symbols-outlined text-[17px]">database</span>
        </button>
        <div className="w-px h-4 bg-outline-variant mx-0.5" />
        <button
          className={btn}
          title={t(isFullscreen ? "canvas.exitFullscreen" : "canvas.fullscreen")}
          onClick={onToggleFullscreen}
        >
          <span className="material-symbols-outlined text-[17px]">{isFullscreen ? "fullscreen_exit" : "fullscreen"}</span>
        </button>
      </div>
    </Panel>
  );
}

/** Double-click on empty pane adds a memo there. */
function PaneDoubleClickMemo() {
  const rf = useReactFlow();
  const addMemo = useErdStore((s) => s.addMemo);
  useEffect(() => {
    const pane = document.querySelector(".react-flow__pane");
    if (!pane) return;
    const onDbl = (ev: Event) => {
      const e = ev as MouseEvent;
      const target = e.target as HTMLElement;
      if (
        target.closest(".react-flow__node") ||
        target.closest(".react-flow__edge") ||
        target.closest(".react-flow__edgelabel-renderer")
      )
        return;
      const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addMemo({ x: p.x - 110, y: p.y - 70 });
    };
    pane.addEventListener("dblclick", onDbl);
    return () => pane.removeEventListener("dblclick", onDbl);
  }, [rf, addMemo]);
  return null;
}

/** An entity just added here is selected at once: move the canvas just enough to show it. */
function ShowNewEntity() {
  const rf = useReactFlow();
  const entities = useErdStore((s) => s.entities);
  const selectedId = useErdStore((s) => s.selectedEntityId);
  const known = useRef(new Set<string>());
  useEffect(() => {
    const added = entities.filter((e) => !known.current.has(e.id));
    const first = known.current.size === 0; // React Flow fits the first one itself
    known.current = new Set(entities.map((e) => e.id));
    if (first || added.length !== 1 || added[0].id !== selectedId) return;
    const pos = useErdStore.getState().nodePositions[selectedId];
    const pane = document.querySelector(".react-flow")?.getBoundingClientRect();
    if (!pos || !pane) return;
    const { x, y, zoom } = rf.getViewport();
    const size = estimateNodeSize(added[0]);
    const margin = 40;
    /** shift that brings [from, from + len] inside [0, room]; the start wins when it does not fit */
    const shift = (from: number, len: number, room: number) =>
      from < margin ? margin - from : Math.max(Math.min(0, room - margin - from - len), margin - from);
    const dx = shift(pos.x * zoom + x, size.width * zoom, pane.width);
    const dy = shift(pos.y * zoom + y, size.height * zoom, pane.height);
    if (dx || dy) void rf.setViewport({ x: x + dx, y: y + dy, zoom }, { duration: 200 });
  }, [entities, selectedId, rf]);
  return null;
}

interface MenuState {
  x: number;
  y: number;
  type: "entity" | "memo" | "relationship";
  id: string;
}

export function Canvas() {
  const t = useT();
  const entities = useErdStore((s) => s.entities);
  const relationships = useErdStore((s) => s.relationships);
  const nodePositions = useErdStore((s) => s.nodePositions);
  const memos = useErdStore((s) => s.memos);
  const selectEntity = useErdStore((s) => s.selectEntity);
  const selectEdge = useErdStore((s) => s.selectEdge);
  const selectMemo = useErdStore((s) => s.selectMemo);
  const addRelationship = useErdStore((s) => s.addRelationship);
  const moveNodes = useErdStore((s) => s.moveNodes);
  const setSelection = useErdStore((s) => s.setSelection);
  const openEntityEditor = useErdStore((s) => s.openEntityEditor);
  const openRelationshipEditor = useErdStore((s) => s.openRelationshipEditor);
  const openMemoEditor = useErdStore((s) => s.openMemoEditor);
  const readOnly = useErdStore((s) => s.readOnly);
  const mobile = useErdStore((s) => s.deviceReadOnly);
  const activeSampleKey = useDiagramStore((s) => s.activeSampleKey);
  const startNew = useDiagramStore((s) => s.startNew);
  const [pending, setPending] = useState<Connection | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await mainRef.current?.requestFullscreen();
  }, []);

  const flowNodes = useMemo<ErdFlowNode[]>(
    () => [
      ...entities.map(
        (e): ErdFlowNode => ({
          id: e.id,
          type: "entity",
          position: nodePositions[e.id] ?? { x: 100, y: 100 },
          data: { ...e },
        }),
      ),
      ...memos.map(
        (m): ErdFlowNode => ({
          id: m.id,
          type: "memo",
          position: { x: m.x, y: m.y },
          data: { ...m },
          style: { width: m.width, height: m.height },
        }),
      ),
    ],
    [entities, nodePositions, memos],
  );
  const flowEdges = useMemo<RelationshipFlowEdge[]>(
    () =>
      relationships.map((r) => ({
        id: r.id,
        source: r.sourceId,
        target: r.targetId,
        type: "relationship",
        data: { ...r },
        // lines leaving a subtype box start inside the supertype node; draw them above nodes so they stay visible
        ...(r.sourceSubtypeId || r.targetSubtypeId ? { zIndex: 1 } : {}),
      })),
    [relationships],
  );
  const [nodes, setNodes, onNodesChangeBase] = useNodesState<ErdFlowNode>(flowNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RelationshipFlowEdge>(flowEdges);

  // sync store → flow, keeping React Flow's selection flag
  useEffect(() => {
    setNodes((prev) =>
      flowNodes.map((n) => (prev.find((p) => p.id === n.id)?.selected ? { ...n, selected: true } : n)),
    );
  }, [flowNodes, setNodes]);
  useEffect(() => {
    setEdges(flowEdges);
  }, [flowEdges, setEdges]);

  // commit finished drags to the store
  const onNodesChange = useCallback(
    (changes: NodeChangeset<ErdFlowNode>) => {
      const positions = changes.getByType("position");
      onNodesChangeBase(changes);
      const ents: { id: string; pos: { x: number; y: number } }[] = [];
      const ms: { id: string; x: number; y: number }[] = [];
      positions.forEach((c) => {
        if (c.position && !c.dragging) {
          if (memos.some((m) => m.id === c.id)) ms.push({ id: c.id, x: c.position.x, y: c.position.y });
          else ents.push({ id: c.id, pos: c.position });
        }
      });
      if (ents.length > 0 || ms.length > 0) moveNodes(ents, ms);
    },
    [onNodesChangeBase, moveNodes, memos],
  );

  const onSelectionChange = useCallback<OnSelectionChangeFunc<ErdFlowNode, RelationshipFlowEdge>>(
    ({ nodes: sel }) => {
      setSelection(
        sel.filter((n) => n.type === "entity").map((n) => n.id),
        sel.filter((n) => n.type === "memo").map((n) => n.id),
      );
    },
    [setSelection],
  );

  // the node the drag started from is always the parent
  const connectFrom = useRef<string | null>(null);
  const onConnectStart = useCallback<OnConnectStart>((_, p) => {
    connectFrom.current = p.nodeId;
  }, []);
  const onConnect = useCallback((c: Connection) => {
    let { source, target, sourceHandle, targetHandle } = c;
    if (connectFrom.current && source !== connectFrom.current) {
      [source, target] = [target, source];
      [sourceHandle, targetHandle] = [targetHandle, sourceHandle];
    }
    if (!source || !target) return;
    setPending({ ...c, source, target, sourceHandle, targetHandle });
  }, []);

  const onNodeClick = useCallback(
    (_: ReactMouseEvent, n: ErdFlowNode) => {
      if (n.type === "memo") selectMemo(n.id);
      else selectEntity(n.id);
    },
    [selectEntity, selectMemo],
  );
  const onEdgeClick = useCallback(
    (_: ReactMouseEvent, e: RelationshipFlowEdge) => {
      selectEdge(e.id);
    },
    [selectEdge],
  );
  // the menu only offers edit / delete, so read-only views (view-only links, phones) get none
  const onNodeContextMenu = useCallback(
    (e: ReactMouseEvent, n: ErdFlowNode) => {
      e.preventDefault();
      if (!readOnly) setMenu({ x: e.clientX, y: e.clientY, type: n.type === "memo" ? "memo" : "entity", id: n.id });
    },
    [readOnly],
  );
  const onEdgeContextMenu = useCallback(
    (e: ReactMouseEvent, edge: RelationshipFlowEdge) => {
      e.preventDefault();
      if (!readOnly) setMenu({ x: e.clientX, y: e.clientY, type: "relationship", id: edge.id });
    },
    [readOnly],
  );
  const onMenuEdit = useCallback(() => {
    if (!menu) return;
    if (menu.type === "entity") openEntityEditor(menu.id);
    else if (menu.type === "relationship") openRelationshipEditor(menu.id);
    else openMemoEditor(menu.id);
  }, [menu, openEntityEditor, openRelationshipEditor, openMemoEditor]);
  const onMenuDelete = useCallback(async () => {
    if (!menu) return;
    const { type, id } = menu;
    if (type === "entity") await confirmDeleteEntity(id);
    else if (type === "relationship") await confirmDeleteRelationship(id);
    else await confirmDeleteMemo(id);
  }, [menu]);
  const closeMenu = useCallback(() => setMenu(null), []);

  return (
    <main ref={mainRef} className="flex-1 relative overflow-hidden" style={{ background: "var(--erd-canvas)" }}>
      <ReactFlow<ErdFlowNode, RelationshipFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onConnectStart={onConnectStart}
        onNodeClick={onNodeClick}
        onEdgeClick={onEdgeClick}
        onNodeContextMenu={onNodeContextMenu}
        onEdgeContextMenu={onEdgeContextMenu}
        onSelectionChange={onSelectionChange}
        onPaneClick={() => {
          selectEntity(null);
          selectEdge(null);
          selectMemo(null);
          setSelection([], []);
        }}
        onPaneContextMenu={(e) => e.preventDefault()}
        connectionMode={ConnectionMode.Loose}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        deleteKeyCode={null}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.2}
        maxZoom={3}
        style={{ width: "100%", height: "100%", background: "var(--erd-canvas)" }}
        proOptions={{ hideAttribution: true }}
      >
        <PaneDoubleClickMemo />
        <ShowNewEntity />
        <ExclusiveArcs />
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--erd-dot)" />
        <CanvasControls isFullscreen={isFullscreen} onToggleFullscreen={() => void toggleFullscreen()} />
        {!mobile && (
          <MiniMap<ErdFlowNode>
            nodeColor={(n) => entities.find((e) => e.id === n.id)?.color ?? "#6366f1"}
            style={{ width: 160, height: 104, background: "var(--erd-side)", border: "1px solid var(--erd-outline-variant)" }}
            maskColor="color-mix(in srgb, var(--erd-canvas) 70%, transparent)"
          />
        )}
      </ReactFlow>
      <LockBanner />
      {!readOnly && activeSampleKey && (
        <div
          data-testid="sample-banner"
          className="absolute top-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-3 bg-surface-container-low border border-outline-variant rounded-full pl-4 pr-2 py-1.5 shadow-lg text-xs text-on-surface-variant"
        >
          <span className="material-symbols-outlined text-[16px] text-primary">visibility</span>
          <span>
            <strong className="text-on-surface">
              {t("sample.bannerPrefix")} {t(`sample.${activeSampleKey}`)}
            </strong>
            {" — "}
            {t("sample.bannerHint")}
          </span>
          <button
            data-testid="sample-start-fresh"
            className="px-3 py-1 rounded-full bg-surface-variant hover:bg-outline-variant text-on-surface font-semibold cursor-pointer transition-colors"
            onClick={() => void startNew()}
          >
            {t("sample.startFresh")}
          </button>
        </div>
      )}
      {entities.length === 0 && memos.length === 0 && (
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <span className="material-symbols-outlined text-[48px] text-outline-variant mb-4">schema</span>
          <p className="text-sm text-on-surface-variant m-0">
            {t("canvas.emptyBefore")} <strong className="text-primary font-semibold">{t("menu.addEntity")}</strong>{" "}
            {t("canvas.emptyAfter")}
          </p>
          <p className="text-xs text-outline mt-1.5">{t("canvas.emptyHint2")}</p>
        </div>
      )}
      {pending && (
        <RelationshipTypePicker
          onSelect={(type) => {
            if (!pending.source || !pending.target) return;
            addRelationship(pending.source, pending.target, type, {
              sourceSubtypeId: subtypeOfHandle(pending.sourceHandle),
              targetSubtypeId: subtypeOfHandle(pending.targetHandle),
            });
            setPending(null);
          }}
          onCancel={() => setPending(null)}
        />
      )}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onEdit={onMenuEdit} onDelete={() => void onMenuDelete()} onClose={closeMenu} />
      )}
    </main>
  );
}
