# Changelog

## v1.13.0 (2026-12-10)

### Changed

- The status shows in two rows in the sidebar (#292). Busy, warn and error: row 1 shows the symbol, a bold **Brain** label and, flush right, the count and progress bar; row 2 shows the detail at full width. A long detail no longer pushes the bar onto a second line. Idle: one row, **Brain** 🧠 `<version>`. The home panel is centred. The switching lives in `@four-bytes/opencode-plugin-lib` 0.17.0 (`label`, `labelColor`, `idleText`), so `src/tui.tsx` keeps no reactive state of its own and still passes the #262 guards.
- `@four-bytes/opencode-plugin-lib` v0.16.0 → v0.17.0.

### Added

- At session start brain logs a `plugin.status` debug event (#292): state, summary, version, progress if any and DB size in MB.

## v1.12.3 (2026-12-02)

### Security

- The `solid-js` dependency range is now bounded below: `>=1.9.0` → `^1.9.13` (#287). The open range intersected the vulnerable `<1.9.4` window of GHSA-3qxh-p7jc-5xh6 / CVE-2025-27109 (high, CWE-79, SSR inline-fragment escaping) and is why Dependabot alert 1 fires, even though `bun.lock` already resolved 1.9.13. The package is never imported (`grep -rn "solid-js" src/` → 0), never bundled (`assertNoPlainSolidImports` rejects plain Solid imports in `dist/`; the built bundles contain 0 hits), has no HTML sink (no `renderToString`, `innerHTML` or `solid-js/web`), and the Solid instance actually executed is the host's `opentui:runtime-module:solid-js` — so nothing was exploitable. Narrowing the range removes the false positive and blocks a future downgrade into the vulnerable versions; `^1.9.13` still satisfies `@opentui/solid`'s `^1.9.12` peer. The `@opentui/*` peers, `overrides` and the dependency itself are unchanged.

## v1.12.2 (2026-12-02)

### Fixed

- The published tarball now contains the built plugin (#278). `package.json` had no `files` field and no `.npmignore`, so npm used `.gitignore` as the packlist and dropped `dist/` — while `main` points at `./dist/four-opencode-brain.js`, `npm pack` shipped 89 files and not one of them `dist/`. The new `files` array (`dist/`, `README.md`, `NOTICE`, `LICENSE`) pins the package contents instead of inferring them: `src/`, `test/`, `scripts/`, `.github/` and the tooling configs no longer ship, and the build output (server bundle, TUI bundle, `.d.ts` files, Tree-sitter WASM) always does.
- `prepublishOnly` runs `bun run build`, so a publish can no longer ship a stale or missing `dist/`. The rebuild hook for clone installs moved from `postinstall` to `prepare`: `prepare` runs where the source tree exists (`npm`/`bun install` in the repo, `git:` dependencies) and never for consumers of a packed tarball, whereas `postinstall` ran on every consumer install in a package that now ships `dist/` and no `scripts/` — a guaranteed `Module not found "scripts/build.ts"`, exit 1.

### Tests

- `test/build-guard.test.ts` pins the entry-declaration guard: an accept case with external imports only, eight relative-reference shapes (`import … from`, `export … from`, `export * from`, `export type { } from`, `import("./x").T`, `typeof import("./x")`, `declare module "./x"`, `/// <reference path>`), and the shipped `dist/four-opencode-brain.d.ts` itself. 408 tests (was 405).
- The `brain-cli` bin is a real command again (#278). It pointed at `src/cli.ts`; npm force-includes a bin target but none of its imports, so the installed command died on its first line while `files` kept the rest of `src/` out of the tarball. `src/cli.ts` is now a second `Bun.build` entrypoint emitting `dist/cli.js` (same `target: bun`, same `sqlite-vec` externals, version `define` and minification as the server bundle), the build re-attaches the `#!/usr/bin/env bun` shebang when the bundler drops it, and `bin.brain-cli` points at `dist/cli.js`. `brain-cli --help` and `brain-cli stats` were run from an extracted `npm pack` tarball against a throwaway `BRAIN_HOME`. The CLI's own usage text and error hints name `brain-cli` instead of the repo-only `bun run src/cli.ts` path, which does not exist in an installed package.
- `exports.*.types` no longer names a file nobody builds (#278). `./dist/four-opencode-brain.d.ts` was declared but never emitted — only the TUI and `shared` declarations existed — so every consumer's `types` resolution dead-ended. The build now runs `tsc --emitDeclarationOnly` into `.cache/types` and promotes the entry declaration to `dist/four-opencode-brain.d.ts`, refusing to finish if that declaration grows any relative reference — import, re-export or inline `import()` type — into a module that does not ship.

### Notes

- `dist/` remains in `.gitignore` — it stays untracked in git and is published only through `files`. `git check-ignore dist` still reports it ignored while `npm pack --dry-run` lists it. The two are independent mechanisms and the build discipline in `AGENTS.md` now says so.
- Root cause of the drop: the `.gitignore` entry `dist/` was never countermanded. npm re-includes `main` via a synthetic `!/${main}` rule, but `main`'s `./` prefix turns that into `!/./dist/...`, which matches no path — the sibling plugins with a bare `dist/...` `main` escaped the defect by that accident alone. An explicit `files` array removes the inference entirely.
- The tarball is now 17 files / 803.8 kB packed (6.3 MB unpacked): the plugin bundle, the CLI bundle, both TUI files, the three declarations, the six Tree-sitter WASM grammars and the three legal/docs files. Every path named in `main`, `bin`, `exports.*.import` and `exports.*.types` was checked against an extracted tarball — all present. The size is the Tree-sitter grammars (~5.5 MB unpacked) that `src/ingest/symbolExtractor.ts` resolves from `import.meta.dir`, i.e. from `dist/`, at runtime.

## v1.12.1 (2026-12-02)

### Fixed

- The bold `Brain` label in the sidebar identity row renders in the host theme's text colour again (#283). The V2 port (#282) dropped the `fg` token, so under a V1 host the label fell back to the renderer default instead of `api.theme.current.text`. `BrainStatusHost` now carries `text: string | RGBA` — V1 fills it from `api.theme.current.text`, V2 from `context.theme.text.base` — and `SidebarSlot` applies it to the label on both paths.
- The V2 `setup` cleanup is idempotent (#283): a `released` flag makes a second invocation a no-op instead of re-releasing both slot claims.

### Tests

- `test/tui-render.test.ts`: the V1 slot-name test and the V2 claim test are merged into one `cross-host slot isolation` block asserting each host sees only its own vocabulary (`sidebar_content`/`home_bottom` + `order: 60` vs. `sidebar.content`/`home.footer`). New tests pin the label colour on both hosts and assert cleanup called twice releases nothing twice. 405 tests (was 401).

## v1.12.0 (2026-12-02)

### Added

- The TUI part now loads in **OpenCode V2 and V1 from one default export** (#281), the same dual shape the server entry already uses. V2 (`@opencode/plugin` 2.4.3) gets `Plugin.define({ id, setup })`: `setup()` claims `sidebar.content` and `home.footer` through `context.ui.slot({ append, render })` and returns a cleanup that releases both claims. V1 keeps the unchanged `tui` export with `api.slots.register` and the V1 slot names `sidebar_content` / `home_bottom`. Before this, the V2 host rejected the module with `Invalid V2 TUI plugin module: <target>` because its validator requires `id` + a `setup` function on the default export.

### Changed

- One component body serves both hosts. `HomeStatus`, `SidebarStatus` and `SidebarSlot` now take a normalised `BrainStatusHost` (`{ theme, renderer?, sessionID? }`) instead of `TuiPluginApi`; `hostFromV1(api)` adapts `api.theme.current` + `api.renderer`, while V2 passes `context.theme` + `context.renderer`. The plugin-lib status bridge, `StatusPanel`/`StatusLine` and the bus wiring are otherwise unchanged. The adapter also carries the V2 `sidebar.content` `sessionID`, reserved for session-scoped status.
- `@four-bytes/opencode-plugin-lib` v0.13.0 → **v0.15.1**: `statusThemeFromOpencode` now resolves the nested V2 `ResolvedTheme` tokens itself (`text.feedback.<kind>.base`, `text.muted`, `border.base`, `hue.accent[500]` after the flat V1 names), so this plugin passes `context.theme` through instead of mapping colours by hand. `@opentui/core` / `@opentui/solid` moved to `>=0.8.0` (2.4.3 peer range) and `solid-js` to `>=1.9.0`.
- `home.footer` is the V2 home counterpart of the V1 `home_bottom` slot: V2 publishes no home body slot, so the additive claim lands in the footer (`append`, like go-meter's sidebar row).

### Notes

- Verified in an isolated V2 host (`opencode 2.4.3` standalone, own `XDG_*` homes, pty capture, only brain configured): no `Invalid V2 TUI plugin module`, no `No renderer found`, no crash toast. The sidebar paints the `Brain 🧠 1.12.0` identity row and the live status line (`⚠ brain: index stale 7/10`) from the plugin-lib bus. Brain's own steady state is `ok`, and `StatusLine` hides `ok` by design, so the line appears only for `busy`/`warn`/`error` exactly as in V1.
- In that build the `home.footer` claim is accepted (registered without error) but the home route lays out no footer region: probes claiming `app`, `home.footer` and `home.footer.status` render nothing on home while `app` does render on the session route. That is a property of this host's home layout, not of the claim.

## v1.11.0 (2026-12-02)

### Changed

- The vec0 extension now ships with the `sqlite-vec` npm package instead of a vendored binary. `sqlite-vec` is a normal dependency, its platform package (`sqlite-vec-<os>-<arch>`, os/cpu selected) is resolved at runtime, and `Bun.build` keeps it `external` so nothing is inlined. `src/embed/extensionLoader.ts` resolves the package path first and keeps the old three-path `dist/extensions/...` filesystem loop as the fallback, so a clone-and-build still works; `loadVec0(db)` still never throws (false + `getVec0Error()`), with the per-handle `WeakSet` and `anyLoaded` flag unchanged (#276). An existing-but-unloadable candidate (corrupt file, wrong ABI) no longer stops resolution: every existing candidate is tried in order, and `getVec0Error()` records only the last attempt's error.
- `scripts/build-vec.sh` no longer downloads or extracts vec0 (no GitHub release URL, no platform matrix, no tarball cache) and is now WASM-only: it copies the Tree-sitter grammars into `dist/`. Filename kept, header renamed accordingly.

### Fixed

- vec0 now loads on macOS (#277). Bun links Apple's SQLite there, where extension loading is disabled; `openDatabase()` calls the new `ensureExtensionCapableSqlite()` (`src/embed/customSqlite.ts`) before the first `new Database()`, which tries `Database.setCustomSQLite()` against the Homebrew arm64/x64 dylibs. `/usr/lib/libsqlite3.dylib` is deliberately excluded: Apple's build uses `SQLITE_OMIT_LOAD_EXTENSION`, yet `setCustomSQLite()` accepts it and returns true, which would fake success while `loadExtension` still fails. Idempotent, no-op on linux/win32; when no candidate exists or the call fails it logs `vec0 unavailable on macOS: no libsqlite3 with extension loading` and the existing FTS fallback applies.

### Known gaps

- **The macOS path is implemented but untested.** There is no macOS machine and no macOS CI runner for this project (CI is `ubuntu-latest` only), so candidate resolution is best-effort and the Darwin branch has never executed in a test. If it fails on a given Mac, search degrades to FTS5 as described above. Do not read this entry as verified macOS support.

### Tests

- `test/embed.test.ts` loads vec0 from the installed npm package (asserting the package path is candidate #1), and covers the graceful path: a missing/unresolvable extension returns `false` without throwing. The macOS shim is asserted to be a no-op off Darwin, and the candidate list is asserted to be Homebrew-only (a plain array check that runs on any platform). That is the limit of the macOS coverage: the Darwin branch itself never executes in these tests.

## v1.10.1 (2026-12-02)

### Fixed

- The TUI no longer freezes after a re-mount. Brain mounts the shared plugin-lib `StatusPanel`/`StatusLine` through one registry-shared own-status bridge: both components ask the registry for `{ plugin: "brain" }`, which returns the same instance, so home and sidebar share one store, one bus connection and one signal (#262). The sidebar keeps the `🧠 <version>` identity header (`SidebarSlot`). Five root causes are addressed: brain subscribes to its own `status/plugin/brain` channel (never the wildcard); both components use the registry-shared bridge; brain never calls `requestRender` itself; plugin-lib v0.13.0 keeps stable rows and throttles progress to ≤ 10/s; and there is one bus with no `useServiceBus` fallback churn.
- The TUI resolves Solid only through the opencode host runtime. The build now fails (`scripts/check-tui-runtime.ts`, comment-aware scan) if any shipped `dist` module imports plain `solid-js`, which would create a second reactive runtime (plugin-lib #79).
- Tests cover the wiring against the REAL shared bridge: `requestRender` coalescing is measured on `createSharedSlotStatusBridge` (one connect, no synchronous render per message, a 1000-message burst stays bounded with one stable row and the trailing value kept) and foreign-plugin statuses are ignored. A user-run `scripts/live-check-262.sh` reproduces the scenario with a fully sanitized throwaway HOME/XDG env (`env -i`) that never touches the real config.

## v1.10.0 (2026-11-30)

### Added

- The server part now loads in **OpenCode V2 and V1 from one default export** (#268). `setup()` registers the same ten brain tools through `ctx.tool.transform` (names, descriptions and JSON Schemas identical to the V1 `tool()` map), maps `experimental.chat.system.transform` onto `ctx.session.hook("context")`, `chat.message` onto `ctx.session.hook("prompt")`, the `event` hook onto `ctx.event.subscribe({ signal })`, and `dispose` onto the cleanup function returned by `setup`. The V2 `event` stream reads session messages through `ctx.session.context({ sessionID })` instead of the V1 REST client.
- `src/tools.ts` holds the shared tool definitions; `src/v2-adapter.ts` converts the V1 zod args to JSON Schema and normalises results to `{ content }`. `bun add @opencode/plugin@2.4.3` (bundled: only the identity `define`).

### Changed

- `src/logger.ts` gained `setLogSink()`: the V2 setup installs a console sink because V2 has no `client.app.log`. The debug gate, throttle and `silent` suppression still apply, so V1-protected chatter stays quiet.
- `src/status.ts` `initStatus()` accepts `null`: V2 has no `client.tui`, so status still goes over the plugin-lib bus but toasts/toast status stay V1-only.
- `package.json` gained a `main` entry so directory-path plugin loading resolves the same as the sibling plugins.

### Known gaps (V2)

- `chat.message`'s synthetic `[Memory stored]` acknowledgement part cannot be appended in V2; the memory is still captured, but the model receives no hint message.
- V2 tool contexts expose `progress()` (Effect-based) instead of `metadata()`; brain's titles/metadata are no-ops there.
- The TUI part (`src/tui.tsx`) is unchanged and remains V1-only.

## v1.9.1 (2026-11-30)

### Changed

- The version shows once: the status summary is `ready` instead of `v<version> ready`, because the row already reads `🧠 <version>`. The version travels in the plugin-lib `version` field of every published status, so `StatusPanel` can show it (#266).
- The progress bar follows the opencode theme via plugin-lib v0.13.0 `statusThemeFromOpencode`: fill = `info` (busy), track = `backgroundElement`, label black/white by contrast. The fixed `#aaa` / `#000` are gone (#266).
- Bumped `@four-bytes/opencode-plugin-lib` to v0.13.0.

## v1.9.0 (2026-11-29)

### Changed

- Auto-ingest no longer starts during plugin init. It is deferred until startup is complete (first `server.connected` / `session.created` / `session.idle` or `tui.*` event) plus `BRAIN_INGEST_DELAY_MS` (default 5000 ms), so server/TUI startup and the first API responses no longer compete with indexing. Status sequence is `scheduled` → `busy` (with progress) → `ok`/`warn`/`error`; a process-wide run guard prevents a second ingest after a reload. `BRAIN_AUTO_INGEST=false` still disables it (#258).

## v1.8.24 (2026-11-29)

### Fixed

- The TUI status row shows `🧠 <version>` from its first frame, independent of any status publish. The `package.json` version is injected as a build-time constant (`__BRAIN_BUILD_VERSION__`) into both bundles — through Bun's `define` on the server and a prelude in `dist/shared.js` for the TUI. Server and row read the same `VERSION` from `src/shared.ts`, so neither reads `package.json` at runtime and a missed or retained init publish can no longer leave the version blank (#255).
- Publishes that arrive after dispose are dropped, so a fire-and-forget auto-ingest cannot recreate the row, and `dispose` awaits the clear.

## v1.8.23 (2026-11-28)

### Changed

- Bumped `@four-bytes/opencode-plugin-lib` to v0.12.0. Brain reports its state through `reportStatus` — ingest progress travels as the `progress` field, failures as `warn`/`error`. The TUI is restored to the pre-PR live status row: renderer-owned Solid signals read inside JSX, a single `ProgressBar`/`Spinner` render site and the `connecting…` placeholder, fed from the shared channel `status/plugin/brain`. No plugin-lib `StatusPanel`/`StatusLine` is mounted (#255).

### Fixed

- The TUI status row no longer starts in a permanent `connecting…` state after a restart: the row is fed from the shared channel `status/plugin/brain` and repaints through the host renderer on every update.
- Status replay is deduped: a replayed snapshot with an unchanged payload no longer re-publishes, so an unchanged status cannot trigger a render. A successful clear resets the dedupe so the next identical status publishes again.
- The TUI does not mount the plugin-lib `StatusPanel`/`StatusLine`: on opencode 1.19.6 their `onMount` guard claim re-triggered the slot render and mounted the panel more than 10,000 times in under a second, freezing the TUI (reproduced with instrumentation). Brain keeps the shared `useServiceBus` subscription but holds the row state in its own Solid signals.
- Rendering is read-only: the TUI never publishes a status. The report path stays in `src/status.ts` and is deduped against the last snapshot.

### Removed

- Brain's own HTTP status server and its `status-port-<hash>.json` discovery file are gone. Status now travels only over the shared plugin-lib channel `status/plugin/brain`; anyone who polled the old endpoint or read the port file must switch (#255).

## v1.8.22 (2026-11-28)

### Changed

- `brain_search` returns task-dependent retrieval guidance and compact results (#233, #256).

## v1.8.21 (2026-11-28)

### Fixed

- TUI status bar rendered a duplicate `ProgressBar` in the non-centered `sidebar` variant. Both variants now mount the bar through the single shared `StatusProgress` helper, each behind its own `showProgress()` guard (#133, #254).

## v1.8.20 (2026-11-28)

### Changed

- `src/logger.ts` log throttle now uses `createThrottle` from `@four-bytes/opencode-plugin-lib` v0.11.0 instead of a local `Map`; behaviour unchanged (60 s per key) (#252).

## v1.0.0 (2026-06-06)

Phase 5: Polish & Release

### E9: Developer Experience

- **CLI Runner** (`src/cli.ts`): Standalone CLI for ingest, search, memory, stats, kb operations. Run with `bun run src/cli.ts <command> [args]`. Uses the same function calls as the plugin.
- **Configuration System** (`src/config.ts`): Structured config from env vars (`BRAIN_HOME`, `BRAIN_AUTO_INGEST`, `BRAIN_DEBUG`, `BRAIN_MAX_FILE_SIZE_MB`, `BRAIN_CHUNK_MAX_TOKENS`) with validation and defaults. Singleton `getConfig()` export.
- **Updated documentation**: HISTORY.md and README.md now accurately reflect all tools and architecture.

### E10: Release

- **Token Budget Audit**: Measured all 10 tool descriptions + system prompt = ~262 tokens (well under 400 budget). No trimming needed.
- **Error Message Quality**: All tool handlers now have catch blocks producing actionable JSON error messages (not raw stack traces). `kbRecord` improved error messages with context.
- **Version 1.0.0**: Final build. All 247 tests passing.

## v0.3.5 (2026-06-06)

Phase 4: Search & Discovery

### E7: Search Enhancement

- **FTS5 Hybrid Search** (`src/search/unified.ts`): Weighted RRF fusion with FTS5 + vec0 vector search. Configurable weights based on embedding availability (real vs. pseudo-embeddings).
- **Query Parser** (`src/search/queryParser.ts`): Structured filter parsing from query strings (`language:ts path:src/`). Validated filter keys and values, rejecting unknown keys.
- **FTS5 Sanitizer** (`src/search/ftsSanitizer.ts`): Safe query sanitization for FTS5 MATCH, stripping reserved words and special characters.
- **Symbol Search** (`src/search/unified.ts`): FTS5 search on global symbol store. Search by name, qualified_name, kind, project.
- **FTS5 content-sync triggers**: All three content types (documents, memories, knowledge entries) auto-sync to FTS5 virtual tables on INSERT/UPDATE/DELETE.

### E8: Knowledge Store

- **Confidence Auto-Bump**: Fixed outcomes auto-bump confidence by +0.1 (capped at 0.9). 5+ fixed outcomes auto-promote to "accepted".
- **Occurrence Tracking** (`knowledge_occurrences` table): Record outcomes (fixed, failed, workaround, observed) with project/repo/issue/commit references.
- **Revision History** (`knowledge_revisions` table): Track all field changes with confidence and review state at time of change.
- **REGATE Lifecycle** (`src/knowledge/store.ts`): Validated state machine for draft→reviewed→accepted→rejected with terminal state enforcement.
- **Separate tool per KB operation**: brain_kb_get, brain_kb_add, brain_kb_record, brain_kb_review, brain_kb_search, brain_kb_stats.

## v0.2.4 (2026-06-06)

- Moved personal dev references to AGENTS.local.md
- Replaced vec0 compilation with prebuilt binary download from GitHub Releases

## v0.2.3 (2026-06-05)

- Auto-capture hooks trigger on session idle
- /brain slash commands (ingest, search, reindex, memory, kb-*)

## v0.2.2 (2026-06-05)

- Knowledge store with confidence gating
- REGATE review lifecycle

## v0.2.1 (2026-06-05)

- Per-session LRU cache (embeddings, search, chunks, hashes)
- Content-hash dedup in ingest pipeline

## v0.2.0 (2026-06-05)

- Unified brain: three engines (search, memory, knowledge)
- FTS5 full-text search integration

## v0.1.0 (2026-06-05)

- Initial plugin skeleton
- SQLite schema and basic engine structure
