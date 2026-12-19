#!/usr/bin/env node
// Browser build (npm run build:web / dev:web): the TypeScript sources in web/ compile to the
// plain ES modules both servers serve (the compiled files are committed, so `npm start` needs no
// build and no node_modules):
//   web/src/*.ts      → public/*.js   (the page)
//   web/shared/*.mts  → lib/*.mjs     (served to the page AND imported by server.mjs / scripts / tests)
//   (default)   type check (tsconfig.json), then emit both — a type error stops the build
//   --no-check  emit only
//   --watch     emit on every save (no check, so a type error never blocks a reload) plus a type
//               check in watch mode that only reports; npm run dev starts this by itself
// No dependencies besides the typescript devDependency (resolved from node_modules).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_CONFIGS = ['web/tsconfig.shared.json', 'web/tsconfig.web.json'];

/** Absolute path of the tsc entry script, or null when typescript is not installed. */
export function tscPath(root = ROOT) {
  try {
    const pkg = createRequire(path.join(root, 'package.json')).resolve('typescript/package.json');
    const bin = path.join(path.dirname(pkg), 'bin', 'tsc');
    return fs.existsSync(bin) ? bin : null;
  } catch { return null; }
}

/** Run tsc once (inherits stdio); returns the exit code. */
export function tscRun(args, { root = ROOT, stdio = 'inherit' } = {}) {
  const tsc = tscPath(root);
  if (!tsc) throw new Error('typescript is not installed — run npm install');
  const r = spawnSync(process.execPath, [tsc, ...args], { cwd: root, stdio });
  return r.status ?? 1;
}

/**
 * Watch mode: emitters for both configs + a reporting type check. Output lines are prefixed
 * `[web]`. Returns { stop() }.
 */
export function watchWeb({ root = ROOT, log = (m) => console.log(`[web] ${m}`) } = {}) {
  const tsc = tscPath(root);
  if (!tsc) { log('typescript is not installed (npm install) — web/ is not rebuilt on save'); return { stop() {} }; }
  const jobs = [
    ...WEB_CONFIGS.map((c) => [path.basename(c, '.json').replace('tsconfig.', ''), ['-p', c, '--watch', '--preserveWatchOutput']]),
    ['check', ['-p', 'tsconfig.json', '--watch', '--preserveWatchOutput']],
  ];
  const kids = jobs.map(([name, args]) => {
    const k = spawn(process.execPath, [tsc, ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    const out = (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      // emitters: only errors matter (the check job prints the type errors once)
      for (const l of lines) if (l.trim() && (name === 'check' || /error/i.test(l))) log(`${name}: ${l.replace(/\x1b\[[0-9;]*m/g, '')}`);
    };
    k.stdout.setEncoding('utf8'); k.stderr.setEncoding('utf8');
    k.stdout.on('data', out); k.stderr.on('data', out);
    k.on('error', (e) => log(`${name}: cannot start tsc: ${e.message}`));
    return k;
  });
  return { stop() { for (const k of kids) if (k.exitCode === null) k.kill('SIGTERM'); } };
}

function main() {
  const argv = process.argv.slice(2);
  if (!tscPath()) { console.error('agent-lab: typescript is not installed — run npm install'); process.exit(1); }
  if (argv.includes('--watch')) {
    const w = watchWeb();
    console.log('[web] watching web/ → public/*.js + lib/*.mjs — Ctrl+C to stop');
    const bye = () => { w.stop(); process.exit(0); };
    process.on('SIGINT', bye);
    process.on('SIGTERM', bye);
    return;
  }
  if (!argv.includes('--no-check')) {
    const code = tscRun(['-p', 'tsconfig.json']);
    if (code !== 0) { console.error('agent-lab: type errors — nothing emitted (npm run build:web -- --no-check emits anyway)'); process.exit(code); }
  }
  for (const c of WEB_CONFIGS) {
    const code = tscRun(['-p', c]);
    if (code !== 0) process.exit(code);
  }
  console.log('web build ok: web/src → public/*.js, web/shared → lib/*.mjs');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
