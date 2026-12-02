"use client";
// OAuth consent: a client (e.g. claude.ai) asks to reach the user's diagrams over MCP. Sign in, then allow
// (optionally read-only) or deny; the answer sends the browser back to the client.
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, type ConsentView } from "./api";
import { LoginForm } from "./AuthModal";
import { useAuthStore } from "./app-stores";
import { useT } from "./i18n";

type State = { kind: "loading" } | { kind: "gone" } | { kind: "view"; view: ConsentView };

export function ConsentPage() {
  const t = useT();
  const user = useAuthStore((s) => s.user);
  const requestId = typeof window === "undefined" ? "" : (new URLSearchParams(window.location.search).get("request") ?? "");
  const [state, setState] = useState<State>({ kind: "loading" });
  const [allowEdit, setAllowEdit] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api
      .getConsent(requestId)
      .then((view) => setState({ kind: "view", view }))
      .catch(() => setState({ kind: "gone" }));
  }, [requestId]);
  // reload after signing in: the view then carries the account
  useEffect(load, [load, user]);

  const answer = async (approve: boolean) => {
    if (state.kind !== "view") return;
    setBusy(true);
    setError("");
    try {
      const scopes = ["erd:read", ...(allowEdit && state.view.scopes.includes("erd:write") ? ["erd:write"] : [])];
      const { redirect } = await api.answerConsent(requestId, approve, scopes);
      window.location.href = redirect;
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <main className="min-h-dvh flex items-center justify-center p-4 bg-background text-on-surface font-sans">
      <div className="w-full max-w-sm rounded-xl border border-outline-variant bg-surface-container shadow-2xl p-6 flex flex-col gap-4" data-testid="consent">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-primary text-[22px]">schema</span>
          <h1 className="m-0 text-base font-semibold">{t("consent.title")}</h1>
        </div>
        {state.kind === "loading" && <p className="m-0 text-sm text-on-surface-variant">{t("consent.loading")}</p>}
        {state.kind === "gone" && <p className="m-0 text-sm text-on-surface-variant">{t("consent.gone")}</p>}
        {state.kind === "view" && (
          <>
            <p className="m-0 text-sm leading-relaxed">
              <strong>{state.view.clientName}</strong>
              <span className="text-on-surface-variant"> ({state.view.clientHost}{state.view.registered === "dcr" ? `, ${t("consent.autoRegistered")}` : ""})</span>
              {t("consent.asks")}
            </p>
            {!state.view.user ? (
              <>
                <p className="m-0 text-xs text-on-surface-variant">{t("consent.signIn")}</p>
                <LoginForm />
                <a className="text-xs text-primary hover:underline" href="/app">
                  {t("consent.noAccount")}
                </a>
              </>
            ) : (
              <>
                <div className="flex flex-col gap-2 rounded border border-outline-variant p-3 text-sm">
                  <label className="flex items-center gap-2 text-on-surface-variant">
                    <input type="checkbox" checked disabled />
                    {t("consent.read")}
                  </label>
                  {state.view.scopes.includes("erd:write") && (
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={allowEdit} onChange={(e) => setAllowEdit(e.target.checked)} data-testid="consent-edit" />
                      {t("consent.edit")}
                    </label>
                  )}
                </div>
                <p className="m-0 text-xs text-on-surface-variant">{t("consent.account", { name: state.view.user.username })}</p>
                {error && <p className="m-0 text-xs text-[var(--erd-error)]">{error}</p>}
                <div className="flex gap-2 justify-end">
                  <button className="h-9 px-4 rounded border border-outline-variant text-sm cursor-pointer disabled:opacity-50" onClick={() => void answer(false)} disabled={busy}>
                    {t("consent.deny")}
                  </button>
                  <button className="h-9 px-4 rounded bg-primary text-white text-sm font-semibold cursor-pointer disabled:opacity-50" onClick={() => void answer(true)} disabled={busy} data-testid="consent-allow">
                    {t("consent.allow")}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
