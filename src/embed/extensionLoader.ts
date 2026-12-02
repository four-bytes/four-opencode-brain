// ---------------------------------------------------------------------------
// Vec0 extension loader — resolves the vec0 SQLite extension, preferring the
// npm package (`sqlite-vec` + its platform package `sqlite-vec-<os>-<arch>`)
// and falling back to the build output at dist/extensions/<platform>/vec0.<ext>
// (so a clone-and-build keeps working).
//
// Per-handle loading via WeakSet: each Database handle independently loads
// the extension. The RAG plugin loads once per server instance; the brain
// plugin opens a fresh handle per tool call — so we track per-handle.
//
// Contract: loadVec0(db) never throws. It returns false and records
// getVec0Error() when no extension could be loaded; callers then degrade to
// non-vector search (FTS5 plus the SQL LIKE chunk fallback in search/unified.ts).
// ---------------------------------------------------------------------------

import { join } from "path";
import { existsSync } from "fs";
import { fileURLToPath } from "url";
import { Database } from "bun:sqlite";

/**
 * Platform directory name for SQLite extensions (build-output fallback).
 */
function platformDir(): string | null {
  const { platform, arch } = process;
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "win32" && arch === "x64") return "win32-x64";
  return null;
}

/**
 * Extension file extension per platform.
 */
function extSuffix(): string {
  const p = process.platform;
  if (p === "win32") return "dll";
  if (p === "darwin") return "dylib";
  return "so";
}

/**
 * Resolve the extension shipped by the `sqlite-vec` npm package.
 *
 * Mirrors the package's own `getLoadablePath()`: the main package only proxies
 * to an optional platform package, whose export map exposes `./vec0.<ext>`.
 * `import.meta.resolve` keeps this synchronous and lets a missing platform
 * package degrade instead of throwing at module load.
 */
function packageVec0Path(): string | null {
  const osName = process.platform === "win32" ? "windows" : process.platform;
  const packageName = `sqlite-vec-${osName}-${process.arch}`;
  try {
    const resolved = import.meta.resolve(`${packageName}/vec0.${extSuffix()}`);
    return resolved.startsWith("file:") ? fileURLToPath(resolved) : resolved;
  } catch {
    return null;
  }
}

/**
 * Ordered candidate paths for vec0: npm package first, then build output.
 * Empty when the platform is unsupported.
 *
 * 1. npm package: sqlite-vec-<os>-<arch>/vec0.<ext>
 * 2. process.cwd()/dist/extensions/<platform>/vec0.<ext>        (dev mode)
 * 3. import.meta.dir/extensions/<platform>/vec0.<ext>           (bundled dist/)
 * 4. ../../dist/extensions/<platform>/vec0.<ext>                (from src/embed/)
 */
export function vec0Candidates(): string[] {
  const pDir = platformDir();
  if (!pDir) return [];

  const ext = extSuffix();
  const fileName = `vec0.${ext}`;
  const fromPackage = packageVec0Path();
  const resolved = import.meta.dir;

  return [
    ...(fromPackage ? [fromPackage] : []),
    join(process.cwd(), "dist", "extensions", pDir, fileName),
    join(resolved, "extensions", pDir, fileName),
    join(resolved, "..", "..", "dist", "extensions", pDir, fileName),
  ];
}

/**
 * Per-handle tracking: which Database handles already have vec0 loaded.
 * WeakSet allows GC of closed handles without explicit bookkeeping.
 */
const loadedHandles = new WeakSet<Database>();

/**
 * Error message from the last load attempt, for diagnostics.
 */
let lastError: string | null = null;

/**
 * Whether at least one handle has ever been successfully loaded.
 * Used for startup toasts / diagnostics.
 */
let anyLoaded = false;

const INIT_FN = "sqlite3_vec_init";

/**
 * Try to load vec0 from an explicit list of paths, trying every existing
 * candidate in order until one loads.
 *
 * Falling through matters: a candidate can exist yet be unloadable (corrupt
 * file, wrong architecture, stale ABI). The first existing path winning would
 * then mask a valid fallback further down the list.
 *
 * Never throws; on failure returns false and sets getVec0Error() to the last
 * attempt's error. A successful load clears it.
 * Exported so the graceful degradation path can be exercised in tests.
 */
export function loadVec0FromPaths(
  db: Database,
  paths: readonly string[],
  initFn: string = INIT_FN,
): boolean {
  if (loadedHandles.has(db)) return true;

  const existing = paths.filter((p) => p.length > 0 && existsSync(p));
  if (existing.length === 0) {
    lastError = `Extension not found (tried: ${paths.join(", ") || "no candidates"})`;
    return false;
  }

  let failure: string | null = null;
  for (const candidate of existing) {
    try {
      db.loadExtension(candidate, initFn);
      loadedHandles.add(db);
      anyLoaded = true;
      lastError = null;
      return true;
    } catch (err: unknown) {
      failure = `Failed to load vec0 extension (${candidate}): ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  lastError = failure;
  return false;
}

/**
 * Try to load vec0 extension into the given database handle.
 * Resolves from the npm package first, then the shipped build output.
 * Returns true if loaded successfully (or already loaded on this handle),
 * false if extension not found or load failed.
 */
export function loadVec0(db: Database): boolean {
  // Already loaded on this handle
  if (loadedHandles.has(db)) return true;

  const candidates = vec0Candidates();
  if (candidates.length === 0) {
    lastError = `Unsupported platform: ${process.platform}-${process.arch}`;
    return false;
  }

  return loadVec0FromPaths(db, candidates);
}

/**
 * Get the last error message from a failed load attempt.
 */
export function getVec0Error(): string | null {
  return lastError;
}

/**
 * Check whether vec0 has been successfully loaded on at least one handle.
 */
export function isVec0Loaded(): boolean {
  return anyLoaded;
}

/**
 * Reset loaded state (useful for testing).
 */
export function resetVec0Loaded(): void {
  anyLoaded = false;
  lastError = null;
  // WeakSet cannot be cleared — individual handles will be GC'd naturally
}
