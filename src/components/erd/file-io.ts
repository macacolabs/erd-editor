"use client";
// Diagram JSON download / upload helpers.
import { getT } from "./i18n";
import { serialize } from "./doc";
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
        const parsed = JSON.parse(String(ev.target?.result ?? "")) as Partial<DiagramFile>;
        if (!parsed.version || !parsed.entities || !parsed.relationships) {
          reject(new Error(getT()("file.invalidErd")));
          return;
        }
        resolve(parsed as DiagramFile);
      } catch {
        reject(new Error(getT()("file.jsonParseError")));
      }
    };
    reader.onerror = () => reject(new Error(getT()("file.readError")));
    reader.readAsText(file);
  });
}
