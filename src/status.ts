import { statSync } from "node:fs";
import { log } from "./logger";
import type { PluginInput } from "@opencode-ai/plugin";
import { createStatusReporter } from "@four-bytes/opencode-plugin-lib";
import type {
  PluginStatusState,
  ReportStatusInput,
  StatusProgress,
  StatusReporter,
} from "@four-bytes/opencode-plugin-lib";

export type StatusState = "busy" | "success" | "warning" | "error" | "ready";

export interface StatusOpts {
  /** Status bar text (e.g. "Indexing files…", "Searching…") */
  text?: string;
  /** Toast message (shown only on success/warning/error) */
  toast?: string;
  /** Toast variant (defaults based on state) */
  toastVariant?: "info" | "success" | "warning" | "error";
  /** Progress info for busy states */
  current?: number;
  total?: number;
}

const PLUGIN_ID = "brain";

let _version = "";
let _sessionId = "";
let _client: PluginInput["client"] | null = null;
let _reporter: StatusReporter = createStatusReporter();

/** The snapshot a fresh brain activation starts from. */
function initialStatus(): ReportStatusInput {
  return {
    plugin: PLUGIN_ID,
    state: "ok",
    summary: "starting…",
  };
}

/** Last status sent over the bus — replayed when a session attaches. */
let _current: ReportStatusInput = initialStatus();

/** Stable key of the last published payload, so a replay never re-publishes. */
let _lastPublishedKey: string | undefined;

/** Set by clearBrainStatus; blocks late publishes from in-flight work. */
let _closed = false;

/** Test seam: swap the reporter so mapping/republish can be checked without a bus. */
export function _setStatusReporterForTests(reporter: StatusReporter): void {
  _reporter = reporter;
  _lastPublishedKey = undefined;
  _closed = false;
  _current = initialStatus();
}

/** Stable dedupe key for a status payload. */
function statusKey(input: ReportStatusInput): string {
  return JSON.stringify([
    input.plugin,
    input.state,
    input.summary,
    input.version,
    input.detail,
    input.progress?.current,
    input.progress?.total,
  ]);
}

// The version is not part of the summary: the TUI row already shows `🧠 <version>`,
// and the plugin-lib `version` field carries it for StatusPanel (#266).
function defaultSummary(state: StatusState): string {
  const ready = "ready";
  switch (state) {
    case "busy":
      return "working…";
    case "success":
      return ready;
    case "warning":
      return "warning";
    case "error":
      return "error occurred";
    default:
      return ready;
  }
}

function normalizeProgress(opts?: StatusOpts): StatusProgress | undefined {
  if (!opts || typeof opts.total !== "number" || !Number.isFinite(opts.total) || opts.total <= 0) {
    return undefined;
  }
  const raw = typeof opts.current === "number" && Number.isFinite(opts.current) ? opts.current : 0;
  return { current: Math.min(Math.max(raw, 0), opts.total), total: opts.total };
}

/**
 * Map brain's legacy status states onto the plugin-lib status contract.
 * Exported so the mapping (the part that must not regress) is unit-tested.
 */
export function toReportStatus(
  state: StatusState,
  opts?: StatusOpts,
  version = _version,
): ReportStatusInput {
  const mapped: PluginStatusState =
    state === "success" || state === "ready" ? "ok" : state === "warning" ? "warn" : state;
  const summary = opts?.text?.trim() || defaultSummary(state);
  const input: ReportStatusInput = { plugin: PLUGIN_ID, state: mapped, summary };
  if (version) input.version = version;
  if (state === "busy") {
    const progress = normalizeProgress(opts);
    if (progress) input.progress = progress;
  }
  return input;
}

function publishStatus(input: ReportStatusInput): void {
  // A disposed plugin must not republish: a fire-and-forget ingest can finish
  // after dispose and would otherwise recreate the row.
  if (_closed) return;
  _current = input;
  const key = statusKey(input);
  // A replay of an unchanged snapshot must not touch the bus: every publish
  // fans out into the TUI and triggers a render.
  if (key === _lastPublishedKey) return;
  _lastPublishedKey = key;
  // reportStatus() never rejects, but keep the log path defensive. A rejection
  // clears the key so a later replay can retry.
  void _reporter.reportStatus(input).catch((err) => {
    _lastPublishedKey = undefined;
    _client?.app?.log({
      body: { service: "brain", level: "warn", message: "Status publish failed", extra: { error: String(err) } },
    }).catch(() => {});
  });
}

/** Initialize the reported version and publish an immediate, non-transient state. */
export function initVersion(v: string): void {
  _version = v;
  publishStatus(toReportStatus("ready"));
}

/**
 * The overview the home panel shows, as one debug payload (#292): state,
 * summary, version, progress and the DB size — never paths beyond the DB,
 * never secrets.
 */
export function sessionStartStatus(dbPath?: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    state: _current.state,
    summary: _current.summary,
    version: _current.version ?? _version,
  };
  if (_current.progress) payload.progress = _current.progress;
  if (dbPath) {
    try {
      payload.dbSizeMb = Math.round(statSync(dbPath).size / 1048576);
    } catch {
      payload.dbSizeMb = null;
    }
  }
  return payload;
}

let _dbPathForStatus: string | undefined;

/** DB path for the session-start debug overview; set once at activation. */
export function setStatusDbPath(path: string | undefined): void {
  _dbPathForStatus = path;
}

export function setSessionId(id: string): void {
  if (id === _sessionId) return;
  _sessionId = id;
  // One debug overview per session start (#292), next to the status replay.
  // Through brain's logger, so it reaches the V1 client and the V2 sink alike;
  // the key carries the session id so the per-key rate limit never drops it.
  log("info", `plugin.status:${id}`, "plugin.status", {
    sessionID: id,
    ...sessionStartStatus(_dbPathForStatus),
  });
  // A TUI can attach after startup (restart/continue). Replay the retained
  // snapshot so it never stays on an empty/"connecting" placeholder — the
  // replay is deduped, so an unchanged snapshot does not publish again.
  publishStatus(_current);
}

export function initStatus(client: PluginInput["client"] | null, _directory: string): void {
  _client = client;
  // A new activation reopens publishing after a previous dispose.
  _closed = false;
}

/** Remove brain's row when the plugin unloads and stop further publishes. */
export function clearBrainStatus(): Promise<void> {
  _closed = true;
  return _reporter
    .clearStatus(PLUGIN_ID)
    .then(() => {
      // The next identical status must publish again after a successful clear.
      _lastPublishedKey = undefined;
    })
    .catch((err) => {
      _client?.app?.log({
        body: { service: "brain", level: "warn", message: "Status clear failed", extra: { error: String(err) } },
      }).catch(() => {});
    });
}

/**
 * Unified status update — one call for all tool operations.
 *
 * @example
 *   updateStatus("busy", { text: "Indexing files…", current: 3, total: 100 });
 *   updateStatus("success", { text: "Indexed 42 files", toast: "Indexed 42 files" });
 *   updateStatus("error", { text: "Failed", toast: "Error: permission denied" });
 *   updateStatus("ready");
 */
export function updateStatus(state: StatusState, opts?: StatusOpts): void {
  publishStatus(toReportStatus(state, opts));

  if (!opts?.toast || !_client) return;
  if (state !== "success" && state !== "warning" && state !== "error") return;

  const variant: "info" | "success" | "warning" | "error" =
    state === "error" ? "error" : (opts.toastVariant ?? (state === "warning" ? "warning" : "success"));
  _client.tui?.showToast({
    body: { title: "Brain 🧠", message: opts.toast, variant, duration: state === "error" ? 7000 : 5000 },
  });
}

/** Plugin-lib state names mapped onto brain's legacy state vocabulary. */
const LEGACY_STATE: Record<PluginStatusState, StatusState> = {
  ok: "success",
  warn: "warning",
  busy: "busy",
  error: "error",
};

/**
 * Report a status in the shared plugin-lib vocabulary. Callers that own the
 * shared state names (e.g. the deferred auto-ingest scheduler) report through
 * this instead of mapping onto the legacy `StatusState` themselves.
 */
export function reportStatus(state: PluginStatusState, opts?: StatusOpts): void {
  updateStatus(LEGACY_STATE[state], opts);
}

/** Convenience wrapper for direct toast calls without status updates */
export function toast(msg: string, variant: "info" | "success" | "warning" | "error" = "info", _title?: string): void {
  _client?.tui?.showToast({ body: { title: "Brain 🧠", message: msg, variant, duration: variant === "error" ? 7000 : 5000 } });
}
