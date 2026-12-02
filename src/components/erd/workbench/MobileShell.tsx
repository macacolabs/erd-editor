"use client";
// Phone-sized layout: a compact top bar and a drawer with the diagram list and samples. Editing is off
// (store.deviceReadOnly); the canvas can still be panned, zoomed and inspected.
import { useEffect, useRef } from "react";
import { useAuthStore, useDiagramStore } from "../app-stores";
import { useWorkbenchStore } from "../workbench";
import { useT } from "../i18n";
import { SideBar } from "./SideBar";

export function MobileBar({ onMenu }: { onMenu: () => void }) {
  const t = useT();
  const currentId = useDiagramStore((s) => s.currentId);
  const list = useDiagramStore((s) => s.list);
  const sample = useDiagramStore((s) => s.activeSampleKey);
  const status = useAuthStore((s) => s.status);
  const openAuth = useAuthStore((s) => s.openModal);
  const name = sample
    ? t(`sample.${sample}`)
    : (list.find((d) => d.id === currentId)?.name ?? t("diagram.defaultName"));

  return (
    <header
      data-testid="mobile-bar"
      className="h-12 shrink-0 flex items-center gap-1 px-1 bg-chrome border-b border-outline-variant"
    >
      <button
        className="w-11 h-11 flex items-center justify-center text-on-surface cursor-pointer"
        onClick={onMenu}
        aria-label={t("mobile.menu")}
        data-testid="mobile-menu"
      >
        <span className="material-symbols-outlined text-[22px]">menu</span>
      </button>
      <span className="flex-1 min-w-0 truncate text-[14px] font-semibold text-on-surface">{name}</span>
      <span className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] text-on-surface-variant border border-outline-variant">
        <span className="material-symbols-outlined text-[14px]">visibility</span>
        {t("mobile.viewOnly")}
      </span>
      {status === "anon" && (
        <button className="shrink-0 h-11 px-3 text-[13px] text-primary cursor-pointer" onClick={openAuth}>
          {t("auth.login")}
        </button>
      )}
    </header>
  );
}

export function MobileDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const view = useWorkbenchStore((s) => s.sideView);
  const currentId = useDiagramStore((s) => s.currentId);
  const sample = useDiagramStore((s) => s.activeSampleKey);

  // picking a diagram or a sample closes the drawer
  const shown = useRef({ currentId, sample });
  useEffect(() => {
    if (shown.current.currentId === currentId && shown.current.sample === sample) return;
    shown.current = { currentId, sample };
    onClose();
  }, [currentId, sample, onClose]);

  if (!open) return null;
  const tab = (v: "explorer" | "samples", label: string) => (
    <button
      className={`flex-1 h-10 text-[13px] cursor-pointer border-b-2 ${
        view === v ? "text-on-surface border-primary" : "text-on-surface-variant border-transparent"
      }`}
      onClick={() => useWorkbenchStore.setState({ sideView: v })}
    >
      {label}
    </button>
  );

  return (
    <div className="fixed inset-0 z-40 flex" data-testid="mobile-drawer">
      <div className="flex flex-col h-full bg-side shadow-xl">
        <div className="flex shrink-0 border-b border-outline-variant">
          {tab("explorer", t("mobile.diagrams"))}
          {tab("samples", t("activity.samples"))}
        </div>
        <div className="flex-1 min-h-0 flex">
          <SideBar />
        </div>
        <p className="shrink-0 m-0 px-4 py-3 text-[11px] leading-relaxed text-on-surface-variant border-t border-outline-variant max-w-[260px]">
          {t("mobile.editOnDesktop")}
        </p>
      </div>
      <button className="flex-1 bg-black/40 cursor-pointer" onClick={onClose} aria-label={t("mobile.close")} />
    </div>
  );
}
