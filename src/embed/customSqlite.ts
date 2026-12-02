// ---------------------------------------------------------------------------
// macOS SQLite runtime shim (brain #277)
//
// Bun links Apple's SQLite on macOS (it is ~50% faster), but that build ships
// with extension loading disabled. `Database.setCustomSQLite(path)` swaps in a
// Homebrew/other libsqlite3 that *does* allow `loadExtension`. It must run
// exactly once, before the first `new Database()` — afterwards the SQLite
// library is already loaded into the process and the call is a no-op/throws.
//
// So this module is called from `openDatabase()` (src/schema.ts), the single
// place where the first handle is created. Everywhere else (linux, win32) it is
// a cheap no-op. Failure is never fatal: vec0 simply stays unavailable and the
// existing FTS fallback takes over.
//
// Untested on Darwin: this project has no macOS machine and no macOS CI runner,
// so the candidate resolution below is best-effort by construction.
// ---------------------------------------------------------------------------

import { existsSync } from "fs";
import { Database } from "bun:sqlite";
import { log } from "../logger";

/**
 * Ordered candidates for a libsqlite3 with extension loading enabled:
 * Homebrew arm64 first, then Homebrew x64.
 *
 * `/usr/lib/libsqlite3.dylib` is deliberately NOT a candidate. Apple builds
 * its system SQLite with `SQLITE_OMIT_LOAD_EXTENSION`, yet
 * `Database.setCustomSQLite()` still accepts that path and returns true. The
 * state machine would then report success while `loadExtension` keeps failing,
 * so the intended "no suitable libsqlite3 → warn + degrade" path never fires.
 */
export const MACOS_SQLITE_CANDIDATES: readonly string[] = [
  "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib",
  "/usr/local/opt/sqlite/lib/libsqlite3.dylib",
];

type State = "pending" | "ok" | "unavailable";

let state: State = "pending";

/**
 * Ensure the process uses a macOS libsqlite3 that can load extensions.
 *
 * Idempotent: only the first call does work, later calls just report the
 * result. No-op on linux/win32 (returns false without touching anything).
 *
 * @returns true if a custom SQLite is active (or already was), false otherwise.
 */
export function ensureExtensionCapableSqlite(): boolean {
  if (process.platform !== "darwin") return false;

  if (state !== "pending") return state === "ok";

  for (const candidate of MACOS_SQLITE_CANDIDATES) {
    if (!existsSync(candidate)) continue;

    let applied = false;
    try {
      applied = Database.setCustomSQLite(candidate);
    } catch (err: unknown) {
      log(
        "debug",
        "vec0",
        `macOS setCustomSQLite failed for ${candidate}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (applied) {
      state = "ok";
      log("info", "vec0", `macOS: using ${candidate} for SQLite extension loading`);
      return true;
    }

    // setCustomSQLite can only run once per process — retrying another path
    // after a failed attempt cannot succeed, so stop here.
    log("debug", "vec0", `macOS setCustomSQLite rejected ${candidate}`);
    break;
  }

  state = "unavailable";
  log("warn", "vec0", "vec0 unavailable on macOS: no libsqlite3 with extension loading");
  return false;
}
