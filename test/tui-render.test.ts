// Issue #260 — the status surface is the plugin-lib slot bridge.
//
// plugin-lib v0.12.2 fixes the StatusPanel/StatusLine mount loop. Brain mounts
// the shared components inside renderer-owned slot components and takes the
// retained status list from `useSlotStatusBridge(api.renderer)`. These tests
// pin the mount path without mounting Solid's reactive runtime.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginStatus } from "@four-bytes/opencode-plugin-lib/tui";

interface Bridge {
  statuses: () => PluginStatus[];
  apply: (payload: unknown) => void;
  reset: () => void;
}

interface BridgeCall {
  renderer: unknown;
  bridge: Bridge;
}

let bridgeCalls: BridgeCall[] = [];

// Slot bridge: record the renderer each component passes and return a minimal
// bridge. `statuses` is the accessor the component forwards to the panel.
mock.module("@four-bytes/opencode-plugin-lib/tui", () => ({
  useSlotStatusBridge: (renderer?: unknown) => {
    const bridge: Bridge = { statuses: () => [], apply() {}, reset() {} };
    bridgeCalls.push({ renderer, bridge });
    return bridge;
  },
}));

// Component stubs: return a plain descriptor so a component's return value can
// be inspected without mounting the real panel.
mock.module("@four-bytes/opencode-plugin-lib/tui-components", () => ({
  StatusPanel: (props: { statuses: () => PluginStatus[] }) => ({ type: "StatusPanel", props }),
  StatusLine: (props: { statuses: () => PluginStatus[] }) => ({ type: "StatusLine", props }),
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

// Resolve the mocked modules after mock.module is registered.
const tuiComponents = await import("@four-bytes/opencode-plugin-lib/tui-components");
const tuiModule = await import("../src/tui");
const mod = tuiModule.default;

function makeApi() {
  const registrations: Array<{
    order?: number;
    slots: Record<string, (ctx: unknown, props: unknown) => unknown>;
  }> = [];
  const rendererCalls = { count: 0 };
  const api = {
    slots: {
      register(cfg: { order?: number; slots: Record<string, (ctx: unknown, props: unknown) => unknown> }) {
        registrations.push(cfg);
        return "id";
      },
    },
    renderer: {
      requestRender: () => {
        rendererCalls.count++;
      },
    },
  };
  return { api, registrations, rendererCalls };
}

const SRC = readFileSync(join(import.meta.dir, "..", "src", "tui.tsx"), "utf-8");

beforeEach(() => {
  bridgeCalls = [];
});

afterAll(() => {
  if (typeof mock.restore === "function") mock.restore();
});

describe("tui registration (#260)", () => {
  test("registers once at order 60 with both slots and no bridge at registration", async () => {
    const { api, registrations } = makeApi();
    await mod.tui(api as never);

    expect(registrations).toHaveLength(1);
    expect(registrations[0]!.order).toBe(60);
    expect(typeof registrations[0]!.slots.sidebar_content).toBe("function");
    expect(typeof registrations[0]!.slots.home_bottom).toBe("function");
    expect(bridgeCalls).toHaveLength(0);
  });

  test("slot functions mount the renderer-owned component without running the hook", async () => {
    const { api, registrations } = makeApi();
    await mod.tui(api as never);
    const slots = registrations[0]!.slots;

    const sidebar = slots.sidebar_content!({}, {}) as { type: unknown; props: { api: unknown } };
    expect(sidebar.type).toBe(tuiModule.SidebarStatus);
    expect(bridgeCalls).toHaveLength(0);

    const home = slots.home_bottom!({}, {}) as { type: unknown; props: { api: unknown } };
    expect(home.type).toBe(tuiModule.HomeStatus);
    expect(bridgeCalls).toHaveLength(0);
  });
});

describe("renderer-mounted status components (#260)", () => {
  test("HomeStatus creates one bridge and returns a StatusPanel descriptor", () => {
    const { api } = makeApi();
    const tree = tuiModule.HomeStatus({ api }) as {
      type: unknown;
      props: { statuses: () => PluginStatus[] };
    };

    expect(bridgeCalls).toHaveLength(1);
    expect(bridgeCalls[0]!.renderer).toBe(api.renderer);
    expect(tree.type).toBe(tuiComponents.StatusPanel);
    expect(tree.props.statuses).toBe(bridgeCalls[0]!.bridge.statuses);
  });

  test("SidebarStatus creates one bridge and returns a StatusLine descriptor", () => {
    const { api } = makeApi();
    const tree = tuiModule.SidebarStatus({ api }) as {
      type: unknown;
      props: { statuses: () => PluginStatus[] };
    };

    expect(bridgeCalls).toHaveLength(1);
    expect(bridgeCalls[0]!.renderer).toBe(api.renderer);
    expect(tree.type).toBe(tuiComponents.StatusLine);
    expect(tree.props.statuses).toBe(bridgeCalls[0]!.bridge.statuses);
  });

  test("two mounts create two bridges (one per slot) and never createRoot", () => {
    const { api } = makeApi();
    tuiModule.HomeStatus({ api });
    tuiModule.SidebarStatus({ api });

    expect(bridgeCalls).toHaveLength(2);
    expect(SRC).not.toContain("createRoot(");
  });
});

describe("tui source uses the slot bridge (#260)", () => {
  test("no legacy row or direct status channel", () => {
    for (const forbidden of ["BrainStatusBar", "createRoot(", "useServiceBus(", "<ProgressBar", "status/plugin/brain"]) {
      expect(SRC).not.toContain(forbidden);
    }
  });
});
