// shared.ts — utilities shared by the server entry and the TUI bundle.

/**
 * Build-time version constant.
 *
 * scripts/build.ts injects the package.json version into both bundles: the
 * server through Bun's `define`, the TUI through a prelude in dist/shared.js.
 * A shipped build therefore never reads package.json; VERSION is forwarded
 * through `reportStatus` (the `version` field) and rendered by the shared
 * plugin-lib `StatusPanel`.
 *
 * Dev and test runs see the "dev" fallback because no bundler step ran.
 */
declare const __BRAIN_BUILD_VERSION__: string;

export const VERSION: string =
  typeof __BRAIN_BUILD_VERSION__ === "string" ? __BRAIN_BUILD_VERSION__ : "dev";
