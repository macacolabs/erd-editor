"use client";
// Multi-selection side panel.
import { useShallow } from "zustand/react/shallow";
import { useErdStore } from "./store";
import { useT } from "./i18n";
import { confirmDeleteMany } from "./actions";

export function MultiSelectPanel() {
  const t = useT();
  const { selectedEntityIds, selectedMemoIds, setSelection } = useErdStore(
    useShallow((s) => ({
      selectedEntityIds: s.selectedEntityIds,
      selectedMemoIds: s.selectedMemoIds,
      setSelection: s.setSelection,
    })),
  );
  const count = selectedEntityIds.length + selectedMemoIds.length;
  return (
    <aside
      className="flex-1 min-h-0 flex flex-col overflow-hidden"
      data-testid="multi-select-panel"
    >
      <div className="h-9 pl-4 pr-2 border-b border-outline-variant flex items-center justify-between shrink-0">
        <h3 className="text-[13px] font-semibold text-on-surface m-0 flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px]">select_all</span>
          <span data-testid="multi-select-count">{t("multi.count", { n: count })}</span>
        </h3>
        <button
          className="text-on-surface-variant hover:text-on-surface transition-colors flex items-center cursor-pointer"
          onClick={() => setSelection([], [])}
          title={t("multi.clear")}
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>
      <div className="flex-1 overflow-y-auto custom-scrollbar p-4 flex flex-col gap-4">
        <p className="text-sm text-on-surface-variant m-0">
          {t("multi.summary", { e: selectedEntityIds.length, m: selectedMemoIds.length })}
        </p>
        <p className="text-xs text-outline m-0">
          {t("multi.hintBefore")}{" "}
          <kbd className="px-1 py-0.5 rounded bg-surface-container border border-outline-variant text-[10px]">Delete</kbd>{" "}
          {t("multi.hintAfter")}
        </p>
        <button
          className="flex items-center justify-center gap-1.5 rounded px-3 py-2 text-[12px] font-mono text-error border border-error/40 hover:bg-error-container/30 transition-colors cursor-pointer"
          onClick={() => {
            void confirmDeleteMany(selectedEntityIds, selectedMemoIds);
          }}
          data-testid="multi-select-delete-btn"
        >
          <span className="material-symbols-outlined text-[16px]">delete</span>
          {t("multi.deleteSelected")}
        </button>
      </div>
    </aside>
  );
}
