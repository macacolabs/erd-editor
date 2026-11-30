"use client";
// Workbench layout state: which side view is shown and which panels are open.
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type SideView = "explorer" | "samples" | "collab" | "history";
export type PanelTab = "problems" | "sql";

interface WorkbenchState {
  sideView: SideView;
  sideOpen: boolean;
  propertiesOpen: boolean;
  panelOpen: boolean;
  panelTab: PanelTab;
  /** command palette: null = closed; ">" opens in command mode */
  palette: null | "goto" | "command";
  openPalette: (mode: "goto" | "command") => void;
  closePalette: () => void;
  /** Activity bar click: switch view, or toggle the side bar when the view is already shown. */
  showView: (v: SideView) => void;
  toggleSide: () => void;
  toggleProperties: () => void;
  openProperties: () => void;
  togglePanel: () => void;
  showPanel: (tab: PanelTab) => void;
}

export const useWorkbenchStore = create<WorkbenchState>()(
  persist(
    (set) => ({
      sideView: "explorer",
      sideOpen: true,
      propertiesOpen: true,
      panelOpen: true,
      panelTab: "problems",
      palette: null,
      openPalette: (mode) => set({ palette: mode }),
      closePalette: () => set({ palette: null }),
      showView: (v) =>
        set((s) => (s.sideView === v ? { sideOpen: !s.sideOpen } : { sideView: v, sideOpen: true })),
      toggleSide: () => set((s) => ({ sideOpen: !s.sideOpen })),
      toggleProperties: () => set((s) => ({ propertiesOpen: !s.propertiesOpen })),
      openProperties: () => set({ propertiesOpen: true }),
      togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),
      showPanel: (tab) => set({ panelOpen: true, panelTab: tab }),
    }),
    {
      name: "erd-workbench",
      partialize: (s) => ({
        sideView: s.sideView,
        sideOpen: s.sideOpen,
        propertiesOpen: s.propertiesOpen,
        panelOpen: s.panelOpen,
        panelTab: s.panelTab,
      }),
    },
  ),
);
