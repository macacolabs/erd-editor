"use client";
// Leftmost icon strip: switches the side bar view; MCP and settings open their own surfaces.
import { useEffect, useRef, useState } from "react";
import { useMcpStore, useThemeStore } from "../app-stores";
import { useCollabStore } from "../collab";
import { useLocaleStore, useT } from "../i18n";
import { useNotationStore } from "../notation";
import { useWorkbenchStore, type SideView } from "../workbench";

function ActivityButton({
  icon,
  label,
  active,
  badge,
  onClick,
  testid,
}: {
  icon: string;
  label: string;
  active?: boolean;
  badge?: number;
  onClick: () => void;
  testid?: string;
}) {
  return (
    <button
      className={`relative w-12 h-11 flex items-center justify-center border-l-2 cursor-pointer transition-colors ${active ? "border-primary text-on-surface" : "border-transparent text-on-surface-variant hover:text-on-surface"}`}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      data-testid={testid}
    >
      <span className="material-symbols-outlined text-[24px]">{icon}</span>
      {!!badge && (
        <span className="absolute right-2 bottom-2 min-w-[15px] h-[15px] px-0.5 rounded-full bg-primary-container text-on-primary-container text-[9px] font-bold flex items-center justify-center">
          {badge}
        </span>
      )}
    </button>
  );
}

function SettingsPopover({ onClose }: { onClose: () => void }) {
  const t = useT();
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const locale = useLocaleStore((s) => s.locale);
  const setLocale = useLocaleStore((s) => s.setLocale);
  const attrSymbols = useNotationStore((s) => s.attrSymbols);
  const toggleAttrSymbols = useNotationStore((s) => s.toggleAttrSymbols);
  const row = "flex items-center justify-between gap-4 h-8 text-[13px] text-on-surface";
  const seg = (on: boolean) =>
    `px-2 h-6 text-[12px] cursor-pointer ${on ? "bg-primary-container text-on-primary-container" : "text-on-surface-variant hover:bg-surface-variant"}`;
  return (
    <div
      className="absolute left-12 bottom-0 z-[70] w-64 p-3 rounded-md border border-outline-variant bg-surface-container shadow-2xl"
      role="dialog"
      aria-label={t("activity.settings")}
    >
      <div className="text-[11px] font-semibold tracking-wider text-on-surface-variant mb-1">{t("activity.settings")}</div>
      <div className={row}>
        {t("settings.theme")}
        <span className="flex rounded overflow-hidden border border-outline-variant">
          <button className={seg(theme === "dark")} onClick={() => theme !== "dark" && toggleTheme()}>
            {t("settings.dark")}
          </button>
          <button className={seg(theme === "light")} onClick={() => theme !== "light" && toggleTheme()}>
            {t("settings.light")}
          </button>
        </span>
      </div>
      <div className={row}>
        {t("settings.language")}
        <span className="flex rounded overflow-hidden border border-outline-variant">
          <button className={seg(locale === "ko")} onClick={() => setLocale("ko")}>
            한국어
          </button>
          <button className={seg(locale === "en")} onClick={() => setLocale("en")}>
            English
          </button>
        </span>
      </div>
      <div className={row}>
        {t("settings.attrNotation")}
        <span className="flex rounded overflow-hidden border border-outline-variant">
          <button className={seg(!attrSymbols)} onClick={() => attrSymbols && toggleAttrSymbols()}>
            {t("settings.icons")}
          </button>
          <button className={`${seg(attrSymbols)} font-mono`} onClick={() => !attrSymbols && toggleAttrSymbols()}>
            # * o
          </button>
        </span>
      </div>
      <button
        className="mt-2 w-full h-7 rounded text-[12px] text-on-surface-variant hover:bg-surface-variant cursor-pointer"
        onClick={onClose}
      >
        {t("common.close")}
      </button>
    </div>
  );
}

export function ActivityBar() {
  const t = useT();
  const sideView = useWorkbenchStore((s) => s.sideView);
  const sideOpen = useWorkbenchStore((s) => s.sideOpen);
  const showView = useWorkbenchStore((s) => s.showView);
  const openMcp = useMcpStore((s) => s.openModal);
  const collabStatus = useCollabStore((s) => s.status);
  const participantCount = useCollabStore((s) => s.participants.length);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!settingsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!settingsRef.current?.contains(e.target as Node)) setSettingsOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [settingsOpen]);

  const views: { view: SideView; icon: string; label: string; badge?: number }[] = [
    { view: "explorer", icon: "account_tree", label: t("activity.explorer") },
    { view: "samples", icon: "grid_view", label: t("activity.samples") },
    {
      view: "collab",
      icon: "group",
      label: t("activity.collab"),
      badge: collabStatus === "live" ? participantCount : undefined,
    },
    { view: "history", icon: "history", label: t("activity.history") },
  ];

  return (
    <nav
      aria-label={t("activity.bar")}
      className="w-12 shrink-0 flex flex-col items-center py-1 bg-chrome border-r border-outline-variant"
    >
      {views.map((v) => (
        <ActivityButton
          key={v.view}
          icon={v.icon}
          label={v.label}
          badge={v.badge}
          active={sideOpen && sideView === v.view}
          onClick={() => showView(v.view)}
          testid={`activity-${v.view}`}
        />
      ))}
      <ActivityButton icon="cable" label={t("activity.mcp")} onClick={openMcp} testid="sidebar-mcp-connect" />
      <div className="flex-1" />
      <div className="relative" ref={settingsRef}>
        <ActivityButton
          icon="settings"
          label={t("activity.settings")}
          active={settingsOpen}
          onClick={() => setSettingsOpen((v) => !v)}
          testid="activity-settings"
        />
        {settingsOpen && <SettingsPopover onClose={() => setSettingsOpen(false)} />}
      </div>
    </nav>
  );
}
