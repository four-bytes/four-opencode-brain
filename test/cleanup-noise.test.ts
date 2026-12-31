import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSchema } from "../src/schema";
import { memoryAdd, diaryAdd, diaryUpsertSession } from "../src/memory/store";
import { kbAdd, kbReview } from "../src/knowledge/store";
import { cleanup } from "../src/maintenance/cleanupNoise";

const dir = mkdtempSync(join(tmpdir(), "brain-cleanup-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("cleanup of the captured noise", () => {
  const path = join(dir, "brain.db");
  const db = new Database(path);
  createSchema(db);
  memoryAdd(db, { type: "error", title: "Repeated error pattern: bug", content: 'The keyword "bug" appeared 2 times', tags: "error,bug,auto-captured" });
  memoryAdd(db, { type: "error", title: "my note", content: "tagged by hand", tags: "auto-captured" });
  const considered = "we considered a but chose b";
  kbAdd(db, { entry_key: "c1", kind: "decision", title: "Decision: considered alternative", description: considered, entity_type: "decision" });
  kbReview(db, { entry_key: "c1", kind: "decision", review_state: "draft", confidence: 0.1 });
  memoryAdd(db, { type: "decision", title: considered, content: considered });
  memoryAdd(db, { type: "error", title: "kept", content: "written by hand" });
  kbAdd(db, { entry_key: "d1", kind: "decision", title: "Decision: I'll use", description: "noise", entity_type: "decision" });
  kbAdd(db, { entry_key: "k1", kind: "fix", title: "kept", description: "by hand", entity_type: "fix" });
  memoryAdd(db, { type: "decision", title: "kept too", content: "chosen by hand" });
  // Hand-written entries that look like the noise.
  kbAdd(db, { entry_key: "h1", kind: "decision", title: "decision: use postgres", description: "by hand", entity_type: "decision" });
  kbAdd(db, { entry_key: "h2", kind: "decision", title: "Decision: I'll use", description: "by hand", entity_type: "decision" });
  kbReview(db, { entry_key: "d1", kind: "decision", review_state: "draft", confidence: 0.1 });
  const snippet = "Session activity summary\n\n---\nSession text snippet:\nsame";
  diaryAdd(db, { title: "Session — a", content: snippet });
  diaryAdd(db, { title: "Session — b", content: snippet.replace("\n\n---", "\n\nDecisions made: 1\n---") });
  diaryAdd(db, { title: "mine", content: "by hand" });
  diaryUpsertSession(db, "a", { title: "Session — c", content: snippet });
  diaryUpsertSession(db, "b", { title: "Session — d", content: snippet });
  db.close();
  const left = (): number[] => {
    const copy = new Database(path, { readonly: true });
    const counted = ["memories", "knowledge_entries", "diary_entries"].map(
      (table) => copy.query<{ c: number }, []>(`SELECT COUNT(*) AS c FROM ${table}`).get()!.c,
    );
    copy.close();
    return counted;
  };

  test("only counts without the switch", () => {
    expect(cleanup(path, false)).toEqual({ errorMemories: 1, decisionMemories: 1, decisionDrafts: 2, duplicateDiary: 1, applied: false });
    expect(left()).toEqual([5, 5, 5]);
  });

  test("refuses while someone else has the database open", () => {
    const other = new Database(path);
    other.run("BEGIN IMMEDIATE");
    expect(() => cleanup(path, true)).toThrow("in use");
    other.run("ROLLBACK");
    other.close();
    expect(left()).toEqual([5, 5, 5]);
  });

  test("backs up, then removes the noise and nothing else", () => {
    const result = cleanup(path, true);
    expect(existsSync(result.backup!)).toBe(true);
    expect(left()).toEqual([3, 3, 4]);
  });

  test("refuses to overwrite a backup", () => {
    expect(() => cleanup(path, true)).toThrow("backup already exists");
  });
});
