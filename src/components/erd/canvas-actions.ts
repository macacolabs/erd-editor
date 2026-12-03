"use client";
// Canvas-level actions shared by the floating control bar and the menu bar.
// Needs the ReactFlowProvider that App mounts around the whole workbench.
import { useCallback } from "react";
import { useReactFlow } from "@xyflow/react";
import { useErdStore } from "./store";
import { alertDialog, choiceDialog } from "./app-stores";
import { useT } from "./i18n";
import { autoLayout } from "./layout";
import { downloadSql, exportPng } from "./export";
import { hasSubtypes, toPhysical } from "./subtype-physical";
import { sqlNotes } from "./sql-notes";
import { useSqlDialectStore } from "./notation";

// xyflow v12 read numeric padding as a fraction of the bounds (zoom = size / (bounds * 1.3)).
// v13 reads numbers as pixels, so express the same fit as a viewport percentage.
// Never zooms in past 100%: the first entity would fill the canvas and push the next one out of sight.
export const FIT_VIEW_OPTIONS = { padding: `${((1 - 1 / 1.3) / 2) * 100}%` as const, maxZoom: 1 };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useCanvasActions() {
  const t = useT();
  const { fitView, getNodes, zoomIn, zoomOut, getNode, setCenter, getZoom } = useReactFlow();

  const fit = useCallback(() => void fitView(FIT_VIEW_OPTIONS), [fitView]);

  const runLayout = useCallback(() => {
    const nodes = getNodes();
    if (nodes.length === 0) return;
    const { relationships, setAllPositions } = useErdStore.getState();
    setAllPositions(autoLayout(nodes, relationships));
    window.setTimeout(() => void fitView(FIT_VIEW_OPTIONS), 60);
  }, [getNodes, fitView]);

  const exportPngAction = useCallback(async () => {
    try {
      await exportPng();
    } catch (e) {
      void alertDialog(errMsg(e), t("canvas.pngFailed"));
    }
  }, [t]);

  const exportSqlAction = useCallback(async () => {
    const { entities, relationships } = useErdStore.getState();
    try {
      let tables = entities;
      let mode: "rollup" | "separate" = "rollup";
      if (hasSubtypes(entities)) {
        const picked = await choiceDialog({
          title: t("sqlMode.title"),
          message: t("sqlMode.message"),
          options: [
            { value: "rollup", label: t("sqlMode.rollup"), description: t("sqlMode.rollupDesc") },
            { value: "separate", label: t("sqlMode.separate"), description: t("sqlMode.separateDesc") },
          ],
        });
        if (picked !== "rollup" && picked !== "separate") return;
        mode = picked;
        tables = toPhysical(entities, relationships, mode);
      }
      downloadSql(tables, t, useSqlDialectStore.getState().dialect, relationships, sqlNotes(entities, relationships, mode));
    } catch (e) {
      void alertDialog(errMsg(e), t("canvas.sqlFailed"));
    }
  }, [t]);

  /** Select an entity / memo / relationship and bring it into view. */
  const reveal = useCallback(
    (kind: "entity" | "memo" | "relationship", id: string) => {
      const st = useErdStore.getState();
      if (kind === "entity") st.selectEntity(id);
      else if (kind === "memo") st.selectMemo(id);
      else st.selectEdge(id);
      const nodeId = kind === "relationship" ? st.relationships.find((r) => r.id === id)?.targetId : id;
      const n = nodeId ? getNode(nodeId) : undefined;
      if (n) {
        const w = n.measured?.width ?? 200;
        const h = n.measured?.height ?? 100;
        void setCenter(n.position.x + w / 2, n.position.y + h / 2, { zoom: Math.max(getZoom(), 0.9), duration: 250 });
      }
    },
    [getNode, setCenter, getZoom],
  );

  return {
    reveal,
    fit,
    zoomIn: () => void zoomIn(),
    zoomOut: () => void zoomOut(),
    runLayout,
    exportPng: () => void exportPngAction(),
    exportSql: () => void exportSqlAction(),
  };
}
