// ---------------------------------------------------------------------------
// Removes what the former keyword capture wrote (#294). Manual entries stay.
// ---------------------------------------------------------------------------

import { Database } from "bun:sqlite";
import { existsSync, rmSync } from "node:fs";

// An entry exactly as the capture wrote it: anything a person added or changed keeps it.
const DRAFT = `kind = 'decision' AND entity_type = 'decision' AND review_state = 'draft' AND confidence = 0.1
  AND title IN ('Decision: I''ll use', 'Decision: let''s go with', 'Decision: decided to',
    'Decision: we''ll implement', 'Decision: the fix is', 'Decision: the solution is',
    'Decision: considered alternative')
  AND root_cause IS NULL AND canonical_solution IS NULL AND tags IS NULL
  AND NOT EXISTS (SELECT 1 FROM knowledge_occurrences o
    WHERE o.entry_key = knowledge_entries.entry_key AND o.kind = knowledge_entries.kind)`;

/** What each step would remove, as the rows to delete, in the order of deleting. */
const SELECTIONS = {
  errorMemories: {
    table: "memories",
    where: `type = 'error' AND ',' || tags || ',' LIKE '%,auto-captured,%'
      AND title LIKE 'Repeated error pattern: %' AND content LIKE 'The keyword "%'`,
  },
  // Found through their entries, so before those go.
  decisionMemories: {
    table: "memories",
    where: `type = 'decision' AND tags IS NULL AND title = substr(content, 1, 80) AND content IN (
      SELECT description FROM knowledge_entries WHERE title = 'Decision: considered alternative' AND ${DRAFT})`,
  },
  decisionDrafts: { table: "knowledge_entries", where: DRAFT },
  // Old rows name no session: only rows with the very same text snippet are
  // known to belong together; the newest of each stays. `session:` ids are one
  // per session already.
  duplicateDiary: {
    table: "diary_entries",
    where: `rowid IN (
      SELECT rowid FROM (
        SELECT rowid, ROW_NUMBER() OVER (
          PARTITION BY substr(content, instr(content, 'Session text snippet:'))
          ORDER BY timestamp DESC, rowid DESC) AS n
        FROM diary_entries
        WHERE id NOT LIKE 'session:%' AND title LIKE 'Session — %'
          AND instr(content, 'Session activity summary') = 1 AND instr(content, 'Session text snippet:') > 0)
      WHERE n > 1)`,
  },
} as const;

/** Tables whose every row the backup has to hold. */
const BACKED_UP = ["memories", "knowledge_entries", "knowledge_occurrences", "knowledge_revisions", "diary_entries"];

export type CleanupResult = Record<keyof typeof SELECTIONS, number> & { applied: boolean; backup?: string };

function counts(db: Database): Record<keyof typeof SELECTIONS, number> {
  return Object.fromEntries(
    Object.entries(SELECTIONS).map(([name, { table, where }]) => [
      name,
      db.query<{ c: number }, []>(`SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`).get()!.c,
    ]),
  ) as Record<keyof typeof SELECTIONS, number>;
}

const totals = (db: Database): string =>
  BACKED_UP.map((table) => db.query<{ c: number }, []>(`SELECT COUNT(*) AS c FROM ${table}`).get()!.c).join(",");

/** Writes a compact copy next to the database and reads it back. */
function backUp(db: Database, path: string): string {
  const target = `${path}.bak-${new Date().toISOString().slice(0, 10)}`;
  if (existsSync(target)) throw new Error(`backup already exists: ${target}`);
  db.run("VACUUM INTO ?", [target]);
  try {
    const copy = new Database(target, { readonly: true });
    try {
      const check = copy.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all();
      if (check.length !== 1 || check[0].integrity_check !== "ok") throw new Error("the backup is damaged");
      if (totals(copy) !== totals(db)) throw new Error("the backup differs from the database");
    } finally {
      copy.close();
    }
  } catch (err) {
    rmSync(target, { force: true });
    throw err;
  }
  return target;
}

/** Keeps everyone else out until the connection is closed; fails if someone is in. */
function lockOut(db: Database): void {
  db.run("PRAGMA busy_timeout = 2000");
  try {
    db.run("PRAGMA locking_mode = EXCLUSIVE");
    db.run("BEGIN EXCLUSIVE");
    db.run("COMMIT");
  } catch (err) {
    throw new Error(`the database is in use, stop opencode first (${String(err)})`);
  }
}

export function cleanup(path: string, apply: boolean): CleanupResult {
  if (!existsSync(path)) throw new Error(`no database at ${path}`);
  const db = apply ? new Database(path) : new Database(path, { readonly: true });
  try {
    if (!apply) return { ...counts(db), applied: false };
    lockOut(db);
    db.run("PRAGMA foreign_keys = ON");
    const backup = backUp(db, path);
    try {
      const removed = counts(db);
      db.transaction(() => {
        for (const { table, where } of Object.values(SELECTIONS)) db.run(`DELETE FROM ${table} WHERE ${where}`);
      })();
      db.run("VACUUM");
      return { ...removed, applied: true, backup };
    } catch (err) {
      throw new Error(`cleanup failed, the backup is at ${backup}: ${String(err)}`);
    }
  } finally {
    db.close();
  }
}
