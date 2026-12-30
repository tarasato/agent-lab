#!/usr/bin/env node
// Agent Lab in the background, for the plugin (skills/lab, __init__.py) and for a terminal:
//   node scripts/lab.mjs start [options of the server]   status   stop   build [--source]   check   update
// What has to survive an update of the plugin lies outside of it, in $XDG_DATA_HOME/agent-lab (~/.local/share/agent-lab,
// on Windows %LOCALAPPDATA%\agent-lab): the Rust server, the user's own sounds, the pid and the log.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RUST_BIN, binaryState } from './run.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIN = process.platform === 'win32';
const HELP = 'node scripts/lab.mjs start [options of the server] | status | stop | build [--source] | check | update';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function dataDir(env = process.env, home = os.homedir()) {
  return path.join((WIN ? env.LOCALAPPDATA : env.XDG_DATA_HOME) || path.join(home, '.local', 'share'), 'agent-lab');
}

/** The files of a release and their checksums, as committed (scripts/release.mjs). */
export const PREBUILT = path.join(ROOT, 'rust', 'prebuilt.json');
const DOWNLOADS = 'https://github.com/tarasato/agent-lab/releases/download';
export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** One hash of all that the Rust server is built from (line ends do not count: git may change them on Windows). */
export function sourcesHash(root = ROOT) {
  const hash = crypto.createHash('sha1'), add = (f) => { hash.update(path.relative(root, f).replace(/\\/g, '/')); hash.update(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')); };
  const walk = (dir) => { for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const f = path.join(dir, d.name); if (d.isDirectory()) walk(f); else add(f); } };
  for (const f of ['Cargo.toml', 'Cargo.lock']) add(path.join(root, 'rust', f));
  walk(path.join(root, 'rust', 'src'));
  add(path.join(root, 'lib', 'winsys.ps1')); // compiled in
  return hash.digest('hex').slice(0, 12);
}

/** The built server of exactly these sources: its name holds their hash, so an update asks for a new one. */
export function builtServer(root = ROOT, data = dataDir()) {
  return path.join(data, 'bin', `agent-lab-${sourcesHash(root)}${WIN ? '.exe' : ''}`);
}

/** This system as the release names it; Linux without glibc (Alpine) has no file there. */
const here = () => `${process.platform}${process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime ? '-musl' : ''}-${process.arch}`;

/**
 * The ready-made server for this system out of the release, or null when there is none for it or for these sources.
 * Its checksum has to be the one in the repository.
 */
export async function download({ list = JSON.parse(fs.readFileSync(PREBUILT, 'utf8')), sources = sourcesHash(), platform = here(), get = fetch } = {}) {
  const want = list.sources === sources && list.sha256[platform];
  if (!want) return null;
  const r = await get(`${DOWNLOADS}/${list.tag}/agent-lab-${sources}-${platform}.gz`, { signal: AbortSignal.timeout(180_000) });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const bin = zlib.gunzipSync(Buffer.from(await r.arrayBuffer()), { maxOutputLength: 100e6 });
  if (sha256(bin) !== want) throw new Error('the checksum is not the one in the repository');
  return bin;
}

/** What to start: { rust, cmd, args, env }. The password goes through the environment, out of the process list. */
export function plan(argv, { root = ROOT, data = dataDir(), env = process.env, rustBin = RUST_BIN, state = binaryState } = {}) {
  const args = [...argv], more = {};
  const at = args.indexOf('--pwd');
  if (at >= 0) {
    if (!args[at + 1] || args[at + 1].startsWith('--')) throw new Error('--pwd needs a password (one that does not start with --)');
    more.AGENT_LAB_PWD = args[at + 1]; args.splice(at, 2);
  }
  if (!args.includes('--sounds') && !fs.existsSync(path.join(root, 'sounds'))) args.push('--sounds', path.join(data, 'sounds'));
  const built = builtServer(root, data), bin = fs.existsSync(built) ? built : state(rustBin) === 'fresh' ? rustBin : null;
  return { rust: !!bin, cmd: bin || process.execPath, args: bin ? args : [path.join(root, 'server.mjs'), ...args], env: { ...env, AGENT_LAB_ROOT: root, ...more } };
}

export function portOf(argv, env = process.env) {
  const i = argv.lastIndexOf('--port');
  return (i >= 0 ? Number(argv[i + 1]) : Number(env.AGENT_LAB_PORT)) || 6767;
}

/** 'lab', 'other' (something else answers) or null (nothing there). */
function whoAnswers(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 1500 }, (res) => {
      let s = ''; res.setEncoding('utf8');
      res.on('data', (c) => { s += c; if (s.length > 1e6) res.destroy(); });
      res.on('close', () => resolve(s.includes('<title>Agent Lab</title>') ? 'lab' : 'other'));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? null : 'other'));
  });
}

const files = (data = dataDir()) => ({ pid: path.join(data, 'server.json'), log: path.join(data, 'server.log') });

/** The server that `start` left behind, while it runs: { pid, port, rust }. A pid that now belongs to another program does not count. */
function ours() {
  try {
    const s = JSON.parse(fs.readFileSync(files().pid, 'utf8'));
    process.kill(s.pid, 0);
    if (!WIN && !/agent-lab|server\.mjs/.test(spawnSync('ps', ['-p', String(s.pid), '-o', 'args='], { encoding: 'utf8' }).stdout || 'agent-lab')) return null;
    return s;
  } catch { return null; }
}

/** How it was started, for `update` to start it so again. A password is not kept, only that there was one. */
export function memo(argv, env = process.env) {
  const args = [...argv], at = args.indexOf('--pwd');
  if (at >= 0) args.splice(at, 2);
  return { args, pwd: at >= 0 || !!env.AGENT_LAB_PWD };
}

const VERSION_FILE = 'https://raw.githubusercontent.com/tarasato/agent-lab/main/.claude-plugin/plugin.json';
const versionOf = (root) => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
export function newer(a, b) {
  if (!/^\d{1,6}(\.\d{1,6}){0,3}$/.test(a)) return false;
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
async function latest(get = fetch) {
  const r = await get(VERSION_FILE, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  return String((await r.json()).version);
}
async function check() {
  const have = versionOf(ROOT), is = await latest();
  return newer(is, have) ? `Agent Lab ${is} is out, you have ${have}. \`update\` installs it.` : `Agent Lab ${have} is the newest version.`;
}

/** Who installed this copy, by the folder that it lies in, and what brings it up to date: { who, commands, env, after }. */
export function installer(root = ROOT, env = process.env, home = os.homedir()) {
  const at = root.replace(/\\/g, '/').replace(/\/$/, ''), name = 'agent-lab';
  if (at.includes('/plugins/cache/')) {
    const base = at.split('/plugins/cache/')[0];
    if (path.basename(base) === '.codex' || base === (env.CODEX_HOME || '').replace(/\\/g, '/')) return { who: 'codex', commands: [['codex', 'plugin', 'marketplace', 'upgrade', name]], env: {}, after: 'Start Codex again.' };
    // the profile that has this copy; `plugin update` alone only looks at the copy of the marketplace on this computer
    return { who: 'claude', commands: [['claude', 'plugin', 'marketplace', 'update', name], ['claude', 'plugin', 'update', `${name}@${name}`]],
      env: base === `${home.replace(/\\/g, '/')}/.claude` ? {} : { CLAUDE_CONFIG_DIR: base }, after: 'Type /reload-plugins in the sessions that are open.' };
  }
  if (at.includes('/.hermes/')) return { who: 'hermes', commands: [['hermes', 'plugins', 'update', name]], env: {}, after: 'Start Hermes again.' };
  return { who: 'git', commands: [['git', '-C', root, 'pull', '--ff-only']], env: {}, after: '' };
}

/** The copy to go on with: each version of a plugin has a folder of its own, beside this one. */
export function newestCopy(root = ROOT) {
  const beside = path.dirname(root);
  if (!root.replace(/\\/g, '/').includes('/plugins/cache/')) return root;
  return fs.readdirSync(beside).filter((d) => fs.existsSync(path.join(beside, d, 'scripts', 'lab.mjs')))
    .map((d) => path.join(beside, d)).reduce((best, d) => (newer(versionOf(d), versionOf(best)) ? d : best), root);
}

/** The newest version, its server, and the page again as it was. Sounds, settings and the map lie outside of the plugin. */
async function update() {
  const have = versionOf(ROOT), is = await latest();
  if (!newer(is, have)) return `Agent Lab ${have} is the newest version.`;
  const by = installer(), said = [], run = (cmd, args, env = {}) => spawnSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, ...env }, shell: WIN && cmd !== process.execPath });
  for (const [cmd, ...args] of by.commands) {
    const r = run(cmd, args, by.env);
    if (r.error || r.status !== 0) throw new Error(`This did not work: ${[cmd, ...args].join(' ')}. The page is as it was.`);
  }
  const root = newestCopy(), lab = path.join(root, 'scripts', 'lab.mjs'), now = versionOf(root), was = ours();
  if (!newer(now, have)) throw new Error(`Agent Lab ${is} is out, but ${by.who} left ${have} here. The page is as it was.`);
  const bin = path.join(dataDir(), 'bin');
  if ((was?.rust || fs.existsSync(bin) && fs.readdirSync(bin).length) && run(process.execPath, [lab, 'build']).status !== 0) said.push('Its Rust server is not here yet: `build` says why.');
  if (was?.pwd) said.push('The page runs on with the old version, because it has a password that is not kept: stop it, and start it with the password.');
  else if (was) { await stop(); if (run(process.execPath, [lab, 'start', ...(was.args || ['--port', String(was.port)])]).status !== 0) said.push('The page did not start again: `start` says why.'); }
  else if (await whoAnswers(portOf([])) === 'lab') said.push('The page that runs was started somewhere else. Start it again there.');
  return [`Agent Lab: ${have} -> ${now}.`, ...said, by.after].filter(Boolean).join('\n');
}

async function start(argv) {
  const port = portOf(argv), url = `http://localhost:${port}`, mine = ours();
  if (mine) return `Agent Lab already runs: http://localhost:${mine.port} (stop it first to start it with other options)`;
  const there = await whoAnswers(port);
  if (there === 'lab') return `Agent Lab already runs: ${url} (it was started somewhere else)`;
  if (there) throw new Error(`Another program uses port ${port}. Take another one: start --port 6800 (and set AGENT_LAB_PORT=6800 for the hooks)`);
  const p = plan(argv), { pid, log } = files();
  fs.mkdirSync(path.dirname(pid), { recursive: true });
  const out = fs.openSync(log, 'w', 0o600);
  const child = spawn(p.cmd, p.args, { detached: true, stdio: ['ignore', out, out], env: p.env, cwd: os.homedir(), windowsHide: true });
  let failed = null;
  child.on('error', (e) => { failed = e.message; });
  child.on('exit', (code) => { failed ??= `it ended with ${code}`; });
  for (let i = 0; i < 100 && !failed; i++) {
    if (await whoAnswers(port) === 'lab') {
      fs.writeFileSync(pid, JSON.stringify({ pid: child.pid, port, rust: p.rust, ...memo(argv) }));
      child.unref();
      return `${fs.readFileSync(log, 'utf8').trim()}\n${p.rust ? 'Rust server' : 'Node server: it shows Claude Code only. `build` gets the one that shows other agents too.'}`;
    }
    await sleep(100);
  }
  if (!failed) child.kill();
  throw new Error(`Agent Lab did not start (${failed || 'no answer in 10 seconds'}).\n${fs.readFileSync(log, 'utf8').trim()}`);
}

async function stop() {
  const s = ours();
  if (!s) {
    fs.rmSync(files().pid, { force: true });
    return await whoAnswers(portOf([])) === 'lab' ? 'This Agent Lab was started somewhere else (a terminal?). Stop it there.' : 'Agent Lab does not run.';
  }
  process.kill(s.pid);
  for (let i = 0; i < 50; i++) { try { process.kill(s.pid, 0); } catch { break; } await sleep(100); }
  fs.rmSync(files().pid, { force: true });
  return 'Agent Lab is stopped.';
}

async function status() {
  const s = ours(), port = s ? s.port : portOf([]);
  if (await whoAnswers(port) !== 'lab') return 'Agent Lab does not run.';
  return `Agent Lab runs: http://localhost:${port} (${s ? (s.rust ? 'Rust server' : 'Node server') : 'started somewhere else'})`;
}

/** Puts the Rust server in its place: the ready-made one, else (or with --source) built here. */
async function build(argv) {
  const to = builtServer(), data = dataDir(), target = path.join(data, 'build');
  if (fs.existsSync(to) && !argv.includes('--source')) return 'The Rust server is here already.';
  const place = (bin) => {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to + '.new', bin, { mode: 0o755 });
    fs.renameSync(to + '.new', to);
    for (const f of fs.readdirSync(path.dirname(to))) if (f !== path.basename(to)) { try { fs.rmSync(path.join(path.dirname(to), f)); } catch { /* it runs (Windows) */ } }
  };
  if (!argv.includes('--source')) {
    try {
      const bin = await download();
      if (bin) { place(bin); return 'The Rust server is downloaded and its checksum is right. stop and start to use it.'; }
      console.log('There is no ready-made server for this system and version: building it here, which takes a few minutes.');
    } catch (e) { console.log(`The ready-made server could not be used (${e.message}): building it here, which takes a few minutes.`); }
  }
  const r = spawnSync('cargo', ['build', '--release', '--locked', '--manifest-path', path.join(ROOT, 'rust', 'Cargo.toml'), '--target-dir', target], { stdio: 'inherit' });
  if (r.error) throw new Error('No cargo here. Rust comes from https://rustup.rs; without it the Node server runs.');
  if (r.status !== 0) throw new Error('The build failed.');
  place(fs.readFileSync(path.join(target, 'release', path.basename(RUST_BIN))));
  fs.rmSync(target, { recursive: true, force: true }); // some hundred MB
  return 'The Rust server is built. stop and start to use it.';
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [word = 'status', ...rest] = process.argv.slice(2), does = { start, stop, status, build, check, update }[word];
  if (!does) { console.log(HELP); process.exit(word === 'help' || word === '--help' ? 0 : 1); }
  try { console.log(await does(rest)); process.exit(0); } catch (e) { console.error(e.message); process.exit(1); }
}
