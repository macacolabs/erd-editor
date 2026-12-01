"use client";
// Root editor shell.
import { useEffect } from "react";
import { useErdStore } from "./store";
import {
  SAMPLE_KEYS,
  type SampleKey,
  shareTokenFromUrl,
  useAuthStore,
  useDiagramStore,
  useThemeStore,
  useMcpStore,
  useShareEnterStore,
  useShareStore,
} from "./app-stores";
import { useLocaleStore } from "./i18n";
import { ReactFlowProvider } from "@xyflow/react";
import { Canvas } from "./Canvas";
import { MenuBar } from "./workbench/MenuBar";
import { ActivityBar } from "./workbench/ActivityBar";
import { SideBar } from "./workbench/SideBar";
import { EditorHeader } from "./workbench/EditorHeader";
import { PropertiesPanel } from "./workbench/PropertiesPanel";
import { StatusBar } from "./workbench/StatusBar";
import { BottomPanel } from "./workbench/BottomPanel";
import { CommandPalette } from "./workbench/CommandPalette";
import { ConflictToast } from "./workbench/ConflictToast";
import { useWorkbenchStore } from "./workbench";
import { AuthModal } from "./AuthModal";
import { McpModal } from "./McpModal";
import { ShareModal } from "./ShareModal";
import { SchemaToolsModal } from "./SchemaTools";
import { DialogHost } from "./DialogHost";
import {
  confirmDeleteEntity,
  confirmDeleteMany,
  confirmDeleteMemo,
  confirmDeleteRelationship,
} from "./actions";

const SAMPLE_INTRO_KEY = "erd_sample_intro_shown";

function sampleFromUrl(): SampleKey | null {
  const v = new URLSearchParams(window.location.search).get("sample");
  return v !== null && (SAMPLE_KEYS as readonly string[]).includes(v) ? (v as SampleKey) : null;
}

function stripParam(name: string) {
  const u = new URL(window.location.href);
  u.searchParams.delete(name);
  window.history.replaceState({}, "", `${u.pathname}${u.search}${u.hash}`);
}

export function App() {
  const undo = useErdStore((s) => s.undo);
  const redo = useErdStore((s) => s.redo);
  const selectedEntityId = useErdStore((s) => s.selectedEntityId);
  const selectedEdgeId = useErdStore((s) => s.selectedEdgeId);
  const selectedMemoId = useErdStore((s) => s.selectedMemoId);
  const selectedEntityIds = useErdStore((s) => s.selectedEntityIds);
  const selectedMemoIds = useErdStore((s) => s.selectedMemoIds);
  const readOnly = useErdStore((s) => s.readOnly);
  const sideOpen = useWorkbenchStore((s) => s.sideOpen);
  const propertiesOpen = useWorkbenchStore((s) => s.propertiesOpen);
  const panelOpen = useWorkbenchStore((s) => s.panelOpen);
  const palette = useWorkbenchStore((s) => s.palette);
  const multi = selectedEntityIds.length + selectedMemoIds.length > 1;
  const { modalOpen: authOpen, init, status } = useAuthStore();
  const autoSave = useDiagramStore((s) => s.autoSave);
  const mcpOpen = useMcpStore((s) => s.modalOpen);
  const shareOpen = useShareStore((s) => s.modalOpen);
  const sharedError = useShareEnterStore((s) => s.error);
  const theme = useThemeStore((s) => s.theme);
  const locale = useLocaleStore((s) => s.locale);

  // init + /d/<token> + ?sample=
  useEffect(() => {
    const token = shareTokenFromUrl();
    const sample = sampleFromUrl();
    void init(!!token || !!sample).then(async () => {
      if (token) void useShareEnterStore.getState().enter(token);
      if (sample) {
        await useDiagramStore.getState().loadSample(sample);
        stripParam("sample");
      }
    });
  }, [init]);

  // ?lang=
  useEffect(() => {
    const l = new URLSearchParams(window.location.search).get("lang");
    if (l !== "ko" && l !== "en") return;
    useLocaleStore.getState().setLocale(l);
    stripParam("lang");
  }, []);

  // shared link that needed a login: retry once logged in
  useEffect(() => {
    const share = useShareEnterStore.getState();
    if (status === "authed" && share.token && share.needsLogin) void share.enter(share.token);
  }, [status]);

  // first visit: show e-commerce sample
  useEffect(() => {
    if (status !== "anon") return;
    if (
      navigator.webdriver ||
      shareTokenFromUrl() ||
      sampleFromUrl() ||
      localStorage.getItem(SAMPLE_INTRO_KEY) ||
      useErdStore.getState().entities.length > 0
    )
      return;
    localStorage.setItem(SAMPLE_INTRO_KEY, "1");
    void useDiagramStore.getState().loadSample("payment");
  }, [status]);

  // autosave every 5s while logged in
  useEffect(() => {
    if (status !== "authed") return;
    const id = setInterval(() => void autoSave(), 5000);
    return () => clearInterval(id);
  }, [status, autoSave]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === "p") {
        ev.preventDefault();
        useWorkbenchStore.getState().openPalette(ev.shiftKey ? "command" : "goto");
        return;
      }
      if (ev.key === "F1") {
        ev.preventDefault();
        useWorkbenchStore.getState().openPalette("command");
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey) {
        const k = ev.key.toLowerCase();
        if (k === "b") {
          ev.preventDefault();
          useWorkbenchStore.getState().toggleSide();
          return;
        }
        if (k === "j") {
          ev.preventDefault();
          useWorkbenchStore.getState().togglePanel();
          return;
        }
        if (k === "s") {
          ev.preventDefault();
          if (!readOnly && useAuthStore.getState().status === "authed" && useErdStore.getState().entities.length > 0)
            void useDiagramStore.getState().saveCurrent();
          return;
        }
      }
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable))
        return;
      if (readOnly) return;
      if (ev.ctrlKey || ev.metaKey) {
        const k = ev.key.toLowerCase();
        if (k === "z" && !ev.shiftKey) {
          ev.preventDefault();
          undo();
        } else if (k === "y" || (k === "z" && ev.shiftKey)) {
          ev.preventDefault();
          redo();
        }
        return;
      }
      if (ev.key !== "Delete") return;
      if (multi) {
        ev.preventDefault();
        void confirmDeleteMany(selectedEntityIds, selectedMemoIds);
      } else if (selectedEntityId) {
        ev.preventDefault();
        void confirmDeleteEntity(selectedEntityId);
      } else if (selectedEdgeId) {
        ev.preventDefault();
        void confirmDeleteRelationship(selectedEdgeId);
      } else if (selectedMemoId) {
        ev.preventDefault();
        void confirmDeleteMemo(selectedMemoId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, selectedEntityId, selectedEdgeId, selectedMemoId, readOnly, multi, selectedEntityIds, selectedMemoIds]);

  return (
    <ReactFlowProvider>
    <div className="flex flex-col w-screen h-screen overflow-hidden bg-background text-on-surface font-sans text-[13px]">
      <MenuBar />
      <div className="flex flex-1 overflow-hidden min-h-0">
        <ActivityBar />
        {sideOpen && <SideBar />}
        <div className="flex-1 min-w-0 flex flex-col">
          <EditorHeader />
          <div className="relative flex-1 min-h-0 flex flex-col">
            <Canvas />
            <ConflictToast />
          </div>
          {panelOpen && <BottomPanel />}
        </div>
        {propertiesOpen && <PropertiesPanel />}
      </div>
      <StatusBar />
      {palette && <CommandPalette key={palette} />}
      {authOpen && <AuthModal />}
      {mcpOpen && <McpModal />}
      {shareOpen && <ShareModal />}
      <SchemaToolsModal />
      {sharedError && (
        <div
          data-testid="shared-error"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-red-500/90 text-white text-sm px-4 py-2 rounded-lg shadow-lg"
        >
          {sharedError}
        </div>
      )}
      <DialogHost />
    </div>
    </ReactFlowProvider>
  );
}
