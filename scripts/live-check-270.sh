#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# live-check-270.sh — PR #270 smoke check: V1 contract + optional live V2 run.
#
# What it checks:
#   - the built dist still exposes the V1 contract: default export id
#     "four-opencode-brain", a `server` function, exactly ten brain_* tools and
#     the four V1 hooks (experimental.chat.system.transform, chat.message,
#     event, dispose).
#   - prints a short "V1 look-for" checklist for a manual pass.
#   - with --live: launches opencode against the worktree build inside an
#     isolated HOME / XDG_CONFIG_HOME / XDG_DATA_HOME under a temp dir.
#
# This script never writes to the opencode config or any personal configuration. The
# contract check runs with HOME pointed at a temp dir so nothing the plugin
# installs (e.g. slash commands) lands in the real user config. The default
# (no flag) never launches opencode and touches no user config.
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DIST="$ROOT/dist/four-opencode-brain.js"
EXPECTED_BRANCH="feat/268-v2-dual"

TMP_DIRS=()
cleanup() {
  for dir in "${TMP_DIRS[@]:-}"; do
    [ -n "$dir" ] && rm -rf "$dir"
  done
}
trap cleanup EXIT

# ---- Preflight ------------------------------------------------------------
BRANCH="$(git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
if [ "$BRANCH" != "$EXPECTED_BRANCH" ]; then
  echo "WARN: on branch '$BRANCH', expected '$EXPECTED_BRANCH'" >&2
fi
if [ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null)" ]; then
  echo "WARN: working tree is not clean" >&2
fi

echo "HEAD: $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"

if [ ! -f "$DIST" ]; then
  echo "ERROR: $DIST is missing — run: bun run build" >&2
  exit 1
fi
if find "$ROOT/src" -type f -newer "$DIST" -print -quit 2>/dev/null | grep -q .; then
  echo "ERROR: dist is older than src — run: bun run build" >&2
  exit 1
fi
echo "dist: $DIST (newer than src)"

# ---- V1 contract check (built dist, isolated HOME/BRAIN_HOME) -------------
CONTRACT_TMP="$(mktemp -d)"
TMP_DIRS+=("$CONTRACT_TMP")
mkdir -p "$CONTRACT_TMP/home" "$CONTRACT_TMP/brain"

HOME="$CONTRACT_TMP/home" \
BRAIN_HOME="$CONTRACT_TMP/brain" \
BRAIN_AUTO_INGEST=false \
BRAIN_DIST="$DIST" \
bun -e '
(async () => {
  const fail = (msg) => { console.error("FAIL: " + msg); process.exit(1); };
  const assert = (cond, msg) => { if (!cond) fail(msg); };

  const mod = await import(process.env.BRAIN_DIST);
  const plugin = mod.default;
  assert(plugin && typeof plugin === "object", "default export is an object");
  assert(plugin.id === "four-opencode-brain", "default export id === four-opencode-brain");
  assert(typeof plugin.server === "function", "default export.server is a function");

  const cwd = process.cwd();
  const hooks = await plugin.server({
    client: {},
    project: { worktree: cwd },
    directory: cwd,
    worktree: cwd,
  });
  assert(hooks && typeof hooks === "object", "server() returns a hooks object");

  const names = Object.keys(hooks.tool ?? {}).sort();
  const expected = [
    "brain_ingest",
    "brain_search",
    "brain_reindex",
    "brain_memory",
    "brain_kb_add",
    "brain_kb_get",
    "brain_kb_record",
    "brain_kb_review",
    "brain_kb_search",
    "brain_kb_stats",
  ].sort();
  assert(names.length === 10, "exactly ten brain_* tools (got " + names.length + ")");
  assert(JSON.stringify(names) === JSON.stringify(expected), "brain_* tool names match: " + names.join(", "));

  for (const hook of ["experimental.chat.system.transform", "chat.message", "event", "dispose"]) {
    assert(typeof hooks[hook] === "function", "hook present: " + hook);
  }

  if (typeof hooks.dispose === "function") await hooks.dispose({});
  console.log("V1 contract OK: " + names.length + " tools, 4 hooks");
})().catch((err) => { console.error(err); process.exit(1); });
'

# ---- V1 manual look-for checklist ----------------------------------------
cat <<'CHECKLIST'

V1 look-for (manual):
  [ ] brain status row shows up (plugin-lib status)
  [ ] exactly ten brain_* tools are listed
  [ ] /brain commands are available
  [ ] memory auto-capture works on a "remember this:" prompt
  [ ] no extra console noise in the terminal UI
CHECKLIST

# ---- Optional live run (isolated config) ---------------------------------
case "${1:-}" in
  "")
    echo
    echo "Default mode: skipped the live run. Pass --live to launch opencode in an isolated config."
    ;;
  --live)
    LIVE_TMP="$(mktemp -d)"
    TMP_DIRS+=("$LIVE_TMP")

    XDG_CONFIG_HOME="$LIVE_TMP/config"
    XDG_DATA_HOME="$LIVE_TMP/data"
    LIVE_HOME="$LIVE_TMP/home"
    mkdir -p "$XDG_CONFIG_HOME/opencode" "$XDG_DATA_HOME" "$LIVE_HOME" "$LIVE_TMP/brain"

    RESOLVED_CONFIG="$(cd "$XDG_CONFIG_HOME" && pwd -P)"
    case "$RESOLVED_CONFIG" in
      "$HOME/.config"|"$HOME/.config"/*)
        echo "Refusing: XDG_CONFIG_HOME resolves under ~/.config ($RESOLVED_CONFIG)" >&2
        exit 1
        ;;
    esac

    cat > "$XDG_CONFIG_HOME/opencode/opencode.json" <<JSON
{
  "plugin": ["$DIST"]
}
JSON

    echo
    echo "Live run: isolated HOME=$LIVE_HOME and XDG_CONFIG_HOME=$XDG_CONFIG_HOME / XDG_DATA_HOME=$XDG_DATA_HOME."
    echo "Provider sign-in/models are NOT configured there — this is a plugin-load/status/tools check, not a full prompt run."
    echo "Launching opencode (Ctrl+C to exit)…"
    (
      cd "$LIVE_TMP"
      HOME="$LIVE_HOME" \
      XDG_CONFIG_HOME="$XDG_CONFIG_HOME" \
      XDG_DATA_HOME="$XDG_DATA_HOME" \
      BRAIN_HOME="$LIVE_TMP/brain" \
      opencode
    )
    ;;
  *)
    echo "Unknown argument: $1 (expected --live)" >&2
    exit 2
    ;;
esac
