// MCP tools: what Claude can do with diagrams. Pure logic over the document functions in src/components/erd and
// the collaboration room (collab.commitDoc), independent of HTTP. Access is always "member of the diagram's
// workspace" (diagramAccess); writes also need the erd:write scope and an edit lock (see edit-locks.ts).
import { z } from "zod";
import type { Db } from "./db.ts";
import type { Collab } from "./collab.ts";
import type { History } from "./history.ts";
import { diagramAccess, personalWorkspaceId, workspaceRole } from "./access.ts";
import { CommitRefused, VersionConflict } from "./collab.ts";
import type { EditLocks, LockInfo } from "./edit-locks.ts";
import { toFile, type EditorDoc } from "./doc-format.ts";
import { buildSql } from "../src/components/erd/sql.ts";
import { lintDoc } from "../src/components/erd/lint.ts";
import { autoLayout, estimatedNodes } from "../src/components/erd/layout.ts";
import { importDdl } from "../src/components/erd/ddl-import.ts";
import { FILE_VERSION } from "../src/components/erd/file-format.ts";
import { RELATIONSHIP_TYPES, validateDoc } from "../src/components/erd/validate.ts";
import {
  addColumn,
  addEntity,
  addMemo,
  addRelationship,
  addSubtype,
  addSubtypeColumn,
  addSubtypeGroup,
  deleteColumn,
  deleteEntity,
  deleteMemo,
  deleteRelationship,
  deleteSubtype,
  genId,
  updateColumn,
  updateEntity,
  updateMemo,
  updateRelationshipType,
  updateSubtype,
  updateSubtypeGroup,
} from "../src/components/erd/doc.ts";
import type { Column, Doc, Entity, RelationshipType } from "../src/components/erd/types.ts";

/** column defaults for entities created with explicit columns */
const EMPTY_COLUMN_FIELDS: Omit<Column, "id" | "name"> = { logicalName: "", type: "VARCHAR", size: "", isPK: false, isFK: false, isNN: false, isUnique: false };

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
  /** OAuth grant of the connection (absent for static tokens) */
  grantId?: number;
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

// ---------------- write tools ----------------

const editToken = z.string().min(1).describe("edit_token from start_editing");
const columnInput = z.object({
  name: z.string().min(1).max(64),
  logical_name: z.string().max(100).optional(),
  type: z.string().min(1).max(40).describe("e.g. BIGINT, VARCHAR, DECIMAL, DATETIME"),
  size: z.string().max(20).optional().describe('e.g. "255" or "12,2"'),
  pk: z.boolean().optional(),
  not_null: z.boolean().optional(),
  unique: z.boolean().optional(),
  default: z.string().max(200).optional(),
  comment: z.string().max(500).optional(),
});
type ColumnInput = z.infer<typeof columnInput>;
const relationshipType = z.enum(RELATIONSHIP_TYPES).describe(
  "ONE_TO_MANY_* / ONE_TO_ONE_*; IDENTIFYING puts the FK into the child's primary key, OPTIONAL makes the parent optional",
);

/** Column fields from tool input (a primary key is always NOT NULL). */
function columnFields(c: Partial<ColumnInput>): Partial<Column> {
  const out: Partial<Column> = {};
  if (c.name !== undefined) out.name = c.name;
  if (c.logical_name !== undefined) out.logicalName = c.logical_name;
  if (c.type !== undefined) out.type = c.type.toUpperCase();
  if (c.size !== undefined) out.size = c.size;
  if (c.pk !== undefined) out.isPK = c.pk;
  if (c.not_null !== undefined || c.pk) out.isNN = !!(c.not_null || c.pk);
  if (c.unique !== undefined) out.isUnique = c.unique;
  if (c.default !== undefined) out.defaultValue = c.default;
  if (c.comment !== undefined) out.comment = c.comment;
  return out;
}

/** By id, else exact name, else the single case-insensitive match; several matches are an error, never a guess. */
function pick<T extends { id: string; name: string }>(items: T[], ref: string, what: string): T {
  const byId = items.find((x) => x.id === ref);
  if (byId) return byId;
  const exact = items.filter((x) => x.name === ref);
  if (exact.length === 1) return exact[0];
  const loose = exact.length ? exact : items.filter((x) => x.name.toLowerCase() === ref.toLowerCase());
  if (loose.length === 1) return loose[0];
  if (loose.length > 1) throw new ToolError(`"${ref}" matches several ${what}s: ${loose.map((x) => `${x.name} (id ${x.id})`).join(", ")}; use the exact name or the id`);
  throw new ToolError(`no ${what} "${ref}"`);
}

const findColumn = (e: Entity, name: string): Column => pick(e.columns, name, `column of ${e.name}`);
const findGroup = (e: Entity, ref: string) => pick(e.subtypeGroups ?? [], ref, `subtype group of ${e.name}`);
const findSubtypeRef = (e: Entity, ref: string) => pick((e.subtypeGroups ?? []).flatMap((g) => g.subtypes), ref, `subtype of ${e.name}`);

/** a new name must not collide (case-insensitively) with a sibling's */
function assertFreeName(items: { id: string; name: string }[], selfId: string, name: string, what: string) {
  const clash = items.find((x) => x.id !== selfId && x.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new ToolError(`another ${what} is already named "${clash.name}"`);
}

const locksOf = (ctx: ToolCtx) => {
  if (!ctx.locks) throw new ToolError("editing is not available on this server");
  return ctx.locks as EditLocks;
};

const holderOf = (ctx: ToolCtx) => ({ userId: ctx.user.id, username: ctx.user.username, clientName: ctx.clientName, grantId: ctx.grantId });

const STOPPED = "the user stopped this editing session (작업 중지) in the editor; stop editing and tell the user";

/** "alice's Claude is editing diagram 3; free in about 80 s" */
function lockedMessage(id: number, lock: LockInfo) {
  const s = Math.max(1, Math.round((lock.expiresAt - Date.now()) / 1000));
  return `${lock.holder.username}'s ${lock.holder.clientName} is editing diagram ${id} right now; it is free again when that session finishes or in about ${s} s without edits. Tell the user, or try again later.`;
}

type Change = { doc: Doc; summary: string; data?: unknown };

/**
 * One edit by the session holding `edit_token`: extends the lock, applies `fn` to the live document and commits it
 * through the collaboration room (open editors get it live). A concurrent change only re-runs `fn` on the newer
 * document, so nobody's edit is overwritten.
 */
async function edit(ctx: ToolCtx, a: { diagram_id: number; edit_token: string }, fn: (doc: Doc) => Change): Promise<ToolResult> {
  const locks = locksOf(ctx);
  const t = locks.touch(a.diagram_id, a.edit_token);
  if (t === "stopped") throw new ToolError(STOPPED);
  if (t === "missing") {
    const lock = locks.current(a.diagram_id);
    throw new ToolError(lock ? lockedMessage(a.diagram_id, lock) : "call start_editing first (the edit token is unknown or expired)");
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const d = await loadDiagram(ctx, a.diagram_id);
    const r = fn(d.doc);
    const problem = validateDoc(r.doc);
    if (problem) throw new ToolError(`the change would make the diagram invalid: ${problem}`);
    try {
      const version = await ctx.collab.commitDoc(a.diagram_id, r.doc as unknown as EditorDoc, {
        baseVersion: d.version,
        userId: ctx.user.id,
        // the stop button may have been pressed while this edit was being prepared
        guard: () => locks.check(a.diagram_id, a.edit_token) === "ok",
      });
      return ok(`${r.summary} (version ${version})`, r.data);
    } catch (e) {
      if (e instanceof CommitRefused) {
        if (locks.check(a.diagram_id, a.edit_token) === "stopped") throw new ToolError(STOPPED);
        throw new ToolError("the edit lock ended before this change was saved; call start_editing again");
      }
      if (!(e instanceof VersionConflict)) throw e;
    }
  }
  throw new ToolError("the diagram kept changing while editing; try again");
}

const target = { diagram_id: diagramId, edit_token: editToken };

/** Add tables from DDL that the diagram does not have yet; existing names are skipped and reported. */
function applyDdl(doc: Doc, ddl: string): Change {
  let imported;
  try {
    imported = importDdl(ddl);
  } catch (e) {
    throw new ToolError(`could not read the DDL: ${(e as Error).message}`);
  }
  const byName = (name: string) => doc.entities.find((e) => e.name.toLowerCase() === name.toLowerCase());
  const added = new Map<string, string>();
  const skipped: string[] = [];
  let next = doc;
  for (const { entity } of imported.file.entities) {
    if (byName(entity.name)) {
      skipped.push(entity.name);
      continue;
    }
    // FK columns are rebuilt by the relationships below, from the parent's key
    const columns = entity.columns.filter((c) => !c.fkRelationshipId).map((c) => ({ ...c, id: genId() }));
    const r = addEntity(next, { name: entity.name, logicalName: entity.logicalName, description: entity.description, columns });
    next = r.doc;
    added.set(entity.id, r.entityId);
  }
  const importedName = new Map(imported.file.entities.map(({ entity }) => [entity.id, entity.name]));
  const notes: string[] = [];
  for (const rel of imported.file.relationships) {
    const child = added.get(rel.targetId);
    if (!child) continue;
    const parent = added.get(rel.sourceId) ?? byName(importedName.get(rel.sourceId) ?? "")?.id;
    if (!parent) {
      notes.push(`no parent table for a foreign key of ${importedName.get(rel.targetId)}`);
      continue;
    }
    next = addRelationship(next, parent, child, rel.type).doc;
  }
  // nothing was arranged by hand yet: lay the tables out along their relationships
  if (doc.entities.length === 0) next = { ...next, nodePositions: autoLayout(estimatedNodes(next.entities), next.relationships) };
  const names = [...added.keys()].map((id) => importedName.get(id));
  const parts = [`added ${names.length} table(s): ${names.join(", ") || "none"}`];
  if (skipped.length) parts.push(`skipped (already in the diagram, change them with update_entity / add_column): ${skipped.join(", ")}`);
  if (notes.length) parts.push(notes.join("; "));
  if (imported.warnings.length) parts.push(`${imported.warnings.length} warning(s) while reading the DDL`);
  return { doc: next, summary: parts.join(". "), data: { added: names, skipped } };
}

const writeTools: Record<string, Tool> = {
  start_editing: {
    description:
      "Lock a diagram for editing before you change it. Returns edit_token, required by every edit tool. While you hold it, people see the diagram read-only; the lock runs out after a while without edits. Call finish_editing when done.",
    write: true,
    input: { diagram_id: diagramId, edit_token: editToken.optional().describe("renew a lock you already hold") },
    async run(ctx, a: { diagram_id: number; edit_token?: string }) {
      const locks = locksOf(ctx);
      const d = await loadDiagram(ctx, a.diagram_id);
      const r = locks.start(a.diagram_id, holderOf(ctx), a.edit_token);
      if (!r.ok) throw new ToolError(lockedMessage(a.diagram_id, r.lock));
      // one restore point per editing session ("Claude 편집 전" in the version history)
      if (r.fresh) await ctx.history.checkpoint(a.diagram_id, d.version, toFile(d.doc as unknown as EditorDoc), "before_mcp", ctx.user.id);
      return ok(`diagram ${a.diagram_id} is yours to edit`, { edit_token: r.token, expires_in: Math.round((r.expiresAt - Date.now()) / 1000) });
    },
  },
  finish_editing: {
    description: "Release the diagram when you are done editing, so people can edit again.",
    write: true,
    input: target,
    async run(ctx, a: { diagram_id: number; edit_token: string }) {
      const done = locksOf(ctx).finish(a.diagram_id, a.edit_token);
      return ok(done ? `diagram ${a.diagram_id} released` : "nothing to release (the lock had already ended)");
    },
  },
  create_diagram: {
    description:
      "Create a diagram (in your personal workspace unless workspace_id names a team), empty or from CREATE TABLE statements in ddl. Returns diagram_id and an edit_token for it.",
    write: true,
    input: { name: z.string().min(1).max(200), workspace_id: z.number().int().positive().optional(), ddl: z.string().min(1).max(500_000).optional() },
    async run(ctx, a: { name: string; workspace_id?: number; ddl?: string }) {
      const workspaceId = a.workspace_id ?? (await personalWorkspaceId(ctx.db.query, ctx.user.id));
      if (!(await workspaceRole(ctx.db, ctx.user.id, workspaceId))) throw new ToolError(`workspace ${workspaceId} not found or you are not a member`);
      const empty: Doc = { entities: [], relationships: [], nodePositions: {}, memos: [] };
      const start = a.ddl ? applyDdl(empty, a.ddl) : null;
      const file = start ? toFile(start.doc as unknown as EditorDoc) : { version: FILE_VERSION, entities: [], relationships: [], memos: [] };
      const [row] = await ctx.db.query<{ id: number }>(
        `INSERT INTO diagrams (owner_id, workspace_id, name, data) VALUES ($1, $2, $3, $4) RETURNING id`,
        [ctx.user.id, workspaceId, a.name.trim(), JSON.stringify(file)],
      );
      const r = locksOf(ctx).start(row.id, holderOf(ctx));
      if (!r.ok) throw new ToolError("could not lock the new diagram");
      return ok(`created diagram ${row.id} "${a.name.trim()}"${start ? `: ${start.summary}` : ""}`, { diagram_id: row.id, edit_token: r.token });
    },
  },
  add_entity: {
    description: "Add an entity (table) with its columns.",
    write: true,
    input: {
      ...target,
      name: z.string().min(1).max(64).describe("physical (table) name"),
      logical_name: z.string().max(100).optional(),
      description: z.string().max(1000).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      columns: z.array(columnInput).max(200).optional(),
    },
    run: (ctx, a: { diagram_id: number; edit_token: string; name: string; logical_name?: string; description?: string; color?: string; columns?: ColumnInput[] }) =>
      edit(ctx, a, (doc) => {
        if (doc.entities.some((e) => e.name.toLowerCase() === a.name.toLowerCase())) throw new ToolError(`an entity named "${a.name}" already exists`);
        const columns = (a.columns ?? []).map((c) => ({ ...EMPTY_COLUMN_FIELDS, ...columnFields(c), id: genId() }) as Column);
        const r = addEntity(doc, { name: a.name, logicalName: a.logical_name, description: a.description, color: a.color, columns, withDefaultId: false });
        // primary keys flow into children that already point at this entity (none yet) and keep FK columns consistent
        return { doc: r.doc, summary: `added entity ${a.name}`, data: { entity_id: r.entityId } };
      }),
  },
  update_entity: {
    description: "Rename an entity or change its logical name, description or color.",
    write: true,
    input: {
      ...target,
      entity: z.string().describe("entity name or id"),
      name: z.string().min(1).max(64).optional(),
      logical_name: z.string().max(100).optional(),
      description: z.string().max(1000).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    },
    run: (ctx, a: { diagram_id: number; edit_token: string; entity: string; name?: string; logical_name?: string; description?: string; color?: string }) =>
      edit(ctx, a, (doc) => {
        const e = resolveEntity(doc, a.entity);
        if (a.name !== undefined) assertFreeName(doc.entities, e.id, a.name, "entity");
        const patch: Partial<Entity> = {};
        if (a.name !== undefined) patch.name = a.name;
        if (a.logical_name !== undefined) patch.logicalName = a.logical_name;
        if (a.description !== undefined) patch.description = a.description;
        if (a.color !== undefined) patch.color = a.color;
        return { doc: updateEntity(doc, e.id, patch), summary: `updated entity ${a.name ?? e.name}` };
      }),
  },
  delete_entity: {
    description: "Delete an entity and its relationships.",
    write: true,
    input: { ...target, entity: z.string() },
    run: (ctx, a: { diagram_id: number; edit_token: string; entity: string }) =>
      edit(ctx, a, (doc) => {
        const e = resolveEntity(doc, a.entity);
        return { doc: deleteEntity(doc, e.id), summary: `deleted entity ${e.name}` };
      }),
  },
  add_column: {
    description: "Add a column to an entity. Foreign key columns come from add_relationship, not from here.",
    write: true,
    input: { ...target, entity: z.string(), column: columnInput },
    run: (ctx, a: { diagram_id: number; edit_token: string; entity: string; column: ColumnInput }) =>
      edit(ctx, a, (doc) => {
        const e = resolveEntity(doc, a.entity);
        if (e.columns.some((c) => c.name.toLowerCase() === a.column.name.toLowerCase())) throw new ToolError(`${e.name} already has a column "${a.column.name}"`);
        return { doc: addColumn(doc, e.id, columnFields(a.column)).doc, summary: `added ${e.name}.${a.column.name}` };
      }),
  },
  update_column: {
    description: "Change a column: rename, type, size, primary key, not null, unique, default, comment.",
    write: true,
    input: { ...target, entity: z.string(), column_name: z.string(), changes: columnInput.partial() },
    run: (ctx, a: { diagram_id: number; edit_token: string; entity: string; column_name: string; changes: Partial<ColumnInput> }) =>
      edit(ctx, a, (doc) => {
        const e = resolveEntity(doc, a.entity);
        const c = findColumn(e, a.column_name);
        if (a.changes.name !== undefined) assertFreeName(e.columns, c.id, a.changes.name, `column of ${e.name}`);
        return { doc: updateColumn(doc, e.id, c.id, columnFields(a.changes)), summary: `updated ${e.name}.${a.changes.name ?? c.name}` };
      }),
  },
  delete_column: {
    description: "Delete a column.",
    write: true,
    input: { ...target, entity: z.string(), column_name: z.string() },
    run: (ctx, a: { diagram_id: number; edit_token: string; entity: string; column_name: string }) =>
      edit(ctx, a, (doc) => {
        const e = resolveEntity(doc, a.entity);
        const c = findColumn(e, a.column_name);
        return { doc: deleteColumn(doc, e.id, c.id), summary: `deleted ${e.name}.${c.name}` };
      }),
  },
  add_relationship: {
    description: "Connect a parent entity to a child entity. The child gets foreign key columns from the parent's primary key.",
    write: true,
    input: { ...target, parent: z.string(), child: z.string(), type: relationshipType },
    run: (ctx, a: { diagram_id: number; edit_token: string; parent: string; child: string; type: RelationshipType }) =>
      edit(ctx, a, (doc) => {
        const p = resolveEntity(doc, a.parent);
        const c = resolveEntity(doc, a.child);
        const r = addRelationship(doc, p.id, c.id, a.type);
        if (!r.relationshipId) throw new ToolError(`could not connect ${p.name} to ${c.name}`);
        return {
          doc: r.doc,
          summary: `${p.name} → ${c.name} (${a.type}), FK columns: ${r.fkColumnsAdded.map((x) => x.name).join(", ") || "none"}`,
          data: { relationship_id: r.relationshipId },
        };
      }),
  },
  update_relationship: {
    description: "Change the type of a relationship (get_diagram lists relationship ids).",
    write: true,
    input: { ...target, relationship_id: z.string(), type: relationshipType },
    run: (ctx, a: { diagram_id: number; edit_token: string; relationship_id: string; type: RelationshipType }) =>
      edit(ctx, a, (doc) => {
        if (!doc.relationships.some((r) => r.id === a.relationship_id)) throw new ToolError(`no relationship ${a.relationship_id}`);
        return { doc: updateRelationshipType(doc, a.relationship_id, a.type).doc, summary: `relationship ${a.relationship_id} is now ${a.type}` };
      }),
  },
  delete_relationship: {
    description: "Delete a relationship and the foreign key columns it created.",
    write: true,
    input: { ...target, relationship_id: z.string() },
    run: (ctx, a: { diagram_id: number; edit_token: string; relationship_id: string }) =>
      edit(ctx, a, (doc) => {
        const r = deleteRelationship(doc, a.relationship_id);
        if (!r.removed) throw new ToolError(`no relationship ${a.relationship_id}`);
        return { doc: r.doc, summary: `deleted relationship ${a.relationship_id}` };
      }),
  },
  add_subtype_group: {
    description:
      "Add a supertype/subtype partition to an entity. exclusive: an instance belongs to exactly one subtype; inclusive (false): it may belong to several.",
    write: true,
    input: {
      ...target,
      entity: z.string(),
      name: z.string().min(1).max(64).describe("partition name, usually the discriminator column, e.g. member_type"),
      exclusive: z.boolean(),
      subtypes: z.array(z.object({ name: z.string().min(1).max(64), columns: z.array(columnInput).max(100).optional() })).min(1).max(20),
    },
    run: (ctx, a: { diagram_id: number; edit_token: string; entity: string; name: string; exclusive: boolean; subtypes: { name: string; columns?: ColumnInput[] }[] }) =>
      edit(ctx, a, (doc) => {
        const e = resolveEntity(doc, a.entity);
        const g = addSubtypeGroup(doc, e.id, { name: a.name });
        let next = updateSubtypeGroup(g.doc, e.id, g.groupId, { exclusive: a.exclusive });
        const first = findGroup(next.entities.find((x) => x.id === e.id)!, g.groupId).subtypes[0].id;
        a.subtypes.forEach((s, i) => {
          let sid = first;
          if (i > 0) {
            const r = addSubtype(next, e.id, g.groupId);
            next = r.doc;
            sid = r.subtypeId;
          }
          next = updateSubtype(next, e.id, sid, { name: s.name });
          for (const c of s.columns ?? []) next = addSubtypeColumn(next, e.id, sid, columnFields(c)).doc;
        });
        return { doc: next, summary: `${e.name} has subtype group ${a.name} (${a.exclusive ? "exclusive" : "inclusive"}): ${a.subtypes.map((s) => s.name).join(", ")}` };
      }),
  },
  add_subtype: {
    description: "Add a subtype to an existing subtype group.",
    write: true,
    input: { ...target, entity: z.string(), group: z.string().describe("group name or id"), name: z.string().min(1).max(64), columns: z.array(columnInput).max(100).optional() },
    run: (ctx, a: { diagram_id: number; edit_token: string; entity: string; group: string; name: string; columns?: ColumnInput[] }) =>
      edit(ctx, a, (doc) => {
        const e = resolveEntity(doc, a.entity);
        const g = findGroup(e, a.group);
        const r = addSubtype(doc, e.id, g.id);
        let next = updateSubtype(r.doc, e.id, r.subtypeId, { name: a.name });
        for (const c of a.columns ?? []) next = addSubtypeColumn(next, e.id, r.subtypeId, columnFields(c)).doc;
        return { doc: next, summary: `added subtype ${a.name} to ${e.name}.${g.name}` };
      }),
  },
  delete_subtype: {
    description: "Delete a subtype (and relationships drawn to it).",
    write: true,
    input: { ...target, entity: z.string(), subtype: z.string().describe("subtype name or id") },
    run: (ctx, a: { diagram_id: number; edit_token: string; entity: string; subtype: string }) =>
      edit(ctx, a, (doc) => {
        const e = resolveEntity(doc, a.entity);
        const s = findSubtypeRef(e, a.subtype);
        return { doc: deleteSubtype(doc, e.id, s.id), summary: `deleted subtype ${s.name} of ${e.name}` };
      }),
  },
  add_memo: {
    description: "Add a sticky note to the canvas.",
    write: true,
    input: { ...target, text: z.string().min(1).max(5000) },
    run: (ctx, a: { diagram_id: number; edit_token: string; text: string }) =>
      edit(ctx, a, (doc) => {
        const r = addMemo(doc, { text: a.text });
        return { doc: r.doc, summary: "added a memo", data: { memo_id: r.memoId } };
      }),
  },
  update_memo: {
    description: "Change the text of a memo.",
    write: true,
    input: { ...target, memo_id: z.string(), text: z.string().min(1).max(5000) },
    run: (ctx, a: { diagram_id: number; edit_token: string; memo_id: string; text: string }) =>
      edit(ctx, a, (doc) => {
        if (!doc.memos.some((m) => m.id === a.memo_id)) throw new ToolError(`no memo ${a.memo_id}`);
        return { doc: updateMemo(doc, a.memo_id, { text: a.text }), summary: "updated the memo" };
      }),
  },
  delete_memo: {
    description: "Delete a memo.",
    write: true,
    input: { ...target, memo_id: z.string() },
    run: (ctx, a: { diagram_id: number; edit_token: string; memo_id: string }) =>
      edit(ctx, a, (doc) => {
        if (!doc.memos.some((m) => m.id === a.memo_id)) throw new ToolError(`no memo ${a.memo_id}`);
        return { doc: deleteMemo(doc, a.memo_id), summary: "deleted the memo" };
      }),
  },
  apply_ddl: {
    description: "Add tables from CREATE TABLE statements (MySQL or PostgreSQL). Tables whose name already exists are skipped, never merged.",
    write: true,
    input: { ...target, ddl: z.string().min(1).max(500_000) },
    run: (ctx, a: { diagram_id: number; edit_token: string; ddl: string }) => edit(ctx, a, (doc) => applyDdl(doc, a.ddl)),
  },
  auto_layout: {
    description: "Arrange the entities automatically (left to right along relationships).",
    write: true,
    input: target,
    run: (ctx, a: { diagram_id: number; edit_token: string }) =>
      edit(ctx, a, (doc) => ({
        doc: { ...doc, nodePositions: { ...doc.nodePositions, ...autoLayout(estimatedNodes(doc.entities), doc.relationships) } },
        summary: `arranged ${doc.entities.length} entities`,
      })),
  },
};

export const tools: Record<string, Tool> = { ...readTools, ...writeTools };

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
