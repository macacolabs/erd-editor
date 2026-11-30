"use client";
// Diagram JSON download / upload helpers.
import { getT } from "./i18n";
import { serialize } from "./doc";
import { checkDiagramFile } from "./file-format";
import type { DiagramFile, Entity, Memo, NodePositions, Relationship } from "./types";

/** Download the current diagram as a JSON file. */
export function exportDiagramJson(
  entities: Entity[],
  relationships: Relationship[],
  positions: NodePositions,
  memos: Memo[] = [],
) {
  const json = JSON.stringify(serialize(entities, relationships, positions, memos), null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `erd-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Read + validate a DiagramFile from a picked file. */
export function readDiagramFile(file: File): Promise<DiagramFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(ev.target?.result ?? ""));
        } catch {
          reject(new Error(getT()("file.jsonParseError")));
          return;
        }
        // structure, ids, references and the file version are checked before anything is loaded
        const r = checkDiagramFile(parsed);
        if (r.ok) resolve(r.file);
        else if (r.code === "unsupported_version") reject(new Error(getT()("file.unsupportedVersion", { version: r.detail })));
        else if (r.code === "not_a_diagram") reject(new Error(getT()("file.invalidErd")));
        else reject(new Error(getT()("file.invalidContent", { detail: r.detail })));
      } catch {
        reject(new Error(getT()("file.invalidErd")));
      }
    };
    reader.onerror = () => reject(new Error(getT()("file.readError")));
    reader.readAsText(file);
  });
}
