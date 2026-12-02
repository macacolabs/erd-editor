// MCP tools: what Claude can do with diagrams. Pure logic over the document functions in src/components/erd and
// the collaboration room (collab.commitDoc), independent of HTTP. Access is always "member of the diagram's
// workspace" (diagramAccess); writes also need the erd:write scope and an edit lock (see edit-locks.ts).
import { z } from "zod";
import type { Db } from "./db.ts";
import type { Collab } from "./collab.ts";
import type { History } from "./history.ts";
import { diagramAccess } from "./access.ts";
import { buildSql } from "../src/components/erd/sql.ts";
import { lintDoc } from "../src/components/erd/lint.ts";
import type { Doc, Entity } from "../src/components/erd/types.ts";

export type Scope = "erd:read" | "erd:write";

export interface ToolCtx {
  db: Db;
  collab: Collab;
  history: History;
  /** edit locks (writes); typed loosely here so read-only callers need not build one */
  locks: unknown;
  user: { id: number; username: string };
  scopes: Set<Scope>;
  /** shown to people as who holds a lock, e.g. "Claude" */
  clientName: string;
}

export interface ToolResult {
  /** what Claude reads */
  text: string;
  /** structured result (also serialized into the text) */
  data?: unknown;
  isError?: boolean;
}

/** An error whose message is meant for Claude (bad input, no access, locked …). */
export class ToolError extends Error {}

export interface Tool {
  description: string;
  write: boolean;
  input: z.ZodRawShape;
  /** `args` has been validated against `input` (method parameters are checked bivariantly) */
  run(ctx: ToolCtx, args: Record<string, unknown>): Promise<ToolResult>;
}

const ok = (summary: string, data?: unknown): ToolResult => ({
  text: data === undefined ? summary : `${summary}\n${JSON.stringify(data, null, 2)}`,
  data,
});

// ---------------- shared helpers ----------------

/** Entity by id, else by physical name: exact first, then case-insensitive; never a guess between several. */
export function resolveEntity(doc: Pick<Doc, "entities">, ref: string): Entity {
  const byId = doc.entities.find((e) => e.id === ref);
  if (byId) return byId;
  const exact = doc.entities.filter((e) => e.name === ref);
  if (exact.length === 1) return exact[0];
  const loose = exact.length ? exact : doc.entities.filter((e) => e.name.toLowerCase() === ref.toLowerCase());
  if (loose.length === 1) return loose[0];
  if (loose.length > 1)
    throw new ToolError(`"${ref}" matches several entities: ${loose.map((e) => `${e.name} (id ${e.id})`).join(", ")}; use the id`);
  throw new ToolError(`no entity named "${ref}"; get_diagram lists the entities`);
}

/** The live document of a diagram the user may access. */
export async function loadDiagram(ctx: ToolCtx, diagramId: number) {
  const access = await diagramAccess(ctx.db, ctx.user.id, diagramId);
  if (!access) throw new ToolError(`diagram ${diagramId} not found or no access; list_diagrams shows what you can use`);
  const live = await ctx.collab.current(diagramId);
  if (!live) throw new ToolError(`diagram ${diagramId} not found`);
  const [meta] = await ctx.db.query<{ name: string }>(`SELECT name FROM diagrams WHERE id = $1`, [diagramId]);
  return { doc: live.doc as unknown as Doc, version: live.version, name: meta?.name ?? "", workspaceId: access.workspaceId };
}

/** Compact, Claude-readable form of a document. */
export function describeDoc(doc: Doc, includeLayout = false) {
  const nameOf = (id: string) => doc.entities.find((e) => e.id === id)?.name ?? id;
  return {
    entities: doc.entities.map((e) => ({
      id: e.id,
      name: e.name,
      logicalName: e.logicalName || undefined,
      description: e.description || undefined,
      columns: e.columns.map((c) => ({
        name: c.name,
        logicalName: c.logicalName || undefined,
        type: c.size ? `${c.type}(${c.size})` : c.type,
        pk: c.isPK || undefined,
        fk: c.isFK ? (c.refEntityId ? nameOf(c.refEntityId) : true) : undefined,
        notNull: c.isNN || undefined,
        unique: c.isUnique || undefined,
        default: c.defaultValue || undefined,
        comment: c.comment || undefined,
      })),
      subtypeGroups: e.subtypeGroups?.length
        ? e.subtypeGroups.map((g) => ({
            id: g.id,
            name: g.name,
            exclusive: g.exclusive,
            subtypes: g.subtypes.map((s) => ({ id: s.id, name: s.name, columns: s.columns.map((c) => c.name) })),
          }))
        : undefined,
      position: includeLayout ? doc.nodePositions[e.id] : undefined,
    })),
    relationships: doc.relationships.map((r) => ({
      id: r.id,
      parent: nameOf(r.sourceId),
      child: nameOf(r.targetId),
      type: r.type,
      exclusiveArc: r.exclusiveArcId,
    })),
    memos: doc.memos.map((m) => ({ id: m.id, text: m.text, position: includeLayout ? { x: m.x, y: m.y } : undefined })),
  };
}

const diagramId = z.number().int().positive().describe("diagram id from list_diagrams");

// ---------------- read tools ----------------

const readTools: Record<string, Tool> = {
  list_diagrams: {
    description: "List the diagrams you can open, grouped by workspace (your personal workspace and your teams).",
    write: false,
    input: {},
    async run(ctx) {
      const rows = await ctx.db.query<{ wid: number; wname: string; kind: string; id: number | null; name: string | null; updated_at: string | null; n: number | null }>(
        `SELECT w.id AS wid, w.name AS wname, w.kind, d.id, d.name, d.updated_at,
                COALESCE(jsonb_array_length(d.data->'entities'), 0) AS n
         FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $1
         LEFT JOIN diagrams d ON d.workspace_id = w.id AND d.deleted_at IS NULL
         ORDER BY (w.kind = 'personal') DESC, lower(w.name), d.updated_at DESC`,
        [ctx.user.id],
      );
      const workspaces: { id: number; name: string; kind: string; diagrams: { id: number; name: string; updated_at: string; entityCount: number }[] }[] = [];
      for (const r of rows) {
        let w = workspaces.find((x) => x.id === r.wid);
        if (!w) workspaces.push((w = { id: r.wid, name: r.kind === "personal" ? `${r.wname} (personal)` : r.wname, kind: r.kind, diagrams: [] }));
        if (r.id !== null) w.diagrams.push({ id: r.id, name: r.name ?? "", updated_at: String(r.updated_at), entityCount: Number(r.n ?? 0) });
      }
      return ok(`${workspaces.reduce((n, w) => n + w.diagrams.length, 0)} diagram(s) in ${workspaces.length} workspace(s)`, { workspaces });
    },
  },
  get_diagram: {
    description: "Read a diagram: entities with columns and subtypes, relationships and memos. Positions only with include_layout.",
    write: false,
    input: { diagram_id: diagramId, include_layout: z.boolean().optional() },
    async run(ctx, a: { diagram_id: number; include_layout?: boolean }) {
      const d = await loadDiagram(ctx, a.diagram_id);
      return ok(`diagram ${a.diagram_id} "${d.name}" (version ${d.version})`, {
        id: a.diagram_id,
        name: d.name,
        workspace_id: d.workspaceId,
        version: d.version,
        ...describeDoc(d.doc, a.include_layout),
      });
    },
  },
  get_sql: {
    description: "Generate the CREATE TABLE script (DDL) of a diagram for MySQL 8 or PostgreSQL.",
    write: false,
    input: { diagram_id: diagramId, dialect: z.enum(["mysql", "postgresql"]) },
    async run(ctx, a: { diagram_id: number; dialect: "mysql" | "postgresql" }) {
      const d = await loadDiagram(ctx, a.diagram_id);
      return { text: buildSql(d.doc.entities, a.dialect, `-- ${d.name}`, d.doc.relationships) };
    },
  },
  check_diagram: {
    description: "Check a diagram for modelling problems (missing primary keys, duplicate names, broken foreign keys …).",
    write: false,
    input: { diagram_id: diagramId },
    async run(ctx, a: { diagram_id: number }) {
      const d = await loadDiagram(ctx, a.diagram_id);
      const problems = lintDoc(d.doc).map((p) => ({ severity: p.severity, code: p.code, where: p.where, vars: p.vars }));
      return ok(problems.length ? `${problems.length} problem(s)` : "no problems", { problems });
    },
  },
};

export const tools: Record<string, Tool> = { ...readTools };

/** Run a tool by name: scope check, input validation; ToolErrors come back as isError results. */
export async function callTool(ctx: ToolCtx, name: string, args: unknown): Promise<ToolResult> {
  const tool = tools[name];
  if (!tool) return { text: `unknown tool "${name}"`, isError: true };
  if (!ctx.scopes.has("erd:read")) return { text: "this connection has no access to diagrams", isError: true };
  if (tool.write && !ctx.scopes.has("erd:write"))
    return { text: "this connection is read-only (the user did not allow editing when connecting)", isError: true };
  const parsed = z.object(tool.input).safeParse(args ?? {});
  if (!parsed.success) return { text: `invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`, isError: true };
  try {
    return await tool.run(ctx, parsed.data as Record<string, unknown>);
  } catch (e) {
    if (e instanceof ToolError) return { text: e.message, isError: true };
    throw e;
  }
}
