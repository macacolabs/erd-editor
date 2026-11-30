"use client";
// Display options for attribute notation (local extension).
import { create } from "zustand";
import { persist } from "zustand/middleware";

interface NotationState {
  /** Show `#` identifier / `*` mandatory / `o` optional before attribute names instead of key/link icons. */
  attrSymbols: boolean;
  toggleAttrSymbols: () => void;
}

export const useNotationStore = create<NotationState>()(
  persist(
    (set) => ({
      attrSymbols: false,
      toggleAttrSymbols: () => set((s) => ({ attrSymbols: !s.attrSymbols })),
    }),
    { name: "erd-attr-notation" },
  ),
);
