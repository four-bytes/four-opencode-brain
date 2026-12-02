#!/usr/bin/env bash
# Copy Tree-sitter WASM grammars into dist/.
#
# vec0 is no longer vendored: the loadable extension ships with the `sqlite-vec`
# npm package (platform package selected via os/cpu) and is resolved at runtime
# by src/embed/extensionLoader.ts.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# ---- Copy Tree-sitter WASM files to dist/ ----
echo "[build-wasm] Copying Tree-sitter WASM files..."
WASM_DIR="$ROOT/dist"
mkdir -p "$WASM_DIR"

cp "$ROOT/node_modules/web-tree-sitter/web-tree-sitter.wasm" "$WASM_DIR/" 2>/dev/null || echo "[build-wasm] WARNING: web-tree-sitter.wasm not found"
cp "$ROOT/node_modules/tree-sitter-typescript/tree-sitter-typescript.wasm" "$WASM_DIR/" 2>/dev/null || echo "[build-wasm] WARNING: tree-sitter-typescript.wasm not found"
cp "$ROOT/node_modules/tree-sitter-typescript/tree-sitter-tsx.wasm" "$WASM_DIR/" 2>/dev/null || echo "[build-wasm] WARNING: tree-sitter-tsx.wasm not found"
cp "$ROOT/node_modules/tree-sitter-javascript/tree-sitter-javascript.wasm" "$WASM_DIR/" 2>/dev/null || echo "[build-wasm] WARNING: tree-sitter-javascript.wasm not found"
cp "$ROOT/node_modules/tree-sitter-php/tree-sitter-php.wasm" "$WASM_DIR/" 2>/dev/null || echo "[build-wasm] WARNING: tree-sitter-php.wasm not found"
cp "$ROOT/node_modules/tree-sitter-rust/tree-sitter-rust.wasm" "$WASM_DIR/" 2>/dev/null || echo "[build-wasm] WARNING: tree-sitter-rust.wasm not found"

# ---- Note: Embedding model (GGUF) is downloaded at runtime ----
# The real embedding model (all-MiniLM-L6-v2.Q8_0.gguf, ~25 MB) is downloaded
# on first use to ~/.cache/four-opencode-brain/models/ by src/embed/modelDownloader.ts.
# No build-time model bundling required.
