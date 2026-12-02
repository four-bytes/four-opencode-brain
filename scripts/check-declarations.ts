// Issue #278: the promoted entry declaration must be self-contained. `dist/`
// ships the two bundles, not the internal module tree, so a relative specifier
// names a file consumers never receive — a broken `types` target that still
// resolves during the build. Every such reference reduces to a quoted relative
// literal: `import … from "./x"`, `export … from "./x"`, `export * from "./x"`,
// `export type { T } from "./x"`, `import("./x").T`, `declare module "./x"` and
// `/// <reference path="./x" />`.

const RELATIVE_SPECIFIER = /["']((?:\.\.?\/)[^"'\n]*)["']/g;

/** Every distinct relative specifier in a declaration file, in source order. */
export function findRelativeDeclarationRefs(source: string): string[] {
  return [...new Set([...source.matchAll(RELATIVE_SPECIFIER)].map((match) => match[1]!))];
}

export function assertSelfContainedDeclaration(source: string, label: string): void {
  const refs = findRelativeDeclarationRefs(source);
  if (refs.length === 0) return;
  throw new Error(
    `${label} references ${refs.join(", ")} — the published d.ts must be self-contained ` +
      "(external imports only), and no relative target ships in dist/.",
  );
}
