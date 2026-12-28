// Session modes that Claude Code's status line JSON does not carry, read from the session's own
// files (Node only, read-only, a few ms). scripts/statusline-tee.mjs adds them to the JSON it posts
// as `agent_lab`, and statuslineFields keeps them as ultra / perm / wfSize.
//
//   ultracode        the last "/effort" notice in the main transcript: a user record whose content is
//                    "<local-command-stdout>Ultracode on (this session only): …" (… "off" turns it off),
//                    or, when the effort level changed in the same step (Claude Code 2.1.352),
//                    "<local-command-stdout>Set effort level to max (…): … · Ultracode on"; and the
//                    ultra_effort_enter / _exit record written with the next prompt.
//                    Transcripts grow to tens of MB, so only the bytes added since the last call are
//                    scanned; the position is kept in a small cache file (the tee is a new process
//                    on every status line update). "This session only" means the Claude Code process:
//                    after a restart (claude --resume) it is off again with no "off" notice, so a
//                    notice older than the running claude process (an ancestor of this process,
//                    found in /proc) is ignored. Where that start time is unknown the notice counts.
//   permission_mode  "permissionMode" of the newest transcript record that has one; before the first
//                    prompt and right after --resume, the mode the claude process started with
//                    (lib/startmode.mjs).
//   token_rate       tokens per second of the latest finished reply (lib/tokrate.mjs).
//   workflow_size    "workflowSizeGuideline" in ~/.claude.json (the /config "Dynamic workflow size").
//
// Only a boolean, two short [\w-] names and two numbers leave this module; no message text.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { latestRate } from './tokrate.mjs';
import { claudeProcLinux, settingsMode } from './startmode.mjs';

export const ULTRA_MARK = Buffer.from('"content":"<local-command-stdout>Ultracode o');
const OUT_MARK = Buffer.from('"content":"<local-command-stdout>');
const EFFORT_MARK = Buffer.from('"attachment":{"type":"ultra_effort_');
// from the start of a notice: the text up to its end, no quotes (so quoted text cannot match)
const NOTICE = /^"content":"<local-command-stdout>(?:Set (?:effort level|model) to [^"\\]{1,800}? \u00b7 )?Ultracode o(n|ff)(?![\w-])/;
const RECORD = /^"attachment":\{"type":"ultra_effort_(enter|exit)"/;
const NOTICE_MAX = 1200; // bytes looked at from the start of a notice, and kept between reads
const CACHE_V = 2; // raise when more notices are recognised: older cache entries are rescanned once
const PERM_KEY = Buffer.from('"permissionMode":"');
const TIME_KEY = Buffer.from('"timestamp":"');
const NAME = /^[\w-]{1,24}$/;
const CHUNK = 8 * 1024 * 1024;
const CACHE_MAX = 50;

export function defaultCacheFile() {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'agent-lab', 'sessmode.json');
}

function readCache(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}

function writeCache(file, cache) {
  const keys = Object.keys(cache);
  for (const k of keys.slice(0, Math.max(0, keys.length - CACHE_MAX))) delete cache[k];
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cache));
    fs.renameSync(tmp, file);
  } catch { /* a read-only cache dir only costs a rescan */ }
}

/**
 * Start time (ms) of the Claude Code process this one runs under: the nearest ancestor whose name
 * or argv[0] is "claude" (Linux /proc only). null when not found or not on Linux.
 */
export function claudeStartMs(pid = process.ppid, proc = '/proc') {
  const p = claudeProcLinux(pid, proc);
  return p ? p.at : null;
}

/** "timestamp" of the transcript record (line) around byte `i` of `buf`, in ms; null if not there. */
function recordTime(buf, i) {
  const start = buf.lastIndexOf(0x0a, i) + 1;
  let end = buf.indexOf(0x0a, i);
  if (end < 0) end = buf.length;
  const m = /"timestamp":"([^"]{10,40})"/.exec(buf.toString('utf8', start, end));
  const t = m ? Date.parse(m[1]) : NaN;
  return Number.isFinite(t) ? t : null;
}

/** The last ultracode signal in `buf`: { ultra, i } (i = its byte offset), or null. */
function lastSignal(buf) {
  const last = (mark, re, on) => {
    for (let i = buf.lastIndexOf(mark); i >= 0; i = i > 0 ? buf.lastIndexOf(mark, i - 1) : -1) {
      const m = re.exec(buf.toString('utf8', i, i + NOTICE_MAX));
      if (m) return { ultra: m[1] === on, i };
    }
    return null;
  };
  const a = last(OUT_MARK, NOTICE, 'n');
  const b = last(EFFORT_MARK, RECORD, 'enter');
  return a && b ? (a.i > b.i ? a : b) : a || b;
}

/**
 * Is ultracode on? Scans `transcript` from the cached position (cacheFile = null: no cache, full scan).
 * The last signal wins: "Ultracode on" → true, "Ultracode off" → false, and an "on" older than the
 * running claude process (`since`, ms; default claudeStartMs()) is stale → false.
 */
export function ultracodeOn(transcript, cacheFile = defaultCacheFile(), { since } = {}) {
  const start = since === undefined ? claudeStartMs() : since;
  const fresh = (rec) => rec.ultra === true && !(start && Number.isFinite(rec.at) && rec.at < start);
  let size;
  try { size = fs.statSync(transcript).size; } catch { return false; }
  const cache = cacheFile ? readCache(cacheFile) : {};
  let rec = cache[transcript];
  if (!rec || typeof rec !== 'object' || !Number.isInteger(rec.pos) || rec.pos > size) rec = { pos: 0, ultra: false, at: null };
  if (rec.v !== CACHE_V) rec = { pos: 0, ultra: false, at: null }; // new file, or an older cache entry
  if (rec.pos === size) return fresh(rec);
  let ultra = rec.ultra === true;
  let ts = Number.isFinite(rec.at) ? rec.at : null;
  const keep = NOTICE_MAX;
  let fd;
  try {
    fd = fs.openSync(transcript, 'r');
    let at = Math.max(0, rec.pos - keep);
    let tail = Buffer.alloc(0);
    const chunk = Buffer.alloc(Math.min(CHUNK, Math.max(1, size - at)));
    while (at < size) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - at), at);
      if (n <= 0) break;
      at += n;
      const buf = Buffer.concat([tail, chunk.subarray(0, n)]);
      const hit = lastSignal(buf);
      if (hit) {
        ultra = hit.ultra;
        ts = recordTime(buf, hit.i) ?? ts;
      }
      tail = Buffer.from(buf.subarray(Math.max(0, buf.length - keep)));
    }
  } catch { return fresh({ ultra, at: ts }); } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
  const out = { v: CACHE_V, pos: size, ultra, at: ts };
  if (cacheFile) { cache[transcript] = out; writeCache(cacheFile, cache); }
  return fresh(out);
}

/** The newest record in `buf` with `key` in its line that `pick` gives a value for, else null. */
function newest(buf, key, pick) {
  for (let i = buf.lastIndexOf(key); i >= 0; i = i > 0 ? buf.lastIndexOf(key, i - 1) : -1) {
    const from = buf.lastIndexOf(0x0a, i) + 1;
    const to = buf.indexOf(0x0a, i);
    try {
      const j = JSON.parse(buf.toString('utf8', from, to < 0 ? buf.length : to));
      const v = j && j.isSidechain !== true ? pick(j) : null;
      if (v) return v;
    } catch { /* a cut line */ }
    i = from;
  }
  return null;
}

/**
 * { mode, at } from the end of the transcript: permissionMode of the newest main-chain record that
 * has one (a prompt, or the bookkeeping block after it) and the time (ms) of the newest prompt / tool
 * result / reply; null where there is none. Long tool output can push the mode far up, so a bigger
 * tail is read when the first one has none.
 */
export function transcriptMode(transcript, tails = [256 * 1024, 2 * 1024 * 1024]) {
  const out = { mode: null, at: null };
  let fd;
  try {
    fd = fs.openSync(transcript, 'r');
    const size = fs.fstatSync(fd).size;
    for (const bytes of tails) {
      const start = Math.max(0, size - bytes);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      out.mode = newest(buf, PERM_KEY, (j) => (typeof j.permissionMode === 'string' && NAME.test(j.permissionMode) ? j.permissionMode : null));
      out.at = newest(buf, TIME_KEY, (j) => ((j.type === 'user' || j.type === 'assistant') && !j.isMeta ? Date.parse(j.timestamp) : null));
      if (start === 0 || (out.mode && out.at)) break;
    }
  } catch { /* not there yet */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
  return out;
}
export const permissionMode = (transcript, tails) => transcriptMode(transcript, tails).mode;

/**
 * The session's permission mode: the transcript's, unless it has none yet (before the first prompt)
 * or its last message is older than the claude process (`claude --resume` before the next prompt; the
 * file itself is touched on resume, so its own time says nothing); then the mode that process started
 * with. `proc` = { at, flag } (lib/startmode.mjs) or null.
 */
export function currentMode(j, proc) {
  const { mode, at } = transcriptMode(j.transcript_path);
  if (!proc || (mode && at >= proc.at)) return mode;
  const ws = j.workspace && typeof j.workspace === 'object' ? j.workspace : {};
  return proc.flag || settingsMode(ws.project_dir || j.cwd);
}

/** workflowSizeGuideline from <CLAUDE_CONFIG_DIR or ~>/.claude.json, else null. */
export function workflowSize(file = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json')) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')).workflowSizeGuideline;
    return typeof v === 'string' && NAME.test(v) ? v : null;
  } catch { return null; }
}

/**
 * Where the quota-statusline plugin keeps the answer of /usage. Another profile (CLAUDE_CONFIG_DIR) can be
 * another account, so it has a file of its own: usage-<sha1 of its folder, 12 characters>.json.
 */
export function usageFile(configDir = process.env.CLAUDE_CONFIG_DIR) {
  const dir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'claude-statusline-state');
  const own = configDir ? path.resolve(configDir) : '';
  if (!own || own === path.join(os.homedir(), '.claude')) return path.join(dir, 'usage.json');
  return path.join(dir, `usage-${crypto.createHash('sha1').update(own).digest('hex').slice(0, 12)}.json`);
}

/**
 * Weekly limit of the Fable models as { used_percentage, resets_at? }, else null. Claude Code only
 * tells it in /usage; the quota-statusline plugin asks every 5 minutes and keeps the answer in
 * usage.json (usageFile). It resets with the 7-day window (`seven`); an answer older than 30 minutes, or from
 * before that reset, is not used.
 */
export function fableWeek(seven, file = usageFile(), nowMs = Date.now()) {
  try {
    const { at, fable } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const now = nowMs / 1000;
    if (!Number.isFinite(at) || at > now || now - at > 1800 || !fable || !Number.isFinite(fable.pct)) return null;
    const resets = fable.same_reset === true && seven && Number.isFinite(seven.resets_at) ? seven.resets_at : null;
    if (resets && at < resets && resets <= now) return null;
    return { used_percentage: fable.pct, ...(resets ? { resets_at: resets } : {}) };
  } catch { return null; }
}

/**
 * The `agent_lab` object the tee adds to a status line JSON: { ultracode, permission_mode?,
 * workflow_size?, token_rate?, fable_week? }, or null when the JSON has no usable transcript_path (a *.jsonl file).
 * `proc` = the claude process above (claudeProc() in lib/startmode.mjs), when known.
 */
export function sessionModes(j, { cacheFile = defaultCacheFile(), claudeJson, since, proc = null } = {}) {
  const t = j && typeof j === 'object' ? j.transcript_path : null;
  if (typeof t !== 'string' || !t.endsWith('.jsonl')) return null;
  const out = { ultracode: ultracodeOn(t, cacheFile, { since: since === undefined && proc ? proc.at : since }) };
  const perm = currentMode(j, proc);
  if (perm) out.permission_mode = perm;
  const size = claudeJson === undefined ? workflowSize() : claudeJson ? workflowSize(claudeJson) : null;
  if (size) out.workflow_size = size;
  const rate = latestRate(t);
  if (rate) out.token_rate = rate;
  const fable = j.rate_limits && fableWeek(j.rate_limits.seven_day);
  if (fable) out.fable_week = fable;
  return out;
}
