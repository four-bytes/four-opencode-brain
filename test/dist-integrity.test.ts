import { describe, test, expect, afterAll } from "bun:test";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import {
  toReportStatus,
  initVersion,
  initStatus,
  setSessionId,
  updateStatus,
  clearBrainStatus,
  _setStatusReporterForTests,
} from "../src/status";
import { createStatusReporter } from "@four-bytes/opencode-plugin-lib";
import type { ReportStatusInput, StatusReporter } from "@four-bytes/opencode-plugin-lib";

const DIST_PATH = join(import.meta.dir, "..", "dist", "four-opencode-brain.js");
const TUI_DIST_PATH = join(import.meta.dir, "..", "dist", "four-opencode-brain-tui.jsx");
const PROGRESS_DIST_PATH = join(import.meta.dir, "..", "dist", "progress.jsx");
const SPINNER_DIST_PATH = join(import.meta.dir, "..", "dist", "spinner.jsx");
const SHARED_DIST_PATH = join(import.meta.dir, "..", "dist", "shared.js");
const pkgVersion = (
  JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf-8")) as { version: string }
).version;

describe("dist-integrity", () => {
  const dist = readFileSync(DIST_PATH, "utf-8");

  afterAll(() => {
    _setStatusReporterForTests(createStatusReporter());
  });

  test("plugin-lib tui-components declarations exist for the TUI typecheck", () => {
    expect(
      existsSync(
        join(
          import.meta.dir,
          "..",
          "node_modules",
          "@four-bytes",
          "opencode-plugin-lib",
          "dist",
          "tui-components",
          "index.d.ts",
        ),
      ),
    ).toBe(true);
  });

  test("server publishes status on the shared plugin-lib channel", () => {
    expect(dist).toContain("status/plugin");
  });

  test("old ad-hoc status server and port discovery file are gone", () => {
    expect(dist).not.toContain("status-port-");
    expect(dist).not.toContain("Failed to start status server");
  });

  test("version is a build-time constant, not a package.json read", () => {
    // Bun's `define` inlined the package.json version into the server bundle.
    expect(dist).toContain(JSON.stringify(pkgVersion));
    expect(dist).not.toContain("package.json");
  });

  test("TUI build injects the package.json version into the shared module", () => {
    const shared = readFileSync(SHARED_DIST_PATH, "utf-8");
    expect(shared.startsWith(`const __BRAIN_BUILD_VERSION__ = ${JSON.stringify(pkgVersion)};`)).toBe(true);
    expect(shared).not.toContain("package.json");
  });

  test("TUI bundle uses the one own-status slot bridge and the shared components", () => {
    const tui = readFileSync(TUI_DIST_PATH, "utf-8");
    expect(tui).toContain("useSlotStatusBridge");
    expect(tui).toContain("tui-components");
    expect(tui).toContain("StatusPanel");
    expect(tui).toContain("StatusLine");
    expect(tui).toContain("statusThemeFromOpencode");
    expect(tui).not.toContain("useServiceBus");
    expect(tui).not.toContain("allPlugins");
    expect(tui).not.toMatch(
      /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']solid-js(?:\/[^"']*)?["']/,
    );
  });

  test("inlined progress/spinner artifacts are no longer emitted", () => {
    expect(existsSync(PROGRESS_DIST_PATH)).toBe(false);
    expect(existsSync(SPINNER_DIST_PATH)).toBe(false);
  });
});

// Issue #262 — one bridge, brain's own channel only, no per-message render,
// no whole-list replacement, no second bus. The server-side mapping tests
// further below are unchanged.
describe("tui status surface (#262)", () => {
  const src = readFileSync(join(import.meta.dir, "..", "src", "tui.tsx"), "utf-8");

  test("uses one own-status bridge and the plugin-lib components", () => {
    expect(src).toContain("useSlotStatusBridge");
    expect(src).toContain("{ plugin: BRAIN_PLUGIN_ID }");
    expect(src).toContain("<StatusPanel");
    expect(src).toContain("<StatusLine");
    expect(src).toContain("statusThemeFromOpencode");
  });

  test("no wildcard, no per-message render, no second bus (#262 causes 1-5)", () => {
    expect(src).not.toContain("allPlugins");
    expect(src).not.toContain("status/plugin/+");
    expect(src).not.toContain("useServiceBus");
    expect(src).not.toMatch(/requestRender\s*\(/);
    expect(src).not.toContain("createSignal");
    expect(src).not.toContain("createMemo");
    expect(src).not.toMatch(/<For\b/);
    expect(src).not.toContain("BusTui");
  });

  test("no plain solid-js import in the TUI source", () => {
    expect(src).not.toMatch(
      /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["']solid-js(?:\/[^"']*)?["']/,
    );
  });

  test("rendering is read-only: never mutates status and never imports ./status", () => {
    for (const mutation of [
      "updateStatus",
      "reportStatus",
      "publishStatus",
      "setSessionId",
      "clearBrainStatus",
    ]) {
      expect(src).not.toContain(mutation);
    }
    expect(src).not.toContain('"./status"');
    expect(src).not.toContain("'./status'");
  });
});

describe("brain status -> plugin-lib report (#255)", () => {
  test("busy maps to busy with progress", () => {
    expect(
      toReportStatus("busy", { text: "ingesting…", current: 3, total: 10 }, "1.8.23"),
    ).toEqual({
      plugin: "brain",
      state: "busy",
      summary: "ingesting…",
      version: "1.8.23",
      progress: { current: 3, total: 10 },
    });
  });

  test("busy without a positive total omits progress", () => {
    expect(toReportStatus("busy", { text: "searching…" }).progress).toBeUndefined();
    expect(toReportStatus("busy", { text: "scanning…", total: 0 }).progress).toBeUndefined();
  });

  test("progress is clamped to the valid range", () => {
    expect(toReportStatus("busy", { current: 99, total: 10 }).progress).toEqual({
      current: 10,
      total: 10,
    });
    expect(toReportStatus("busy", { current: -5, total: 10 }).progress).toEqual({
      current: 0,
      total: 10,
    });
  });

  test("success and ready map to ok", () => {
    expect(toReportStatus("success", { text: "Indexed 2" }, "1.8.23")).toMatchObject({
      state: "ok",
      summary: "Indexed 2",
    });
    // version once (#266): not in the summary, carried in the version field
    expect(toReportStatus("ready", undefined, "1.8.23")).toMatchObject({
      state: "ok",
      summary: "ready",
      version: "1.8.23",
    });
    expect(toReportStatus("ready", undefined, "").version).toBeUndefined();
  });

  test("warning maps to warn and error maps to error", () => {
    expect(toReportStatus("warning", { text: "ingest timed out" })).toMatchObject({
      state: "warn",
      summary: "ingest timed out",
    });
    expect(toReportStatus("error", { text: "ingest failed" })).toMatchObject({
      state: "error",
      summary: "ingest failed",
    });
  });

  test("empty text always falls back to a non-empty summary", () => {
    for (const state of ["busy", "success", "warning", "error", "ready"] as const) {
      expect(toReportStatus(state, { text: "   " }).summary.length).toBeGreaterThan(0);
    }
  });
});

function callsReporter(): { calls: ReportStatusInput[]; reporter: StatusReporter } {
  const calls: ReportStatusInput[] = [];
  const reporter: StatusReporter = {
    async reportStatus(input) {
      calls.push(input);
    },
    async clearStatus() {},
  };
  return { calls, reporter };
}

describe("session attach replays the retained status (#255 stuck-row fix)", () => {
  test("setSessionId replay is idempotent", () => {
    const { calls, reporter } = callsReporter();
    _setStatusReporterForTests(reporter);

    initVersion("9.9.9");
    expect(calls.length).toBe(1);
    expect(calls.at(-1)).toMatchObject({
      plugin: "brain",
      state: "ok",
      summary: "ready",
      version: "9.9.9",
    });

    setSessionId("sess-a");
    expect(calls.length).toBe(1);

    setSessionId("sess-b");
    expect(calls.length).toBe(1);

    updateStatus("busy", { text: "x" });
    expect(calls.length).toBe(2);

    // Same payload again must not hit the bus.
    updateStatus("busy", { text: "x" });
    expect(calls.length).toBe(2);

    // A changed payload publishes.
    updateStatus("busy", { text: "y" });
    expect(calls.length).toBe(3);
  });

  test("clearBrainStatus stops publishes until the next activation and resets the dedupe", async () => {
    const calls: ReportStatusInput[] = [];
    let clears = 0;
    const reporter: StatusReporter = {
      async reportStatus(input) {
        calls.push(input);
      },
      async clearStatus() {
        clears++;
      },
    };
    _setStatusReporterForTests(reporter);
    initVersion("9.9.9");
    expect(calls.length).toBe(1);

    await clearBrainStatus();
    expect(clears).toBe(1);

    // A late publish (a fire-and-forget ingest finishing after dispose) is dropped.
    initVersion("9.9.9");
    expect(calls.length).toBe(1);

    // A new activation reopens publishing; the clear reset the dedupe key.
    initStatus(undefined as never, "");
    initVersion("9.9.9");
    expect(calls.length).toBe(2);
  });
});
