#!/usr/bin/env node
// Dev mode supervisor (npm run dev): runs server.mjs --dev as a child process and watches the repo.
//  - server.mjs, lib/**, hooks/**  → restart the server (state is handed over in memory, via IPC)
//  - public/** (and shared lib/**) → open pages hot-swap the stylesheet or reload, keeping UI state
// Saves are debounced into one batch; a crashed server waits for the next change (no restart loop).
// --rust: runs the Rust port (rust/target/release/agent-lab --dev) instead, with the same IPC
//   handoff; rust/src/** → cargo build --release, then restart (a failed build keeps the old server).
// No dependencies: fs.watch per directory + child_process.fork / spawn.
import fs from 'node:fs';
import path from 'node:path';
import { fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planBatch, createDebouncer, onChildExit } from '../lib/live.mjs';
import { RUST_BIN, binaryState } from './run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'server.mjs');
const RUST = process.argv.includes('--rust');
const WATCH_DIRS = RUST ? ['lib', 'public', 'rust/src'] : ['', 'lib', 'hooks', 'public'];
const args = process.argv.slice(2).filter((a) => a !== '--dev' && a !== '--rust');
const log = (m) => console.log(`[dev] ${m}`);

let child = null;
let expected = false;     // we asked the current child to stop
let shuttingDown = false;
let handoff = null;       // last lab state the server sent us (memory only, never written to disk)
let killTimer = null;

function start() {
  expected = false;
  const stdio = ['inherit', 'inherit', 'inherit', 'ipc'];
  const c = RUST
    ? spawn(RUST_BIN, [...args, '--dev'], { cwd: process.cwd(), stdio, env: { ...process.env, AGENT_LAB_ROOT: process.env.AGENT_LAB_ROOT || ROOT } })
    : fork(SERVER, [...args, '--dev'], { cwd: process.cwd(), stdio });
  child = c;
  c.on('message', (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'hello') c.send({ type: 'restore', handoff });
    else if (m.type === 'handoff' && m.handoff) handoff = m.handoff;
  });
  c.on('error', (e) => log(`cannot start ${RUST ? RUST_BIN : SERVER}: ${e.message}`));
  c.on('exit', (code, signal) => {
    clearTimeout(killTimer);
    if (child === c) child = null;
    const next = onChildExit({ expected, shuttingDown });
    if (next === 'exit') process.exit(0);
    if (next === 'start') start();
    else log(`server stopped (${signal || 'exit ' + code}) — fix the error and save; waiting for changes…`);
  });
}

function stop() {
  if (!child) return false;
  expected = true;
  child.kill('SIGTERM');
  const c = child;
  killTimer = setTimeout(() => { if (child === c) c.kill('SIGKILL'); }, 3000);
  return true;
}

// --rust: one cargo build at a time; changes during a build queue exactly one more.
let building = false;
let buildAgain = false;
function cargoBuild(done) {
  if (building) { buildAgain = true; return; }
  building = true;
  log('cargo build --release …');
  const b = spawn('cargo', ['build', '--release', '--manifest-path', path.join(ROOT, 'rust', 'Cargo.toml')], { cwd: ROOT, stdio: 'inherit' });
  const finish = (ok) => {
    building = false;
    if (shuttingDown) return;
    if (buildAgain) { buildAgain = false; cargoBuild(done); return; }
    done(ok);
  };
  b.on('error', (e) => { log(`cannot run cargo: ${e.message}`); finish(false); });
  b.on('exit', (code) => finish(code === 0));
}

function apply(batch) {
  const plan = planBatch(batch);
  if (!plan.files.length) return;
  const shown = plan.files.slice(0, 3).join(', ') + (plan.files.length > 3 ? ` +${plan.files.length - 3}` : '');
  // the Rust server reads no lib/*.mjs: only rust/ changes restart it
  if (RUST) plan.restart = plan.files.some((f) => f.startsWith('rust/'));
  if (RUST && plan.restart) {
    log(`changed ${shown} → rebuilding the Rust server`);
    cargoBuild((ok) => {
      if (!ok) { log('build failed — the running server keeps going; fix the error and save'); return; }
      log('build ok → restarting the server');
      if (!stop()) start();
    });
  } else if (plan.restart) {
    log(`changed ${shown} → restarting the server`);
    if (!stop()) start(); // crashed earlier: just start again
  } else if (child && child.connected) {
    log(`changed ${shown} → ${plan.js ? 'reloading' : 'restyling'} open pages`);
    child.send({ type: 'assets' });
  }
}

const debounce = createDebouncer(apply, { wait: 150, maxWait: 1000 });

function watchDir(rel) {
  const dir = path.join(ROOT, rel);
  let w;
  try { w = fs.watch(dir, (ev, name) => { if (name) debounce.push(path.posix.join(rel.split(path.sep).join('/'), String(name).split(path.sep).join('/'))); }); } catch { return; }
  w.on('error', () => {});
  if (!rel) return; // the repo root itself: only server.mjs matters, no subfolders
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith('.')) watchDir(path.join(rel, d.name));
}

for (const d of WATCH_DIRS) watchDir(d);
if (RUST) {
  log('watching rust/src/, lib/, public/ (Rust server) — Ctrl+C to stop');
  if (binaryState() === 'fresh') start();
  else cargoBuild((ok) => { if (ok) start(); else log('build failed — fix the error and save; waiting for changes…'); });
} else {
  log('watching server.mjs, lib/, hooks/, public/ — Ctrl+C to stop');
  start();
}

const bye = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  debounce.cancel();
  if (!stop()) process.exit(0);
};
process.on('SIGINT', bye);
process.on('SIGTERM', bye);
