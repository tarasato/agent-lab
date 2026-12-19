// Session modes that Claude Code's status line JSON does not carry, read from the session's own
// files (Node only, read-only, a few ms). scripts/statusline-tee.mjs adds them to the JSON it posts
// as `agent_lab`, and statuslineFields keeps them as ultra / perm / wfSize.
//
//   ultracode        the last "/effort" notice in the main transcript: a user record whose content is
//                    "<local-command-stdout>Ultracode on (this session only): …" (… "off" turns it off).
//                    Transcripts grow to tens of MB, so only the bytes added since the last call are
//                    scanned; the position is kept in a small cache file (the tee is a new process
//                    on every status line update).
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
 * Is ultracode on? Scans `transcript` from the cached position (cacheFile = null: no cache, full scan).
 * The last notice wins: "Ultracode on" → true, "Ultracode off" → false.
 */
export function ultracodeOn(transcript, cacheFile = defaultCacheFile()) {
  let size;
  try { size = fs.statSync(transcript).size; } catch { return false; }
  const cache = cacheFile ? readCache(cacheFile) : {};
  let rec = cache[transcript];
  if (!rec || typeof rec !== 'object' || !Number.isInteger(rec.pos) || rec.pos > size) rec = { pos: 0, ultra: false };
  if (rec.pos === size) return rec.ultra === true;
  let ultra = rec.ultra === true;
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
      if (i >= 0 && j + 1 < buf.length) ultra = buf[j] === 0x6e /* n */ && buf[j + 1] === 0x20;
      tail = Buffer.from(buf.subarray(Math.max(0, buf.length - keep)));
    }
  } catch { return ultra; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
  if (cacheFile) { cache[transcript] = { pos: size, ultra }; writeCache(cacheFile, cache); }
  return ultra;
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
export function sessionModes(j, { cacheFile = defaultCacheFile(), claudeJson } = {}) {
  const t = j && typeof j === 'object' ? j.transcript_path : null;
  if (typeof t !== 'string' || !t.endsWith('.jsonl')) return null;
  const out = { ultracode: ultracodeOn(t, cacheFile) };
  const perm = permissionMode(t);
  if (perm) out.permission_mode = perm;
  const size = claudeJson === undefined ? workflowSize() : claudeJson ? workflowSize(claudeJson) : null;
  if (size) out.workflow_size = size;
  return out;
}
