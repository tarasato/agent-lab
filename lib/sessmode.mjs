// Session modes that Claude Code's status line JSON does not carry, read from the session's own
// files (Node only, read-only, a few ms). scripts/statusline-tee.mjs adds them to the JSON it posts
// as `agent_lab`, and statuslineFields keeps them as ultra / perm / wfSize.
//
//   ultracode        the last "/effort" notice in the main transcript: a user record whose content is
//                    "<local-command-stdout>Ultracode on (this session only): …" (… "off" turns it off).
//                    Transcripts grow to tens of MB, so only the bytes added since the last call are
//                    scanned; the position is kept in a small cache file (the tee is a new process
//                    on every status line update). "This session only" means the Claude Code process:
//                    after a restart (claude --resume) it is off again with no "off" notice, so a
//                    notice older than the running claude process (an ancestor of this process,
//                    found in /proc) is ignored. Where that start time is unknown the notice counts.
//   permission_mode  "permissionMode" of the newest transcript record that has one (last 256 KB).
//   workflow_size    "workflowSizeGuideline" in ~/.claude.json (the /config "Dynamic workflow size").
//
// Only a boolean and two short [\w-] names leave this module; no message text.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ULTRA_MARK = Buffer.from('"content":"<local-command-stdout>Ultracode o');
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
  try {
    const btime = Number((/^btime (\d+)$/m.exec(fs.readFileSync(path.join(proc, 'stat'), 'utf8')) || [])[1]);
    if (!btime) return null;
    for (let depth = 0; pid > 1 && depth < 8; depth++) {
      const stat = fs.readFileSync(path.join(proc, String(pid), 'stat'), 'utf8');
      const close = stat.lastIndexOf(')');
      const comm = stat.slice(stat.indexOf('(') + 1, close);
      const f = stat.slice(close + 2).split(' '); // f[0] = state (field 3) … f[19] = starttime (field 22)
      let argv0 = '';
      try { argv0 = path.basename(fs.readFileSync(path.join(proc, String(pid), 'cmdline'), 'utf8').split('\0')[0]); } catch { /* */ }
      if (comm === 'claude' || argv0 === 'claude') return (btime + Number(f[19]) / 100) * 1000; // USER_HZ = 100
      pid = Number(f[1]);
    }
  } catch { /* not Linux, or the process is gone */ }
  return null;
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

/**
 * Is ultracode on? Scans `transcript` from the cached position (cacheFile = null: no cache, full scan).
 * The last notice wins: "Ultracode on" → true, "Ultracode off" → false, and an "on" older than the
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
  if (!('at' in rec)) rec = { pos: 0, ultra: false, at: null }; // new file, or a cache from before notice times were kept
  if (rec.pos === size) return fresh(rec);
  let ultra = rec.ultra === true;
  let ts = Number.isFinite(rec.at) ? rec.at : null;
  const keep = ULTRA_MARK.length + 2;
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
      const i = buf.lastIndexOf(ULTRA_MARK);
      const j = i + ULTRA_MARK.length;
      if (i >= 0 && j + 1 < buf.length) {
        ultra = buf[j] === 0x6e /* n */ && buf[j + 1] === 0x20;
        ts = recordTime(buf, i);
      }
      tail = Buffer.from(buf.subarray(Math.max(0, buf.length - keep)));
    }
  } catch { return fresh({ ultra, at: ts }); } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
  const out = { pos: size, ultra, at: ts };
  if (cacheFile) { cache[transcript] = out; writeCache(cacheFile, cache); }
  return fresh(out);
}

/** permissionMode of the newest record in the last `bytes` of the transcript, else null. */
export function permissionMode(transcript, bytes = 256 * 1024) {
  let fd;
  try {
    fd = fs.openSync(transcript, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let m, last = null;
    const re = /"permissionMode":"([A-Za-z]{1,24})"/g;
    const text = buf.toString('latin1');
    while ((m = re.exec(text))) last = m[1];
    return last;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

/** workflowSizeGuideline from <CLAUDE_CONFIG_DIR or ~>/.claude.json, else null. */
export function workflowSize(file = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json')) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')).workflowSizeGuideline;
    return typeof v === 'string' && NAME.test(v) ? v : null;
  } catch { return null; }
}

/**
 * The `agent_lab` object the tee adds to a status line JSON: { ultracode, permission_mode?,
 * workflow_size? }, or null when the JSON has no usable transcript_path (a *.jsonl file).
 */
export function sessionModes(j, { cacheFile = defaultCacheFile(), claudeJson, since } = {}) {
  const t = j && typeof j === 'object' ? j.transcript_path : null;
  if (typeof t !== 'string' || !t.endsWith('.jsonl')) return null;
  const out = { ultracode: ultracodeOn(t, cacheFile, { since }) };
  const perm = permissionMode(t);
  if (perm) out.permission_mode = perm;
  const size = claudeJson === undefined ? workflowSize() : claudeJson ? workflowSize(claudeJson) : null;
  if (size) out.workflow_size = size;
  return out;
}
