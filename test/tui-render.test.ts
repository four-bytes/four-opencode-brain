// Issue #255 — the TUI surface must be render-pure and bounded.

import { afterAll, describe, expect, mock, test } from "bun:test";
import type { PluginStatus } from "@four-bytes/opencode-plugin-lib/tui";

let hookCalls = 0;
let hookThrows = false;
let captured: Record<string, () => unknown> = {};
let onMessage: (payload: unknown) => void = () => {};

mock.module("@four-bytes/opencode-plugin-lib/tui", () => ({
  useServiceBus: (_service: string, _sessionId: () => string, _channel: string, cb: (payload: unknown) => void) => {
    hookCalls++;
    if (hookThrows) throw new Error("transport dead");
    onMessage = cb;
  },
}));

// The surface only needs to produce a tree. Execute function components so the
// hook/row logic runs, and return plain objects for host elements.
mock.module("@opentui/solid/jsx-runtime", () => {
  const render = (type: unknown, props: unknown) =>
    typeof type === "function" ? (type as (p: unknown) => unknown)(props) : { type, props };
  return {
    Fragment: Symbol.for("fragment"),
    jsx: render,
    jsxs: render,
    jsxDEV: render,
  };
});

function status(
  plugin: string,
  state: PluginStatus["state"],
  summary = "s",
  progress?: PluginStatus["progress"],
): PluginStatus {
  return { plugin, state, summary, ts: 1, ...(progress ? { progress } : {}) };
}

function makeApi() {
  const api = {
    slots: {
      register(plugin: { slots: Record<string, () => unknown> }) {
        captured = plugin.slots;
        return "id";
      },
    },
  };
  return { api };
}

function reset(): void {
  hookCalls = 0;
  hookThrows = false;
  captured = {};
  onMessage = () => {};
}

// The dynamic import runs after the mocks above are registered. The plugin
// module's default export is what opencode loads ({ id, tui }).
const tuiModule = await import("../src/tui");
const mod = tuiModule.default;

afterAll(() => {
  if (typeof mock.restore === "function") mock.restore();
});

describe("brain TUI status surface is render-pure and bounded (#255)", () => {
  test("does not touch the bus at plugin init; each render subscribes exactly once", async () => {
    reset();
    const { api } = makeApi();
    await mod.tui(api as never);

    // The plugin factory must not touch the bus: no hooks can run there.
    expect(hookCalls).toBe(0);
    expect(typeof captured.home_bottom).toBe("function");
    expect(typeof captured.sidebar_content).toBe("function");

    const tree = captured.home_bottom() as { type: string; props: { children: string } };
    expect(hookCalls).toBe(1);
    expect(tree.type).toBe("text");
    expect(tree.props.children).toBe("No plugin status");

    // 1:1 with the render — no amplification. The old guarded panel remounted
    // itself ~15k times/s; this surface holds no guard state.
    for (let i = 0; i < 4; i++) captured.home_bottom();
    expect(hookCalls).toBe(5);
  });

  test("mergeStatus applies, replaces, clamps, clears and ignores malformed payloads", () => {
    const start = [status("brain", "ok", "ready")];

    const applied = tuiModule.mergeStatus(start, {
      plugin: "mail",
      state: "busy",
      summary: "  sync\nfailed ",
      progress: { current: 12, total: 10 },
      ts: 5,
    });
    expect(applied).toHaveLength(2);
    const mail = applied.find((entry) => entry.plugin === "mail")!;
    expect(mail).toMatchObject({ state: "busy", summary: "sync failed", ts: 5 });
    expect(mail.progress).toEqual({ current: 10, total: 10 });

    // Same plugin replaces its row instead of appending another.
    const replaced = tuiModule.mergeStatus(applied, { plugin: "mail", state: "ok", summary: "done", ts: 6 });
    expect(replaced.filter((entry) => entry.plugin === "mail")).toHaveLength(1);
    expect(replaced.find((entry) => entry.plugin === "mail")!.state).toBe("ok");

    // Envelopes are unwrapped.
    const unwrapped = tuiModule.mergeStatus(start, {
      channel: "status/plugin/mail",
      payload: { plugin: "mail", state: "warn", summary: "slow", ts: 7 },
    });
    expect(unwrapped.find((entry) => entry.plugin === "mail")!.state).toBe("warn");

    // Clear removes only that plugin.
    const cleared = tuiModule.mergeStatus(applied, { cleared: true, plugin: "mail" });
    expect(cleared.map((entry) => entry.plugin)).toEqual(["brain"]);

    // Malformed payloads are ignored.
    for (const bad of [null, undefined, 42, {}, { plugin: "x", state: "nope", summary: "s" }, { plugin: "x", state: "ok" }]) {
      expect(tuiModule.mergeStatus(start, bad)).toBe(start);
    }
  });

  test("renders an empty home state instead of throwing when the transport fails", async () => {
    reset();
    hookThrows = true;
    const { api } = makeApi();
    await mod.tui(api as never);

    const home = captured.home_bottom() as { type: string; props: { children: string } };
    expect(home.type).toBe("text");
    expect(home.props.children).toBe("No plugin status");
    expect(captured.sidebar_content()).toBe(null);
  });

  test("home keeps ok rows, the sidebar filters them out, and text matches", () => {
    const list = [
      status("a-ok", "ok", "fine"),
      status("b-busy", "busy", "work", { current: 3, total: 10 }),
      status("c-error", "error", "down"),
    ];
    expect(tuiModule.statusRows(list).map(tuiModule.statusRowText)).toEqual([
      "⟳ b-busy: work 3/10",
      "✗ c-error: down",
      "✓ a-ok: fine",
    ]);
    expect(tuiModule.statusRows(list, true).map(tuiModule.statusRowText)).toEqual([
      "⟳ b-busy: work 3/10",
      "✗ c-error: down",
    ]);
  });

  test("statusRows sorts by severity and statusRowText formats progress", () => {
    const rows = tuiModule.statusRows([
      status("z", "ok"),
      status("b", "warn", "w"),
      status("a", "busy", "b"),
      status("c", "error", "e"),
    ]);
    expect(rows.map((row) => row.plugin)).toEqual(["a", "c", "b", "z"]);
    expect(tuiModule.statusRowText(status("brain", "busy", "indexing", { current: 2, total: 5 }))).toBe(
      "⟳ brain: indexing 2/5",
    );
    expect(tuiModule.statusRowText(status("brain", "ok", "ready"))).toBe("✓ brain: ready");
  });
});
