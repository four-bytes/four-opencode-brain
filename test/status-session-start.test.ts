import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionStartStatus } from "../src/status";

describe("sessionStartStatus (#292)", () => {
  it("reports state, summary and version without a DB path", () => {
    const payload = sessionStartStatus();
    expect(payload).toHaveProperty("state");
    expect(payload).toHaveProperty("summary");
    expect(payload).toHaveProperty("version");
    expect(payload).not.toHaveProperty("dbSizeMb");
  });

  it("gives dbSizeMb null for a missing DB file instead of throwing", () => {
    const payload = sessionStartStatus("/nonexistent/brain-292/brain.db");
    expect(payload.dbSizeMb).toBeNull();
  });

  it("gives the DB size in whole MB for an existing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "brain-292-"));
    try {
      const db = join(dir, "brain.db");
      writeFileSync(db, Buffer.alloc(3 * 1048576));
      expect(sessionStartStatus(db).dbSizeMb).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
