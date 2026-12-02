"use client";
// MCP connection modal.
// The endpoint shown is this origin + "/mcp".
import { useEffect, useState } from "react";
import { confirmDialog, useAuthStore, useMcpStore } from "./app-stores";
import { api, errorMessage, type ConnectedApp, type IssuedMcpToken, type McpToken } from "./api";
import { getT, useT } from "./i18n";

function mcpUrl() {
  return `${typeof window !== "undefined" ? window.location.origin : ""}/mcp`;
}
function mcpCommand(token: string) {
  return `claude mcp add --scope user --transport http erd ${mcpUrl()} --header "Authorization: Bearer ${token}"`;
}
function mcpJson(token: string) {
  return JSON.stringify(
    { mcpServers: { erd: { type: "http", url: mcpUrl(), headers: { Authorization: `Bearer ${token}` } } } },
    null,
    2,
  );
}

/** execCommand fallback for clipboard copy. */
export function legacyCopy(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function McpModal() {
  const t = useT();
  const closeModal = useMcpStore((s) => s.closeModal);
  const status = useAuthStore((s) => s.status);
  const openAuth = useAuthStore((s) => s.openModal);
  const [tokens, setTokens] = useState<McpToken[]>([]);
  const [issued, setIssued] = useState<IssuedMcpToken | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [connectorUrl, setConnectorUrl] = useState<string | null>(null);
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const authed = status === "authed";

  useEffect(() => {
    if (!authed) return;
    api
      .listMcpTokens()
      .then(setTokens)
      .catch(() => setError(getT()("mcp.listFailed")));
    api
      .getConfig()
      .then((c) => setConnectorUrl(c.mcpUrl))
      .catch(() => setConnectorUrl(null));
    api
      .listConnectedApps()
      .then(setApps)
      .catch(() => setApps([]));
  }, [authed]);

  const disconnect = async (id: number) => {
    const app = apps.find((a) => a.id === id);
    const ok = await confirmDialog({
      title: t("mcp.disconnectTitle"),
      message: t("mcp.disconnectMessage", { name: app?.clientName ?? "" }),
      confirmText: t("mcp.disconnect"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.disconnectApp(id);
      setApps(await api.listConnectedApps());
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const issue = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setIssued(await api.createMcpToken(label.trim() || undefined));
      setLabel("");
      setTokens(await api.listMcpTokens());
    } catch {
      setError(t("mcp.issueFailed"));
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (id: number) => {
    try {
      await api.deleteMcpToken(id);
      setTokens(await api.listMcpTokens());
      if (issued?.id === id) setIssued(null);
    } catch {
      setError(t("mcp.revokeFailed"));
    }
  };
  const copy = (text: string, key: string) => {
    const done = () => {
      setCopied(key);
      setTimeout(() => setCopied(""), 1500);
    };
    if (navigator.clipboard?.writeText)
      navigator.clipboard.writeText(text).then(done, () => {
        if (legacyCopy(text)) done();
      });
    else if (legacyCopy(text)) done();
  };
  const command = mcpCommand(issued?.token ?? t("mcp.tokenPlaceholderText"));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={closeModal}>
      <div
        data-testid="mcp-connect-modal"
        className="rounded-xl shadow-2xl overflow-hidden w-[560px] max-w-[92vw] max-h-[88vh] flex flex-col bg-surface-container border border-outline-variant"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3 border-b border-outline-variant flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px] text-primary">cable</span>
          <h3 className="text-sm font-semibold text-on-surface m-0 flex-1">{t("mcp.title")}</h3>
          <button
            className="material-symbols-outlined text-[18px] text-on-surface-variant hover:text-on-surface cursor-pointer"
            onClick={closeModal}
            aria-label={t("common.close")}
          >
            close
          </button>
        </div>
        {authed ? (
          <div className="p-5 flex flex-col gap-4 overflow-y-auto custom-scrollbar">
            <section className="flex flex-col gap-2" data-testid="mcp-web">
              <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant">{t("mcp.webTitle")}</span>
              {connectorUrl ? (
                <>
                  <p className="text-xs text-on-surface-variant m-0 leading-relaxed">{t("mcp.webIntro")}</p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 min-w-0 truncate px-2 py-1.5 rounded bg-surface text-[12px] text-on-surface border border-outline-variant">{connectorUrl}</code>
                    <button
                      className="h-7 px-2.5 rounded text-[12px] border border-outline-variant text-on-surface hover:bg-surface-variant cursor-pointer"
                      onClick={() => copy(connectorUrl, "web")}
                    >
                      {t(copied === "web" ? "common.copied" : "common.copy")}
                    </button>
                  </div>
                </>
              ) : (
                <p className="text-xs text-on-surface-variant m-0">{t("mcp.webNotConfigured")}</p>
              )}
              <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant mt-1">{t("mcp.appsTitle")}</span>
              {apps.length === 0 ? (
                <span className="text-xs text-outline italic">{t("mcp.appsEmpty")}</span>
              ) : (
                apps.map((a) => (
                  <div key={a.id} className="flex items-center gap-2 px-3 py-1.5 rounded border border-outline-variant text-xs text-on-surface" data-testid="connected-app">
                    <span className="material-symbols-outlined text-[14px] text-on-surface-variant">smart_toy</span>
                    <span className="flex-1 min-w-0 truncate">{a.clientName}</span>
                    <span className="shrink-0 text-[10px] text-outline">{t(a.scope.includes("erd:write") ? "mcp.scopeEdit" : "mcp.scopeRead")}</span>
                    <span className="shrink-0 text-[10px] text-outline">
                      {a.lastUsedAt ? t("mcp.lastUsed", { date: new Date(a.lastUsedAt).toLocaleString() }) : t("share.unused")}
                    </span>
                    <button className="shrink-0 text-[11px] text-[var(--erd-error)] hover:underline cursor-pointer" onClick={() => void disconnect(a.id)}>
                      {t("mcp.disconnect")}
                    </button>
                  </div>
                ))
              )}
            </section>
            <div className="border-t border-outline-variant" />
            <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant">{t("mcp.cliTitle")}</span>
            <p className="text-xs text-on-surface-variant m-0 leading-relaxed">{t("mcp.intro")}</p>
            <div className="flex items-end gap-2">
              <label className="flex flex-col gap-1 flex-1">
                <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant">
                  {t("mcp.tokenLabel")}
                </span>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder={t("mcp.tokenPlaceholder")}
                  maxLength={100}
                  className="bg-surface border border-outline-variant rounded px-3 py-2 text-sm text-on-surface focus:border-primary outline-none"
                />
              </label>
              <button
                data-testid="mcp-issue-token"
                disabled={busy}
                onClick={() => void issue()}
                className="bg-primary text-on-primary px-4 py-2 rounded-lg text-sm font-semibold hover:bg-inverse-primary hover:text-white transition-colors cursor-pointer active:scale-[0.98] disabled:opacity-50 whitespace-nowrap"
              >
                {t(busy ? "mcp.issuing" : "mcp.issue")}
              </button>
            </div>
            {issued && (
              <div
                data-testid="mcp-issued-token"
                className="rounded-lg border border-primary/40 bg-primary/5 p-3 flex flex-col gap-1"
              >
                <span className="text-[11px] font-bold text-primary flex items-center gap-1">
                  <span className="material-symbols-outlined text-[14px]">warning</span>
                  {t("mcp.tokenOnce")}
                </span>
              </div>
            )}
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant">
                {t("mcp.command")}
              </span>
              <div className="relative">
                <pre
                  data-testid="mcp-command"
                  className="bg-surface border border-outline-variant rounded-lg p-3 pr-10 text-[11px] leading-relaxed text-on-surface font-mono whitespace-pre-wrap break-all m-0"
                >
                  {command}
                </pre>
                <button
                  data-testid="mcp-copy"
                  onClick={() => copy(command, "cmd")}
                  disabled={!issued}
                  title={t(issued ? "common.copy" : "mcp.issueFirst")}
                  className="absolute top-2 right-2 material-symbols-outlined text-[16px] text-on-surface-variant hover:text-primary cursor-pointer disabled:opacity-40"
                >
                  {copied === "cmd" ? "check" : "content_copy"}
                </button>
              </div>
              {!issued && <span className="text-[11px] text-outline italic">{t("mcp.tokenFillHint")}</span>}
            </div>
            {issued && (
              <details className="text-xs text-on-surface-variant">
                <summary className="cursor-pointer hover:text-on-surface">{t("mcp.orMcpJson")}</summary>
                <div className="relative mt-2">
                  <pre className="bg-surface border border-outline-variant rounded-lg p-3 pr-10 text-[11px] leading-relaxed text-on-surface font-mono whitespace-pre-wrap break-all m-0">
                    {mcpJson(issued.token)}
                  </pre>
                  <button
                    onClick={() => copy(mcpJson(issued.token), "json")}
                    className="absolute top-2 right-2 material-symbols-outlined text-[16px] text-on-surface-variant hover:text-primary cursor-pointer"
                    title={t("common.copy")}
                  >
                    {copied === "json" ? "check" : "content_copy"}
                  </button>
                </div>
              </details>
            )}
            {error && (
              <div className="text-xs text-red-400 bg-red-400/10 rounded px-3 py-2" data-testid="mcp-error">
                {error}
              </div>
            )}
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant">
                {t("mcp.issuedTokens")}
              </span>
              <div data-testid="mcp-token-list" className="flex flex-col gap-1">
                {tokens.map((tk) => (
                  <div
                    key={tk.id}
                    className="flex items-center gap-2 px-3 py-1.5 rounded border border-outline-variant text-xs text-on-surface"
                  >
                    <span className="material-symbols-outlined text-[14px] text-on-surface-variant shrink-0">key</span>
                    <span className="flex-1 truncate">{tk.label || t("share.unnamed")}</span>
                    <span className="text-[10px] text-outline shrink-0">
                      {t(tk.last_used_at ? "share.used" : "share.unused")}
                    </span>
                    <button
                      onClick={() => void revoke(tk.id)}
                      title={t("mcp.revokeToken")}
                      aria-label={`Revoke token ${tk.id}`}
                      className="material-symbols-outlined text-[14px] text-on-surface-variant hover:text-red-400 cursor-pointer shrink-0"
                    >
                      delete
                    </button>
                  </div>
                ))}
                {tokens.length === 0 && <div className="px-3 py-1 text-xs text-outline italic">{t("mcp.empty")}</div>}
              </div>
            </div>
          </div>
        ) : (
          <div className="p-6 flex flex-col items-center gap-4 text-center">
            <span className="material-symbols-outlined text-[40px] text-on-surface-variant">lock</span>
            <p className="text-sm text-on-surface-variant m-0">{t("mcp.loginRequired")}</p>
            <button
              className="bg-primary text-on-primary px-4 py-2 rounded-lg text-sm font-semibold hover:bg-inverse-primary hover:text-white transition-colors cursor-pointer"
              onClick={() => {
                closeModal();
                openAuth();
              }}
            >
              {t("mcp.loginOrRegister")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
