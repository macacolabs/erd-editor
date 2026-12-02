"use client";
import dynamic from "next/dynamic";

// reads the request id from the URL and the session cookie: client-only, like the editor
const Page = dynamic(() => import("./ConsentPage").then((m) => m.ConsentPage), { ssr: false });

export function ConsentClient() {
  return <Page />;
}
