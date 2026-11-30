"use client";
// Properties-panel section that hosts the entity / relationship / memo editors.
// (Kept the EditorModal name so the editors stay unchanged; it is docked, not a modal.)
import { useEffect, type ReactNode } from "react";
import { useDialogStore } from "./app-stores";
import { useT } from "./i18n";

export interface EditorModalProps {
  title: string;
  icon?: string;
  onClose: () => void;
  headerActions?: ReactNode;
  children?: ReactNode;
  testId?: string;
}

export function EditorModal({ title, icon, onClose, headerActions, children, testId }: EditorModalProps) {
  const t = useT();
  const dialogOpen = useDialogStore((s) => !!s.dialog);
  // Esc clears the selection unless focus is in a field (where Esc should just leave the field).
  useEffect(() => {
    if (dialogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) {
        el.blur();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, dialogOpen]);

  return (
    <section className="flex flex-col min-h-0 flex-1" data-testid={testId ?? "editor-modal"}>
      <div className="h-9 pl-4 pr-2 flex items-center justify-between shrink-0 border-b border-outline-variant">
        <h3 className="text-[13px] font-semibold text-on-surface m-0 flex items-center gap-2 min-w-0">
          {icon && <span className="material-symbols-outlined text-[16px] shrink-0 text-on-surface-variant">{icon}</span>}
          <span className="truncate">{title}</span>
        </h3>
        <div className="flex items-center gap-1 shrink-0">
          {headerActions}
          <button
            className="w-7 h-7 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-variant hover:text-on-surface cursor-pointer"
            onClick={onClose}
            title={t("common.close")}
            aria-label={t("common.close")}
            data-testid="editor-modal-close"
          >
            <span className="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto custom-scrollbar">{children}</div>
    </section>
  );
}
