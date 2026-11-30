// PNG export and DDL export (MySQL / PostgreSQL).
import { getNodesBounds, getViewportForBounds, type Node } from "@xyflow/react";
import { toPng } from "html-to-image";
import { getT, type TFn } from "./i18n";
import type { Entity, Relationship } from "./types";
import { buildSql, type SqlDialect } from "./sql";
import type { SqlNote } from "./sql-notes";

const today = () => new Date().toISOString().slice(0, 10);

/** Render all given nodes into a PNG and download it. */
export async function exportPng(nodes: Node[]): Promise<void> {
  if (nodes.length === 0) return;
  const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
  if (!viewport) throw new Error(getT()("export.canvasNotFound"));
  const bounds = getNodesBounds(nodes);
  const scale = 1.5;
  const width = Math.min(4096, Math.max(480, Math.ceil(bounds.width * scale) + 120));
  const height = Math.min(4096, Math.max(360, Math.ceil(bounds.height * scale) + 120));
  const vp = getViewportForBounds(bounds, width, height, 0.2, 3, 0.05);
  const url = await toPng(viewport, {
    backgroundColor: getComputedStyle(document.documentElement).getPropertyValue("--erd-canvas").trim() || "#16161a",
    width,
    height,
    style: {
      width: `${width}px`,
      height: `${height}px`,
      transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`,
    },
  });
  const a = document.createElement("a");
  a.href = url;
  a.download = `erd-${today()}.png`;
  a.click();
}

/** DDL for all entities in the chosen dialect, with a localized header line. */
export function generateSql(
  entities: Entity[],
  t: TFn,
  dialect: SqlDialect = "mysql",
  relationships: Relationship[] = [],
  notes: SqlNote[] = [],
): string {
  return buildSql(entities, dialect, t("sql.header", { date: today() }), relationships, notes.map((n) => t(n.key, n.vars)));
}

/** Download the DDL as erd-YYYY-MM-DD-<dialect>.sql. */
export function downloadSql(
  entities: Entity[],
  t: TFn,
  dialect: SqlDialect = "mysql",
  relationships: Relationship[] = [],
  notes: SqlNote[] = [],
): void {
  if (entities.length === 0) return;
  const sql = generateSql(entities, t, dialect, relationships, notes);
  const blob = new Blob([sql], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `erd-${today()}-${dialect}.sql`;
  a.click();
  URL.revokeObjectURL(url);
}
