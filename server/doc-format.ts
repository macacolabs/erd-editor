// Conversion between the stored diagram file (`version: "1.0"`) and the editor document used on the wire.

export interface Position {
  x: number;
  y: number;
}

/** Editor store shape (`{entities, relationships, nodePositions, memos}`); entity internals are opaque here. */
export interface EditorDoc {
  entities: { id: string }[];
  relationships: unknown[];
  nodePositions: Record<string, Position>;
  memos: unknown[];
}

export interface DiagramFile {
  version: string;
  entities: { entity: { id: string }; position: Position }[];
  relationships: unknown[];
  memos?: unknown[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function isDiagramFile(v: unknown): v is DiagramFile {
  return (
    isObj(v) &&
    typeof v.version === "string" &&
    Array.isArray(v.entities) &&
    v.entities.every((e) => isObj(e) && isObj(e.entity) && typeof e.entity.id === "string") &&
    Array.isArray(v.relationships) &&
    (v.memos === undefined || Array.isArray(v.memos))
  );
}

export function isEditorDoc(v: unknown): v is EditorDoc {
  return (
    isObj(v) &&
    Array.isArray(v.entities) &&
    v.entities.every((e) => isObj(e) && typeof e.id === "string") &&
    Array.isArray(v.relationships) &&
    isObj(v.nodePositions) &&
    Array.isArray(v.memos)
  );
}

export function toFile(doc: EditorDoc): DiagramFile {
  return {
    version: "1.0",
    entities: doc.entities.map((entity) => ({ entity, position: doc.nodePositions[entity.id] ?? { x: 0, y: 0 } })),
    relationships: doc.relationships,
    memos: doc.memos,
  };
}

export function fromFile(file: DiagramFile): EditorDoc {
  const nodePositions: Record<string, Position> = {};
  for (const { entity, position } of file.entities) nodePositions[entity.id] = position;
  return {
    entities: file.entities.map((e) => e.entity),
    relationships: file.relationships,
    nodePositions,
    memos: file.memos ?? [],
  };
}
