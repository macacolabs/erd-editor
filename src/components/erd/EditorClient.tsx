"use client";
import dynamic from "next/dynamic";

// The editor depends on localStorage/window everywhere; render it client-only.
const App = dynamic(() => import("./App").then((m) => m.App), { ssr: false });

export function EditorClient() {
  return <App />;
}
