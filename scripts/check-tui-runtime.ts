// Issue #262 / plugin-lib #79: a TUI module must resolve Solid through the
// opencode host runtime. A plain `solid-js` import creates a second reactive
// runtime, so bridge updates never reach the mounted components.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface SourceFile {
  file: string;
  source: string;
}

export interface PlainSolidImport {
  file: string;
  specifier: string;
}

// An import-like specifier (static, dynamic, require, re-export) after
// comments and regex literals are stripped.
const PLAIN_SOLID_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`](solid-js(?:\/[^"'`]*)?)["'`]/g;

// A slash starts a regex literal only after one of these code characters (or at
// the source start); after an identifier/quote/number it is division.
const REGEX_PRECEDERS = "(,=:[!&|?{};+-*%^~<>";

/**
 * Remove line and block comments from source so a specifier that only appears
 * in a comment cannot produce a false hit. String and template literals are
 * kept verbatim (their bodies are not removed), and regex literals are consumed
 * verbatim once recognised from the preceding code character, so a `//` inside
 * a regex cannot be mistaken for a line comment.
 *
 * A slash starts a regex literal only when the previous non-space code
 * character is an operator/punctuator that cannot end an expression (or the
 * source starts); otherwise it is division and stays normal code.
 */
export function stripComments(source: string): string {
  let out = "";
  let i = 0;
  let prev = ""; // last non-space code character emitted
  const n = source.length;
  while (i < n) {
    const c = source[i]!;
    const next = source[i + 1];

    if (c === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      continue;
    }

    if (c === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      continue;
    }

    if (c === "/" && (prev === "" || REGEX_PRECEDERS.includes(prev))) {
      // Regex literal: copy verbatim until an unescaped `/` outside `[...]`.
      out += c;
      i++;
      let inClass = false;
      while (i < n) {
        const ch = source[i]!;
        if (ch === "\\") {
          out += ch;
          if (i + 1 < n) {
            out += source[i + 1]!;
            i += 2;
            continue;
          }
          i++;
          continue;
        }
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        out += ch;
        i++;
        if (ch === "/" && !inClass) break;
      }
      prev = "/";
      continue;
    }

    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      out += c;
      i++;
      while (i < n) {
        const ch = source[i]!;
        if (ch === "\\") {
          out += ch;
          if (i + 1 < n) {
            out += source[i + 1]!;
            i += 2;
            continue;
          }
          i++;
          continue;
        }
        out += ch;
        i++;
        if (ch === quote) break;
      }
      prev = quote;
      continue;
    }

    out += c;
    if (c.trim() !== "") prev = c;
    i++;
  }
  return out;
}

export function findPlainSolidImports(files: readonly SourceFile[]): PlainSolidImport[] {
  const hits: PlainSolidImport[] = [];
  for (const { file, source } of files) {
    for (const match of stripComments(source).matchAll(PLAIN_SOLID_IMPORT)) {
      hits.push({ file, specifier: match[1]! });
    }
  }
  return hits;
}

export function readDistSources(dir = "dist"): SourceFile[] {
  return readdirSync(dir)
    .filter((name) => /\.(?:js|jsx|mjs|cjs)$/.test(name))
    .map((name) => ({
      file: join(dir, name),
      source: readFileSync(join(dir, name), "utf-8"),
    }));
}

export function assertNoPlainSolidImports(dir = "dist"): void {
  const hits = findPlainSolidImports(readDistSources(dir));
  if (hits.length === 0) return;
  const list = hits
    .map((hit) => `  ${hit.file}: imports "${hit.specifier}"`)
    .join("\n");
  throw new Error(
    "TUI build must resolve Solid through the opencode host runtime " +
      "(plugin-lib #79 / brain #262); plain solid-js imports create a second " +
      `reactive runtime:\n${list}`,
  );
}
