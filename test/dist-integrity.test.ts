import { describe, test, expect } from "bun:test";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import {
  toReportStatus,
  initVersion,
  setSessionId,
  _setStatusReporterForTests,
} from "../src/status";
import type { ReportStatusInput, StatusReporter } from "@four-bytes/opencode-plugin-lib";

const DIST_PATH = join(import.meta.dir, "..", "dist", "four-opencode-brain.js");
const TUI_DIST_PATH = join(import.meta.dir, "..", "dist", "four-opencode-brain-tui.jsx");
const PROGRESS_DIST_PATH = join(import.meta.dir, "..", "dist", "progress.jsx");
const SPINNER_DIST_PATH = join(import.meta.dir, "..", "dist", "spinner.jsx");

describe("dist-integrity", () => {
  const dist = readFileSync(DIST_PATH, "utf-8");

  test("server publishes status on the shared plugin-lib channel", () => {
    expect(dist).toContain("status/plugin");
  });

  test("old ad-hoc status server and port discovery file are gone", () => {
    expect(dist).not.toContain("status-port-");
    expect(dist).not.toContain("Failed to start status server");
  });

  test("version is read dynamically from package.json (not inlined)", () => {
    // The dist must contain readFileSync + package.json to prove version is read at runtime
    const hasReadFileSync = /readFileSync/.test(dist);
    const hasPackageJson = /package\.json/.test(dist);
    expect(hasReadFileSync).toBe(true);
    expect(hasPackageJson).toBe(true);
  });

  test("TUI bundle imports the status hook and guarded components from the plugin lib", () => {
    const tui = readFileSync(TUI_DIST_PATH, "utf-8");
    expect(tui).toContain("@four-bytes/opencode-plugin-lib/tui-components");
    expect(tui).toContain("usePluginStatuses");
  });

  test("inlined progress/spinner artifacts are no longer emitted", () => {
    expect(existsSync(PROGRESS_DIST_PATH)).toBe(false);
    expect(existsSync(SPINNER_DIST_PATH)).toBe(false);
  });
});

// Issue #255 — brain no longer renders its own status rows. The plugin-lib
// components own the single-render guard; brain must mount each exactly once.
describe("tui shared status components (#255)", () => {
  const src = readFileSync(join(import.meta.dir, "..", "src", "tui.tsx"), "utf-8");
  const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

  test("mounts StatusPanel once on home and StatusLine once in the sidebar", () => {
    expect(count(src, "<StatusPanel")).toBe(1);
    expect(count(src, "<StatusLine")).toBe(1);
    expect(src).toMatch(/home_bottom:\s*\(\)\s*=>\s*<StatusPanel/);
    expect(src).toMatch(/sidebar_content:\s*\(\)\s*=>\s*<StatusLine/);
  });

  test("subscribes through usePluginStatuses and imports the guarded components", () => {
    expect(src).toContain("usePluginStatuses");
    expect(src).toContain("@four-bytes/opencode-plugin-lib/tui-components");
  });

  test("no ad-hoc status row, progress bar or port discovery remains", () => {
    expect(count(src, "<ProgressBar")).toBe(0);
    expect(count(src, "<Spinner")).toBe(0);
    expect(src).not.toContain("useServiceBus");
    expect(src).not.toContain("status-port-");
  });

  test("cannot get stuck on a permanent connection placeholder", () => {
    expect(src).not.toContain('"connecting…"');
    expect(src).not.toContain("createSignal");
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
    expect(toReportStatus("ready", undefined, "1.8.23")).toMatchObject({
      state: "ok",
      summary: "v1.8.23 ready",
    });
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

describe("session attach replays the retained status (#255 stuck-row fix)", () => {
  test("setSessionId re-publishes the last status", () => {
    const calls: ReportStatusInput[] = [];
    const reporter: StatusReporter = {
      async reportStatus(input) {
        calls.push(input);
      },
      async clearStatus() {},
    };
    _setStatusReporterForTests(reporter);

    initVersion("9.9.9");
    expect(calls.at(-1)).toMatchObject({
      plugin: "brain",
      state: "ok",
      summary: "v9.9.9 ready",
    });

    const before = calls.length;
    setSessionId("sess-after-restart");
    expect(calls.length).toBe(before + 1);
    expect(calls.at(-1)).toMatchObject({
      plugin: "brain",
      state: "ok",
      summary: "v9.9.9 ready",
    });
  });
});
