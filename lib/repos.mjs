// Repo detection (Node only): which git checkout a path belongs to, and its branch.
// Absolute paths stay in this process. What leaves it is { key, name, branch, kind }:
// key = sha1(absolute root) cut to 12 hex chars, name = folder name, branch = branch or short sha.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { short } from './redact.mjs';

export const DIR_CACHE_MAX = 2000;
export const ROOT_CACHE_MAX = 500;
export const HEAD_RESTAT_MS = 5000;
export const MISS_TTL_MS = 30000;
export const PATHS_MAX = 3;

const KINDS = ['repo', 'submodule', 'worktree'];
export const repoKinds = () => KINDS.slice();

const slash = (p) => String(p).replace(/\\/g, '/');

/** Read the .git entry of `dir`: null, or { gitdir, kind } (a .git dir, or a `gitdir: X` file). */
function gitEntry(dir) {
  const g = path.join(dir, '.git');
  let st;
  try { st = fs.statSync(g); } catch { return null; }
  if (st.isDirectory()) return { gitdir: g, kind: 'repo' };
  if (!st.isFile()) return null;
  let txt = '';
  try { txt = fs.readFileSync(g, 'utf8').slice(0, 4096); } catch { return null; }
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(txt);
  if (!m) return null;
  const gitdir = path.resolve(dir, m[1]);
  const x = slash(m[1]);
  // the last of /worktrees/ and /modules/ decides: a submodule of a linked worktree lives in
  // .git/worktrees/<wt>/modules/<name>, a worktree of a submodule in .git/modules/<name>/worktrees/<wt>
  const w = x.lastIndexOf('/worktrees/'), mo = x.lastIndexOf('/modules/');
  const kind = w < 0 && mo < 0 ? 'repo' : w > mo ? 'worktree' : 'submodule';
  return { gitdir, kind };
}

/** Branch from <gitdir>/HEAD: `ref: refs/heads/b` → b, a detached sha → its first 7 chars. */
export function readHead(gitdir) {
  let txt = '';
  try { txt = fs.readFileSync(path.join(gitdir, 'HEAD'), 'utf8').slice(0, 512).trim(); } catch { return ''; }
  const m = /^ref:\s*(\S+)/.exec(txt);
  if (m) return m[1].replace(/^refs\/heads\//, '');
  if (/^[0-9a-f]{7,64}$/i.test(txt)) return txt.slice(0, 7).toLowerCase();
  return '';
}

function headMtime(gitdir) {
  try { return fs.statSync(path.join(gitdir, 'HEAD')).mtimeMs; } catch { return -1; }
}

/**
 * A resolver with its own caches. `now` is injectable for tests.
 * - dir → root: LRU of DIR_CACHE_MAX entries (every dir walked through is cached)
 * - root → { branch, headMtime }: HEAD re-stat at most every HEAD_RESTAT_MS
 * - a missing path (or a dir outside any repo) → null, cached MISS_TTL_MS
 */
export function createRepoResolver({ now = () => Date.now() } = {}) {
  const dirs = new Map(); // dir → { root, gitdir, kind } | { miss: until }
  const roots = new Map(); // root → { branch, mtime, checkedAt }
  const missing = new Map(); // missing path → cached until
  const stats = { walks: 0, headReads: 0 };

  const lruGet = (k) => {
    const v = dirs.get(k);
    if (v === undefined) return undefined;
    dirs.delete(k); dirs.set(k, v);
    return v;
  };
  const lruSet = (k, v) => {
    dirs.delete(k); dirs.set(k, v);
    while (dirs.size > DIR_CACHE_MAX) dirs.delete(dirs.keys().next().value);
  };

  function rootOf(dir) {
    const t = now();
    const hit = lruGet(dir);
    if (hit !== undefined) {
      if (!hit.miss) return hit;
      if (hit.miss > t) return null;
      dirs.delete(dir);
    }
    stats.walks++;
    const walked = [];
    let d = dir;
    let found = null;
    for (let i = 0; i < 128; i++) {
      const c = lruGet(d);
      if (c !== undefined && !c.miss) { found = c; break; }
      walked.push(d);
      const e = gitEntry(d);
      if (e) { found = { root: d, gitdir: e.gitdir, kind: e.kind }; break; }
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
    const val = found || { miss: t + MISS_TTL_MS };
    for (const w of walked) lruSet(w, val);
    return found;
  }

  function info(r) {
    const t = now();
    let ri = roots.get(r.root);
    if (ri && t - ri.checkedAt < HEAD_RESTAT_MS) return ri;
    const mt = headMtime(r.gitdir);
    if (!ri || mt !== ri.mtime) {
      stats.headReads++;
      ri = { branch: readHead(r.gitdir), mtime: mt, checkedAt: t };
    } else ri.checkedAt = t;
    roots.delete(r.root); roots.set(r.root, ri);
    while (roots.size > ROOT_CACHE_MAX) roots.delete(roots.keys().next().value);
    return ri;
  }

  /** { key, name, branch, kind } of the checkout holding `absPath`, or null. */
  function repoOf(absPath) {
    if (typeof absPath !== 'string' || !absPath || !path.isAbsolute(absPath)) return null;
    const p = path.resolve(absPath);
    const t = now();
    const m = missing.get(p);
    if (m !== undefined) { if (m > t) return null; missing.delete(p); }
    let dir = null;
    const isDir = (x) => { try { return fs.statSync(x).isDirectory() ? 1 : 0; } catch { return -1; } };
    const k = dirs.has(p) ? 1 : isDir(p);
    if (k === 1) dir = p;
    else if (k === 0) dir = path.dirname(p);
    else if (isDir(path.dirname(p)) === 1) dir = path.dirname(p); // a file about to be written
    else {
      missing.set(p, t + MISS_TTL_MS);
      while (missing.size > ROOT_CACHE_MAX) missing.delete(missing.keys().next().value);
      return null;
    }
    const r = rootOf(dir);
    if (!r) return null;
    const ri = info(r);
    return {
      key: crypto.createHash('sha1').update(r.root).digest('hex').slice(0, 12),
      name: short(path.basename(r.root) || r.root, 40),
      branch: short(ri.branch, 60),
      kind: r.kind,
    };
  }

  return { repoOf, stats, sizes: () => ({ dirs: dirs.size, roots: roots.size }) };
}

const shared = createRepoResolver();
/** Module-wide resolver (server default). */
export const repoOf = (absPath) => shared.repoOf(absPath);

/** `cd <abs>` at the start of a shell command (quoted or not), else ''. */
export function leadingCd(command) {
  const m = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|"']+))\s*(?:&&|;|\|\||$)/.exec(String(command || ''));
  const p = m ? m[1] || m[2] || m[3] : '';
  return p && path.isAbsolute(p) ? p : '';
}

/**
 * Absolute paths a tool call works in (server side only; never put in events).
 * Tool paths first (≤ PATHS_MAX - 1), the session cwd last.
 */
export function toolPaths(tool, input, cwd) {
  const out = [];
  const add = (p) => {
    if (typeof p !== 'string' || !p || p.length > 4096 || !path.isAbsolute(p)) return;
    if (!out.includes(p)) out.push(p);
  };
  const i = input && typeof input === 'object' ? input : {};
  switch (String(tool || '')) {
    case 'Read': case 'Edit': case 'Write': case 'MultiEdit': add(i.file_path); break;
    case 'NotebookEdit': add(i.notebook_path); break;
    case 'Glob': case 'Grep': add(i.path); break;
    case 'Bash': add(leadingCd(i.command)); break;
    default: break;
  }
  out.splice(PATHS_MAX - 1);
  if (typeof cwd === 'string' && path.isAbsolute(cwd) && !out.includes(cwd)) out.push(cwd);
  return out.slice(0, PATHS_MAX);
}
