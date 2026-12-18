#!/usr/bin/env node
// Launcher (npm start / demo / tail / lan): runs the Node server (server.mjs) or the Rust port
// (rust/target/release/agent-lab) with the same arguments.
//  - AGENT_LAB_IMPL=node | rust picks one explicitly.
//  - Otherwise: phase 1 (RUST_DEFAULT = false) runs Node. Phase 2 (RUST_DEFAULT = true) runs Rust
//    when the release binary is newer than every file under rust/src, else Node with a one-line notice.
// The child shares our stdio; SIGINT / SIGTERM are forwarded and its exit code is passed through.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Phase switch: flip to true once the Rust server is the default. */
export const RUST_DEFAULT = false;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RUST_BIN = path.join(ROOT, 'rust', 'target', 'release', process.platform === 'win32' ? 'agent-lab.exe' : 'agent-lab');
const RUST_SRC = path.join(ROOT, 'rust', 'src');

/** Newest mtime (ms) of the files under `dir` (0 when it cannot be read). */
function newestMtime(dir) {
  let max = 0;
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const d of list) {
    const f = path.join(dir, d.name);
    if (d.isDirectory()) max = Math.max(max, newestMtime(f));
    else { try { max = Math.max(max, fs.statSync(f).mtimeMs); } catch { /* gone meanwhile */ } }
  }
  return max;
}

/** 'missing' | 'stale' (older than some rust/src file) | 'fresh'. */
export function binaryState(bin = RUST_BIN, src = RUST_SRC) {
  let st;
  try { st = fs.statSync(bin); } catch { return 'missing'; }
  return st.mtimeMs > newestMtime(src) ? 'fresh' : 'stale';
}

/**
 * Which server to run: { impl: 'node' | 'rust', notice: string | null, error: string | null }.
 * Pure apart from `state()`, so tests can drive it.
 */
export function chooseImpl({ env = process.env.AGENT_LAB_IMPL, rustDefault = RUST_DEFAULT, state = () => binaryState() } = {}) {
  const want = String(env || '').trim().toLowerCase();
  if (want === 'node') return { impl: 'node', notice: null, error: null };
  if (want === 'rust') {
    const s = state();
    if (s === 'missing') return { impl: 'rust', notice: null, error: `agent-lab: no Rust build at ${path.relative(ROOT, RUST_BIN)} — run npm run build:rust` };
    return { impl: 'rust', notice: s === 'stale' ? 'agent-lab: the Rust build is older than rust/src — run npm run build:rust' : null, error: null };
  }
  if (want) return { impl: 'node', notice: null, error: `agent-lab: AGENT_LAB_IMPL must be node or rust (got ${JSON.stringify(env)})` };
  if (!rustDefault) return { impl: 'node', notice: null, error: null };
  const s = state();
  if (s === 'fresh') return { impl: 'rust', notice: null, error: null };
  return { impl: 'node', notice: `agent-lab: ${s === 'missing' ? 'no Rust build' : 'the Rust build is out of date'} — running the Node server (npm run build:rust)`, error: null };
}

function main() {
  const args = process.argv.slice(2);
  const pick = chooseImpl();
  if (pick.error) { console.error(pick.error); process.exit(1); }
  if (pick.notice) console.error(pick.notice);
  const [cmd, argv] = pick.impl === 'rust' ? [RUST_BIN, args] : [process.execPath, [path.join(ROOT, 'server.mjs'), ...args]];
  const env = pick.impl === 'rust' && !process.env.AGENT_LAB_ROOT ? { ...process.env, AGENT_LAB_ROOT: ROOT } : process.env;
  const child = spawn(cmd, argv, { stdio: 'inherit', env });
  const forward = (sig) => () => { if (child.exitCode === null && child.signalCode === null) child.kill(sig); };
  const onInt = forward('SIGINT'), onTerm = forward('SIGTERM');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  child.on('error', (e) => { console.error(`agent-lab: cannot start ${cmd}: ${e.message}`); process.exit(1); });
  child.on('exit', (code, signal) => {
    if (signal) {
      // die the same way the child did (the shell then sees 128 + n)
      process.off('SIGINT', onInt); process.off('SIGTERM', onTerm);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
