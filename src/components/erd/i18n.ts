"use client";
import { useCallback } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import ko from "./data/i18n-ko.json";
import en from "./data/i18n-en.json";

export type Locale = "ko" | "en";
type Dict = Record<string, string>;
const DICTS: Record<Locale, Dict> = { ko: ko as Dict, en: en as Dict };

interface LocaleState {
  locale: Locale;
  setLocale: (l: Locale) => void;
  toggleLocale: () => void;
}

export const useLocaleStore = create<LocaleState>()(
  persist(
    (set) => ({
      locale: "ko",
      setLocale: (locale) => set({ locale }),
      toggleLocale: () => set((s) => ({ locale: s.locale === "ko" ? "en" : "ko" })),
    }),
    { name: "erd-locale" },
  ),
);

export type TFn = (key: string, vars?: Record<string, string | number>) => string;

export function translate(locale: Locale, key: string, vars?: Record<string, string | number>) {
  let s = DICTS[locale][key] ?? DICTS.ko[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/** Hook: translator bound to current locale. */
export function useT(): TFn {
  const locale = useLocaleStore((s) => s.locale);
  return useCallback((k, v) => translate(locale, k, v), [locale]);
}

/** Non-hook translator (reads current locale). */
export function getT(): TFn {
  const locale = useLocaleStore.getState().locale;
  return (k, v) => translate(locale, k, v);
}
