"use client";
// App-level stores: theme, dialogs, diagrams, auth, share-link session, share / MCP modals.
// Diagrams and accounts live on the local server (see ./api and docs/collab-protocol.md).
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { deserialize, serialize } from "./doc";
import { getT } from "./i18n";
import { useErdStore } from "./store";
import { api, ApiError, errorMessage, type CollabRole, type DiagramFull, type DiagramMeta, type User, type Workspace } from "./api";
import { isApplyingRemote, useCollabStore } from "./collab";
import samplesJson from "./data/samples.json";
import type { DiagramFile } from "./types";

// ---------------- theme ----------------
export type Theme = "dark" | "light";
export const useThemeStore = create<{ theme: Theme; toggleTheme: () => void }>()(
  persist(
    (set) => ({
      theme: "dark",
      toggleTheme: () => set((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
    }),
    { name: "erd-theme" },
  ),
);

// ---------------- dialogs ----------------
export type DialogSpec =
  | { kind: "alert"; title: string; message: string; resolve: (v: void) => void }
  | {
      kind: "confirm";
      title: string;
      message: string;
      confirmText?: string;
      danger?: boolean;
      resolve: (v: boolean) => void;
    }
  | {
      kind: "prompt";
      title: string;
      message?: string;
      defaultValue?: string;
      placeholder?: string;
      resolve: (v: string | null) => void;
    }
  | {
      /** pick one of several options (local extension) */
      kind: "choice";
      title: string;
      message?: string;
      options: ChoiceOption[];
      resolve: (v: string | null) => void;
    };

export interface ChoiceOption {
  value: string;
  label: string;
  description?: string;
}

export function choiceDialog(o: { title: string; message?: string; options: ChoiceOption[] }) {
  return new Promise<string | null>((resolve) => useDialogStore.getState().show({ kind: "choice", ...o, resolve }));
}

export const useDialogStore = create<{
  dialog: DialogSpec | null;
  show: (d: DialogSpec) => void;
  close: () => void;
}>((set) => ({ dialog: null, show: (dialog) => set({ dialog }), close: () => set({ dialog: null }) }));

export function alertDialog(message: string, title = getT()("dialog.alert")) {
  return new Promise<void>((resolve) => useDialogStore.getState().show({ kind: "alert", message, title, resolve }));
}

export function confirmDialog(o: { title?: string; message: string; confirmText?: string; danger?: boolean }) {
  return new Promise<boolean>((resolve) =>
    useDialogStore.getState().show({ kind: "confirm", title: getT()("dialog.confirm"), ...o, resolve }),
  );
}

export function promptDialog(o: { title?: string; message?: string; defaultValue?: string; placeholder?: string }) {
  return new Promise<string | null>((resolve) =>
    useDialogStore.getState().show({ kind: "prompt", title: getT()("dialog.prompt"), ...o, resolve }),
  );
}

// ---------------- samples ----------------
export const SAMPLE_KEYS = ["payment", "membership", "library"] as const;
export type SampleKey = (typeof SAMPLE_KEYS)[number];
const SAMPLES = samplesJson as unknown as DiagramFile[];
const SAMPLE_MAP: Record<SampleKey, DiagramFile> = { payment: SAMPLES[0], membership: SAMPLES[1], library: SAMPLES[2] };

// ---------------- workspaces ----------------
const LS_WORKSPACE = "erd_workspace";

interface WorkspaceState {
  list: Workspace[];
  /** the workspace whose diagrams the explorer lists */
  currentId: number | null;
  /** team whose settings modal is open */
  settingsId: number | null;
  refresh: () => Promise<void>;
  /** switch the explorer to another workspace (the open diagram stays open) */
  select: (id: number) => Promise<void>;
  current: () => Workspace | null;
  openSettings: (id: number) => void;
  closeSettings: () => void;
  reset: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  list: [],
  currentId: null,
  settingsId: null,
  refresh: async () => {
    const list = await api.listWorkspaces();
    const stored = Number(localStorage.getItem(LS_WORKSPACE));
    const keep = [get().currentId, stored].find((id) => id && list.some((w) => w.id === id));
    // a workspace one no longer belongs to falls back to the personal one
    const currentId = keep ?? list.find((w) => w.kind === "personal")?.id ?? null;
    if (currentId !== null) localStorage.setItem(LS_WORKSPACE, String(currentId));
    set({ list, currentId });
  },
  select: async (id) => {
    if (get().currentId === id) return;
    // a team joined since the list was loaded (e.g. following a diagram into it): reload first
    if (!get().list.some((w) => w.id === id)) {
      await get().refresh();
      if (!get().list.some((w) => w.id === id)) return;
    }
    localStorage.setItem(LS_WORKSPACE, String(id));
    set({ currentId: id });
    await useDiagramStore.getState().fetchList();
  },
  current: () => get().list.find((w) => w.id === get().currentId) ?? null,
  openSettings: (id) => set({ settingsId: id }),
  closeSettings: () => set({ settingsId: null }),
  reset: () => {
    localStorage.removeItem(LS_WORKSPACE);
    set({ list: [], currentId: null, settingsId: null });
  },
}));

const currentWorkspaceId = () => useWorkspaceStore.getState().currentId ?? undefined;

// ---------------- diagrams ----------------
export type { DiagramMeta } from "./api";

const LS_LAST = "erd_last_diagram_id";

function setLastId(id: number | null) {
  if (id === null) localStorage.removeItem(LS_LAST);
  else localStorage.setItem(LS_LAST, String(id));
}
function getLastId() {
  const v = localStorage.getItem(LS_LAST);
  return v ? Number(v) : null;
}

/** Set while the app itself loads a document, so it is not marked dirty. */
let suppressDirty = false;

interface DiagramState {
  list: DiagramMeta[];
  currentId: number | null;
  /** last server version of the current diagram this editor is known to be based on */
  knownVersion: number;
  dirty: boolean;
  saving: boolean;
  activeSampleKey: SampleKey | null;
  fetchList: () => Promise<void>;
  confirmDiscard: () => Promise<boolean>;
  open: (id: number) => Promise<void>;
  saveCurrent: () => Promise<void>;
  autoSave: () => Promise<void>;
  startNew: () => Promise<void>;
  loadSample: (key: SampleKey) => Promise<void>;
  rename: (id: number) => Promise<void>;
  duplicate: (id: number) => Promise<void>;
  remove: (id: number) => Promise<void>;
  /** Logout: forget everything. */
  reset: () => void;
  restoreLastOpened: () => Promise<void>;
  /** Load a diagram JSON file picked by the user. */
  importFile: (file: DiagramFile) => Promise<void>;
}

function currentFile(): DiagramFile {
  const s = useErdStore.getState();
  return serialize(s.entities, s.relationships, s.nodePositions, s.memos);
}

function loadIntoEditor(file: DiagramFile, opts?: { silent?: boolean; resetHistory?: boolean }) {
  const { entities, relationships, positions, memos } = deserialize(file);
  suppressDirty = true;
  try {
    useErdStore.getState().loadData(entities, relationships, positions, memos, opts);
  } finally {
    suppressDirty = false;
  }
}

/** Leaving a shared-link session for a document of one's own. */
function endShareSession() {
  if (useShareEnterStore.getState().token !== null) useShareEnterStore.getState().clear();
}

export const useDiagramStore = create<DiagramState>((set, get) => ({
  list: [],
  currentId: null,
  knownVersion: 0,
  dirty: false,
  saving: false,
  activeSampleKey: null,
  fetchList: async () => {
    const ws = currentWorkspaceId();
    const list = await api.listDiagrams(ws);
    // switching quickly: an older answer must not replace the list of the workspace now selected
    if (currentWorkspaceId() === ws) set({ list });
  },
  confirmDiscard: async () => {
    if (!get().dirty) return true;
    const t = getT();
    return confirmDialog({
      title: t("diagram.unsavedTitle"),
      message: t("diagram.unsavedMessage"),
      confirmText: t("diagram.continue"),
      danger: true,
    });
  },
  open: async (id) => {
    if (!(await get().confirmDiscard())) return;
    useCollabStore.getState().disconnect();
    endShareSession();
    let d: DiagramFull;
    try {
      d = await api.getDiagram(id);
    } catch (e) {
      if (getLastId() === id) setLastId(null);
      await alertDialog(errorMessage(e));
      return;
    }
    // opening is not an undoable edit (undo must never "un-open" a shared document)
    loadIntoEditor(d.data, { silent: true, resetHistory: true });
    set({ currentId: id, knownVersion: d.version ?? 0, dirty: false, activeSampleKey: null });
    setLastId(id);
    // the explorer follows the diagram into its workspace
    if (d.workspace_id && d.workspace_id !== useWorkspaceStore.getState().currentId)
      void useWorkspaceStore.getState().select(d.workspace_id).catch(() => {});
    // Owners join the diagram's room right away, so share-link guests see their edits live.
    useCollabStore.getState().connect(id);
  },
  saveCurrent: async () => {
    const { currentId, saving } = get();
    if (saving) return;
    const t = getT();
    const data = currentFile();
    // connected (or reconnecting): every edit is an op the server logs; nothing to upload
    if (currentId !== null && useCollabStore.getState().isAttached(currentId)) {
      set({ dirty: false });
      return;
    }
    set({ saving: true });
    try {
      if (currentId !== null) {
        const r = await api.updateDiagram(currentId, data, { baseVersion: get().knownVersion });
        set({ knownVersion: r.version });
      } else {
        const name = await promptDialog({
          title: t("diagram.saveTitle"),
          message: t("diagram.savePrompt"),
          defaultValue: t("diagram.defaultName"),
          placeholder: t("diagram.namePlaceholder"),
        });
        if (!name) return;
        const d = await api.createDiagram(name, data, currentWorkspaceId());
        set({ currentId: d.id });
        setLastId(d.id);
        endShareSession();
        useCollabStore.getState().connect(d.id);
      }
      set({ dirty: false });
      await get().fetchList();
    } catch (e) {
      await alertDialog(`${t("diagram.saveFailed")}\n${errorMessage(e)}`, t("diagram.saveFailedTitle"));
    } finally {
      set({ saving: false });
    }
  },
  autoSave: async () => {
    const { currentId, dirty, saving } = get();
    if (!dirty || currentId === null || saving) return;
    if (useCollabStore.getState().isAttached(currentId)) {
      set({ dirty: false });
      return;
    }
    set({ saving: true });
    try {
      const r = await api.updateDiagram(currentId, currentFile(), { baseVersion: get().knownVersion });
      set({ dirty: false, knownVersion: r.version });
    } catch (e) {
      // a newer server version must not be overwritten: stop auto-saving and tell the user once
      if (e instanceof ApiError && e.code === "version_conflict") {
        set({ dirty: false });
        await alertDialog(getT()("diagram.versionConflict"), getT()("diagram.saveFailedTitle"));
      }
      // other errors: retried on the next tick
    } finally {
      set({ saving: false });
    }
  },
  startNew: async () => {
    if (!(await get().confirmDiscard())) return;
    useCollabStore.getState().disconnect();
    endShareSession();
    suppressDirty = true;
    useErdStore.getState().loadData([], [], {}, []);
    suppressDirty = false;
    set({ currentId: null, dirty: false, activeSampleKey: null });
    setLastId(null);
  },
  loadSample: async (key) => {
    if (!(await get().confirmDiscard())) return;
    useCollabStore.getState().disconnect();
    endShareSession();
    loadIntoEditor(SAMPLE_MAP[key], { silent: true });
    set({ currentId: null, dirty: false, activeSampleKey: key });
    setLastId(null);
  },
  rename: async (id) => {
    const t = getT();
    const d = get().list.find((x) => x.id === id);
    const name = await promptDialog({
      title: t("diagram.renameTitle"),
      message: t("diagram.renamePrompt"),
      defaultValue: d?.name ?? "",
    });
    if (!name) return;
    try {
      await api.renameDiagram(id, name);
      await get().fetchList();
    } catch (e) {
      await alertDialog(errorMessage(e));
    }
  },
  duplicate: async (id) => {
    const t = getT();
    const d = get().list.find((x) => x.id === id);
    const name = await promptDialog({
      title: t("diagram.duplicateTitle"),
      message: t("diagram.duplicatePrompt"),
      defaultValue: d ? t("diagram.copyOf", { name: d.name }) : t("diagram.copyDefault"),
    });
    if (!name) return;
    try {
      const full = await api.getDiagram(id);
      // the copy stays in the same workspace as the original
      await api.createDiagram(name, full.data, full.workspace_id);
      await get().fetchList();
    } catch (e) {
      await alertDialog(`${t("diagram.duplicateFailed")}\n${errorMessage(e)}`, t("diagram.duplicateFailedTitle"));
    }
  },
  remove: async (id) => {
    const t = getT();
    const d = get().list.find((x) => x.id === id);
    const ok = await confirmDialog({
      title: t("diagram.deleteTitle"),
      message: t("diagram.deleteMessage", { name: d?.name ?? "" }),
      confirmText: t("common.delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteDiagram(id);
      if (get().currentId === id) {
        useCollabStore.getState().disconnect();
        set({ currentId: null });
        setLastId(null);
      }
      await get().fetchList();
    } catch (e) {
      await alertDialog(errorMessage(e));
    }
  },
  reset: () => {
    useCollabStore.getState().disconnect();
    setLastId(null);
    set({ list: [], currentId: null, knownVersion: 0, dirty: false, saving: false, activeSampleKey: null });
  },
  restoreLastOpened: async () => {
    const id = getLastId();
    if (id === null) return;
    // it may live in another workspace than the one the explorer shows: open() switches there
    if (!get().list.find((d) => d.id === id)) {
      const reachable = await api.getDiagram(id).then(
        () => true,
        () => false,
      );
      if (!reachable) {
        setLastId(null);
        return;
      }
    }
    try {
      await get().open(id);
    } catch {
      setLastId(null);
    }
  },
  importFile: async (file) => {
    if (!(await get().confirmDiscard())) return;
    useCollabStore.getState().disconnect();
    endShareSession();
    loadIntoEditor(file);
    set({ currentId: null, dirty: true, activeSampleKey: null });
    setLastId(null);
  },
}));

// Mark dirty / leave sample mode on any local document edit. Changes received from the server
// and edits inside a shared-link session are persisted by the server room, so they don't count.
useErdStore.subscribe((s, prev) => {
  if (suppressDirty || isApplyingRemote()) return;
  if (
    s.entities !== prev.entities ||
    s.relationships !== prev.relationships ||
    s.nodePositions !== prev.nodePositions ||
    s.memos !== prev.memos
  ) {
    const d = useDiagramStore.getState();
    const patch: Partial<DiagramState> = {};
    const attached = useCollabStore.getState().isAttached(d.currentId);
    if (!d.dirty && !attached && useShareEnterStore.getState().diagramId === null) patch.dirty = true;
    if (d.activeSampleKey) patch.activeSampleKey = null;
    if (Object.keys(patch).length) useDiagramStore.setState(patch);
  }
});

// Access to the open diagram ended (removed from its team, diagram moved out, link revoked): the workspace list
// and the explorer may be stale, so reload both.
useCollabStore.subscribe((c, prev) => {
  if (c.notice !== prev.notice && c.notice?.code === "forbidden" && useAuthStore.getState().status === "authed")
    void loadWorkspaceAndList();
});

// Keep the version the editor is based on, for REST saves that must not overwrite newer server state.
useCollabStore.subscribe((c, prev) => {
  if (c.version !== prev.version && c.version > 0 && c.diagramId === useDiagramStore.getState().currentId)
    useDiagramStore.setState({ knownVersion: c.version });
});

// ---------------- auth ----------------
export type AuthStatus = "loading" | "anon" | "authed";

async function loadWorkspaceAndList() {
  try {
    await useWorkspaceStore.getState().refresh();
    await useDiagramStore.getState().fetchList();
  } catch {
    // the explorer shows an empty list; the next action retries
  }
}

/** Shared by repeated calls (React StrictMode runs the init effect twice), so callers wait for the result. */
let authInit: Promise<void> | null = null;

export const useAuthStore = create<{
  user: User | null;
  status: AuthStatus;
  modalOpen: boolean;
  /** `skipRestore`: a share link or sample is being opened, don't reopen the last diagram */
  init: (skipRestore?: boolean) => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  openModal: () => void;
  closeModal: () => void;
}>((set) => ({
  user: null,
  status: "loading",
  modalOpen: false,
  init: (skipRestore) => {
    authInit ??= (async () => {
      try {
        set({ user: await api.me(), status: "authed" });
        await useWorkspaceStore.getState().refresh();
        await useDiagramStore.getState().fetchList();
        if (!skipRestore) await useDiagramStore.getState().restoreLastOpened();
      } catch {
        set({ user: null, status: "anon" });
      }
    })();
    return authInit;
  },
  login: async (username, password) => {
    set({ user: await api.login(username, password), status: "authed", modalOpen: false });
    void loadWorkspaceAndList();
  },
  register: async (username, password) => {
    set({ user: await api.register(username, password), status: "authed", modalOpen: false });
    void loadWorkspaceAndList();
  },
  logout: async () => {
    if (!(await useDiagramStore.getState().confirmDiscard())) return;
    try {
      await api.logout();
    } catch {
      // the session is dropped locally either way
    } finally {
      set({ user: null, status: "anon" });
      useDiagramStore.getState().reset();
      useWorkspaceStore.getState().reset();
    }
  },
  openModal: () => set({ modalOpen: true }),
  closeModal: () => set({ modalOpen: false }),
}));

// ---------------- share-link modal ----------------
export const useShareStore = create<{ modalOpen: boolean; openModal: () => void; closeModal: () => void }>((set) => ({
  modalOpen: false,
  openModal: () => set({ modalOpen: true }),
  closeModal: () => set({ modalOpen: false }),
}));

// ---------------- entering a shared link /d/<token> ----------------
/** Share token from `/d/<token>` or `?share=<token>`. */
export function shareTokenFromUrl(): string | null {
  const m = window.location.pathname.match(/^\/d\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : new URLSearchParams(window.location.search).get("share");
}

interface ShareEnterState {
  token: string | null;
  diagramId: number | null;
  name: string | null;
  role: CollabRole | null;
  error: string | null;
  needsLogin: boolean;
  enter: (token: string) => Promise<void>;
  /** Toolbar "leave": disconnect and forget the session. */
  leave: () => void;
  /** Forget the session without touching the connection. */
  clear: () => void;
}

const EMPTY_SHARE = { token: null, diagramId: null, name: null, role: null, error: null, needsLogin: false };

/** In-flight `enter`, so a repeated call for the same token doesn't reconnect. */
let entering: { token: string; promise: Promise<void> } | null = null;

export const useShareEnterStore = create<ShareEnterState>((set, get) => ({
  ...EMPTY_SHARE,
  enter: (token) => {
    if (entering?.token === token) return entering.promise;
    const promise = enterShare(token).finally(() => {
      if (entering?.promise === promise) entering = null;
    });
    entering = { token, promise };
    return promise;
  },
  leave: () => {
    useCollabStore.getState().disconnect();
    get().clear();
  },
  clear: () => {
    set(EMPTY_SHARE);
    // Drop /d/<token> so a reload doesn't re-enter the session.
    if (/^\/d\//.test(window.location.pathname)) window.history.replaceState({}, "", "/app");
  },
}));

async function enterShare(token: string) {
  const set = useShareEnterStore.setState;
  const get = useShareEnterStore.getState;
  set({ token, error: null, needsLogin: false });
  try {
    const d = await api.getSharedDiagram(token);
    if (get().token !== token) return;
    useCollabStore.getState().disconnect();
    loadIntoEditor(d.data, { silent: true, resetHistory: true });
    useDiagramStore.setState({ currentId: null, dirty: false, activeSampleKey: null });
    set({ diagramId: d.id, name: d.name, role: d.role, needsLogin: false });
    useCollabStore.getState().connect(d.id, token);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      set({ needsLogin: true });
      useAuthStore.getState().openModal();
    } else set({ error: getT()("share.invalidLink") });
  }
}

// ---------------- MCP modal ----------------
export const useMcpStore = create<{ modalOpen: boolean; openModal: () => void; closeModal: () => void }>((set) => ({
  modalOpen: false,
  openModal: () => set({ modalOpen: true }),
  closeModal: () => set({ modalOpen: false }),
}));
