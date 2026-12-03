"use client";
// Alert / confirm / prompt dialog host.
import { useEffect, useState } from "react";
import { useDialogStore, type DialogSpec } from "./app-stores";
import { useT } from "./i18n";

function cancelDialog(dialog: DialogSpec | null, close: () => void) {
  if (!dialog) return;
  if (dialog.kind === "alert") dialog.resolve();
  else if (dialog.kind === "confirm") dialog.resolve(false);
  else dialog.resolve(null);
  close();
}

const choiceButton =
  "w-full text-left px-3 py-2 rounded-lg border border-outline-variant hover:border-primary hover:bg-surface-variant transition-colors cursor-pointer";

export function DialogHost() {
  const t = useT();
  const dialog = useDialogStore((s) => s.dialog);
  const close = useDialogStore((s) => s.close);
  const [value, setValue] = useState("");
  const [shownDialog, setShownDialog] = useState<DialogSpec | null>(null);

  // Reset the prompt value whenever a new dialog opens (render-time state adjustment).
  if (shownDialog !== dialog) {
    setShownDialog(dialog);
    setValue(dialog?.kind === "prompt" ? (dialog.defaultValue ?? "") : "");
  }

  const cancel = () => cancelDialog(dialog, close);

  useEffect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        cancelDialog(dialog, close);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dialog, close]);

  if (!dialog) return null;

  if (dialog.kind === "choice") {
    const pick = (v: string) => {
      dialog.resolve(v);
      close();
    };
    return (
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60" onClick={cancel} data-testid="app-dialog">
        <div
          className="rounded-xl shadow-2xl overflow-hidden w-96 bg-surface-container border border-outline-variant"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-5 py-3 border-b border-outline-variant flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px] text-primary">help</span>
            <h3 className="text-sm font-semibold text-on-surface m-0">{dialog.title}</h3>
          </div>
          <div className="p-5 flex flex-col gap-3">
            {dialog.message && <p className="text-sm text-on-surface-variant m-0 whitespace-pre-line">{dialog.message}</p>}
            {dialog.options.map((o) => (
              <button key={o.value} className={choiceButton} onClick={() => pick(o.value)} data-testid={`dialog-choice-${o.value}`}>
                <div className="text-xs font-semibold text-on-surface">{o.label}</div>
                {o.description && <div className="text-[11px] text-on-surface-variant mt-0.5">{o.description}</div>}
              </button>
            ))}
            <div className="flex justify-end">
              <button
                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-on-surface-variant hover:bg-surface-variant hover:text-on-surface transition-colors cursor-pointer"
                onClick={cancel}
                data-testid="dialog-cancel"
              >
                {t("common.cancel")}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const ok = () => {
    if (dialog.kind === "alert") dialog.resolve();
    else if (dialog.kind === "confirm") dialog.resolve(true);
    else {
      if (!value.trim()) return;
      dialog.resolve(value.trim());
    }
    close();
  };

  const danger = dialog.kind === "confirm" && dialog.danger;
  const icon = dialog.kind === "alert" ? "info" : dialog.kind === "confirm" ? (dialog.danger ? "warning" : "help") : "edit";

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60"
      onClick={cancel}
      data-testid="app-dialog"
    >
      <div
        className="rounded-xl shadow-2xl overflow-hidden w-80 bg-surface-container border border-outline-variant"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3 border-b border-outline-variant flex items-center gap-2">
          <span className={`material-symbols-outlined text-[18px] ${danger ? "text-red-400" : "text-primary"}`}>{icon}</span>
          <h3 className="text-sm font-semibold text-on-surface m-0">{dialog.title}</h3>
        </div>
        <div className="p-5 flex flex-col gap-4">
          <p className="text-sm text-on-surface-variant m-0 whitespace-pre-line">{dialog.message}</p>
          {dialog.kind === "prompt" && (
            <input
              type="text"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") ok();
              }}
              placeholder={dialog.placeholder}
              autoFocus
              onFocus={(e) => e.target.select()}
              data-testid="dialog-input"
              className="bg-surface border border-outline-variant rounded px-3 py-2 text-sm text-on-surface focus:border-primary outline-none"
            />
          )}
          <div className="flex gap-2 justify-end">
            {dialog.kind !== "alert" && (
              <button
                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-on-surface-variant hover:bg-surface-variant hover:text-on-surface transition-colors cursor-pointer"
                onClick={cancel}
                data-testid="dialog-cancel"
              >
                {t("common.cancel")}
              </button>
            )}
            <button
              className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer active:scale-[0.98] disabled:opacity-40 ${danger ? "bg-red-500/90 text-white hover:bg-red-500" : "bg-primary text-on-primary hover:bg-inverse-primary hover:text-white"}`}
              onClick={ok}
              disabled={dialog.kind === "prompt" && !value.trim()}
              data-testid="dialog-ok"
            >
              {dialog.kind === "confirm" ? (dialog.confirmText ?? t("common.confirm")) : t("common.confirm")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
