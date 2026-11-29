/**
 * Deferred auto-ingest scheduler (#258).
 *
 * Auto-ingest used to start inside plugin init. Even though #236 made it
 * non-blocking, it still competed with the server/TUI startup (slow first
 * responses, long "connecting…" states). This scheduler only starts the ingest
 * after startup is complete and a grace delay has elapsed.
 *
 * Startup-complete signal: the first `server.connected`, `session.created` or
 * `session.idle` event, or any `tui.*` event (the TUI is attached and
 * interactive). `BRAIN_AUTO_INGEST=false` is handled by the caller.
 *
 * Clock, timers, the accepted event source and the process-wide run guard are
 * all injectable, so ordering is tested with a fake clock instead of real
 * waits.
 */

export type DeferredIngestState = "scheduled" | "busy" | "ok" | "warn" | "error";

export interface DeferredIngestStatus {
  state: DeferredIngestState;
  text: string;
  /** Progress for "busy" states. */
  current?: number;
  total?: number;
  /** Toast text for terminal states (ok/warn/error). */
  toast?: string;
}

export interface IngestRunContext {
  /** Report progress during the run (throttled to `progressIntervalMs`). */
  progress: (current: number, total: number) => void;
}

export interface IngestRunResult {
  /** Summary line shown after a completed run. */
  summary: string;
  /** "warn" for a completed run that found nothing; defaults to "ok". */
  level?: "ok" | "warn";
}

/** Process-wide guard so a reload/restart cannot start a parallel ingest. */
export interface IngestRunGuard {
  isActive(): boolean;
  begin(): void;
  end(): void;
}

export function createIngestRunGuard(): IngestRunGuard {
  let active = false;
  return {
    isActive: () => active,
    begin: () => { active = true; },
    end: () => { active = false; },
  };
}

/** Default guard — one per process, shared by every plugin instance. */
export const defaultIngestRunGuard = createIngestRunGuard();

/** Event types that prove the opencode server/TUI startup has completed. */
export const STARTUP_COMPLETE_EVENTS: ReadonlySet<string> = new Set([
  "server.connected",
  "session.created",
  "session.idle",
]);

export function isStartupCompleteEvent(type: string): boolean {
  return STARTUP_COMPLETE_EVENTS.has(type) || type.startsWith("tui.");
}

export interface DeferredIngestOptions {
  /** Grace delay between the startup signal and the first ingest, in ms. */
  delayMs: number;
  /** Performs the ingest. Rejections are reported as "error". */
  run: (ctx: IngestRunContext) => Promise<IngestRunResult>;
  /** Status sink — wired to reportStatus/updateStatus by the plugin. */
  report: (status: DeferredIngestStatus) => void;
  /** Progress throttle in ms (default 500). */
  progressIntervalMs?: number;
  /** Event acceptance (defaults to `isStartupCompleteEvent`). */
  acceptsEvent?: (type: string) => boolean;
  /** Shared run guard (defaults to the process-wide guard). */
  guard?: IngestRunGuard;
  now?: () => number;
  setTimeoutFn?: (cb: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  onLog?: (message: string, extra?: Record<string, unknown>) => void;
}

export interface DeferredIngest {
  /** Feed an opencode event; accepted once, then ignored. */
  onEvent(type: string): boolean;
  /** Direct startup-complete signal (same one-shot semantics). */
  onStartupComplete(source: string): void;
  /** A run is currently in flight. */
  isRunning(): boolean;
  /** A startup signal was accepted (scheduled, running or finished). */
  isTriggered(): boolean;
  /** Cancel a still-pending timer. A run already in flight is not aborted. */
  dispose(): void;
}

export function createDeferredIngest(options: DeferredIngestOptions): DeferredIngest {
  const {
    delayMs,
    run,
    report,
    progressIntervalMs = 500,
    acceptsEvent = isStartupCompleteEvent,
    guard = defaultIngestRunGuard,
    now = Date.now,
    setTimeoutFn = (cb, ms) => setTimeout(cb, ms),
    clearTimeoutFn = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    onLog,
  } = options;

  let triggered = false;
  let running = false;
  let disposed = false;
  let timer: unknown = null;
  let lastProgressAt = -Infinity;

  const start = (): void => {
    timer = null;
    if (disposed || running) return;

    if (guard.isActive()) {
      onLog?.("auto-ingest skipped — another ingest is already running");
      report({ state: "warn", text: "ingest skipped — another ingest is running" });
      return;
    }

    running = true;
    guard.begin();
    lastProgressAt = -Infinity;
    report({ state: "busy", text: "ingesting…" });

    const ctx: IngestRunContext = {
      progress(current, total) {
        const at = now();
        if (at - lastProgressAt < progressIntervalMs && current !== total) return;
        lastProgressAt = at;
        report({ state: "busy", text: "ingesting…", current, total });
      },
    };

    void (async () => {
      try {
        const result = await run(ctx);
        const state = result.level === "warn" ? "warn" : "ok";
        report({ state, text: result.summary, toast: result.summary });
        onLog?.("auto-ingest finished", { state });
      } catch (err) {
        const message = `Auto-ingest failed: ${String(err)}`;
        report({ state: "error", text: message, toast: message });
        onLog?.("auto-ingest failed", { error: String(err) });
      } finally {
        running = false;
        guard.end();
      }
    })();
  };

  const schedule = (source: string): void => {
    if (disposed || triggered) return;
    triggered = true;
    report({ state: "scheduled", text: "ingest scheduled" });
    onLog?.("auto-ingest scheduled", { source, delayMs });
    timer = setTimeoutFn(start, Math.max(0, delayMs));
  };

  return {
    onEvent(type) {
      if (disposed || triggered) return false;
      if (!acceptsEvent(type)) return false;
      schedule(type);
      return true;
    },
    onStartupComplete(source) {
      schedule(source);
    },
    isRunning: () => running,
    isTriggered: () => triggered,
    dispose() {
      disposed = true;
      if (timer !== null) {
        clearTimeoutFn(timer);
        timer = null;
      }
    },
  };
}
