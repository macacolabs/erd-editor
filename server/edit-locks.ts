// Claude edit locks: at most one Claude session edits a diagram at a time, and people's editors are read-only
// meanwhile. A session is identified by the edit token start() hands out (one user may run several Claude
// conversations with the same access token). Locks live in memory (single server process); a restart frees them.
import { randomBytes } from "node:crypto";

export interface LockHolder {
  userId: number;
  username: string;
  /** e.g. "Claude" — shown in the editor's banner */
  clientName: string;
  /** OAuth grant the session came through (disconnecting the app ends its locks) */
  grantId?: number;
}

export interface LockInfo {
  holder: LockHolder;
  /** epoch ms */
  expiresAt: number;
}

export type StartResult = { ok: true; token: string; expiresAt: number; fresh: boolean } | { ok: false; lock: LockInfo };

export interface EditLocks {
  /** take the lock, or renew it when `token` is the current one */
  start(diagramId: number, holder: LockHolder, token?: string): StartResult;
  /** before a write: extends the lock on "ok"; "stopped" = someone pressed the stop button for this session */
  touch(diagramId: number, token: string): "ok" | "stopped" | "missing";
  /** like touch, without extending (the last check right before a commit) */
  check(diagramId: number, token: string): "ok" | "stopped" | "missing";
  /** end every lock whose holder matches (an app was disconnected); those sessions count as stopped */
  releaseWhere(match: (holder: LockHolder) => boolean): number;
  finish(diagramId: number, token: string): boolean;
  /** the stop button: frees the diagram and marks the session stopped */
  release(diagramId: number): boolean;
  current(diagramId: number): LockInfo | null;
}

interface Held extends LockInfo {
  token: string;
  timer?: ReturnType<typeof setTimeout>;
}

const STOPPED_KEEP_MS = 60 * 60_000;

export function createEditLocks(o: {
  ttlMs: number;
  now?: () => number;
  onChange?: (diagramId: number, lock: LockInfo | null) => void;
}): EditLocks {
  const now = o.now ?? Date.now;
  const held = new Map<number, Held>();
  /** token → when it was stopped */
  const stopped = new Map<string, number>();
  const info = (h: Held): LockInfo => ({ holder: h.holder, expiresAt: h.expiresAt });

  const drop = (id: number, announce = true) => {
    const h = held.get(id);
    if (!h) return null;
    if (h.timer) clearTimeout(h.timer);
    held.delete(id);
    if (announce) o.onChange?.(id, null);
    return h;
  };
  /** the lock if it has not expired (expired ones are dropped and announced) */
  const live = (id: number) => {
    const h = held.get(id);
    if (h && h.expiresAt <= now()) {
      drop(id);
      return null;
    }
    return h ?? null;
  };
  const arm = (id: number, h: Held) => {
    h.expiresAt = now() + o.ttlMs;
    if (h.timer) clearTimeout(h.timer);
    // let open editors drop the banner when the lock runs out
    h.timer = setTimeout(() => void live(id), o.ttlMs + 50);
    h.timer.unref?.();
  };
  const pruneStopped = () => {
    for (const [tok, at] of stopped) if (now() - at > STOPPED_KEEP_MS) stopped.delete(tok);
  };

  return {
    start(id, holder, token) {
      const h = live(id);
      if (h && token && h.token === token) {
        arm(id, h);
        return { ok: true, token, expiresAt: h.expiresAt, fresh: false };
      }
      if (h) return { ok: false, lock: info(h) };
      const fresh: Held = { holder, token: randomBytes(18).toString("base64url"), expiresAt: 0 };
      arm(id, fresh);
      held.set(id, fresh);
      o.onChange?.(id, info(fresh));
      return { ok: true, token: fresh.token, expiresAt: fresh.expiresAt, fresh: true };
    },
    touch(id, token) {
      const h = live(id);
      if (h && h.token === token) {
        arm(id, h);
        return "ok";
      }
      pruneStopped();
      return stopped.has(token) ? "stopped" : "missing";
    },
    check(id, token) {
      const h = live(id);
      if (h && h.token === token) return "ok";
      pruneStopped();
      return stopped.has(token) ? "stopped" : "missing";
    },
    releaseWhere(match) {
      let n = 0;
      for (const [id, h] of [...held]) {
        if (!match(h.holder)) continue;
        stopped.set(h.token, now());
        drop(id);
        n++;
      }
      return n;
    },
    finish(id, token) {
      const h = live(id);
      if (!h || h.token !== token) return false;
      drop(id);
      return true;
    },
    release(id) {
      const h = live(id);
      if (!h) return false;
      stopped.set(h.token, now());
      drop(id);
      return true;
    },
    current(id) {
      const h = live(id);
      return h ? info(h) : null;
    },
  };
}
