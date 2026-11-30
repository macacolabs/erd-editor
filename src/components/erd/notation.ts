"use client";
// Display options for attribute notation (local extension).
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { SqlDialect } from "./sql";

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

/** Target database for SQL preview and export. */
export const useSqlDialectStore = create<{ dialect: SqlDialect; setDialect: (d: SqlDialect) => void }>()(
  persist((set) => ({ dialect: "mysql", setDialect: (dialect) => set({ dialect }) }), { name: "erd-sql-dialect" }),
);
