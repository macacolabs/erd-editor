// Placement: new entities keep their distance, and imported DDL is laid out so that no line runs behind a box.
import assert from "node:assert/strict";
import { getSmoothStepPath } from "@xyflow/react";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const D = await import(`${root}/src/components/erd/doc.ts`);
const G = await import(`${root}/src/components/erd/edges/geometry.ts`);
const { importDdl } = await import(`${root}/src/components/erd/ddl-import.ts`);
const { estimateNodeSize } = await import(`${root}/src/components/erd/node-size.ts`);

type Rect = { x: number; y: number; w: number; h: number };
const overlap = (a: Rect, b: Rect, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
const rectsOf = (entities: any[], pos: any): Record<string, Rect> =>
  Object.fromEntries(entities.map((e) => [e.id, { ...pos[e.id], w: estimateNodeSize(e).width, h: estimateNodeSize(e).height }]));

/** relationship lines (drawn like RelationshipEdge does) that enter a box, as "parent>child through box" */
function crossings(entities: any[], rels: any[], rects: Record<string, Rect>) {
  const name = (id: string) => entities.find((e) => e.id === id).name;
  const out: string[] = [];
  for (const r of rels) {
    if (r.sourceId === r.targetId) continue;
    const e = G.computeEdgeEnds(r.id, rels, rects);
    const [path] = getSmoothStepPath({ ...e, borderRadius: 0, offset: 36 });
    const n = path.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
    const pts: [number, number][] = [];
    for (let i = 0; i < n.length; i += 2) pts.push([n[i], n[i + 1]]);
    for (const [id, b] of Object.entries(rects)) {
      const hit = pts.slice(1).some(([x, y], i) => {
        const [px, py] = pts[i];
        const seg = { x: Math.min(x, px), y: Math.min(y, py), w: Math.abs(x - px), h: Math.abs(y - py) };
        return overlap(seg, { x: b.x + 1, y: b.y + 1, w: b.w - 2, h: b.h - 2 });
      });
      if (hit) out.push(`${name(r.sourceId)}>${name(r.targetId)} through ${name(id)}`);
    }
  }
  return out;
}

// ---- new entities: room for a line between boxes, also after a neighbour has grown ----
let doc: any = { entities: [], relationships: [], nodePositions: {}, memos: [] };
for (let i = 0; i < 9; i++) {
  doc = D.addEntity(doc, { id: `e${i}` }).doc;
  if (i === 0)
    for (let c = 0; c < 14; c++) doc = D.addColumn(doc, "e0", { id: `c${c}`, name: `a_rather_long_column_name_${c}`, logicalName: "꽤 긴 논리 이름", type: "VARCHAR", size: "255" }).doc;
}
const boxes = Object.values(rectsOf(doc.entities, doc.nodePositions));
boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b, 59), `boxes keep 60px apart: ${JSON.stringify([a, b])}`)));

// ---- DDL import ----
const t = (name: string, cols: string, fks: [string, string][] = []) =>
  `CREATE TABLE ${name} (${cols}${fks.map(([c, p]) => `, FOREIGN KEY (${c}) REFERENCES ${p} (${c === "ref_category_code" ? "category_code" : c})`).join("")});`;
const menudb = [
  t("tbl_category", "category_code INT PRIMARY KEY COMMENT '카테고리코드', category_name VARCHAR(30) NOT NULL COMMENT '카테고리명', ref_category_code INT COMMENT '상위카테고리코드'", [["ref_category_code", "tbl_category"]]),
  t("tbl_menu", "menu_code INT PRIMARY KEY COMMENT '메뉴코드', menu_name VARCHAR(30), menu_price INT, category_code INT NOT NULL COMMENT '카테고리코드', orderable_status CHAR(1) COMMENT '주문가능상태'", [["category_code", "tbl_category"]]),
  t("tbl_customer", "customer_code INT PRIMARY KEY, customer_name VARCHAR(30), customer_grade VARCHAR(10), join_date DATE, CHECK (customer_grade IN ('일반', 'VIP'))"),
  t("tbl_order", "order_code INT PRIMARY KEY, order_date DATE, order_time TIME, total_order_price INT, customer_code INT", [["customer_code", "tbl_customer"]]),
  t("tbl_order_menu", "order_code INT, menu_code INT, order_amount INT, PRIMARY KEY (order_code, menu_code)", [["order_code", "tbl_order"], ["menu_code", "tbl_menu"]]),
  t("tbl_payment", "payment_code INT PRIMARY KEY, payment_date DATE, payment_time TIME, payment_price INT, payment_type VARCHAR(6)"),
  t("tbl_payment_order", "order_code INT, payment_code INT, PRIMARY KEY (payment_code, order_code)", [["order_code", "tbl_order"], ["payment_code", "tbl_payment"]]),
].join("\n");
const { file } = importDdl(menudb, "t");
const ents = file.entities.map((x: any) => x.entity);
const rects = rectsOf(ents, Object.fromEntries(file.entities.map((x: any) => [x.entity.id, x.position])));
assert.equal(file.relationships.length, 7);
assert.deepEqual(crossings(ents, file.relationships, rects), [], "no line runs behind a box");
const list = Object.values(rects);
list.forEach((a, i) => list.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b), "imported boxes do not overlap")));

console.log("layout tests: all passed");
