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

/** Client address, honouring X-Forwarded-For only when TRUST_PROXY=1 (behind a reverse proxy). */
export function clientIp(headers: Record<string, string | string[] | undefined>, socketAddr: string | undefined): string {
  if (process.env.TRUST_PROXY === "1") {
    const xff = headers["x-forwarded-for"];
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return socketAddr ?? "unknown";
}
