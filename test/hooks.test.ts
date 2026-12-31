// ---------------------------------------------------------------------------
// Brain hook tests — system-prompt, auto-capture triggers, session idle
// ---------------------------------------------------------------------------

import { expect, test, beforeAll, afterAll, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, rmSync } from "fs";
import { join } from "path";

import { brainSystemPrompt } from "../src/hooks/system-prompt";
import {
  onChatMessage,
  onSessionIdle,
  extractTriggerContent,
  deriveTitle,
} from "../src/hooks/auto-capture";
import { createSchema } from "../src/schema";
import { memoryGet } from "../src/memory/store";
import { kbGet } from "../src/knowledge/store";

// ---------------------------------------------------------------------------
// Mock PluginInput (minimal — functions don't access it)
// ---------------------------------------------------------------------------

const mockPluginInput = {} as any;

// ---------------------------------------------------------------------------
// System prompt tests
// ---------------------------------------------------------------------------

describe("brainSystemPrompt", () => {
  test("is ≤70 tokens (estimate: word count / 4 ≤ 70)", () => {
    const prompt = brainSystemPrompt();
    const wordCount = prompt.split(/\s+/).length;
    const estimatedTokens = wordCount / 4;
    expect(estimatedTokens).toBeLessThanOrEqual(70);
    // Also check raw word count is reasonable
    expect(wordCount).toBeLessThan(280); // 70 tokens * 4 words/token max
  });

  test("contains 'search' keyword", () => {
    expect(brainSystemPrompt()).toMatch(/search/i);
  });

  test("contains 'memory' keyword", () => {
    expect(brainSystemPrompt()).toMatch(/memory/i);
  });

  test("contains 'kb' keyword", () => {
    expect(brainSystemPrompt()).toMatch(/kb/i);
  });

  test("contains all 3 capability lines", () => {
    const prompt = brainSystemPrompt();
    expect(prompt).toContain("brain_search");
    expect(prompt).toContain("brain_memory");
    expect(prompt).toContain("brain_kb");
  });

  test("is task-dependent: semantic first, tools for exact lookups", () => {
    const prompt = brainSystemPrompt();
    expect(prompt).toMatch(/semantic/i);
    expect(prompt).toMatch(/grep\/glob\/lsp/i);
    expect(prompt).toMatch(/exact/i);
  });

  test("no longer tells the model to use it before grep", () => {
    expect(brainSystemPrompt()).not.toMatch(/use before grep/i);
  });

  test("documents the full-detail escape hatch", () => {
    expect(brainSystemPrompt()).toMatch(/detail.{0,3}full/i);
  });
});

// ---------------------------------------------------------------------------
// Helper function tests
// ---------------------------------------------------------------------------

describe("extractTriggerContent", () => {
  test('detects "remember this:" trigger', () => {
    const result = extractTriggerContent("remember this: the answer is 42");
    expect(result).toBe("the answer is 42");
  });

  test('detects "Remember this:" (case insensitive)', () => {
    const result = extractTriggerContent("Remember this: Hello World");
    expect(result).toBe("Hello World");
  });

  test('detects "merk dir:" trigger', () => {
    const result = extractTriggerContent("merk dir: das ist wichtig");
    expect(result).toBe("das ist wichtig");
  });

  test('detects "save this:" trigger', () => {
    const result = extractTriggerContent("save this: configuration detail");
    expect(result).toBe("configuration detail");
  });

  test('detects "note this:" trigger', () => {
    const result = extractTriggerContent("note this: important note");
    expect(result).toBe("important note");
  });

  test("returns null when no trigger present", () => {
    const result = extractTriggerContent("this is a normal message");
    expect(result).toBeNull();
  });

  test("returns null for empty content", () => {
    const result = extractTriggerContent("");
    expect(result).toBeNull();
  });

  test("handles trigger at end of content (no text after)", () => {
    const result = extractTriggerContent("remember this:");
    expect(result).toBeNull();
  });

  test("trims whitespace after trigger", () => {
    const result = extractTriggerContent("remember this:   spaced out   ");
    expect(result).toBe("spaced out");
  });
});

describe("deriveTitle", () => {
  test("uses first line when ≤80 chars", () => {
    const title = deriveTitle("Short title");
    expect(title).toBe("Short title");
  });

  test("truncates at 80 chars with ellipsis", () => {
    const long = "x".repeat(100);
    const title = deriveTitle(long);
    expect(title.length).toBe(80);
    expect(title).toMatch(/\.\.\.$/);
  });

  test("uses first line only for multi-line content", () => {
    const content = "First line\nSecond line\nThird line";
    expect(deriveTitle(content)).toBe("First line");
  });

  test("trims whitespace from first line", () => {
    expect(deriveTitle("  padded title  ")).toBe("padded title");
  });
});

// ---------------------------------------------------------------------------
// Chat message hook — full integration with :memory: DB
// ---------------------------------------------------------------------------

describe("onChatMessage — integration", () => {
  let db: Database;

  beforeAll(() => {
    db = new Database(":memory:");
    db.exec("PRAGMA journal_mode=WAL;");
    db.exec("PRAGMA foreign_keys=ON;");
    createSchema(db);
  });

  afterAll(() => {
    db.close();
  });

  test('auto-captures memory on "remember this:" trigger', async () => {
    await onChatMessage(mockPluginInput, {
      role: "user",
      content: "remember this: the database uses WAL mode",
    }, db);

    // Verify memory was stored
    const results = db
      .query<{ id: string; title: string; type: string; content: string }, []>(
        "SELECT id, title, type, content FROM memories WHERE title = ?",
      )
      .get("the database uses WAL mode");

    expect(results).not.toBeNull();
    expect(results!.type).toBe("fact");
    expect(results!.content).toBe("the database uses WAL mode");
  });

  test("auto-captured memory uses type='fact'", async () => {
    await onChatMessage(mockPluginInput, {
      role: "user",
      content: "save this: important fact to remember",
    }, db);

    const results = db
      .query<{ type: string }, []>(
        "SELECT type FROM memories WHERE content = ?",
      )
      .get("important fact to remember");

    expect(results).not.toBeNull();
    expect(results!.type).toBe("fact");
  });

  test("does NOT trigger on normal user messages", async () => {
    await onChatMessage(mockPluginInput, {
      role: "user",
      content: "Can you help me with this code?",
    }, db);

    // No memories should be created for normal messages
    const count = db
      .query<{ c: number }, []>("SELECT COUNT(*) as c FROM memories")
      .get()!;
    // We have 2 from previous tests
    expect(count.c).toBe(2);
  });

  test("does NOT trigger on assistant messages", async () => {
    const beforeCount = db
      .query<{ c: number }, []>("SELECT COUNT(*) as c FROM memories")
      .get()!.c;

    await onChatMessage(mockPluginInput, {
      role: "assistant",
      content: "remember this: this should not be captured",
    }, db);

    const afterCount = db
      .query<{ c: number }, []>("SELECT COUNT(*) as c FROM memories")
      .get()!.c;

    expect(afterCount).toBe(beforeCount);
  });

  test("does NOT trigger on empty content", async () => {
    const beforeCount = db
      .query<{ c: number }, []>("SELECT COUNT(*) as c FROM memories")
      .get()!.c;

    await onChatMessage(mockPluginInput, {
      role: "user",
      content: "",
    }, db);

    const afterCount = db
      .query<{ c: number }, []>("SELECT COUNT(*) as c FROM memories")
      .get()!.c;

    expect(afterCount).toBe(beforeCount);
  });
});

// ---------------------------------------------------------------------------
// Session idle hook — integration with :memory: DB
// ---------------------------------------------------------------------------

describe("onSessionIdle — integration", () => {
  let db: Database;
  const count = (table: string): number => db.query<{ c: number }, []>(`SELECT COUNT(*) AS c FROM ${table}`).get()!.c;

  beforeAll(() => {
    db = new Database(":memory:");
    db.exec("PRAGMA foreign_keys=ON;");
    createSchema(db);
  });

  afterAll(() => {
    db.close();
  });

  test("captures nothing from words like 'error' or 'I'll use'", async () => {
    const text = "error error failed bug. I'll use PostgreSQL. we considered x but chose y";
    await onSessionIdle(mockPluginInput, text, db, "s1");

    expect(count("memories")).toBe(0);
    expect(count("knowledge_entries")).toBe(0);
  });

  test("keeps one diary entry per session over many idles", async () => {
    for (const text of ["first", "second", "third"]) await onSessionIdle(mockPluginInput, text, db, "s1");
    await onSessionIdle(mockPluginInput, "other", db, "s2");

    expect(count("diary_entries")).toBe(2);
    const entry = db.query<{ content: string }, []>("SELECT content FROM diary_entries WHERE id = 'session:s1'").get()!;
    expect(entry.content).toContain("third");
  });

  test("does nothing without text", async () => {
    const before = count("diary_entries");
    await onSessionIdle(mockPluginInput, undefined, db, "s3");

    expect(count("diary_entries")).toBe(before);
  });
});
