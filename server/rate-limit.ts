// In-memory sliding-window limiter for sign-in / sign-up attempts (per server process).
// Only failures count for sign-in, so a user who types the password right is never locked out by others' successes.

export interface Limiter {
  /** true if `key` may try again now */
  allowed(key: string): boolean;
  /** record one attempt for `key` */
  hit(key: string): void;
  reset(key: string): void;
  /** seconds until `key` may try again (0 = now) */
  retryAfter(key: string): number;
}

export function createLimiter(max: number, windowMs: number, now: () => number = Date.now): Limiter {
  const hits = new Map<string, number[]>();
  const live = (key: string) => {
    const t = now();
    const list = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
    if (list.length) hits.set(key, list);
    else hits.delete(key);
    return list;
  };
  // forget idle keys so the map does not grow without bound
  const sweep = setInterval(() => {
    for (const k of [...hits.keys()]) live(k);
  }, windowMs);
  sweep.unref?.();
  return {
    allowed: (key) => live(key).length < max,
    hit: (key) => hits.set(key, [...live(key), now()]),
    reset: (key) => void hits.delete(key),
    retryAfter: (key) => {
      const list = live(key);
      if (list.length < max) return 0;
      return Math.ceil((list[0] + windowMs - now()) / 1000);
    },
  };
}

/** Whole number of 1 or more from the environment; anything else (unset, empty, a typo) keeps the default. */
export function limitFromEnv(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env[name]?.trim() || NaN);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

/**
 * Client address, honouring X-Forwarded-For only when TRUST_PROXY=1 (behind a reverse proxy). The last entry is
 * the one our proxy appended; earlier entries are whatever the client chose to send.
 */
export function clientIp(headers: Record<string, string | string[] | undefined>, socketAddr: string | undefined): string {
  if (process.env.TRUST_PROXY === "1") {
    const xff = headers["x-forwarded-for"];
    const last = (Array.isArray(xff) ? xff[xff.length - 1] : xff)?.split(",").pop()?.trim();
    if (last) return last;
  }
  return socketAddr ?? "unknown";
}
