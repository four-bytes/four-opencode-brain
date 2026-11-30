// Issue #255 — the restored TUI row is renderer-owned and bounded.
//
// Brain publishes on the shared plugin-lib channel `status/plugin/brain`; the
// row keeps its own Solid signals and re-renders through the host renderer.
// These tests pin the pure mapping (`statusView`) and the subscription contract
// without mounting Solid's reactive runtime.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { PluginStatus } from "@four-bytes/opencode-plugin-lib/tui";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { VERSION } from "../src/shared";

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
  statusThemeFromOpencode: () => ({
    ok: "#7fd88f",
    warn: "#f5a742",
    error: "#e06c75",
    busy: "#56b6c2",
    muted: "#808080",
    track: "#1e1e1e",
  }),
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
  test("ok: ready text, success tone", () => {
    expect(tuiModule.statusView(status("ok", "ready"))).toEqual({
      statusText: "ready",
      current: 0,
      total: 0,
      tone: "success",
      busy: false,
      hasError: false,
    });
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
    expect(tuiModule.isStatusCleared(status("ok", "ready"))).toBe(false);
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

// Issue #255 follow-up — the version is a build-time constant, not a bus value.
const DIST_TUI = join(import.meta.dir, "..", "dist", "four-opencode-brain-tui.jsx");

/** Flatten the stubbed JSX descriptor tree into its literal text children. */
function flatten(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") out.push(node);
  else if (typeof node === "number") out.push(String(node));
  else if (Array.isArray(node)) for (const child of node) flatten(child, out);
  else if (node && typeof node === "object" && "props" in node) {
    flatten((node as { props?: { children?: unknown } }).props?.children, out);
  }
  return out;
}

describe("row shows the build-time version from the first frame (#255 follow-up)", () => {
  test("source row renders VERSION before any status arrives (home + sidebar)", () => {
    const { api } = makeApi();
    busCalls = [];
    const home = flatten(tuiModule.BrainStatusBar({ variant: "home", api })).join("");
    const sidebar = flatten(tuiModule.BrainStatusBar({ variant: "sidebar", api })).join("");

    // Mounting subscribes, but no publish ever reaches the row in this test.
    expect(busCalls).toHaveLength(2);
    expect(VERSION.length).toBeGreaterThan(0);
    expect(home).toContain("🧠 " + VERSION);
    expect(sidebar).toContain("🧠 " + VERSION);
  });

  test("shipped TUI bundle shows the package.json version on the first frame", async () => {
    expect(existsSync(DIST_TUI)).toBe(true);
    const built = (await import(DIST_TUI)) as typeof tuiModule;
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf-8")) as {
      version: string;
    };
    const { api } = makeApi();
    busCalls = [];

    const text = flatten(built.BrainStatusBar({ variant: "home", api })).join("");

    expect(busCalls).toHaveLength(1);
    expect(text).toContain("🧠 " + pkg.version);
  });
});
