import { rmSync, renameSync } from "node:fs";
import { assertNoPlainSolidImports } from "./check-tui-runtime";

const { version } = (await Bun.file("package.json").json()) as { version: string };
const versionLiteral = JSON.stringify(version);

// 1. Clear dist
rmSync("dist", { recursive: true, force: true });

// 2. Plugin + CLI build: Bun bundler on clean dist (FIRST — no stale artifacts).
// `define` inlines the package.json version so neither bundle reads it at runtime.
// The CLI is a second entrypoint rather than `bin: src/cli.ts`: npm force-includes
// a bin target but none of its imports, so a source-file bin dies on install (#278).
const externals: string[] = [
  // vec0 comes from the npm package, resolved at runtime from the plugin
  // directory — never inline it into the bundle (brain #276).
  "sqlite-vec",
  "sqlite-vec-*",
];
if (process.env.BRAIN_EMBED_ENABLE === "true" || process.env.BRAIN_EMBED_ENABLE === "1") {
  externals.push("@node-llama-cpp/*");
}
const build = await Bun.build({
  entrypoints: ["src/four-opencode-brain.ts", "src/cli.ts"],
  outdir: "dist",
  target: "bun",
  external: externals,
  define: { __BRAIN_BUILD_VERSION__: versionLiteral },
  minify: process.env.NODE_ENV === "production",
});

if (!build.success) {
  for (const log of build.logs) console.error(log);
  process.exit(1);
}

// 2b. The CLI's shebang is what makes `bin` work when npm symlinks dist/cli.js
//     into node_modules/.bin — a bundle without the first line fails to exec.
const cliFile = "dist/cli.js";
const cliSource = await Bun.file(cliFile).text();
if (!cliSource.startsWith("#!")) {
  await Bun.write(cliFile, `#!/usr/bin/env bun\n${cliSource}`);
}

// 3. Copy Tree-sitter WASM assets (adds to dist/)
await Bun.$`bash scripts/build-vec.sh`;

// 4. TUI build: tsc strips types, preserves JSX → four-opencode-brain-tui.*
await Bun.$`bunx tsc --project tsconfig.tui.json`;
renameSync("dist/tui.jsx", "dist/four-opencode-brain-tui.jsx");
renameSync("dist/tui.d.ts", "dist/four-opencode-brain-tui.d.ts");

// 5. Inject the same version constant into the TUI bundle. tsc cannot substitute
// constants, so the prelude defines the identifier Bun's `define` replaced in the
// server bundle. The emitted src/shared.ts module reads it at load time.
const sharedFile = "dist/shared.js";
const sharedSource = await Bun.file(sharedFile).text();
if (!sharedSource.includes("__BRAIN_BUILD_VERSION__")) {
  throw new Error(
    "dist/shared.js is missing __BRAIN_BUILD_VERSION__ — did src/tui.tsx stop importing ./shared?",
  );
}
await Bun.write(sharedFile, `const __BRAIN_BUILD_VERSION__ = ${versionLiteral};\n${sharedSource}`);

// 5b. Server declarations: `exports.*.types` names dist/four-opencode-brain.d.ts,
//     so that file has to exist in the tarball. tsc emits the entry's declaration
//     beside one for every internal module; the tree goes to a scratch outDir and
//     only the public entry declaration is promoted into dist/ (#278).
const typesTmp = ".cache/types";
rmSync(typesTmp, { recursive: true, force: true });
const tscTypes = Bun.spawnSync([
  "bunx", "tsc", "--project", "tsconfig.json",
  "--emitDeclarationOnly", "--outDir", typesTmp,
]);
if (tscTypes.exitCode !== 0) {
  console.error(tscTypes.stderr.toString());
  process.exit(1);
}

const entryDeclaration = `${typesTmp}/four-opencode-brain.d.ts`;
const entryDeclarationSource = await Bun.file(entryDeclaration).text();
// A relative import would point at a module that does not ship (dist/ holds only
// the bundles), so it would be a broken types target even though the file exists.
if (/^\s*import[^;\n]*from\s*["']\.\.?\//m.test(entryDeclarationSource)) {
  throw new Error(
    `${entryDeclaration} imports a local module — the published d.ts must be self-contained (external imports only).`,
  );
}
await Bun.write("dist/four-opencode-brain.d.ts", entryDeclarationSource);

// 6. Host Solid runtime only (plugin-lib #79 / brain #262): fail the build if
// any shipped dist module imports plain solid-js instead of the host runtime.
assertNoPlainSolidImports("dist");

// Report outputs
for (const out of build.outputs) {
  console.log(`  ${out.path.padEnd(46)} ${(out.size / 1024).toFixed(2)} KB`);
}
for (const f of ["dist/four-opencode-brain-tui.jsx", "dist/four-opencode-brain-tui.d.ts", "dist/four-opencode-brain.d.ts", "dist/cli.js"]) {
  const file = Bun.file(f);
  if (await file.exists()) {
    const size = (await file.arrayBuffer()).byteLength;
    console.log(`  ${f.padEnd(46)} ${(size / 1024).toFixed(2)} KB`);
  }
}
console.log(`\n✅ Built (Bun server+CLI → WASM → tsc TUI → d.ts)`);
