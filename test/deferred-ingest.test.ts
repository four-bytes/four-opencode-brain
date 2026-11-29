// ---------------------------------------------------------------------------
// Deferred auto-ingest scheduler tests (#258)
//
// Ordering is driven by an injected clock/timer and event source — no real
// waits, no plugin, no DB.
// ---------------------------------------------------------------------------

import { describe, expect, test } from "bun:test";

import {
  createDeferredIngest,
  createIngestRunGuard,
  isStartupCompleteEvent,
  type DeferredIngestOptions,
  type DeferredIngestStatus,
  type IngestRunContext,
  type IngestRunResult,
} from "../src/ingest/deferred";

/** Deterministic clock: timers only fire when the test advances time. */
function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; cb: () => void }>();

  return {
    now: () => now,
    setTimeoutFn: (cb: () => void, ms: number): unknown => {
      const id = nextId++;
      timers.set(id, { at: now + ms, cb });
      return id;
    },
    clearTimeoutFn: (handle: unknown): void => {
      timers.delete(handle as number);
    },
    pending: () => timers.size,
    advance(ms: number): void {
      now += ms;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [id, timer] of due) {
        timers.delete(id);
        timer.cb();
      }
    },
  };
}

/** Let pending promise continuations settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  clock: ReturnType<typeof createFakeClock>;
  reports: DeferredIngestStatus[];
  runs: number;
  ingest: ReturnType<typeof createDeferredIngest>;
}

function createHarness(
  run: (ctx: IngestRunContext) => Promise<IngestRunResult>,
  overrides: Partial<DeferredIngestOptions> = {},
): Harness {
  const clock = createFakeClock();
  const reports: DeferredIngestStatus[] = [];
  const state = { runs: 0 };

  const ingest = createDeferredIngest({
    delayMs: 5_000,
    run: async (ctx) => {
      state.runs++;
      return run(ctx);
    },
    report: (status) => reports.push(status),
    guard: createIngestRunGuard(),
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    progressIntervalMs: 500,
    ...overrides,
  });

  return {
    clock,
    reports,
    get runs() {
      return state.runs;
    },
    ingest,
  };
}

const noopRun = async (): Promise<IngestRunResult> => ({ summary: "indexed 1 file" });

describe("createDeferredIngest — startup gating", () => {
  test("performs no ingest work before startup is complete", () => {
    const h = createHarness(noopRun);

    h.clock.advance(60_000);

    expect(h.runs).toBe(0);
    expect(h.reports).toEqual([]);
    expect(h.ingest.isTriggered()).toBe(false);
    expect(h.ingest.isRunning()).toBe(false);
  });

  test("ignores events that do not prove startup is complete", () => {
    const h = createHarness(noopRun);

    expect(h.ingest.onEvent("message.updated")).toBe(false);
    expect(h.ingest.onEvent("file.edited")).toBe(false);
    h.clock.advance(60_000);

    expect(h.runs).toBe(0);
    expect(h.reports).toEqual([]);
  });

  test("schedules on the first startup-complete event but waits the grace delay", () => {
    const h = createHarness(noopRun);

    expect(h.ingest.onEvent("server.connected")).toBe(true);
    expect(h.reports.map((r) => r.state)).toEqual(["scheduled"]);
    expect(h.reports[0].text).toBe("ingest scheduled");
    expect(h.ingest.isTriggered()).toBe(true);
    expect(h.runs).toBe(0);

    h.clock.advance(4_999);
    expect(h.runs).toBe(0);

    h.clock.advance(1);
    expect(h.runs).toBe(1);
  });

  test("honours a custom delay (BRAIN_INGEST_DELAY_MS wiring)", () => {
    const h = createHarness(noopRun, { delayMs: 0 });

    h.ingest.onEvent("session.idle");
    h.clock.advance(0);

    expect(h.runs).toBe(1);
  });

  test("dispose cancels a still-pending timer", () => {
    const h = createHarness(noopRun);

    h.ingest.onEvent("session.created");
    h.ingest.dispose();
    h.clock.advance(60_000);

    expect(h.runs).toBe(0);
    expect(h.ingest.onEvent("server.connected")).toBe(false);
  });
});

describe("createDeferredIngest — status sequence", () => {
  test("reports scheduled -> busy with progress -> ok", async () => {
    const h = createHarness(async (ctx) => {
      ctx.progress(3, 10);
      return { summary: "indexed 3 files" };
    });

    h.ingest.onEvent("server.connected");
    h.clock.advance(5_000);
    await flush();

    expect(h.reports.map((r) => r.state)).toEqual(["scheduled", "busy", "busy", "ok"]);
    expect(h.reports[1]).toMatchObject({ state: "busy", text: "ingesting…" });
    expect(h.reports[2]).toMatchObject({ state: "busy", current: 3, total: 10 });
    expect(h.reports[3]).toMatchObject({ state: "ok", text: "indexed 3 files", toast: "indexed 3 files" });
    expect(h.ingest.isRunning()).toBe(false);
  });

  test("final progress is always emitted, intermediate progress is throttled", async () => {
    const h = createHarness(async (ctx) => {
      ctx.progress(1, 10);
      ctx.progress(2, 10); // same instant -> dropped
      h.clock.advance(600);
      ctx.progress(3, 10); // after the throttle window -> emitted
      ctx.progress(10, 10); // final -> always emitted
      return { summary: "done" };
    });

    h.ingest.onEvent("server.connected");
    h.clock.advance(5_000);
    await flush();

    const progress = h.reports.filter((r) => r.state === "busy" && r.current !== undefined);
    expect(progress.map((r) => r.current)).toEqual([1, 3, 10]);
    expect(progress.at(-1)?.total).toBe(10);
  });

  test("maps a warn result onto the warn state (e.g. 0 files found)", async () => {
    const h = createHarness(async () => ({ summary: "Found 0 files", level: "warn" }));

    h.ingest.onEvent("server.connected");
    h.clock.advance(5_000);
    await flush();

    expect(h.reports.at(-1)).toMatchObject({ state: "warn", text: "Found 0 files", toast: "Found 0 files" });
  });

  test("reports an error state when the run rejects", async () => {
    const h = createHarness(async () => {
      throw new Error("boom");
    });

    h.ingest.onEvent("server.connected");
    h.clock.advance(5_000);
    await flush();

    expect(h.reports.at(-1)).toMatchObject({ state: "error" });
    expect(h.reports.at(-1)?.text).toContain("boom");
    expect(h.ingest.isRunning()).toBe(false);
  });

  test("reports isRunning() for the duration of the run", async () => {
    let release!: (result: IngestRunResult) => void;
    const pending = new Promise<IngestRunResult>((resolve) => {
      release = resolve;
    });
    const h = createHarness(() => pending);

    h.ingest.onEvent("server.connected");
    h.clock.advance(5_000);

    expect(h.ingest.isRunning()).toBe(true);

    release({ summary: "done" });
    await flush();

    expect(h.ingest.isRunning()).toBe(false);
  });
});

describe("createDeferredIngest — no parallel ingest", () => {
  test("is one-shot: repeated startup events never schedule a second run", async () => {
    const h = createHarness(noopRun);

    expect(h.ingest.onEvent("server.connected")).toBe(true);
    expect(h.ingest.onEvent("session.created")).toBe(false);
    h.clock.advance(5_000);
    await flush();

    expect(h.ingest.onEvent("session.idle")).toBe(false);
    h.clock.advance(5_000);
    await flush();

    expect(h.runs).toBe(1);
    expect(h.reports.filter((r) => r.state === "scheduled")).toHaveLength(1);
  });

  test("a second plugin instance sharing the guard cannot start a parallel run", async () => {
    const guard = createIngestRunGuard();
    let releaseFirst!: (result: IngestRunResult) => void;
    const firstRun = new Promise<IngestRunResult>((resolve) => {
      releaseFirst = resolve;
    });

    const first = createHarness(() => firstRun, { guard });
    first.ingest.onEvent("server.connected");
    first.clock.advance(5_000);
    expect(first.ingest.isRunning()).toBe(true);

    // Simulated reload: a fresh scheduler in the same process, same guard.
    const second = createHarness(noopRun, { guard });
    second.ingest.onEvent("session.idle");
    second.clock.advance(5_000);
    await flush();

    expect(second.runs).toBe(0);

    releaseFirst({ summary: "done" });
    await flush();
    expect(first.runs).toBe(1);
  });
});

describe("isStartupCompleteEvent", () => {
  test("accepts connected / created / idle and TUI events", () => {
    expect(isStartupCompleteEvent("server.connected")).toBe(true);
    expect(isStartupCompleteEvent("session.created")).toBe(true);
    expect(isStartupCompleteEvent("session.idle")).toBe(true);
    expect(isStartupCompleteEvent("tui.toast.show")).toBe(true);
  });

  test("rejects unrelated events", () => {
    expect(isStartupCompleteEvent("message.updated")).toBe(false);
    expect(isStartupCompleteEvent("file.edited")).toBe(false);
    expect(isStartupCompleteEvent("installation.updated")).toBe(false);
  });
});
