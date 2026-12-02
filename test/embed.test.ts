// ---------------------------------------------------------------------------
// Tests for embedding pipeline (src/ingest/embed.ts + src/embed/extensionLoader.ts)
// ---------------------------------------------------------------------------

import { expect, test, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { generateEmbedding, float32ToBlob, blobToFloat32, embedChunks } from "../src/ingest/embed";
import {
  loadVec0,
  loadVec0FromPaths,
  vec0Candidates,
  resetVec0Loaded,
  getVec0Error,
} from "../src/embed/extensionLoader";
import { ensureExtensionCapableSqlite, MACOS_SQLITE_CANDIDATES } from "../src/embed/customSqlite";
import { createSchema, generateId, hashContent } from "../src/schema";

// macOS needs a libsqlite3 with extension loading BEFORE the first Database
// handle exists (brain #277). No-op on linux/win32.
ensureExtensionCapableSqlite();

// ---------------------------------------------------------------------------
// extensionLoader tests
// ---------------------------------------------------------------------------

describe("loadVec0", () => {
  test("resolves vec0 from the installed sqlite-vec npm package", () => {
    // Package-first: the loadable extension ships with sqlite-vec-<os>-<arch>,
    // so a plain `bun install` is enough — no locally built binary required.
    const candidates = vec0Candidates();
    expect(candidates.length).toBeGreaterThan(0);

    const fromPackage = candidates[0];
    expect(fromPackage).toContain("sqlite-vec");
    expect(fromPackage).toContain("node_modules");
    expect(existsSync(fromPackage)).toBe(true);

    const db = new Database(":memory:");
    resetVec0Loaded();
    expect(loadVec0(db)).toBe(true);
    expect(getVec0Error()).toBeNull();
    db.close();
  });

  test("missing extension returns false without throwing", () => {
    const db = new Database(":memory:");
    resetVec0Loaded();

    let result: boolean | undefined;
    expect(() => {
      result = loadVec0FromPaths(db, ["/nonexistent/vec0.so", "/also/missing/vec0.dylib"]);
    }).not.toThrow();

    expect(result).toBe(false);
    expect(loadVec0FromPaths(db, [])).toBe(false);
    expect(getVec0Error()).toContain("Extension not found");
    db.close();
  });

  test("loadVec0 never throws on an unresolvable extension", () => {
    const db = new Database(":memory:");
    resetVec0Loaded();
    // Fresh handle + empty path list is the worst case the loader can see;
    // it must report failure, not propagate it.
    expect(loadVec0FromPaths(db, ["/definitely/not/here/vec0.so"])).toBe(false);
    db.close();
  });

  test("falls through an existing-but-unloadable candidate to a loadable one", () => {
    // An existing candidate that cannot be loaded must not mask a valid one
    // further down the list. A corrupt file is the cheapest portable stand-in
    // for the wrong-architecture / stale-ABI case.
    const dir = mkdtempSync(join(tmpdir(), "vec0-corrupt-"));
    const corrupt = join(dir, "vec0-corrupt.so");
    writeFileSync(corrupt, "not a shared library");

    const db = new Database(":memory:");
    resetVec0Loaded();
    try {
      const real = vec0Candidates()[0];
      expect(existsSync(real)).toBe(true);

      // Corrupt first, real second: resolution survives the first failure...
      expect(loadVec0FromPaths(db, [corrupt, real])).toBe(true);
      // ...and success clears the error rather than leaving the failure behind.
      expect(getVec0Error()).toBeNull();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reports only the last candidate's error when every candidate fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "vec0-corrupt-"));
    const first = join(dir, "vec0-first.so");
    const second = join(dir, "vec0-second.so");
    writeFileSync(first, "not a shared library");
    writeFileSync(second, "also not a shared library");

    const db = new Database(":memory:");
    resetVec0Loaded();
    try {
      expect(loadVec0FromPaths(db, [first, second])).toBe(false);
      const err = getVec0Error();
      expect(err).toContain("Failed to load vec0 extension");
      expect(err).toContain(second);
      expect(err).not.toContain(first);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("loaded flag prevents redundant loadExtension calls", () => {
    const db = new Database(":memory:");
    resetVec0Loaded();
    // First call loads the extension
    expect(loadVec0(db)).toBe(true);
    // Second call returns true immediately (loaded flag)
    expect(loadVec0(db)).toBe(true);
    // getVec0Error returns null after successful load
    expect(getVec0Error()).toBeNull();
    db.close();
  });
});

describe("ensureExtensionCapableSqlite", () => {
  test("macOS candidates are Homebrew-only — never Apple's system dylib", () => {
    // /usr/lib/libsqlite3.dylib is built with SQLITE_OMIT_LOAD_EXTENSION, but
    // setCustomSQLite() accepts it and returns true: a false success that
    // hides the degradation path. Platform-independent check (runs on linux).
    expect(MACOS_SQLITE_CANDIDATES).not.toContain("/usr/lib/libsqlite3.dylib");
    expect(MACOS_SQLITE_CANDIDATES).toEqual([
      "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib",
      "/usr/local/opt/sqlite/lib/libsqlite3.dylib",
    ]);
  });

  test("is a no-op on non-macOS platforms", () => {
    if (process.platform === "darwin") return; // macOS takes the real path
    expect(ensureExtensionCapableSqlite()).toBe(false);
    // Idempotent: repeated calls stay false and never throw
    expect(ensureExtensionCapableSqlite()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// generateEmbedding tests
// ---------------------------------------------------------------------------

describe("generateEmbedding", () => {
  test("returns Float32Array with 384 dimensions", () => {
    const vec = generateEmbedding("test text");
    expect(vec).toBeInstanceOf(Float32Array);
    expect(vec.length).toBe(384);
  });

  test("values are in range [-1, 1]", () => {
    const vec = generateEmbedding("test text");
    for (let i = 0; i < vec.length; i++) {
      expect(vec[i]).toBeGreaterThanOrEqual(-1);
      expect(vec[i]).toBeLessThanOrEqual(1);
    }
  });

  test("is deterministic — same text = same vector", () => {
    const text = "The quick brown fox jumps over the lazy dog";
    const vec1 = generateEmbedding(text);
    const vec2 = generateEmbedding(text);
    expect(vec1).toEqual(vec2);
  });

  test("different texts produce different vectors", () => {
    const vec1 = generateEmbedding("hello world");
    const vec2 = generateEmbedding("goodbye world");
    // They should not be identical
    let same = true;
    for (let i = 0; i < 384; i++) {
      if (vec1[i] !== vec2[i]) {
        same = false;
        break;
      }
    }
    expect(same).toBe(false);
  });

  test("produces same vector for same text on repeated calls", () => {
    const vec1 = generateEmbedding("repeat test");
    const vec2 = generateEmbedding("repeat test");
    const vec3 = generateEmbedding("repeat test");
    expect(vec1).toEqual(vec2);
    expect(vec2).toEqual(vec3);
  });
});

// ---------------------------------------------------------------------------
// float32ToBlob / blobToFloat32 roundtrip tests
// ---------------------------------------------------------------------------

describe("float32ToBlob roundtrip", () => {
  test("roundtrip preserves all 384 values", () => {
    const original = generateEmbedding("roundtrip test");
    const blob = float32ToBlob(original);
    const restored = blobToFloat32(new Uint8Array(blob));
    expect(restored.length).toBe(384);
    expect(restored).toEqual(original);
  });

  test("blob byte length is 384 * 4 = 1536", () => {
    const vec = generateEmbedding("byte length test");
    const blob = float32ToBlob(vec);
    expect(blob.byteLength).toBe(384 * 4);
  });

  test("roundtrip with zero-filled Float32Array", () => {
    const vec = new Float32Array(384);
    const blob = float32ToBlob(vec);
    const restored = blobToFloat32(new Uint8Array(blob));
    expect(restored).toEqual(vec);
  });
});

// ---------------------------------------------------------------------------
// embedChunks — integration-ish (no vec0 loaded, should return 0)
// ---------------------------------------------------------------------------

describe("embedChunks", () => {
  test("returns 0 when vec0 not available", async () => {
    const db = new Database(":memory:");
    createSchema(db);
    // With vec0 not loaded, chunks_vec may or may not exist
    // embedChunks will try loadVec0 inside the embed path — it returns false
    // So we expect 0 embedded
    const count = await embedChunks(db, []);
    expect(count).toBe(0);
    db.close();
  });

  test("empty chunk ID list returns 0", async () => {
    const db = new Database(":memory:");
    createSchema(db);
    expect(await embedChunks(db, [])).toBe(0);
    db.close();
  });

  test("non-existent chunk IDs are skipped gracefully", async () => {
    const db = new Database(":memory:");
    createSchema(db);
    const fakeId = generateId();
    // No vec0 loaded, so returns 0
    const count = await embedChunks(db, [fakeId]);
    expect(count).toBe(0);
    db.close();
  });
});

// ---------------------------------------------------------------------------
// hashContent integration — ensure hashContent works for dedup
// ---------------------------------------------------------------------------

describe("embedding content hash consistency", () => {
  test("hashContent produces same hash for same content", () => {
    const h1 = hashContent("consistent content hash test");
    const h2 = hashContent("consistent content hash test");
    expect(h1).toBe(h2);
  });

  test("hashContent produces different hash for different content", () => {
    const h1 = hashContent("content A");
    const h2 = hashContent("content B");
    expect(h1).not.toBe(h2);
  });
});
