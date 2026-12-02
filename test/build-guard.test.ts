import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findRelativeDeclarationRefs } from "../scripts/check-declarations";
import {
  findPlainSolidImports,
  readDistSources,
  stripComments,
} from "../scripts/check-tui-runtime";

const scan = (source: string) => findPlainSolidImports([{ file: "x.js", source }]);

describe("host Solid runtime guard (#262 / plugin-lib #79)", () => {
  test("accepts the host runtime and @opentui/solid JSX", () => {
    expect(scan('import { createSignal } from "opentui:runtime-module:solid-js";')).toEqual([]);
    expect(scan('import { jsx } from "@opentui/solid/jsx-runtime";')).toEqual([]);
  });

  test("rejects every plain solid-js import form", () => {
    const cases = [
      'import { createSignal } from "solid-js";',
      'import "solid-js";',
      'const { createMemo } = await import("solid-js");',
      'const { createStore } = require("solid-js/store");',
      'export { createSignal } from "solid-js";',
      'import("solid-js")',
      "import(`solid-js`)",
      'import /* comment */ "solid-js";',
      'const re = /\\/\\//; import "solid-js";',
    ];
    for (const source of cases) expect(scan(source).length).toBeGreaterThan(0);
  });

  test("ignores specifiers that only appear in comments", () => {
    const ignored = [
      '// import "solid-js";',
      '/* export { x } from "solid-js" */',
      'const x = 1; // require("solid-js/store")',
      'const name = "solid-js";',
    ];
    for (const source of ignored) expect(scan(source)).toEqual([]);
    // Comments are stripped but real strings survive.
    expect(stripComments('/* c */ import "solid-js";')).toContain('"solid-js"');
    expect(stripComments('// import "solid-js";')).not.toContain("solid-js");
  });

  test("shipped dist has no plain solid-js import", () => {
    expect(
      findPlainSolidImports(readDistSources(join(import.meta.dir, "..", "dist"))),
    ).toEqual([]);
  });
});

describe("entry declaration guard (#278)", () => {
  test("accepts a declaration with external imports only", () => {
    const source = [
      'import type { Hooks } from "@opencode-ai/plugin";',
      "export declare const brain: (hooks: Hooks) => void;",
      'export type { Config } from "@opencode-ai/plugin";',
    ].join("\n");
    expect(findRelativeDeclarationRefs(source)).toEqual([]);
  });

  test("rejects every relative reference form", () => {
    const cases: Array<[string, string]> = [
      ['import type { X } from "./config";', "./config"],
      ['import { X } from "../shared";', "../shared"],
      ['export type { X } from "./config";', "./config"],
      ['export * from "./config";', "./config"],
      ['export type P = import("./config").X;', "./config"],
      ['export declare const p: typeof import("./config");', "./config"],
      ['declare module "./config" { export const x: 1; }', "./config"],
      ['/// <reference path="./types/x.d.ts" />', "./types/x.d.ts"],
    ];
    for (const [source, specifier] of cases) {
      expect(findRelativeDeclarationRefs(source)).toContain(specifier);
    }
  });

  test("shipped entry declaration is self-contained", () => {
    const source = readFileSync(
      join(import.meta.dir, "..", "dist", "four-opencode-brain.d.ts"),
      "utf-8",
    );
    expect(findRelativeDeclarationRefs(source)).toEqual([]);
  });
});
