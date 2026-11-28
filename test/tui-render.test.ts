// Issue #255 — the restored TUI row is renderer-owned and bounded.
//
// Brain publishes on the shared plugin-lib channel `status/plugin/brain`; the
// row keeps its own Solid signals and re-renders through the host renderer.
// These tests pin the pure mapping (`statusView`) and the subscription contract
// without mounting Solid's reactive runtime.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { PluginStatus } from "@four-bytes/opencode-plugin-lib/tui";

interface BusCall {
  service: string;
  sessionId: () => string;
  channel: string;
  cb: (payload: unknown) => void;
}

let busCalls: BusCall[] = [];

// The real ./tui-components entry ships raw TS importing `opentui:runtime-module:*`
// virtual ids that only resolve inside the host. The test only builds descriptors,
// so plain component stubs are enough.
mock.module("@four-bytes/opencode-plugin-lib/tui-components", () => ({
  ProgressBar: () => null,
  Spinner: () => null,
}));

// Bus subscription: count calls, capture the arguments and the callback.
mock.module("@four-bytes/opencode-plugin-lib/tui", () => ({
  useServiceBus: (
    service: string,
    sessionId: () => string,
    channel: string,
    cb: (payload: unknown) => void,
  ) => {
    busCalls.push({ service, sessionId, channel, cb });
  },
}));

// Do NOT execute function components: return a plain descriptor so slot
// functions can be inspected without mounting the row.
mock.module("@opentui/solid/jsx-runtime", () => {
  const make = (type: unknown, props: unknown) => ({ type, props });
  return {
    Fragment: Symbol.for("fragment"),
    jsx: make,
    jsxs: make,
    jsxDEV: make,
  };
});

function status(state: PluginStatus["state"], summary: string, progress?: PluginStatus["progress"]): PluginStatus {
  return { plugin: "brain", state, summary, ts: 1, ...(progress ? { progress } : {}) };
}

function makeApi() {
  const registrations: Array<{
    order?: number;
    slots: Record<string, (ctx: unknown, props: unknown) => unknown>;
  }> = [];
  const api = {
    slots: {
      register(cfg: { order?: number; slots: Record<string, (ctx: unknown, props: unknown) => unknown> }) {
        registrations.push(cfg);
        return "id";
      },
    },
    route: { current: { name: "home" } as { name: string; params?: Record<string, unknown> } },
    theme: {
      current: {
        error: "#f00",
        warning: "#ff0",
        success: "#0f0",
        textMuted: "#888",
        text: "#fff",
      },
    },
  };
  return { api, registrations };
}

const tuiModule = await import("../src/tui");
const mod = tuiModule.default;

beforeEach(() => {
  busCalls = [];
});

afterAll(() => {
  if (typeof mock.restore === "function") mock.restore();
});

describe("statusView maps the shared plugin status (#255)", () => {
  test("ok: ready text, success tone, version extracted", () => {
    expect(tuiModule.statusView(status("ok", "v1.8.23 ready"))).toEqual({
      statusText: "v1.8.23 ready",
      version: "1.8.23",
      current: 0,
      total: 0,
      tone: "success",
      busy: false,
      hasError: false,
    });
  });

  test("version is absent when the summary carries none", () => {
    expect(tuiModule.statusView(status("busy", "ingesting…")).version).toBeUndefined();
    expect(tuiModule.statusView(status("ok", "1.8.23 ready")).version).toBe("1.8.23");
  });

  test("warn: warning tone, not busy, not an error", () => {
    const view = tuiModule.statusView(status("warn", "slow"));
    expect(view).toMatchObject({ statusText: "slow", tone: "warning", busy: false, hasError: false });
    expect(view.current).toBe(0);
    expect(view.total).toBe(0);
  });

  test("error: error tone, hasError, no progress", () => {
    const view = tuiModule.statusView(status("error", "", { current: 4, total: 8 }));
    expect(view).toMatchObject({ statusText: "error occurred", tone: "error", busy: false, hasError: true });
    expect(view.current).toBe(0);
    expect(view.total).toBe(0);
  });

  test("busy: warning tone, busy, carries finite progress", () => {
    const view = tuiModule.statusView(status("busy", "indexing", { current: 3, total: 10 }));
    expect(view).toMatchObject({
      statusText: "indexing",
      tone: "warning",
      busy: true,
      hasError: false,
      current: 3,
      total: 10,
    });
  });

  test("busy without a positive total defaults to 0/0", () => {
    expect(tuiModule.statusView(status("busy", "searching…"))).toMatchObject({ current: 0, total: 0 });
    expect(tuiModule.statusView(status("busy", "scanning…", { current: 5, total: 0 }))).toMatchObject({
      current: 5,
      total: 0,
    });
  });

  test("the view keeps progress as sent (the server already clamps)", () => {
    expect(tuiModule.statusView(status("busy", "x", { current: 12, total: 10 }))).toMatchObject({
      current: 12,
      total: 10,
    });
    expect(tuiModule.statusView(status("busy", "x", { current: Number.NaN, total: 5 }))).toMatchObject({
      current: 0,
      total: 5,
    });
  });
});

describe("isStatusCleared detects the plugin-lib clear payload (#255)", () => {
  test("true for the clear payload shape", () => {
    expect(tuiModule.isStatusCleared({ plugin: "brain", cleared: true, ts: 1 })).toBe(true);
  });

  test("false for a normal PluginStatus", () => {
    expect(tuiModule.isStatusCleared(status("ok", "v1.8.23 ready"))).toBe(false);
  });

  test("false for non-object payloads", () => {
    expect(tuiModule.isStatusCleared(null)).toBe(false);
    expect(tuiModule.isStatusCleared(undefined)).toBe(false);
    expect(tuiModule.isStatusCleared(42)).toBe(false);
  });
});

describe("brain TUI row subscription is bounded (#255)", () => {
  test("init registers once at order 60 without touching the bus", async () => {
    const { api, registrations } = makeApi();
    await mod.tui(api as never);

    expect(registrations).toHaveLength(1);
    expect(registrations[0]!.order).toBe(60);
    expect(typeof registrations[0]!.slots.sidebar_content).toBe("function");
    expect(typeof registrations[0]!.slots.home_bottom).toBe("function");
    expect(busCalls).toHaveLength(0);
  });

  test("each row mount subscribes exactly once — no amplification", async () => {
    const { api } = makeApi();
    await mod.tui(api as never);

    const tree = tuiModule.BrainStatusBar({ variant: "home", api });
    expect(tree.type).toBe("box");
    expect(busCalls).toHaveLength(1);
    expect(busCalls[0]!.service).toBe("status");
    expect(busCalls[0]!.sessionId()).toBe("plugin");
    expect(busCalls[0]!.channel).toBe("brain");
    expect(typeof busCalls[0]!.cb).toBe("function");

    for (let i = 0; i < 4; i++) tuiModule.BrainStatusBar({ variant: "home", api });
    expect(busCalls).toHaveLength(5);
  });

  test("slot functions build a row descriptor without subscribing", async () => {
    const { api, registrations } = makeApi();
    await mod.tui(api as never);
    const slots = registrations[0]!.slots;

    const sidebar = slots.sidebar_content!({}, {}) as {
      type: unknown;
      props: { variant: string };
    };
    expect(sidebar.type).toBe(tuiModule.BrainStatusBar);
    expect(sidebar.props.variant).toBe("sidebar");

    const home = slots.home_bottom!({}, {}) as {
      type: unknown;
      props: { variant: string };
    };
    expect(home.type).toBe(tuiModule.BrainStatusBar);
    expect(home.props.variant).toBe("home");

    expect(busCalls).toHaveLength(0);
  });
});
