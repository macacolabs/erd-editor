"use client";
// Collaborator avatar helpers.
import { ENTITY_COLORS } from "../doc";
import type { Participant } from "../collab";

/** Stable avatar color per user (the server sends no color). */
export function participantColor(p: Participant): string {
  const key = String(p.id ?? p.username);
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return ENTITY_COLORS[h % ENTITY_COLORS.length];
}
