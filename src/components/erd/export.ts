// PNG export and DDL export (MySQL / PostgreSQL).
import { toPng } from "html-to-image";
import { getT, type TFn } from "./i18n";
import type { Entity, Relationship } from "./types";
import { buildSql, type SqlDialect } from "./sql";
import type { SqlNote } from "./sql-notes";

const today = () => new Date().toISOString().slice(0, 10);

const PNG_MARGIN = 60;
const PNG_MAX = 4096;
/** Editing aids that do not belong in a picture: connection points, resize handles, line handles, buttons, previews. */
const EDITING_UI = ".react-flow__handle, .react-flow__resize-control, .react-flow__edgelabel-renderer, .react-flow__node button, [data-export-hide]";

/** Everything drawn (boxes, relationship lines, exclusive arcs) in canvas coordinates; null for an empty canvas. */
function drawnBounds(viewport: HTMLElement) {
  const origin = viewport.getBoundingClientRect();
  const zoom = new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a || 1;
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const el of viewport.querySelectorAll(".react-flow__node, svg path, svg line, svg circle, svg text")) {
    if (el.closest(EDITING_UI)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    x1 = Math.min(x1, r.left);
    y1 = Math.min(y1, r.top);
    x2 = Math.max(x2, r.right);
    y2 = Math.max(y2, r.bottom);
  }
  if (x1 === Infinity) return null;
  return { x: (x1 - origin.left) / zoom, y: (y1 - origin.top) / zoom, width: (x2 - x1) / zoom, height: (y2 - y1) / zoom };
}

/**
 * Draw selected lines like the others; returns the undo. html-to-image copies the inside of an <svg> without its
 * computed styles, so this has to change the attributes, not CSS.
 */
function plainLines(viewport: HTMLElement): () => void {
  const undo: (() => void)[] = [];
  const set = (el: Element, name: string, value: string) => {
    const old = el.getAttribute(name);
    if (old === null) return;
    el.setAttribute(name, value);
    undo.push(() => el.setAttribute(name, old));
  };
  for (const el of viewport.querySelectorAll('svg [stroke="var(--erd-primary)"]')) {
    set(el, "stroke", "var(--erd-outline)");
    set(el, "stroke-width", "1.5");
  }
  for (const el of viewport.querySelectorAll('svg [fill="var(--erd-primary)"]')) set(el, "fill", "var(--erd-outline)");
  return () => undo.forEach((f) => f());
}

/** Render the whole diagram into a PNG and download it. */
export async function exportPng(): Promise<void> {
  const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
  if (!viewport) throw new Error(getT()("export.canvasNotFound"));
  const bounds = drawnBounds(viewport);
  if (!bounds) return;
  const room = PNG_MAX - PNG_MARGIN * 2;
  const zoom = Math.min(1.5, room / bounds.width, room / bounds.height);
  const width = Math.max(480, Math.ceil(bounds.width * zoom) + PNG_MARGIN * 2);
  const height = Math.max(360, Math.ceil(bounds.height * zoom) + PNG_MARGIN * 2);
  const x = (width - bounds.width * zoom) / 2 - bounds.x * zoom;
  const y = (height - bounds.height * zoom) / 2 - bounds.y * zoom;
  // theme.css draws selected boxes like the others while this class is set
  viewport.classList.add("erd-exporting");
  const restoreLines = plainLines(viewport);
  let url: string;
  try {
    url = await toPng(viewport, {
      backgroundColor: getComputedStyle(document.documentElement).getPropertyValue("--erd-canvas").trim() || "#16161a",
      width,
      height,
      filter: (el) => !(el instanceof Element && el.matches(EDITING_UI)),
      style: {
        width: `${width}px`,
        height: `${height}px`,
        transform: `translate(${x}px, ${y}px) scale(${zoom})`,
      },
    });
  } finally {
    viewport.classList.remove("erd-exporting");
    restoreLines();
  }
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
