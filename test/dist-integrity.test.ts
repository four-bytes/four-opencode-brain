import { describe, test, expect } from "bun:test";
import { readFileSync, existsSync } from "fs";
import { join } from "path";

const DIST_PATH = join(import.meta.dir, "..", "dist", "four-opencode-brain.js");
const TUI_DIST_PATH = join(import.meta.dir, "..", "dist", "four-opencode-brain-tui.jsx");
const PROGRESS_DIST_PATH = join(import.meta.dir, "..", "dist", "progress.jsx");
const SPINNER_DIST_PATH = join(import.meta.dir, "..", "dist", "spinner.jsx");

describe("dist-integrity", () => {
  const dist = readFileSync(DIST_PATH, "utf-8");

  test("forProject is present at least 1 time (call site)", () => {
    const matches = dist.match(/forProject/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(1);
  });

  test("forService is present at least 2 times (definition + call site)", () => {
    const matches = dist.match(/forService/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  test("forSession is present at least 1 time (definition)", () => {
    const matches = dist.match(/forSession/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(1);
  });

  test("version is read dynamically from package.json (not inlined)", () => {
    // The dist must contain readFileSync + package.json to prove version is read at runtime
    const hasReadFileSync = /readFileSync/.test(dist);
    const hasPackageJson = /package\.json/.test(dist);
    expect(hasReadFileSync).toBe(true);
    expect(hasPackageJson).toBe(true);
  });

  test("TUI bundle imports TUI components from the plugin lib", () => {
    const tui = readFileSync(TUI_DIST_PATH, "utf-8");
    expect(tui).toContain("@four-bytes/opencode-plugin-lib/tui-components");
  });

  test("inlined progress/spinner artifacts are no longer emitted", () => {
    expect(existsSync(PROGRESS_DIST_PATH)).toBe(false);
    expect(existsSync(SPINNER_DIST_PATH)).toBe(false);
  });
});

// Issue #133 — the Brain status bar must have exactly one ProgressBar render
// site, mounted at most once per variant, so the duplicate/orphan bar reported
// for the non-centered sidebar cannot come back.
describe("tui ProgressBar render guard (#133)", () => {
  const src = readFileSync(join(import.meta.dir, "..", "src", "tui.tsx"), "utf-8");
  const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
  const sidebarStart = src.indexOf('props.variant === "sidebar"');
  const homeStart = src.indexOf('props.variant === "home"');
  const sidebarBranch = src.slice(sidebarStart, homeStart);
  const homeBranch = src.slice(homeStart);

  test("variant branches are locatable", () => {
    expect(sidebarStart).toBeGreaterThan(-1);
    expect(homeStart).toBeGreaterThan(sidebarStart);
  });

  test("declares exactly one ProgressBar render site", () => {
    expect(count(src, "<ProgressBar")).toBe(1);
  });

  test("the ProgressBar lives in the shared StatusProgress helper", () => {
    const helperStart = src.indexOf("const StatusProgress");
    expect(helperStart).toBeGreaterThan(-1);
    const helperEnd = src.indexOf("return (", helperStart);
    expect(count(src.slice(helperStart, helperEnd), "<ProgressBar")).toBe(1);
  });

  test("sidebar and home each mount StatusProgress exactly once", () => {
    expect(count(sidebarBranch, "<StatusProgress")).toBe(1);
    expect(count(homeBranch, "<StatusProgress")).toBe(1);
  });

  test("no orphan ProgressBar exists outside the StatusProgress helper", () => {
    const helperStart = src.indexOf("const StatusProgress");
    const helperEnd = src.indexOf("return (", helperStart);
    expect(count(src.slice(0, helperStart) + src.slice(helperEnd), "<ProgressBar")).toBe(0);
  });

  test("both StatusProgress mounts sit behind the showProgress() guard", () => {
    expect(count(src, "<StatusProgress")).toBe(2);
    for (const [name, branch] of [
      ["sidebar", sidebarBranch],
      ["home", homeBranch],
    ] as const) {
      const mount = branch.indexOf("<StatusProgress");
      expect(mount).toBeGreaterThan(-1);
      const guard = branch.lastIndexOf("<Show when={showProgress()}>", mount);
      expect(guard).toBeGreaterThan(-1);
      const guardEnd = branch.indexOf("</Show>", guard);
      // The mount must fall inside the guard block of its own variant branch.
      expect(guardEnd, `${name} mount not wrapped by showProgress()`).toBeGreaterThan(mount);
    }
  });
});
