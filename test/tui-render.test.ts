// Issue #262 — StatusPanel/StatusLine are mounted through ONE registry-shared
// slot bridge filtered to brain's own channel. plugin-lib's documented
// lifecycle: each component calls the hook at mount and the registry returns
// the same instance for the same filter. Pins the wiring without a live TUI; the
// plugin-lib host-runtime virtual modules are stubbed below instead.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VERSION } from "../src/shared";

interface Bridge {
  statuses: () => readonly unknown[];
  apply: (payload: unknown) => void;
  reset: () => void;
}

interface HookCall {
  renderer: unknown;
  options: unknown;
}
let hookCalls: HookCall[] = [];
let created = 0;
let shared: Bridge | undefined;
const themeCalls: unknown[] = [];
const mappedTheme = {
  ok: "#0f0",
  warn: "#ff0",
  error: "#f00",
  busy: "#0ff",
  muted: "#888",
  track: "#111",
};

// --- explicit mock scope (issue #262) ---------------------------------------
// `bun test` shares ONE module registry across every file of a run, and Bun
// 1.4's `mock.restore()` restores spies but does NOT remove `mock.module()`
// overrides (verified: docs "mock.restore() doesn't remove module mocks").
// So a module mock installed here would be inherited by every later file —
// e.g. tui-status-stress.test.ts needs the REAL `createSharedSlotStatusBridge`.
// Rule that makes this file order-independent: every package mock below is
// PARTIAL — it spreads the real entry and overrides only what this file needs —
// so exports another file relies on stay real no matter which file runs first.
const noop = () => undefined;
function createSignal<T>(value: T) {
  let current = value;
  return [
    () => current,
    (next: T | ((prev: T) => T)) => {
      current = typeof next === "function" ? (next as (prev: T) => T)(current) : next;
    },
  ] as const;
}

// The real plugin-lib TUI entry imports the host-runtime virtual modules, so
// they must exist before it can be loaded below. Same shims as
// tui-status-stress.test.ts — identical registrations, so sharing is harmless.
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

// Capture the real entry BEFORE mocking it, so the partial mock can extend it.
const realTui = await import("@four-bytes/opencode-plugin-lib/tui");

// Registry-aware hook mock: the first mount creates the fake bridge, every later
// call returns the same instance — exactly what plugin-lib does per filter.
// Everything else (`createSharedSlotStatusBridge`, …) stays the real export.
mock.module("@four-bytes/opencode-plugin-lib/tui", () => ({
  ...realTui,
  useSlotStatusBridge: (renderer: unknown, options: unknown) => {
    hookCalls.push({ renderer, options });
    if (!shared) {
      shared = { statuses: () => [], apply: () => {}, reset: () => {} };
      created++;
    }
    return shared;
  },
}));

// Same partial-mock rule as above: only the three names below are faked.
const realTuiComponents = await import("@four-bytes/opencode-plugin-lib/tui-components");
mock.module("@four-bytes/opencode-plugin-lib/tui-components", () => ({
  ...realTuiComponents,
  StatusPanel: (props: unknown) => ({ type: "StatusPanel", props }),
  StatusLine: (props: unknown) => ({ type: "StatusLine", props }),
  statusThemeFromOpencode: (theme: unknown) => {
    themeCalls.push(theme);
    return mappedTheme;
  },
}));

// Complete by construction: the real `@opentui/solid/jsx-runtime` exports
// exactly Fragment/jsx/jsxs/jsxDEV, all of them faked here.
mock.module("@opentui/solid/jsx-runtime", () => {
  // `type` is the component function (not a string tag). Keep the function name
  // for descriptor assertions and the function itself so a walker can resolve a
  // nested component's output.
  const make = (type: unknown, props: unknown) => ({
    type: typeof type === "function" ? (type as { name?: string }).name ?? type : type,
    props,
    component: typeof type === "function" ? type : undefined,
  });
  return { Fragment: Symbol.for("fragment"), jsx: make, jsxs: make, jsxDEV: make };
});

const tuiModule = await import("../src/tui");
const mod = tuiModule.default;
const SRC = readFileSync(join(import.meta.dir, "..", "src", "tui.tsx"), "utf-8");

/** V1 api → the normalised host the components take, exactly like `tui()`. */
function host(api: unknown) {
  return tuiModule.hostFromV1(api as never);
}

function makeApi() {
  const theme = {
    success: "#0f0",
    warning: "#ff0",
    error: "#f00",
    info: "#0ff",
    textMuted: "#888",
    backgroundElement: "#111",
    text: "#fff",
  };
  const renderer = {
    requestRender: () => {
      throw new Error("brain must never call requestRender itself");
    },
  };
  const registrations: Array<{
    order?: number;
    slots: Record<string, (ctx: unknown, props: unknown) => unknown>;
  }> = [];
  const api = {
    slots: {
      register(cfg: {
        order?: number;
        slots: Record<string, (ctx: unknown, props: unknown) => unknown>;
      }) {
        registrations.push(cfg);
        return "id";
      },
    },
    theme: { current: theme },
    renderer,
  };
  return { api, registrations, renderer, theme };
}

type Descriptor = {
  type: unknown;
  props: Record<string, unknown>;
  component?: (props: unknown) => unknown;
};

/** Recursively flatten descriptors (arrays + single children), resolving nested components. */
function walk(node: unknown): Descriptor[] {
  if (!node || typeof node !== "object") return [];
  const d = node as Descriptor;
  const out: Descriptor[] = [d];
  if (typeof d.component === "function") {
    const rendered = d.component(d.props);
    if (rendered && typeof rendered === "object") out.push(...walk(rendered));
  }
  const children = d.props?.children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) out.push(...walk(child));
  return out;
}

/** Concatenate the direct text children of every descriptor. */
function textOf(nodes: readonly Descriptor[]): string {
  let out = "";
  for (const node of nodes) {
    const children = node.props?.children;
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (typeof child === "string" || typeof child === "number") out += String(child);
    }
  }
  return out;
}

/** The identity header's `<text><b>Brain</b></text>` label descriptor. */
function brainLabel(nodes: readonly Descriptor[]): Descriptor | undefined {
  return nodes.find((node) => {
    if (node.type !== "text") return false;
    const children = node.props?.children;
    const list = Array.isArray(children) ? children : [children];
    return list.some((child) => (child as Descriptor | undefined)?.type === "b");
  });
}

beforeEach(() => {
  hookCalls = [];
  created = 0;
  shared = undefined;
  themeCalls.length = 0;
});

afterAll(() => {
  // mock.restore() restores spied-on properties only; plain mock() functions
  // and mock.module() overrides are left in place. That is exactly why every
  // module mock in this file is partial — see the "explicit mock scope" block
  // at the top.
  mock.restore();
});

describe("one own-status bridge created at mount (#262)", () => {
  test("tui() registers without running the hook", async () => {
    const { api, registrations } = makeApi();
    await mod.tui(api as never);

    expect(hookCalls).toHaveLength(0);
    expect(registrations).toHaveLength(1);
    expect(registrations[0]!.order).toBe(60);
    expect(typeof registrations[0]!.slots.home_bottom).toBe("function");
    expect(typeof registrations[0]!.slots.sidebar_content).toBe("function");
  });

  test("calling the slot fns does not execute the components", async () => {
    const { api, registrations } = makeApi();
    await mod.tui(api as never);

    registrations[0]!.slots.home_bottom!({}, {});
    registrations[0]!.slots.sidebar_content!({}, {});

    expect(hookCalls).toHaveLength(0);
    expect(created).toBe(0);
  });

  test("home + sidebar mount the same registry bridge", () => {
    const { api, renderer } = makeApi();

    const home = tuiModule.HomeStatus({ host: host(api) }) as Descriptor;
    const sidebar = tuiModule.SidebarStatus({ host: host(api) }) as Descriptor;

    expect(hookCalls).toHaveLength(2);
    expect(created).toBe(1);
    expect(hookCalls[0]!.renderer).toBe(renderer);
    expect(hookCalls[1]!.renderer).toBe(renderer);
    expect(hookCalls[0]!.options).toEqual({ plugin: "brain" });
    expect(hookCalls[1]!.options).toEqual({ plugin: "brain" });
    expect(home.props.statuses).toBe(shared!.statuses);
    expect(sidebar.props.statuses).toBe(shared!.statuses);
    expect(home.props.statuses).toBe(sidebar.props.statuses);
  });
});

describe("components render the shared accessor with the host theme (#262)", () => {
  test("home renders StatusPanel with the shared accessor + mapped theme", () => {
    const { api, theme } = makeApi();
    const tree = tuiModule.HomeStatus({ host: host(api) }) as Descriptor;

    expect(tree.type).toBe("StatusPanel");
    expect(tree.props.statuses).toBe(shared!.statuses);
    expect(tree.props.theme).toBe(mappedTheme);
    expect(themeCalls.at(-1)).toBe(theme);
  });

  test("sidebar renders StatusLine with the same accessor + mapped theme", () => {
    const { api, theme } = makeApi();
    const home = tuiModule.HomeStatus({ host: host(api) }) as Descriptor;
    const tree = tuiModule.SidebarStatus({ host: host(api) }) as Descriptor;

    expect(tree.type).toBe("StatusLine");
    expect(tree.props.statuses).toBe(shared!.statuses);
    expect(tree.props.statuses).toBe(home.props.statuses);
    expect(tree.props.theme).toBe(mappedTheme);
    expect(themeCalls.at(-1)).toBe(theme);
  });

  test("home shows the build-time version before the first status", () => {
    const { api } = makeApi();
    const tree = tuiModule.HomeStatus({ host: host(api) }) as Descriptor;
    expect(String(tree.props.emptyText)).toBe(`🧠 ${VERSION}`);
  });
});

describe("SidebarSlot keeps the #255 identity header (#262)", () => {
  test("box descriptor contains the shared StatusLine and the 🧠 version header", () => {
    const { api } = makeApi();
    const slot = tuiModule.SidebarSlot({ host: host(api) }) as Descriptor;
    expect(slot.type).toBe("box");

    const nodes = walk(slot);
    expect(nodes.some((n) => n.type === "StatusLine")).toBe(true);
    expect(nodes.some((n) => n.type === "SidebarStatus")).toBe(true);
    expect(textOf(nodes)).toContain(`🧠 ${VERSION}`);
  });
});

// V2 host (OpenCode >= 2): the same components mounted through `context.ui.slot`
// instead of `api.slots.register`. The theme arrives as `ResolvedTheme` and is
// passed through unchanged; plugin-lib resolves both token shapes.
const V2_THEME = {
  text: {
    base: "#fafafa",
    muted: "#7c7c7c",
    feedback: {
      success: { base: "#00ff00" },
      warning: { base: "#ffff00" },
      error: { base: "#ff0000" },
      info: { base: "#00ffff" },
    },
  },
  background: { raised: { base: "#111111" } },
  border: { base: "#222222" },
  hue: { accent: { 500: "#0000ff" } },
};

interface Claim {
  placement: string;
  path: string;
  render: (input: Record<string, unknown>) => unknown;
}

function makeV2Context(theme: unknown = V2_THEME) {
  const claims: Claim[] = [];
  const disposed: string[] = [];
  const context = {
    options: {},
    theme,
    renderer: {
      requestRender: () => {
        throw new Error("brain must never call requestRender itself");
      },
    },
    ui: {
      slot(claim: Record<string, unknown>) {
        const placement = ["append", "prepend", "before", "after", "replace"].find(
          (key) => key in claim,
        )!;
        const path = String(claim[placement]);
        claims.push({ placement, path, render: claim.render as Claim["render"] });
        return () => {
          disposed.push(path);
        };
      },
    },
  };
  return { context, claims, disposed };
}

describe("V2 slot entry (#281)", () => {
  test("dual export: V2 setup + V1 tui under one id", () => {
    expect(typeof mod.tui).toBe("function");
    expect(typeof mod.setup).toBe("function");
    expect(mod.setup).toBe(tuiModule.v2Plugin.setup);
    expect(mod.id).toBe("four-opencode-brain");
    expect(tuiModule.v2Plugin.id).toBe("four-opencode-brain");
  });

  test("setup claims the documented slot paths with append", () => {
    const { context, claims } = makeV2Context();
    const cleanup = tuiModule.v2Plugin.setup(context as never);

    expect(claims.map((claim) => `${claim.placement}:${claim.path}`)).toEqual([
      "append:sidebar.content",
      "append:home.footer",
    ]);
    expect(hookCalls).toHaveLength(0);

    cleanup?.();
  });

  test("cleanup releases every claim", () => {
    const { context, disposed } = makeV2Context();
    const cleanup = tuiModule.v2Plugin.setup(context as never) as () => void;
    cleanup();
    expect(disposed).toEqual(["sidebar.content", "home.footer"]);
  });

  test("cleanup is idempotent: a second call is a no-op", () => {
    const { context, disposed } = makeV2Context();
    const cleanup = tuiModule.v2Plugin.setup(context as never) as () => void;

    cleanup();
    expect(disposed).toEqual(["sidebar.content", "home.footer"]);

    expect(() => cleanup()).not.toThrow();
    expect(disposed).toEqual(["sidebar.content", "home.footer"]);
  });

  test("sidebar claim paints the Brain row with the shared accessor", () => {
    const { context, claims } = makeV2Context();
    tuiModule.v2Plugin.setup(context as never);

    const sidebarClaim = claims.find((claim) => claim.path === "sidebar.content")!;
    const nodes = walk(sidebarClaim.render({ sessionID: "ses_1" }));

    expect(nodes.some((node) => node.type === "StatusLine")).toBe(true);
    expect(nodes.some((node) => node.type === "SidebarSlot")).toBe(true);
    expect(textOf(nodes)).toContain("Brain");
    expect(textOf(nodes)).toContain(`🧠 ${VERSION}`);
    expect(nodes.find((node) => node.type === "StatusLine")!.props.statuses).toBe(
      shared!.statuses,
    );
  });

  test("home claim paints the StatusPanel", () => {
    const { context, claims } = makeV2Context();
    tuiModule.v2Plugin.setup(context as never);

    const homeClaim = claims.find((claim) => claim.path === "home.footer")!;
    const nodes = walk(homeClaim.render({}));

    expect(nodes.some((node) => node.type === "HomeStatus")).toBe(true);
    const panel = nodes.find((node) => node.type === "StatusPanel")!;
    expect(panel.props.emptyText).toBe(`🧠 ${VERSION}`);
  });

  test("V2 theme reaches statusThemeFromOpencode unchanged", () => {
    const { context, claims } = makeV2Context();
    tuiModule.v2Plugin.setup(context as never);

    // Components run when the descriptor tree is resolved, so walk it.
    walk(claims.find((claim) => claim.path === "sidebar.content")!.render({ sessionID: "ses_1" }));
    // plugin-lib >= 0.15 resolves the nested V2 tokens itself, so the host
    // theme is passed through rather than mapped in this file.
    expect(themeCalls.at(-1)).toBe(V2_THEME);
  });

  test("hostFromV1 carries the V1 theme and renderer unchanged", () => {
    const { api, theme, renderer } = makeApi();
    const normalised = tuiModule.hostFromV1(api as never);
    expect(normalised.theme).toBe(theme);
    expect(normalised.renderer).toBe(renderer);
    expect(normalised.sessionID).toBeUndefined();
  });
});

// The property the dual export exists for: neither host may see the other's
// slot vocabulary. Merges the former "V1 path still registers the V1 slot
// names" test (#281) into the isolation assertion.
describe("cross-host slot isolation (#283)", () => {
  test("V1 registration uses only V1 slot ids at order 60", async () => {
    const { api, registrations } = makeApi();
    await mod.tui(api as never);

    expect(registrations).toHaveLength(1);
    expect(registrations[0]!.order).toBe(60);

    const slots = Object.keys(registrations[0]!.slots).sort();
    expect(slots).toEqual(["home_bottom", "sidebar_content"]);
    expect(slots).not.toContain("sidebar.content");
    expect(slots).not.toContain("home.footer");
  });

  test("V2 setup claims only V2 slot ids", () => {
    const { context, claims } = makeV2Context();
    const cleanup = tuiModule.v2Plugin.setup(context as never);

    const paths = claims.map((claim) => claim.path);
    expect(paths).toEqual(["sidebar.content", "home.footer"]);
    expect(paths).not.toContain("sidebar_content");
    expect(paths).not.toContain("home_bottom");

    cleanup?.();
  });
});

// V1 rendered the bold label in the renderer default after the port; both hosts
// must pass a theme-derived text token instead (#283).
describe("identity header uses the host text token (#283)", () => {
  test("V1 label carries api.theme.current.text", () => {
    const { api, theme } = makeApi();
    const slot = tuiModule.SidebarSlot({ host: host(api) }) as Descriptor;

    const label = brainLabel(walk(slot));
    expect(label).toBeDefined();
    expect(label!.props.fg).toBe(theme.text);
  });

  test("V2 label carries context.theme.text.base", () => {
    const { context, claims } = makeV2Context();
    tuiModule.v2Plugin.setup(context as never);

    const nodes = walk(
      claims.find((claim) => claim.path === "sidebar.content")!.render({ sessionID: "ses_1" }),
    );
    const label = brainLabel(nodes);
    expect(label).toBeDefined();
    expect(label!.props.fg).toBe(V2_THEME.text.base);
  });
});

describe("source guards for the #262 root causes", () => {
  test("own channel only: no wildcard, no all-plugins opt-in", () => {
    expect(SRC).not.toContain("allPlugins");
    expect(SRC).not.toContain("status/plugin/+");
    expect(SRC).toContain("{ plugin: BRAIN_PLUGIN_ID }");
  });

  test("one hook call per component, never in tui()", () => {
    expect(SRC.match(/useSlotStatusBridge\(/g)?.length).toBe(2);
  });

  test("no synchronous render and no own reactive row list", () => {
    expect(SRC).not.toMatch(/requestRender\s*\(/);
    expect(SRC).not.toContain("createSignal");
    expect(SRC).not.toContain("createMemo");
    expect(SRC).not.toMatch(/<For\b/);
    expect(SRC).not.toContain("setStatuses");
    expect(SRC).not.toContain("sortStatuses");
  });

  test("no second bus / no legacy subscription", () => {
    expect(SRC).not.toContain("useServiceBus");
    expect(SRC).not.toContain("MemoryBusTui");
    expect(SRC).not.toContain("BusTui");
  });

  test("host Solid only: no plain solid-js specifier", () => {
    expect(SRC).not.toMatch(
      /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']solid-js(?:\/[^"']*)?["']/,
    );
  });
});

const DIST_TUI = join(import.meta.dir, "..", "dist", "four-opencode-brain-tui.jsx");

describe("shipped TUI bundle wires the same registry bridge (#262)", () => {
  test("built components share one bridge for { plugin: brain }", async () => {
    hookCalls = [];
    created = 0;
    shared = undefined;

    const built = (await import(DIST_TUI)) as typeof tuiModule;
    const { api, renderer } = makeApi();

    await built.default.tui(api as never);
    expect(hookCalls).toHaveLength(0);

    const home = built.HomeStatus({ host: built.hostFromV1(api) }) as Descriptor;
    const sidebar = built.SidebarStatus({ host: built.hostFromV1(api) }) as Descriptor;

    expect(hookCalls).toHaveLength(2);
    expect(created).toBe(1);
    expect(hookCalls[0]!.renderer).toBe(renderer);
    expect(hookCalls[1]!.renderer).toBe(renderer);
    expect(hookCalls[0]!.options).toEqual({ plugin: "brain" });
    expect(hookCalls[1]!.options).toEqual({ plugin: "brain" });
    expect(home.props.statuses).toBe(shared!.statuses);
    expect(home.props.statuses).toBe(sidebar.props.statuses);
  });
});
