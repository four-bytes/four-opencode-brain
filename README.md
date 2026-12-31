# 🧠 four-opencode-brain

[![npm](https://img.shields.io/npm/v/@four-bytes/four-opencode-brain)](https://www.npmjs.com/package/@four-bytes/four-opencode-brain)
[![license](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
[![bun](https://img.shields.io/badge/runtime-bun-orange)](https://bun.sh)

**Unified brain plugin for [opencode](https://github.com/sst/opencode)** — single SQLite database for RAG search, memory, and knowledge base.

[![npm](https://img.shields.io/npm/v/@four-bytes/four-opencode-brain)](https://www.npmjs.com/package/@four-bytes/four-opencode-brain)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.5.0-blue)](https://github.com/four-bytes/four-opencode-brain/releases)

## Features

- **Hybrid Search** — FTS5 full-text + vec0 vector search with RRF fusion
- **Memory** — Session-scoped notes, decisions, patterns, errors, diary entries
- **Knowledge Base** — Problem-centric entries with confidence gating and review lifecycle
- **Auto-Ingest** — Indexes project files on startup (git repos only)
- **TUI Status Bar** — Live spinner, progress, and completion indicators
- **Content-Hash Dedup** — Skips unchanged files automatically

## Installation

```bash
# Clone and install
git clone https://github.com/four-bytes/four-opencode-brain
cd four-opencode-brain
bun install && bun run build

# Register globally (required — TUI slot plugin)
opencode plugin install . -g
```

Or via GitHub dependency in opencode.json:

```json
{
  "plugin": [
    "github:four-bytes/four-opencode-brain"
  ]
}
```

- **Hybrid Search** — FTS5 full-text + vec0 vector search with RRF fusion
- **Memory** — Session-scoped notes, decisions, patterns, errors, diary entries
- **Knowledge Base** — Problem-centric entries with confidence gating and review lifecycle
- **Auto-Ingest** — Indexes project files on startup (git repos only)
- **TUI Status Bar** — Live spinner, progress, and completion indicators
- **Content-Hash Dedup** — Skips unchanged files automatically

## Installation
## Quick Start

After installation, the brain auto-ingests your project on startup (git repos only). You can also:

```bash
# In opencode
/brain ingest .           # Index current directory
/brain search "function"  # Search indexed code
```

## Tools

| Tool | Description |
|------|-------------|
| `brain_search` | Unified FTS5+vec0 hybrid search (semantic/recall); exact strings/paths/symbols use grep/glob/LSP. Compact results with source+freshness, detail on demand. |
| `brain_ingest` | Index files/directories with content-hash dedup |
| `brain_reindex` | Rebuild vec0 vector index from chunks |
| `brain_memory` | CRUD for memories — add, search, list, forget, diary, get |
| `brain_kb_add` | Add/update knowledge entries (draft by default) |
| `brain_kb_get` | Get knowledge entry + occurrences + revisions |
| `brain_kb_record` | Record occurrence outcome (fixed, failed, workaround, observed) |
| `brain_kb_review` | Update review state (draft → reviewed → accepted) |
| `brain_kb_search` | FTS5 search knowledge entries |
| `brain_kb_stats` | Knowledge store statistics |

## Configuration

| Env Var | Default | Description |
|---------|---------|-------------|
| `BRAIN_AUTO_INGEST` | `true` | Auto-index after startup completes (git repos only) |
| `BRAIN_INGEST_DELAY_MS` | `5000` | Grace delay after the startup event before the deferred auto-ingest starts (ms); `0` starts immediately afterwards |
| `BRAIN_DEBUG` | unset | Enable debug logging to stderr |
| `BRAIN_HOME` | `~/.local/share/four-opencode-brain` | Database directory (brain.db lives here) |
| `BRAIN_FILE_TIME_BUDGET_MS` | `2000` | Per-file ingest CPU budget (ms); over-budget files are skipped with a warning |

## Requirements

- **Bun** ≥ 1.0
- **opencode** with plugin support
- **vec0** SQLite extension — ships with the `sqlite-vec` npm package (platform
  package chosen by `os`/`cpu`: linux-x64, linux-arm64, darwin-x64, darwin-arm64,
  win32-x64; no vendored binary in `dist/`). On macOS, Bun links Apple's SQLite
  with extension loading disabled, so the plugin switches to Homebrew's
  libsqlite3 when present. If vec0 cannot be loaded (unsupported platform,
  missing package, macOS without Homebrew SQLite), hybrid search degrades to
  non-vector search (FTS5 plus a SQL LIKE chunk fallback) — nothing fails.
- **Only Linux is verified.** CI runs `ubuntu-latest` and that is the only
  platform these tests execute on. The macOS dylib switch is implemented but
  **untested** — there is no macOS machine and no macOS CI runner behind this
  project, so the candidate resolution is best-effort. If it does not resolve on
  a given Mac, search falls back to FTS5 and nothing breaks, but no verified
  macOS support is claimed.

### Real embeddings (`BRAIN_EMBED_ENABLE=1`)

Only for an install from a source checkout or a git dependency: the `prepare` hook lays out the
`node-llama-cpp` files there. A packed registry install runs no such hook, and Bun does not run
`postinstall` of dependencies; if the model cannot start, the log says so and hash-based
embeddings are used.

## Architecture

```
src/
├── ingest/       File walker, chunker, embed, symbol extraction
├── search/       FTS5 + vec0 hybrid search with RRF fusion
├── memory/       Session/project-scoped notes (SQLite)
├── knowledge/    Problem-centric entries (confidence + review)
├── hooks/        System prompt + auto-capture triggers
├── embed/        Vec0 extension loader + embedding pipeline
├── status.ts     Unified status bar + toast updates
├── tui.tsx       SolidJS status bar component (theme-aware)
└── shared.ts     Shared constants
```

## License

Apache-2.0 © [Four Bytes / Four Flames GmbH & Co. KG](https://fourbytes.de)

Third-party attributions: see [NOTICE](NOTICE).

---

> If this plugin saves you tokens, consider leaving a ⭐ on [GitHub](https://github.com/four-bytes/four-opencode-brain).
