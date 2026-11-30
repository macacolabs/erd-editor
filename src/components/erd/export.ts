// PNG export and MySQL DDL export.
import { getNodesBounds, getViewportForBounds, type Node } from "@xyflow/react";
import { toPng } from "html-to-image";
import { getT, type TFn } from "./i18n";
import type { Column, Entity } from "./types";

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

const quoteIdent = (s: string) => `\`${s.replace(/`/g, "``")}\``;
const quoteStr = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;

function sqlType(c: Column) {
  const size = c.size.trim();
  switch (c.type) {
    case "UUID":
      return "CHAR(36)";
    case "VARCHAR":
      return `VARCHAR(${size || "255"})`;
    case "CHAR":
      return `CHAR(${size || "1"})`;
    case "DECIMAL":
      return `DECIMAL(${size || "10,2"})`;
    case "FLOAT":
      return size ? `FLOAT(${size})` : "FLOAT";
    default:
      return c.type;
  }
}

function columnDef(c: Column) {
  const parts = [quoteIdent(c.name), sqlType(c)];
  parts.push(c.isNN || c.isPK ? "NOT NULL" : "NULL");
  if (c.isUnique && !c.isPK) parts.push("UNIQUE");
  if (c.logicalName?.trim()) parts.push(`COMMENT ${quoteStr(c.logicalName.trim())}`);
  return parts.join(" ");
}

/** Topologically order entities so referenced tables come first. */
function orderByDependency(entities: Entity[]): Entity[] {
  const ids = new Set(entities.map((e) => e.id));
  const indeg = new Map(entities.map((e) => [e.id, 0]));
  const children = new Map<string, string[]>(entities.map((e) => [e.id, []]));
  for (const e of entities) {
    const refs = new Set(
      e.columns
        .filter((c) => c.isFK && c.refEntityId && ids.has(c.refEntityId) && c.refEntityId !== e.id)
        .map((c) => c.refEntityId as string),
    );
    for (const r of refs) {
      children.get(r)?.push(e.id);
      indeg.set(e.id, (indeg.get(e.id) ?? 0) + 1);
    }
  }
  const out: Entity[] = [];
  const queue = entities.filter((e) => indeg.get(e.id) === 0);
  const byId = new Map(entities.map((e) => [e.id, e]));
  while (queue.length) {
    const e = queue.shift() as Entity;
    out.push(e);
    for (const c of children.get(e.id) ?? []) {
      const d = (indeg.get(c) ?? 0) - 1;
      indeg.set(c, d);
      const ce = byId.get(c);
      if (d === 0 && ce) queue.push(ce);
    }
  }
  for (const e of entities) if (!out.includes(e)) out.push(e);
  return out;
}

/** MySQL 8 DDL for all entities. */
export function generateSql(entities: Entity[], t: TFn): string {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const fkNames = new Set<string>();
  const date = today();
  const tables = orderByDependency(entities).map((e) => {
    const lines = e.columns.map((c) => `  ${columnDef(c)}`);
    const pks = e.columns.filter((c) => c.isPK);
    if (pks.length > 0) lines.push(`  PRIMARY KEY (${pks.map((c) => quoteIdent(c.name)).join(", ")})`);
    const groups = new Map<string, Column[]>();
    for (const c of e.columns) {
      if (!c.isFK || !c.refEntityId) continue;
      const parent = byId.get(c.refEntityId);
      if (!parent || !parent.columns.some((pc) => pc.id === c.refColumnId)) continue;
      const g = groups.get(c.refEntityId) ?? [];
      g.push(c);
      groups.set(c.refEntityId, g);
    }
    for (const [pid, cols] of groups) {
      const parent = byId.get(pid) as Entity;
      let name = `fk_${e.name}_${parent.name}`;
      for (let i = 2; fkNames.has(name); i++) name = `fk_${e.name}_${parent.name}_${i}`;
      fkNames.add(name);
      const refCols = cols.map((c) => parent.columns.find((pc) => pc.id === c.refColumnId) as Column);
      lines.push(
        `  CONSTRAINT ${quoteIdent(name)} FOREIGN KEY (${cols.map((c) => quoteIdent(c.name)).join(", ")}) REFERENCES ${quoteIdent(parent.name)} (${refCols.map((c) => quoteIdent(c.name)).join(", ")})`,
      );
    }
    const comment = [e.logicalName?.trim(), e.description?.trim()].filter(Boolean).join(" — ");
    const opts = ["ENGINE=InnoDB", "DEFAULT CHARSET=utf8mb4"];
    if (comment) opts.push(`COMMENT=${quoteStr(comment)}`);
    return `CREATE TABLE ${quoteIdent(e.name)} (\n${lines.join(",\n")}\n) ${opts.join(" ")};`;
  });
  return [
    t("sql.header", { date }),
    "-- Target: MySQL 8.x",
    "",
    "SET FOREIGN_KEY_CHECKS = 0;",
    "",
    tables.join("\n\n"),
    "",
    "SET FOREIGN_KEY_CHECKS = 1;",
    "",
  ].join("\n");
}

/** Download the DDL as erd-YYYY-MM-DD.sql. */
export function downloadSql(entities: Entity[], t: TFn): void {
  if (entities.length === 0) return;
  const sql = generateSql(entities, t);
  const blob = new Blob([sql], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `erd-${today()}.sql`;
  a.click();
  URL.revokeObjectURL(url);
}
