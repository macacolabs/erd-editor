// Runs every tests/*.test.mts in its own Node process (server tests get a throwaway PGlite directory).
import { readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const only = process.argv.slice(2);
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".test.mts"))
  .filter((f) => only.length === 0 || only.some((o) => f.includes(o)))
  .sort();
let failed = 0;
for (const f of files) {
  const pg = mkdtempSync(join(tmpdir(), "erd-test-"));
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", join(dir, f)], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PGLITE_DIR: pg, DATABASE_URL: "" },
    encoding: "utf8",
    timeout: 120_000,
  });
  rmSync(pg, { recursive: true, force: true });
  const ok = r.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${f} (${Date.now() - t0} ms)`);
  if (!ok) console.log((r.stdout ?? "") + (r.stderr ?? ""));
}
console.log(failed ? `${failed} of ${files.length} failed` : `all ${files.length} passed`);
process.exit(failed ? 1 : 0);
