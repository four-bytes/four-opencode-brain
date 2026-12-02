// Issue #262 — a long ingest burst must not grow render calls linearly.
// Drives the REAL plugin-lib shared bridge (`createSharedSlotStatusBridge`,
// v0.13.0) with a fake bus + fake renderer, so the measured requestRender
// coalescing is the one the TUI actually uses.
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

function createSignal<T>(value: T) {
  let current = value;
  return [
    () => current,
    (next: T | ((prev: T) => T)) => {
      current = typeof next === "function" ? (next as (prev: T) => T)(current) : next;
    },
  ] as const;
}

const noop = () => undefined;
// Mock scope (issue #262): `bun test` shares one module registry across files,
// and Bun 1.4's `mock.restore()` does not remove `mock.module()` overrides. These
// two host-runtime shims are therefore registered identically in
// tui-render.test.ts too, so whichever file runs first the other still works.
// Everything else this file needs (`createSharedSlotStatusBridge`) is never
// mocked by any test file — tui-render.test.ts spreads the real entry instead of
// replacing it, so the real bridge is present regardless of file order.
mock.module("opentui:runtime-module:solid-js", () => ({
  For: noop,
  Show: noop,
  createEffect: noop,
  createMemo: (fn: () => unknown) => fn,
  createSignal,
  onMount: noop,
  onCleanup: noop,
}));
mock.module("opentui:runtime-module:%40opentui%2Fsolid%2Fjsx-runtime", () => ({
  jsx: noop,
  jsxs: noop,
  Fragment: Symbol.for("fragment"),
}));

interface PluginStatusLike {
  progress?: { current: number; total: number };
}

interface SharedBridge {
  statuses: () => PluginStatusLike[];
  apply: (payload: unknown) => void;
  reset: () => void;
  addRenderer: (renderer?: { requestRender?: () => void }) => void;
  dispose: () => void;
}

const { createSharedSlotStatusBridge } = (await import(
  "@four-bytes/opencode-plugin-lib/tui"
)) as unknown as {
  createSharedSlotStatusBridge: (
    renderer?: { requestRender?: () => void },
    options?: Record<string, unknown>,
  ) => SharedBridge;
};

let subscribed: ((payload: unknown) => void) | undefined;
// The shared registry is process-global, and v0.13.0 does not export its reset
// helper from the package entry. `dispose()` removes the bridge from that
// registry, so tracking the current bridge gives each test a fresh instance.
let current: SharedBridge | undefined;

function fakeBus() {
  return {
    forService: () => ({
      forSession: () => ({
        subscribe: (_channel: string, cb: (payload: unknown) => void) => {
          subscribed = cb;
          return () => {};
        },
        publish: () => {},
      }),
    }),
    close: () => {},
  };
}

function options(overrides: Record<string, unknown> = {}) {
  return {
    plugin: "brain",
    throttleMs: 100,
    frameMs: 16,
    now: () => 0,
    connect: async () => fakeBus(),
    ...overrides,
  };
}

beforeEach(() => {
  current?.dispose();
  current = undefined;
  subscribed = undefined;
});

afterAll(() => {
  current?.dispose();
  current = undefined;
  // mock.restore() restores spied-on properties only; plain mock() functions
  // and mock.module() overrides are left in place, which is why the two shims
  // above are duplicated verbatim in tui-render.test.ts.
  mock.restore();
});

describe("real shared bridge under a 1000-message ingest burst (#262)", () => {
  test("one shared bridge + one connect", async () => {
    let otherRenders = 0;
    let connects = 0;
    let clock = 0;
    const renderer = { requestRender: () => {} };
    const opts = options({
      now: () => clock,
      connect: async () => {
        connects++;
        return fakeBus();
      },
    });

    const a = createSharedSlotStatusBridge(renderer, opts);
    const b = createSharedSlotStatusBridge(renderer, opts);
    current = a;
    expect(b).toBe(a);
    await Bun.sleep(0);
    expect(connects).toBe(1);

    const other = {
      requestRender: () => {
        otherRenders++;
      },
    };
    a.addRenderer(other);
    a.addRenderer(other);
    a.apply({
      plugin: "brain",
      state: "busy",
      summary: "x",
      ts: 1,
      progress: { current: 1, total: 10 },
    });
    await Bun.sleep(60);
    // addRenderer dedupes: one coalesced frame calls it exactly once.
    expect(otherRenders).toBe(1);
  });

  test("no synchronous render per message", async () => {
    let renders = 0;
    const clock = 0;
    const bridge = createSharedSlotStatusBridge(
      {
        requestRender: () => {
          renders++;
        },
      },
      options({ now: () => clock }),
    );
    await Bun.sleep(0);
    current = bridge;

    bridge.apply({
      plugin: "brain",
      state: "busy",
      summary: "x",
      ts: 1,
      progress: { current: 1, total: 10 },
    });
    // Coalesced to a frame — nothing renders synchronously.
    expect(renders).toBe(0);
    await Bun.sleep(60);
    expect(renders).toBeGreaterThanOrEqual(1);
  });

  test("1000 brain ticks stay bounded", async () => {
    let renders = 0;
    let clock = 0;
    const bridge = createSharedSlotStatusBridge(
      {
        requestRender: () => {
          renders++;
        },
      },
      options({ now: () => clock }),
    );
    await Bun.sleep(0);
    current = bridge;

    bridge.apply({
      plugin: "brain",
      state: "busy",
      summary: "ingesting…",
      ts: 1,
      progress: { current: 1, total: 1000 },
    });
    const row = bridge.statuses()[0];

    for (let i = 2; i <= 1000; i++) {
      await Bun.sleep(1);
      clock += 1;
      bridge.apply({
        plugin: "brain",
        state: "busy",
        summary: "ingesting…",
        ts: i,
        progress: { current: i, total: 1000 },
      });
    }

    // Trailing throttle flush is up to throttleMs (100ms) + one frame (16ms).
    await Bun.sleep(120);

    expect(bridge.statuses()).toHaveLength(1);
    // Stable identity: the row never remounts (no Spinner/ProgressBar churn).
    expect(bridge.statuses()[0]).toBe(row);
    // ~10/s over ~1s, never one render per message.
    expect(renders).toBeGreaterThan(0);
    expect(renders).toBeLessThan(30);
    // Trailing edge keeps the final value.
    expect(bridge.statuses()[0]!.progress?.current).toBe(1000);
  }, 15000);

  test("1000 foreign messages never reach brain", async () => {
    let renders = 0;
    const bridge = createSharedSlotStatusBridge(
      {
        requestRender: () => {
          renders++;
        },
      },
      options({ now: () => 0 }),
    );
    await Bun.sleep(0);
    current = bridge;
    // Let the subscription's initial reset repaint settle, then measure only
    // renders caused by the foreign messages.
    await Bun.sleep(60);
    renders = 0;

    for (let i = 0; i < 1000; i++) {
      bridge.apply({
        plugin: "mail",
        state: "busy",
        summary: `mail ${i}`,
        ts: i,
        progress: { current: i, total: 1000 },
      });
    }
    await Bun.sleep(60);

    expect(bridge.statuses()).toHaveLength(0);
    expect(renders).toBe(0);
  });
});
