#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WASM_DIR="$ROOT_DIR/wasm"
OUT_DIR="$ROOT_DIR/src/wasm-pkg"

cargo build \
  --manifest-path "$WASM_DIR/Cargo.toml" \
  --target wasm32-unknown-unknown \
  --release \
  --locked

mkdir -p "$OUT_DIR"
wasm-bindgen \
  --target web \
  --out-dir "$OUT_DIR" \
  "$WASM_DIR/target/wasm32-unknown-unknown/release/tether_wasm.wasm"

echo "Built WASM bindings into $OUT_DIR"
