"use client";
// Share-link modal.
import { useEffect, useState } from "react";
import { useAuthStore, useDiagramStore, useShareStore } from "./app-stores";
import { api, type ShareLink } from "./api";
import { useCollabStore } from "./collab";
import { getT, useT } from "./i18n";
import { legacyCopy } from "./McpModal";

function shareUrl(token: string) {
  return `${typeof window !== "undefined" ? window.location.origin : ""}/d/${token}`;
}

export function ShareModal() {
  const t = useT();
  const closeModal = useShareStore((s) => s.closeModal);
  const status = useAuthStore((s) => s.status);
  const currentId = useDiagramStore((s) => s.currentId);
  const list = useDiagramStore((s) => s.list);
  const connect = useCollabStore((s) => s.connect);
  const name = currentId === null ? null : list.find((d) => d.id === currentId)?.name;
  const [shares, setShares] = useState<ShareLink[]>([]);
  const [issued, setIssued] = useState<ShareLink | null>(null);
  const [label, setLabel] = useState("");
  /** link lifetime in days; 0 = until revoked */
  const [days, setDays] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const authed = status === "authed";
  const ready = authed && currentId !== null;

  useEffect(() => {
    if (!ready || currentId === null) return;
    api
      .listShares(currentId)
      .then(setShares)
      .catch(() => setError(getT()("share.listFailed")));
    connect(currentId);
  }, [ready, currentId, connect]);

  const create = async () => {
    if (busy || currentId === null) return;
    setBusy(true);
    setError("");
    try {
      setIssued(await api.createShare(currentId, "viewer", label.trim() || undefined, days || undefined));
      setLabel("");
      setShares(await api.listShares(currentId));
      connect(currentId);
    } catch {
      setError(t("share.issueFailed"));
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (shareId: number) => {
    if (currentId === null) return;
    try {
      await api.revokeShare(currentId, shareId);
      setShares(await api.listShares(currentId));
      if (issued?.id === shareId) setIssued(null);
    } catch {
      setError(t("share.revokeFailed"));
    }
  };
  const copy = (text: string) => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };
    if (navigator.clipboard?.writeText)
      navigator.clipboard.writeText(text).then(done, () => {
        if (legacyCopy(text)) done();
      });
    else if (legacyCopy(text)) done();
  };
  const active = shares.filter((s) => !s.revoked_at);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={closeModal}>
      <div
        data-testid="share-modal"
        className="rounded-xl shadow-2xl overflow-hidden w-[560px] max-w-[92vw] max-h-[88vh] flex flex-col bg-surface-container border border-outline-variant"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3 border-b border-outline-variant flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px] text-primary">share</span>
          <h3 className="text-sm font-semibold text-on-surface m-0 flex-1">{t("share.title")}</h3>
          <button
            className="material-symbols-outlined text-[18px] text-on-surface-variant hover:text-on-surface cursor-pointer"
            onClick={closeModal}
            aria-label={t("common.close")}
          >
            close
          </button>
        </div>
        {authed ? (
          currentId === null ? (
            <div className="p-6 flex flex-col items-center gap-4 text-center">
              <span className="material-symbols-outlined text-[40px] text-on-surface-variant">cloud_off</span>
              <p className="text-sm text-on-surface-variant m-0">
                {t("share.saveFirstBefore")} <strong className="text-primary">{t("share.saveFirstStrong")}</strong>
                {t("share.saveFirstAfter")}
              </p>
            </div>
          ) : (
            <div className="p-5 flex flex-col gap-4 overflow-y-auto custom-scrollbar">
              <p className="text-xs text-on-surface-variant m-0 leading-relaxed">
                <strong className="text-on-surface">{name}</strong> {t("share.intro1")}{" "}
                <strong className="text-on-surface">{t("share.introStrong")}</strong> {t("share.intro2")}
              </p>
              <div className="flex items-end gap-2">
                <label className="flex flex-col gap-1 flex-1">
                  <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant">
                    {t("share.linkLabel")}
                  </span>
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder={t("share.linkPlaceholder")}
                    maxLength={100}
                    className="bg-surface border border-outline-variant rounded px-3 py-2 text-sm text-on-surface focus:border-primary outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant">
                    {t("share.expiry")}
                  </span>
                  <select
                    value={days}
                    onChange={(e) => setDays(Number(e.target.value))}
                    data-testid="share-expiry"
                    className="bg-surface border border-outline-variant rounded px-2 py-2 text-sm text-on-surface focus:border-primary outline-none"
                  >
                    {[0, 1, 7, 30].map((d) => (
                      <option key={d} value={d}>
                        {d === 0 ? t("share.expiryNever") : t("share.expiryDays", { n: d })}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  data-testid="share-create"
                  disabled={busy}
                  onClick={() => void create()}
                  className="bg-primary text-on-primary px-4 py-2 rounded-lg text-sm font-semibold hover:bg-inverse-primary hover:text-white transition-colors cursor-pointer active:scale-[0.98] disabled:opacity-50 whitespace-nowrap"
                >
                  {t(busy ? "share.creating" : "share.createViewerLink")}
                </button>
              </div>
              {issued && (
                <div
                  data-testid="share-issued"
                  className="rounded-lg border border-primary/40 bg-primary/5 p-3 flex flex-col gap-2"
                >
                  <span className="text-[11px] font-bold text-primary flex items-center gap-1">
                    <span className="material-symbols-outlined text-[14px]">check_circle</span>
                    {t("share.created")}
                  </span>
                  <div className="relative">
                    <pre
                      data-testid="share-link"
                      className="bg-surface border border-outline-variant rounded-lg p-3 pr-10 text-[11px] leading-relaxed text-on-surface font-mono whitespace-pre-wrap break-all m-0"
                    >
                      {shareUrl(issued.token)}
                    </pre>
                    <button
                      data-testid="share-copy"
                      onClick={() => copy(shareUrl(issued.token))}
                      title={t("common.copy")}
                      className="absolute top-2 right-2 material-symbols-outlined text-[16px] text-on-surface-variant hover:text-primary cursor-pointer"
                    >
                      {copied ? "check" : "content_copy"}
                    </button>
                  </div>
                </div>
              )}
              {error && (
                <div className="text-xs text-red-400 bg-red-400/10 rounded px-3 py-2" data-testid="share-error">
                  {error}
                </div>
              )}
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant">
                  {t("share.linksLabel")}
                </span>
                <div data-testid="share-list" className="flex flex-col gap-1">
                  {active.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center gap-2 px-3 py-1.5 rounded border border-outline-variant text-xs text-on-surface"
                    >
                      <span className="material-symbols-outlined text-[14px] text-on-surface-variant shrink-0">link</span>
                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-surface-variant text-[10px] uppercase tracking-wide">
                        {t(s.role === "editor" ? "share.roleEditor" : "share.roleViewer")}
                      </span>
                      <span className="flex-1 truncate">{s.label || t("share.unnamed")}</span>
                      {s.created_by_name && (
                        <span className="text-[10px] text-outline shrink-0">{t("share.createdBy", { name: s.created_by_name })}</span>
                      )}
                      {s.expires_at && (
                        <span className="text-[10px] text-outline shrink-0">
                          {t("share.expiresAt", { date: new Date(s.expires_at).toLocaleDateString() })}
                        </span>
                      )}
                      <span className="text-[10px] text-outline shrink-0">
                        {t(s.last_used_at ? "share.used" : "share.unused")}
                      </span>
                      <button
                        onClick={() => void revoke(s.id)}
                        title={t("share.revoke")}
                        aria-label={`Revoke share ${s.id}`}
                        className="material-symbols-outlined text-[14px] text-on-surface-variant hover:text-red-400 cursor-pointer shrink-0"
                      >
                        delete
                      </button>
                    </div>
                  ))}
                  {active.length === 0 && (
                    <div className="px-3 py-1 text-xs text-outline italic">{t("share.empty")}</div>
                  )}
                </div>
              </div>
            </div>
          )
        ) : (
          <div className="p-6 flex flex-col items-center gap-4 text-center">
            <span className="material-symbols-outlined text-[40px] text-on-surface-variant">lock</span>
            <p className="text-sm text-on-surface-variant m-0">{t("share.loginRequired")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
