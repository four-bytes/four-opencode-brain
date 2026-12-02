# Setup Guide — four-opencode-brain

## Prerequisites

- **Bun** ≥ 1.x — [install guide](https://bun.sh)
- **Git** — for cloning and version control
- **curl** — for downloading the vec0 extension (already installed on most systems)

No C compiler needed — the vec0 vector extension is downloaded as a prebuilt binary.

## Quick Start

```bash
# Clone the repo
git clone https://github.com/four-bytes/four-opencode-brain.git
cd four-opencode-brain

# Install dependencies
bun install

# Build (downloads vec0 extension + bundles TypeScript)
bun run build

# Run tests
bun test
```

Expected output: `221 pass, 0 fail`

## Development Workflow

1. **Edit code** in `src/`
2. **Build**: `bun run build` (copies Tree-sitter WASM + bundles)
3. **Test**: `bun test`
4. **Commit**: following [Conventional Commits](https://www.conventionalcommits.org/)

## Build Details

`bun run build` executes two steps:
1. `bash scripts/build-vec.sh` — Copies the Tree-sitter `.wasm` grammars from `node_modules` into `dist/`. The `vec0` extension is **not** vendored: it ships with the `sqlite-vec` npm package and is resolved at runtime (platform package picked by `os`/`cpu`).
2. `bun build src/four-opencode-brain.ts --outdir=dist --target=bun` — Bundles the TypeScript plugin (`sqlite-vec` stays external).

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `BRAIN_AUTO_INGEST` | `true` | Auto-index project on plugin startup. Set to `"false"` to disable. |
| `BRAIN_DEBUG` | `false` | Enable debug-level logging. Set to `"true"` to enable. |
| `BRAIN_HOME` | `~/.local/share/four-opencode-brain` | Database directory (brain.db lives here) |
| `BRAIN_FILE_TIME_BUDGET_MS` | `2000` | Per-file ingest CPU budget (ms); over-budget files are skipped with a warning |

## Project Structure

```
four-opencode-brain/
├── src/                    # Source code
│   ├── four-opencode-brain.ts  # Plugin entry point
│   ├── ingest/             # File walker, hash dedup, chunker
│   ├── search/             # FTS5 + vec0 hybrid search
│   ├── memory/             # Session SQLite notes
│   ├── knowledge/          # Confidence-gated knowledge store
│   ├── embed/              # Vec0 extension loader
│   ├── hooks/              # System prompt + auto-capture
│   ├── commands/           # /brain slash commands
│   ├── cache.ts            # Per-session LRU cache
│   └── logger.ts           # Throttled JSON logger
├── dist/                   # Build output (gitignored)
├── scripts/                # Build scripts
├── test/                   # Test files
├── docs/                   # Documentation
└── .github/                # GitHub templates
```

## Troubleshooting

### "vec0 extension unavailable"

The extension ships with the `sqlite-vec` npm package (installed by `bun install`; platform picked by `os`/`cpu`). If the package or the platform binary is missing, or on macOS without a Homebrew `libsqlite3` (Apple's SQLite cannot load extensions), vector search is skipped: `loadVec0()` returns `false` without throwing and search degrades to **non-vector search** — nothing fails. Two degraded paths remain, both working:

- **FTS index:** keyword search still runs against the FTS5 table.
- **Chunk search:** `src/search/unified.ts` falls back to a SQL `LIKE` scan over the `chunks` table.

Shipped platform packages: `sqlite-vec-linux-x64`, `sqlite-vec-linux-arm64`, `sqlite-vec-darwin-x64`, `sqlite-vec-darwin-arm64`, `sqlite-vec-windows-x64` (npm names — the package uses `windows`, not `win32`; only the build-output directory `dist/extensions/win32-x64/` uses `win32`).

> **macOS is untested.** The dylib switch (`src/embed/customSqlite.ts`) is implemented but has never run in CI or in a test: this project has no macOS machine and no macOS CI runner. Upstream CI is `ubuntu-latest` only, so treat the Darwin path as best-effort — and do not treat the platform package list above as verified macOS support. If it does not work on your Mac, search still falls back to non-vector search (FTS5 plus the SQL `LIKE` chunk fallback).

### "bun: command not found"

Install Bun from [bun.sh](https://bun.sh). Verify with `bun --version`.

### Tests fail

- Make sure `bun run build` completed successfully
- Check that the platform package's binary exists (re-run `bun install` if not):
  - Linux: `node_modules/sqlite-vec-linux-<arch>/vec0.so` (`-x64` or `-arm64`)
  - macOS: `node_modules/sqlite-vec-darwin-<arch>/vec0.dylib`
  - Windows: `node_modules/sqlite-vec-windows-x64/vec0.dll` — note that the package name uses `windows`, while `process.platform` reports `win32`; `src/embed/extensionLoader.ts` maps `win32 → windows`, so `sqlite-vec-win32-x64/` does not exist
- Run `bun test` from the repository root
