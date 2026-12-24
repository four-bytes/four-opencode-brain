#!/usr/bin/env bash
# Issue #262 live check — run by the USER, not by an agent.
# No live TUI check is performed in CI or in dev by this script.
#
# Drives a real opencode TUI in a private tmux server against a synthetic,
# throwaway config and project. It NEVER reads, copies or writes the real
# opencode config or any personal configuration: the child runs with `env -i` and a
# throwaway HOME plus throwaway XDG dirs.
set -euo pipefail

WT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DURATION="${DURATION:-360}"
TICK="${TICK:-30}"
OPENCODE_BIN="${OPENCODE_BIN:-opencode}"
READY_TIMEOUT="${READY_TIMEOUT:-60}"

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

for bin in tmux git sha256sum pgrep; do
  command -v "$bin" >/dev/null 2>&1 || die "missing required tool: $bin"
done
command -v "$OPENCODE_BIN" >/dev/null 2>&1 || die "missing opencode binary: $OPENCODE_BIN (set OPENCODE_BIN)"

TMP="$(mktemp -d)"
SESSION="brain262-$$"
TMUX=(tmux -L "$SESSION")

cleanup() {
  "${TMUX[@]}" kill-server 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

# Throwaway HOME/XDG tree only — a fresh directory, no copy of any user config.
mkdir -p "$TMP/home" "$TMP/config/opencode" "$TMP/data" "$TMP/cache" "$TMP/state" "$TMP/brain"
cat > "$TMP/config/opencode/opencode.json" <<JSON
{"\$schema":"https://opencode.ai/config.json","plugin":["$WT"]}
JSON

# Fresh git project with ~1500 tiny .ts files → a multi-second ingest.
PROJECT="$TMP/project"
mkdir -p "$PROJECT/src"
git -C "$PROJECT" init -q
git -C "$PROJECT" config user.email check@example.invalid
git -C "$PROJECT" config user.name check
for i in $(seq 1 1500); do
  printf 'export const v%s = %s;\n' "$i" "$i" > "$PROJECT/src/file$i.ts"
done
git -C "$PROJECT" add -A
git -C "$PROJECT" commit -qm init

# Build first if the TUI bundle is missing.
if [ ! -f "$WT/dist/four-opencode-brain-tui.jsx" ]; then
  ( cd "$WT" && bun run build )
fi

# Private tmux server, 150x45, running opencode in the throwaway project with a
# fully sanitized child environment (`env -i`): inherited OPENCODE_* and the real
# HOME/XDG dirs cannot leak in.
"${TMUX[@]}" new-session -d -s main -x 150 -y 45 -c "$PROJECT" \
  env -i HOME="$TMP/home" USER="${USER:-$(id -un)}" SHELL="${SHELL:-/bin/sh}" \
    XDG_CONFIG_HOME="$TMP/config" XDG_DATA_HOME="$TMP/data" \
    XDG_CACHE_HOME="$TMP/cache" XDG_STATE_HOME="$TMP/state" TMPDIR="$TMP" \
    TERM=xterm-256color LANG="${LANG:-C.UTF-8}" PATH="$PATH" \
    BRAIN_HOME="$TMP/brain" BRAIN_AUTO_INGEST=true BRAIN_INGEST_DELAY_MS=200 \
    "$OPENCODE_BIN"

capture() { "${TMUX[@]}" capture-pane -p -t main; }
hash_of() { sha256sum | cut -d' ' -f1; }
content_hash() { "${TMUX[@]}" capture-pane -p -t main | head -n -5 | sha256sum | cut -d' ' -f1; }

# Readiness poll instead of a fixed sleep: wait until the pane is non-empty and
# shows opencode/brain, up to READY_TIMEOUT seconds.
ready=0
for _ in $(seq 1 "$READY_TIMEOUT"); do
  screen="$(capture 2>/dev/null || true)"
  if [ -n "$screen" ] && printf '%s' "$screen" | grep -qiE 'opencode|brain'; then
    ready=1
    break
  fi
  sleep 1
done
[ "$ready" -eq 1 ] || die "opencode TUI did not become ready within ${READY_TIMEOUT}s"

PANE_PID="$("${TMUX[@]}" display-message -p -t main '#{pane_pid}')"

# PID discovery: only within the private pane tree. Never `pgrep -f`, which
# could match an unrelated opencode process on the host.
opencode_comm() {
  case "$(ps -o comm= -p "$1" 2>/dev/null | tr -d ' ' || true)" in
    *opencode*) return 0 ;;
  esac
  return 1
}

walk_pane_tree() {
  local pid="$1" child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    if opencode_comm "$child"; then
      printf '%s\n' "$child"
      return 0
    fi
    if walk_pane_tree "$child"; then
      return 0
    fi
  done
  return 1
}

OC_PID=""
if opencode_comm "$PANE_PID"; then
  OC_PID="$PANE_PID"
else
  OC_PID="$(walk_pane_tree "$PANE_PID" || true)"
fi
if [ -z "$OC_PID" ]; then
  echo "WARN: could not find the opencode pid in the pane tree; CPU sampling is skipped"
fi

checks=0
repaints=0
content_changes=0
active_checks=0
max_cpu=0
brain_lines=0
frozen=0
consecutive_same=0
elapsed=0

while [ "$elapsed" -lt "$DURATION" ]; do
  content_before="$(content_hash)"
  before="$(capture | hash_of)"
  "${TMUX[@]}" send-keys -t main -l 'z'
  sleep 0.4
  mid="$(capture | hash_of)"
  "${TMUX[@]}" send-keys -t main BSpace
  sleep 0.4
  after="$(capture | hash_of)"
  content_after="$(content_hash)"
  progress="$("${TMUX[@]}" capture-pane -p -t main | grep -Eo '[0-9]+/[0-9]+' | head -1 || true)"
  checks=$((checks + 1))

  # Input-echo repaint counter (unchanged).
  if [ "$mid" != "$before" ] || [ "$after" != "$mid" ]; then
    repaints=$((repaints + 1))
  fi

  # Content-region freeze signal: only meaningful while a progress line is
  # visible. An idle/static screen must not count as frozen.
  if [ -n "$progress" ]; then
    active_checks=$((active_checks + 1))
    if [ "$content_before" != "$content_after" ]; then
      content_changes=$((content_changes + 1))
    fi
  fi
  if [ -n "$progress" ] && [ "$content_before" = "$content_after" ]; then
    consecutive_same=$((consecutive_same + 1))
  else
    consecutive_same=0
  fi

  brain_lines="$(capture | grep -c brain || true)"

  if [ -n "$OC_PID" ]; then
    cpu="$(ps -o pcpu= -p "$OC_PID" 2>/dev/null | tr -d ' ' || true)"
    if [ -n "$cpu" ]; then
      max_cpu="$(awk -v a="$max_cpu" -v b="$cpu" 'BEGIN { print (b > a) ? b : a }')"
    fi
  fi

  if [ "$consecutive_same" -ge 3 ]; then
    frozen=1
    echo "FROZEN: progress line visible but the content pane did not repaint for 3 consecutive checks; last screen:"
    capture
    break
  fi

  sleep "$TICK"
  elapsed=$((elapsed + TICK))
done

echo
echo "=== brain #262 live check summary ==="
echo "checks:        $checks"
echo "repaints:      $repaints"
echo "content repaints: $content_changes"
echo "active checks: $active_checks"
echo "max CPU %:     $max_cpu"
echo "brain lines:   $brain_lines (last tick)"
echo "screen:        capture deleted with the temp dir (printed inline only when frozen)"
echo "child env:     sanitized with env -i (throwaway HOME/XDG under $TMP)"
echo
echo "WATCH-FOR"
echo "  - exactly ONE sidebar progress line (no stacked/duplicated rows)"
echo "  - progress current/total increases monotonically during ingest"
echo "  - a final ok/warn/error summary appears once ingest ends"
echo "  - no frozen frame (this script exits non-zero if it freezes)"
echo "  - CPU decays after ingest (no sustained 20-45% plateau)"
echo "  - HOME/XDG dirs were throwaway: $TMP/home, $TMP/config, $TMP/data,"
echo "    $TMP/cache, $TMP/state — never your opencode config or personal configuration"

if [ "$frozen" -eq 1 ]; then
  exit 1
fi
exit 0
