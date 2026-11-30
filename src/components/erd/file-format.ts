// Diagram file format: supported versions, upgrade of older files, and full validation.
// Shared by the server (create / save) and the editor (opening a JSON file). Pure, loadable by Node.
import type { DiagramFile, Doc } from "./types";
import { validateDoc } from "./validate.ts";

/** Version written by this build. */
export const FILE_VERSION = "1.0";
/** Versions this build reads (older ones are upgraded by `upgradeFile`). */
export const SUPPORTED_FILE_VERSIONS = ["1.0"] as const;

export type FileCheck = { ok: true; file: DiagramFile; doc: Doc } | { ok: false; code: "not_a_diagram" | "unsupported_version" | "invalid"; detail: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Bring an older supported file up to FILE_VERSION (no-op today; the place to add conversions). */
export function upgradeFile(file: DiagramFile): DiagramFile {
  return file;
}

/** File → editor document (no validation). */
export function fileToDoc(file: DiagramFile): Doc {
  const nodePositions: Doc["nodePositions"] = {};
  for (const { entity, position } of file.entities) nodePositions[entity.id] = position;
  return { entities: file.entities.map((e) => e.entity), relationships: file.relationships, nodePositions, memos: file.memos ?? [] };
}

/** Check that `raw` is a diagram file this build can use, upgrade it, and validate the whole document. */
export function checkDiagramFile(raw: unknown): FileCheck {
  if (!isObj(raw) || !Array.isArray(raw.entities) || !Array.isArray(raw.relationships))
    return { ok: false, code: "not_a_diagram", detail: "entities / relationships missing" };
  if (typeof raw.version !== "string") return { ok: false, code: "not_a_diagram", detail: "version missing" };
  if (!(SUPPORTED_FILE_VERSIONS as readonly string[]).includes(raw.version))
    return { ok: false, code: "unsupported_version", detail: raw.version };
  for (const [i, e] of raw.entities.entries()) {
    if (!isObj(e) || !isObj(e.entity) || !isObj(e.position)) return { ok: false, code: "invalid", detail: `entities[${i}]: {entity, position}` };
  }
  if (raw.memos !== undefined && !Array.isArray(raw.memos)) return { ok: false, code: "invalid", detail: "memos: array" };
  const file = upgradeFile(raw as unknown as DiagramFile);
  const doc = fileToDoc(file);
  const problem = validateDoc(doc);
  if (problem) return { ok: false, code: "invalid", detail: problem };
  return { ok: true, file, doc };
}
