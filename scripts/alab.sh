#!/usr/bin/env bash
# Rebuild everything, then run the Rust server of Agent Lab. Meant to be called from anywhere
# (e.g. alias alab=/path/to/agent-lab/scripts/alab.sh):
#   - run inside another agent-lab clone (its root folder) → hands over to that clone's own script
#   - anywhere else → builds and runs the clone this script lives in
#   1. npm ci          when node_modules is missing or package-lock.json is newer (typescript only)
#   2. build:web       type check + compile web/ → public/*.js + lib/*.mjs (a type error stops here)
#   3. cargo build --release
#   4. rust/target/release/agent-lab[.exe] "$@"   (e.g. --lan, --demo, --tail <project>, --port N)
# Any failing step stops the script, so an old build is never started by mistake.
# --clean  (first argument) runs `cargo clean` first for a from-scratch Rust build.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -x "$PWD/scripts/alab.sh" ] && [ -f "$PWD/rust/Cargo.toml" ] && [ "$(pwd -P)" != "$(cd "$ROOT" && pwd -P)" ]; then
  exec "$PWD/scripts/alab.sh" "$@"
fi
cd "$ROOT"
echo "[alab] $ROOT"
if [ "${1:-}" = "--clean" ]; then shift; cargo clean --manifest-path rust/Cargo.toml; fi
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules ]; then npm ci --no-audit --no-fund; fi
npm run -s build:web
BIN=./rust/target/release/agent-lab
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    # Windows (Git Bash): a running agent-lab.exe is locked against writes but not renames, so
    # move it aside or cargo cannot replace it; old copies go once nothing runs them
    BIN=$BIN.exe
    rm -f "$BIN".old-* 2>/dev/null || true
    if [ -f "$BIN" ] && ! (: >> "$BIN") 2>/dev/null; then mv -f "$BIN" "$BIN.old-$$"; fi
    ;;
esac
cargo build --release --manifest-path rust/Cargo.toml
exec "$BIN" "$@"
