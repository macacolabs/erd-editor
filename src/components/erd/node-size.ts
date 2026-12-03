// Estimated size of an entity box, for placing entities before (or without) a browser that can measure them.
import type { Column, Entity } from "./types";

const MIN_WIDTH = 250;

/** Text width in px for a font whose Latin letters are `latin` px wide; CJK letters are about 1.6 times as wide. */
function textWidth(s: string, latin: number) {
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x2e80 ? latin * 1.6 : latin;
  return w;
}

// 11px mono name, 10px logical name, 11px mono type, plus icons, gaps and padding
const columnWidth = (c: Column) =>
  90 + textWidth(c.name, 6.7) + textWidth(c.logicalName ?? "", 6) + textWidth(c.size ? `${c.type}(${c.size})` : c.type, 6.7);

export function estimateNodeSize(e: Entity): { width: number; height: number } {
  const groups = e.subtypeGroups ?? [];
  const subtypes = groups.flatMap((g) => g.subtypes);
  const header = 130 + textWidth(e.name, 7.3) + textWidth(e.logicalName ?? "", 6.6);
  const width = Math.max(MIN_WIDTH, header, ...e.columns.map(columnWidth), ...subtypes.flatMap((s) => s.columns.map((c) => columnWidth(c) + 36)));
  const checks = (e.checks ?? []).filter((c) => c.expression.trim()).length;
  const height =
    60 +
    19 * Math.max(1, e.columns.length) +
    (checks ? 10 + 17 * checks : 0) +
    groups.length * 40 +
    subtypes.reduce((h, s) => h + 36 + 19 * Math.max(1, s.columns.length), 0);
  return { width: Math.ceil(width), height };
}
