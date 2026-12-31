#!/usr/bin/env bun
// One-off cleanup of what the keyword capture left behind (#294).
//
//   bun scripts/cleanup-noise.ts <path to brain.db>          counts only, changes nothing
//   bun scripts/cleanup-noise.ts <path to brain.db> --apply  backup, check it, then delete
//
// Stop opencode first; try it on a copy of the database.

import { cleanup, type CleanupResult } from "../src/maintenance/cleanupNoise";

const [path, flag, ...rest] = process.argv.slice(2);
if (!path || rest.length || (flag && flag !== "--apply")) {
  console.error("usage: cleanup-noise.ts <brain.db> [--apply]");
  process.exit(2);
}
const result: CleanupResult = cleanup(path, flag === "--apply");
console.log(JSON.stringify(result));
