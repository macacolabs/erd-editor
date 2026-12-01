"use client";
// Title bar: logo, application menus, current diagram, collaborators, share and account.
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useErdStore } from "../store";
import {
  alertDialog,
  useAuthStore,
  useDiagramStore,
  useShareEnterStore,
  useShareStore,
  useThemeStore,
} from "../app-stores";
import { useCollabStore } from "../collab";
import { useLocaleStore, useT } from "../i18n";
import { useNotationStore, useSqlDialectStore } from "../notation";
import { DIALECT_LABEL, SQL_DIALECTS } from "../sql";
import { useCanvasActions } from "../canvas-actions";
import { exportDiagramJson, readDiagramFile } from "../file-io";
import { useWorkbenchStore } from "../workbench";
import { useSchemaToolStore } from "../SchemaTools";
import { participantColor } from "./participants";

const FILE_INPUT_ID = "erd-open-file";

interface MenuItem {
  label: string;
  onClick?: () => void;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
}
type MenuEntry = MenuItem | "separator";

function Menu({ label, items, open, onOpen, onClose }: {
  label: string;
  items: MenuEntry[];
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  return (
    <div className="relative">
      <button
        className={`h-7 px-2 rounded text-[13px] cursor-pointer transition-colors ${open ? "bg-surface-variant text-on-surface" : "text-on-surface-variant hover:bg-surface-variant hover:text-on-surface"}`}
        onClick={() => (open ? onClose() : onOpen())}
        onMouseEnter={(e) => {
          // VS Code-like: once a menu is open, hovering the bar switches menus
          if (e.currentTarget.closest("[data-menubar-open='true']")) onOpen();
        }}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {label}
      </button>
      {open && (
        <div
          role="menu"
          className="absolute left-0 top-8 z-[70] min-w-56 py-1 rounded-md border border-outline-variant bg-surface-container shadow-2xl"
        >
          {items.map((it, i) =>
            it === "separator" ? (
              <div key={`sep-${i}`} className="my-1 h-px bg-outline-variant" />
            ) : (
              <button
                key={it.label}
                role="menuitem"
                disabled={it.disabled}
                className="w-full h-7 px-3 flex items-center gap-3 text-left text-[13px] text-on-surface hover:bg-selection cursor-pointer disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
                onClick={() => {
                  onClose();
                  it.onClick?.();
                }}
              >
                <span className="w-4 shrink-0 text-primary">
                  {it.checked && <span className="material-symbols-outlined text-[16px]">check</span>}
                </span>
                <span className="flex-1">{it.label}</span>
                {it.shortcut && <span className="text-[11px] text-on-surface-variant font-mono">{it.shortcut}</span>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function MenuBar() {
  const t = useT();
  const actions = useCanvasActions();
  const readOnly = useErdStore((s) => s.readOnly);
  const pastLen = useErdStore((s) => s.past.length);
  const futureLen = useErdStore((s) => s.future.length);
  const entityCount = useErdStore((s) => s.entities.length);
  const collapsedCount = useErdStore((s) => s.collapsedEntityIds.length);
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const openAuth = useAuthStore((s) => s.openModal);
  const logout = useAuthStore((s) => s.logout);
  const currentId = useDiagramStore((s) => s.currentId);
  const list = useDiagramStore((s) => s.list);
  const dirty = useDiagramStore((s) => s.dirty);
  const saving = useDiagramStore((s) => s.saving);
  const theme = useThemeStore((s) => s.theme);
  const locale = useLocaleStore((s) => s.locale);
  const attrSymbols = useNotationStore((s) => s.attrSymbols);
  const sideOpen = useWorkbenchStore((s) => s.sideOpen);
  const propertiesOpen = useWorkbenchStore((s) => s.propertiesOpen);
  const panelOpen = useWorkbenchStore((s) => s.panelOpen);
  const openShare = useShareStore((s) => s.openModal);
  const leaveShare = useShareEnterStore((s) => s.leave);
  const collabStatus = useCollabStore((s) => s.status);
  const participants = useCollabStore((s) => s.participants);
  const barRef = useRef<HTMLDivElement>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const authed = status === "authed";
  const currentName = currentId === null ? null : (list.find((d) => d.id === currentId)?.name ?? null);
  const allCollapsed = entityCount > 0 && collapsedCount >= entityCount;

  useEffect(() => {
    if (!openMenu && !accountOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!barRef.current?.contains(e.target as Node)) {
        setOpenMenu(null);
        setAccountOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setAccountOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu, accountOpen]);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await useDiagramStore.getState().importFile(await readDiagramFile(file));
    } catch (err) {
      await alertDialog((err as Error).message, t("toolbar.openFailed"));
    }
    e.target.value = "";
  };
  const downloadJson = () => {
    const s = useErdStore.getState();
    exportDiagramJson(s.entities, s.relationships, s.nodePositions, s.memos);
  };

  const menus: { key: string; label: string; items: MenuEntry[] }[] = [
    {
      key: "file",
      label: t("menu.file"),
      items: [
        { label: t("menu.newDiagram"), onClick: () => void useDiagramStore.getState().startNew(), disabled: readOnly },
        { label: t("menu.openFile"), onClick: () => document.getElementById(FILE_INPUT_ID)?.click(), disabled: readOnly },
        { label: t("menu.importDdl"), onClick: () => useSchemaToolStore.getState().open({ kind: "import" }), disabled: readOnly },
        "separator",
        {
          label: t(currentId === null ? "toolbar.saveDbNew" : "toolbar.saveDbOverwrite"),
          onClick: () => void useDiagramStore.getState().saveCurrent(),
          disabled: !authed || readOnly || saving || entityCount === 0,
          shortcut: "Ctrl+S",
        },
        { label: t("menu.saveJson"), onClick: downloadJson, disabled: entityCount === 0 },
        "separator",
        { label: t("menu.exportPng"), onClick: actions.exportPng, disabled: entityCount === 0 },
        ...SQL_DIALECTS.map((d): MenuItem => ({
          label: t("menu.exportSqlAs", { db: DIALECT_LABEL[d] }),
          onClick: () => {
            useSqlDialectStore.getState().setDialect(d);
            actions.exportSql();
          },
          disabled: entityCount === 0,
        })),
        { label: t("menu.compareDb"), onClick: () => useSchemaToolStore.getState().open({ kind: "db" }), disabled: entityCount === 0 },
      ],
    },
    {
      key: "edit",
      label: t("menu.edit"),
      items: [
        { label: t("toolbar.undo"), onClick: () => useErdStore.getState().undo(), disabled: readOnly || pastLen === 0, shortcut: "Ctrl+Z" },
        { label: t("toolbar.redo"), onClick: () => useErdStore.getState().redo(), disabled: readOnly || futureLen === 0, shortcut: "Ctrl+Y" },
        "separator",
        { label: t("menu.addEntity"), onClick: () => useErdStore.getState().addEntity(), disabled: readOnly },
        { label: t("menu.addMemo"), onClick: () => useErdStore.getState().addMemo(), disabled: readOnly },
      ],
    },
    {
      key: "view",
      label: t("menu.view"),
      items: [
        { label: t("menu.toggleSide"), onClick: () => useWorkbenchStore.getState().toggleSide(), checked: sideOpen, shortcut: "Ctrl+B" },
        { label: t("menu.toggleProperties"), onClick: () => useWorkbenchStore.getState().toggleProperties(), checked: propertiesOpen },
        { label: t("menu.togglePanel"), onClick: () => useWorkbenchStore.getState().togglePanel(), checked: panelOpen, shortcut: "Ctrl+J" },
        "separator",
        { label: t("menu.attrSymbols"), onClick: () => useNotationStore.getState().toggleAttrSymbols(), checked: attrSymbols },
        { label: t("menu.darkTheme"), onClick: () => useThemeStore.getState().toggleTheme(), checked: theme === "dark" },
        { label: t("menu.language"), onClick: () => useLocaleStore.getState().toggleLocale(), shortcut: locale.toUpperCase() },
      ],
    },
    {
      key: "diagram",
      label: t("menu.diagram"),
      items: [
        { label: t("canvas.autoLayout"), onClick: actions.runLayout, disabled: readOnly || entityCount === 0 },
        { label: t("menu.fitView"), onClick: actions.fit },
        {
          label: t(allCollapsed ? "canvas.expandAll" : "canvas.collapseAll"),
          onClick: () => useErdStore.getState().setAllEntitiesCollapsed(!allCollapsed),
          disabled: entityCount === 0,
        },
        "separator",
        { label: t("toolbar.createShareLink"), onClick: openShare, disabled: !authed || currentId === null || readOnly },
      ],
    },
    {
      key: "help",
      label: t("menu.help"),
      items: [
        { label: t("menu.shortcuts"), onClick: () => void alertDialog(t("menu.shortcutsText"), t("menu.shortcuts")) },
        { label: t("menu.about"), onClick: () => void alertDialog(t("menu.aboutText"), t("menu.about")) },
      ],
    },
  ];

  return (
    <header
      ref={barRef}
      className="h-9 shrink-0 flex items-center gap-3 px-2 bg-chrome border-b border-outline-variant select-none"
    >
      <div className="flex items-center gap-2 pl-1 pr-1 shrink-0">
        <svg width="18" height="18" viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="7" fill="#4f46e5" />
          <rect x="5" y="6" width="10" height="8" rx="1.5" fill="#fff" />
          <rect x="17" y="18" width="10" height="8" rx="1.5" fill="#fff" />
          <path d="M10 14v8h7" fill="none" stroke="#c7d2fe" strokeWidth="2" />
        </svg>
        <span className="font-bold text-[14px] tracking-tight text-on-surface">ERD</span>
      </div>
      <nav className="flex items-center shrink-0" aria-label={t("menu.bar")} data-menubar-open={openMenu ? "true" : "false"}>
        {menus.map((m) => (
          <Menu
            key={m.key}
            label={m.label}
            items={m.items}
            open={openMenu === m.key}
            onOpen={() => setOpenMenu(m.key)}
            onClose={() => setOpenMenu(null)}
          />
        ))}
      </nav>

      <div className="flex-1 min-w-0 flex justify-center">
        <button
          className="max-w-[520px] w-full h-6 px-3 rounded-md border border-outline-variant bg-input-bg hover:border-outline flex items-center gap-2 text-[12px] text-on-surface-variant cursor-pointer"
          data-testid="current-diagram"
          onClick={() => useWorkbenchStore.getState().openPalette("goto")}
          title={t("palette.title")}
        >
          <span className="material-symbols-outlined text-[15px]">search</span>
          <span className="truncate flex-1 text-left">
            {readOnly ? t("toolbar.sharedSession") : (currentName ?? t("diagram.defaultName"))}
            {" — "}
            {t("palette.boxHint")}
          </span>
          {dirty && !readOnly && (
            <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" title={t("toolbar.unsavedChanges")} />
          )}
          <span className="font-mono text-[11px] shrink-0">Ctrl+P</span>
        </button>
      </div>

      <span data-testid="collab-status" data-status={collabStatus} className="hidden" />
      <div className="flex items-center gap-2 shrink-0">
        {collabStatus === "live" && participants.length > 0 && (
          <div className="flex items-center -space-x-1.5" data-testid="collab-participants" data-count={participants.length}>
            {participants.slice(0, 5).map((p) => (
              <span
                key={p.clientId}
                className="w-6 h-6 rounded-full border-2 border-chrome flex items-center justify-center text-[11px] font-bold text-white"
                style={{ background: participantColor(p) }}
                title={p.username}
              >
                {(p.username || "?").charAt(0).toUpperCase()}
              </span>
            ))}
            {participants.length > 5 && (
              <span className="w-6 h-6 rounded-full border-2 border-chrome bg-surface-variant text-on-surface-variant flex items-center justify-center text-[10px] font-bold">
                +{participants.length - 5}
              </span>
            )}
          </div>
        )}
        {readOnly ? (
          <>
            <span
              data-testid="readonly-badge"
              className="h-6 px-2 rounded flex items-center gap-1 text-[12px] font-semibold text-on-surface-variant bg-surface-variant"
            >
              <span className="material-symbols-outlined text-[14px]">visibility</span>
              {t("toolbar.readOnly")}
            </span>
            <button
              data-testid="leave-share"
              className="h-6 px-3 rounded text-[12px] font-semibold border border-outline-variant text-on-surface-variant hover:text-on-surface hover:bg-surface-variant cursor-pointer"
              onClick={leaveShare}
              title={t("toolbar.leaveShared")}
            >
              {t("toolbar.leave")}
            </button>
          </>
        ) : (
          authed &&
          currentId !== null && (
            <button
              data-testid="share-btn"
              className="h-6 px-3 rounded text-[12px] font-semibold bg-primary-container text-on-primary-container hover:opacity-90 cursor-pointer flex items-center gap-1"
              onClick={openShare}
              title={t("toolbar.createShareLink")}
            >
              <span className="material-symbols-outlined text-[14px]">share</span>
              {t("toolbar.share")}
            </button>
          )
        )}
        <div className="relative">
          <button
            className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer text-[12px] font-bold ${authed ? "bg-primary text-on-primary" : "text-on-surface-variant hover:bg-surface-variant"}`}
            title={authed ? user?.username : t("toolbar.login")}
            aria-label={authed ? (user?.username ?? "account") : t("toolbar.login")}
            data-testid="account-btn"
            onClick={() => (authed ? setAccountOpen((v) => !v) : openAuth())}
          >
            {authed && user ? (
              user.username.charAt(0).toUpperCase()
            ) : (
              <span className="material-symbols-outlined text-[18px]">account_circle</span>
            )}
          </button>
          {accountOpen && authed && (
            <div className="absolute right-0 top-9 z-[70] min-w-44 py-1 rounded-md border border-outline-variant bg-surface-container shadow-2xl">
              <div className="px-3 py-2 text-[12px] text-on-surface-variant border-b border-outline-variant font-mono" data-testid="user-name">
                {user?.username}
              </div>
              <button
                className="w-full h-7 px-3 text-left text-[13px] text-on-surface hover:bg-selection cursor-pointer"
                onClick={() => {
                  setAccountOpen(false);
                  void logout();
                }}
              >
                {t("toolbar.logout")}
              </button>
            </div>
          )}
        </div>
      </div>
      <input id={FILE_INPUT_ID} type="file" accept=".json" className="hidden" onChange={onFile} />
    </header>
  );
}
