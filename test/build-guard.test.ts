import { describe, expect, test } from "bun:test";
import { join } from "node:path";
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
