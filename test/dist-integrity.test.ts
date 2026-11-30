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

  test("TUI bundle subscribes through the shared bus and uses the shared components", () => {
    const tui = readFileSync(TUI_DIST_PATH, "utf-8");
    expect(tui).toContain("useServiceBus");
    expect(tui).toContain("tui-components");
    expect(tui).not.toContain("StatusPanel");
    expect(tui).not.toContain("StatusLine");
    expect(tui).not.toContain("usePluginStatuses");
  });

  test("inlined progress/spinner artifacts are no longer emitted", () => {
    expect(existsSync(PROGRESS_DIST_PATH)).toBe(false);
    expect(existsSync(SPINNER_DIST_PATH)).toBe(false);
  });
});

// Issue #255 — decision option B: keep the server-side `reportStatus`/dedupe/
// idempotent replay untouched and restore the pre-PR live status row. The row
// owns Solid signals and is fed from the shared channel `status/plugin/brain`,
// so the host renderer repaints it; no plugin-lib StatusPanel/StatusLine mount.
describe("tui status surface (#255)", () => {
  const src = readFileSync(join(import.meta.dir, "..", "src", "tui.tsx"), "utf-8");
  const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

  test("imports the renderer primitives and subscribes to status/plugin/brain", () => {
    expect(src).toMatch(/import\s*\{\s*createSignal,\s*Show\s*\}\s*from\s*"solid-js"/);
    expect(src).toContain('useServiceBus("status", () => "plugin", "brain"');
  });

  test("progress bar colours come from the opencode theme, no literals (#266)", () => {
    expect(src).toContain("statusThemeFromOpencode(theme())");
    expect(src).toContain("fillBg={colors().busy}");
    expect(src).toContain("unfillBg={colors().track}");
    expect(src).not.toMatch(/"#[0-9a-fA-F]{3,6}"/);
  });

  test("renders exactly one ProgressBar site and two Spinner sites", () => {
    expect(count(src, "<ProgressBar")).toBe(1);
    expect(count(src, "<StatusProgress")).toBe(2);
    expect(count(src, "<Spinner")).toBe(2);
    expect(src).toContain('"connecting…"');
  });

  test("does not mount the looping plugin-lib guarded components", () => {
    expect(count(src, "<StatusPanel")).toBe(0);
    expect(count(src, "<StatusLine")).toBe(0);
    expect(src).not.toContain("usePluginStatuses");
    expect(src).not.toContain("createRoot");
    expect(src).not.toContain("createMemo");
    expect(src).not.toContain("status-port-");
    expect(src).not.toContain("discoverPollEndpoint");
    expect(src).not.toContain("deriveProjectId");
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
