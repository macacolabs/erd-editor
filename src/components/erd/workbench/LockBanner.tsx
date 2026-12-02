"use client";
// "Claude is editing" banner above the canvas while Claude holds the diagram's edit lock; members can stop it.
import { useEffect, useState } from "react";
import { useCollabStore } from "../collab";
import { api, errorMessage } from "../api";
import { alertDialog } from "../app-stores";
import { useT } from "../i18n";

export function LockBanner() {
  const t = useT();
  const lock = useCollabStore((s) => s.lock);
  const diagramId = useCollabStore((s) => s.diagramId);
  // members of the workspace join as "owner"; share-link guests cannot stop a session
  const canStop = useCollabStore((s) => s.role === "owner");
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!lock) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [lock]);

  if (!lock || diagramId === null) return null;
  const seconds = Math.max(0, Math.ceil((lock.expiresAt - now) / 1000));
  const stop = async () => {
    setBusy(true);
    try {
      await api.releaseLock(diagramId);
    } catch (e) {
      await alertDialog(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="lock-banner"
      role="status"
      className="absolute top-3 left-1/2 -translate-x-1/2 z-20 max-w-[92%] flex items-center gap-3 rounded-full pl-4 pr-2 py-1.5 shadow-lg text-xs border border-primary bg-surface-container-low text-on-surface"
    >
      <span className="material-symbols-outlined text-[16px] text-primary animate-pulse">smart_toy</span>
      <span className="min-w-0 truncate">
        {t("lock.editing", { client: lock.holder.clientName, user: lock.holder.username })}
        <span className="text-on-surface-variant"> · {t("lock.freeIn", { s: seconds })}</span>
      </span>
      {canStop && (
        <button
          className="shrink-0 h-6 px-3 rounded-full text-[12px] font-semibold bg-[var(--erd-error)] text-white cursor-pointer disabled:opacity-50"
          onClick={() => void stop()}
          disabled={busy}
          data-testid="lock-stop"
        >
          {t("lock.stop")}
        </button>
      )}
    </div>
  );
}
