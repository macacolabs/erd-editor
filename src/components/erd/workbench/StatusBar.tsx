"use client";
// Bottom status bar: connection, save state, counts and quick toggles.
import { useEffect, useState } from "react";
import { useErdStore } from "../store";
import { useAuthStore, useDiagramStore, useThemeStore } from "../app-stores";
import { useCollabStore } from "../collab";
import { useLocaleStore, useT } from "../i18n";
import { useNotationStore } from "../notation";
import { useWorkbenchStore } from "../workbench";
import { useProblems } from "./BottomPanel";

/** how long a transient status message stays */
const MESSAGE_MS = 6000;
const item = "h-full px-2 flex items-center gap-1.5 whitespace-nowrap";
const clickable = `${item} hover:bg-white/15 cursor-pointer`;

export function StatusBar() {
  const t = useT();
  const collabStatus = useCollabStore((s) => s.status);
  const participantCount = useCollabStore((s) => s.participants.length);
  const pendingCount = useCollabStore((s) => s.pendingCount);
  const notice = useCollabStore((s) => s.notice);
  const lastUndo = useErdStore((s) => s.lastUndo);
  // a transient message stays until MESSAGE_MS after it appeared
  const undoAt = lastUndo?.skipped ? lastUndo.at : 0;
  const latest = Math.max(notice?.at ?? 0, undoAt);
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    if (!latest) return;
    const id = window.setTimeout(() => setExpired(latest), Math.max(0, latest + MESSAGE_MS - Date.now()));
    return () => window.clearTimeout(id);
  }, [latest]);
  const authed = useAuthStore((s) => s.status) === "authed";
  const currentId = useDiagramStore((s) => s.currentId);
  const dirty = useDiagramStore((s) => s.dirty);
  const saving = useDiagramStore((s) => s.saving);
  const readOnly = useErdStore((s) => s.readOnly);
  const entityCount = useErdStore((s) => s.entities.length);
  const relCount = useErdStore((s) => s.relationships.length);
  const attrSymbols = useNotationStore((s) => s.attrSymbols);
  const toggleAttrSymbols = useNotationStore((s) => s.toggleAttrSymbols);
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const locale = useLocaleStore((s) => s.locale);
  const toggleLocale = useLocaleStore((s) => s.toggleLocale);
  const showView = useWorkbenchStore((s) => s.showView);
  const showPanel = useWorkbenchStore((s) => s.showPanel);
  const problems = useProblems();
  const count = (sev: string) => problems.filter((p) => p.severity === sev).length;

  const live = collabStatus === "live";
  const conn = live
    ? t("status.live", { n: participantCount })
    : collabStatus === "connecting"
      ? t("collab.connecting")
      : t("status.local");
  const message =
    latest <= expired
      ? null
      : undoAt === latest && lastUndo
        ? t("status.undoSkipped", { n: lastUndo.skipped })
        : t(
            notice?.code === "conflict"
              ? "status.rejectedConflict"
              : notice?.code === "forbidden"
                ? "collab.accessEnded"
                : notice?.code === "locked"
                  ? "status.rejectedLocked"
                  : "status.rejected",
          );
  const save = readOnly
    ? t("toolbar.readOnly")
    : pendingCount > 0
      ? t("status.pending", { n: pendingCount })
      : saving
      ? t("status.saving")
      : !authed || currentId === null
        ? t("status.notOnServer")
        : dirty && !live
          ? t("status.unsaved")
          : t("status.saved");

  return (
    <footer
      className="h-6 shrink-0 flex items-stretch text-[12px] bg-statusbar text-on-statusbar select-none"
      data-testid="status-bar"
    >
      <button className={clickable} onClick={() => showView("collab")} title={t("activity.collab")}>
        <span
          className="w-2 h-2 rounded-full"
          style={{ background: live ? "#86efac" : collabStatus === "connecting" ? "#fde68a" : "rgb(255 255 255 / 0.55)" }}
        />
        {conn}
      </button>
      <span className={item} data-testid="status-save">
        {save}
      </span>
      {message && (
        <span className={item} data-testid="status-message" role="status">
          <span className="material-symbols-outlined text-[14px]">info</span>
          {message}
        </span>
      )}
      <button className={clickable} onClick={() => showPanel("problems")} title={t("panel.problems")} data-testid="status-problems">
        <span className="material-symbols-outlined text-[14px]">error</span>
        {count("error")}
        <span className="material-symbols-outlined text-[14px] ml-1">warning</span>
        {count("warning")}
        <span className="material-symbols-outlined text-[14px] ml-1">info</span>
        {count("info")}
      </button>
      <div className="flex-1" />
      <span className={item}>{t("status.counts", { e: entityCount, r: relCount })}</span>
      <button className={`${clickable} font-mono`} onClick={toggleAttrSymbols} title={t(attrSymbols ? "notation.iconsOn" : "notation.symbolsOn")}>
        {attrSymbols ? "# * o" : t("settings.icons")}
      </button>
      <button className={clickable} onClick={toggleTheme} title={t(theme === "dark" ? "toolbar.toLightMode" : "toolbar.toDarkMode")}>
        <span className="material-symbols-outlined text-[14px]">{theme === "dark" ? "dark_mode" : "light_mode"}</span>
      </button>
      <button className={clickable} onClick={toggleLocale} title={t("toolbar.toggleLocale")} data-testid="locale-toggle">
        {locale.toUpperCase()}
      </button>
    </footer>
  );
}
