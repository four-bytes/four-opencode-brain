// ---------------------------------------------------------------------------
// Hook handlers for auto-capture: chat.message triggers + session.idle diary
// ---------------------------------------------------------------------------

import type { PluginInput } from "@opencode-ai/plugin";
import { Database } from "bun:sqlite";
import { openDatabase, createSchema } from "../schema";
import { memoryAdd, diaryUpsertSession } from "../memory/store";
import { log } from "../logger";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Explicit trigger patterns for chat.message auto-capture */
const TRIGGER_PATTERNS = [
  /\bremember\s+this\b/i,
  /\bmerk\s+dir\b/i,
  /\bsave\s+this\b/i,
  /\bnote\s+this\b/i,
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Extract content after the first trigger pattern match.
 * Strips leading punctuation (colon) and whitespace.
 * Returns null if no trigger is found or nothing meaningful after.
 */
export function extractTriggerContent(content: string): string | null {
  for (const pattern of TRIGGER_PATTERNS) {
    const match = pattern.exec(content);
    if (match) {
      let after = content.slice(match.index + match[0].length).trim();
      // Strip leading colon and whitespace
      after = after.replace(/^[:\s]+/, "").trim();
      return after.length > 0 ? after : null;
    }
  }
  return null;
}

/**
 * Derive a title from content: first line or first 80 chars.
 */
export function deriveTitle(content: string): string {
  const firstLine = content.split("\n")[0].trim();
  if (firstLine.length <= 80) return firstLine;
  return firstLine.slice(0, 77) + "...";
}

// ---------------------------------------------------------------------------
// Hook: chat.message — explicit trigger auto-capture
// ---------------------------------------------------------------------------

/**
 * Auto-capture on chat message with explicit trigger phrases.
 *
 * Detects triggers like "remember this:", "merk dir:", "save this:"
 * and stores the remainder as a memory entry with type="fact".
 *
 * @param _input - PluginInput (unused, reserved for future client access)
 * @param message - The incoming message { role, content }
 * @param db - Optional Database instance (for testing with :memory:)
 */
export async function onChatMessage(
  _input: PluginInput | undefined,
  message: { role: string; content: string },
  db?: Database,
): Promise<boolean> {
  if (message.role !== "user" || !message.content) return false;

  const extracted = extractTriggerContent(message.content);
  if (!extracted) return false;

  const title = deriveTitle(extracted);
  const conn = db ?? openDatabase();
  try {
    createSchema(conn);
    memoryAdd(conn, { type: "fact", title, content: extracted });
    log("info", "autocapture", "auto-captured memory", { title });
    return true;
  } finally {
    if (!db) conn.close();
  }
}

// ---------------------------------------------------------------------------
// Hook: event (session.idle) — one diary entry per session
// ---------------------------------------------------------------------------

/**
 * Keeps one diary entry per session: every idle of the same session updates it.
 * Nothing is derived from words in the text (#294).
 *
 * @param _input - PluginInput (unused, reserved for future client access)
 * @param text - Session text (omit to skip)
 * @param db - Optional Database instance (for testing with :memory:)
 * @param sessionId - The session the entry belongs to
 */
export async function onSessionIdle(
  _input: PluginInput | undefined,
  text?: string,
  db?: Database,
  sessionId?: string,
): Promise<void> {
  if (!text) return;

  const conn = db ?? openDatabase();
  try {
    createSchema(conn);
    const now = new Date();
    const dateStr = now.toISOString().split("T")[0];
    const timeStr = now.toTimeString().split(" ")[0];
    diaryUpsertSession(conn, sessionId ?? "default", {
      date: dateStr,
      title: `Session — ${dateStr} ${timeStr}`,
      content: `Session text snippet:\n${text.slice(0, 500)}`,
    });
  } finally {
    if (!db) conn.close();
  }
}
