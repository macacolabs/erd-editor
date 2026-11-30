"use client";
// Right-click menu for nodes/edges.
import { useEffect, useRef, useState } from "react";
import { useT } from "./i18n";

export function ContextMenu({
  x,
  y,
  onEdit,
  onDelete,
  onClose,
}: {
  x: number;
  y: number;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  // keep inside the viewport
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const nx = Math.min(x, window.innerWidth - r.width - 8);
    const ny = Math.min(y, window.innerHeight - r.height - 8);
    setPos({ x: Math.max(8, nx), y: Math.max(8, ny) });
  }, [x, y]);

  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="fixed z-[70] min-w-[140px] rounded-lg shadow-2xl border border-outline-variant bg-surface-container overflow-hidden py-1"
      style={{ left: pos.x, top: pos.y }}
      data-testid="context-menu"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        className="w-full text-left px-3 py-2 text-xs text-on-surface hover:bg-surface-variant flex items-center gap-2 cursor-pointer"
        onClick={() => {
          onClose();
          onEdit();
        }}
        data-testid="context-menu-edit"
      >
        <span className="material-symbols-outlined text-[15px]">edit</span> {t("common.edit")}
      </button>
      <button
        className="w-full text-left px-3 py-2 text-xs text-error hover:bg-error-container/30 flex items-center gap-2 cursor-pointer"
        onClick={() => {
          onClose();
          onDelete();
        }}
        data-testid="context-menu-delete"
      >
        <span className="material-symbols-outlined text-[15px]">delete</span> {t("common.delete")}
      </button>
    </div>
  );
}
