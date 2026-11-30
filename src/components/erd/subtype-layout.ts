"use client";
// Where each subtype box sits inside its entity node, so relationship lines can attach to it.
import { create } from "zustand";

/** Offset of a subtype box from its node's top-left corner, in flow units (unaffected by zoom). */
export interface SubtypeBox {
  entityId: string;
  dx: number;
  dy: number;
  w: number;
  h: number;
}

interface SubtypeLayoutState {
  boxes: Record<string, SubtypeBox>;
  /** Replace all boxes of one entity. */
  setEntityBoxes: (entityId: string, boxes: Record<string, Omit<SubtypeBox, "entityId">>) => void;
}

const same = (a: SubtypeBox | undefined, b: SubtypeBox) =>
  !!a && a.entityId === b.entityId && a.dx === b.dx && a.dy === b.dy && a.w === b.w && a.h === b.h;

export const useSubtypeLayout = create<SubtypeLayoutState>((set) => ({
  boxes: {},
  setEntityBoxes: (entityId, next) =>
    set((s) => {
      const kept = Object.entries(s.boxes).filter(([, b]) => b.entityId !== entityId);
      const added = Object.entries(next).map(([id, b]): [string, SubtypeBox] => [id, { entityId, ...b }]);
      const changed =
        kept.length + added.length !== Object.keys(s.boxes).length || added.some(([id, b]) => !same(s.boxes[id], b));
      return changed ? { boxes: Object.fromEntries([...kept, ...added]) } : s;
    }),
}));
