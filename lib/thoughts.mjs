// Thought log (Node only): read one agent's transcript on demand and turn it into a short,
// redacted list of what the agent thought / said / did. This is the ONLY place where message
// text leaves a transcript, and it is only served to loopback clients (see server.mjs):
// never on SSE, never in snapshots, handoff or state. Files are only ever read.
//
// Offsets are byte offsets of line starts in the JSONL file:
//   backward (default): lines that end at or before `before` (default: the end of the last
//                       complete line), newest first; `next` = the `before` for the next older page
//                       (null at the start of the file).
//   forward (`after`):  lines that start at or after `after`; `next` = the `after` to call again
//                       when more lines are waiting (null when caught up).
//   `end` = the end of the last complete line in the file (the `after` for live updates).
import fs from 'node:fs';
import path from 'node:path';
import { redactText } from './redact.mjs';
import { summarize } from './mapping.mjs';
import { workflowDirs } from './meta.mjs';
import { rootFor } from './transcript.mjs';
import { clean as cleanLines } from './bgtasks.mjs';

export const CHUNK = 256 * 1024;
export const SCAN_MAX = 2 * 1024 * 1024;
export const RESPONSE_MAX = 64 * 1024;
export const TEXT_MAX = 2000;
export const INPUT_MAX = 300;
export const ERROR_MAX = 200;
export const PEER_MAX = 500;
export const LIMIT_DEFAULT = 40;
export const LIMIT_MAX = 200;
const SAFE_ID = /^[\w-]{1,64}$/;
const RAW_MAX = 64 * 1024; // longest raw text that goes through redact() (cut at a word break first)
const NL = 10;

/** True when `file`'s real path sits inside `root`'s real path. */
function inside(root, file) {
  let r, f;
  try { r = fs.realpathSync(root); f = fs.realpathSync(file); } catch { return false; }
  const rel = path.relative(r, f);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isFile(f) { try { return fs.statSync(f).isFile(); } catch { return false; } }

/**
 * Transcript file of agent `aid` in session `sid`, or null.
 * main → opts.main (the path the server learnt) or <projectDir>/<sid>.jsonl;
 * sub-agent → <projectDir>/<sid>/subagents/agent-<aid>.jsonl, else workflows/wf_* /agent-<aid>.jsonl.
 * Null unless the real path is a .jsonl file under opts.root (the projects root) or that of another profile.
 */
export function agentTranscript(projectDir, sid, aid, opts = {}) {
  sid = String(sid ?? ''); aid = String(aid ?? '');
  if (!projectDir || !opts.root || !SAFE_ID.test(sid) || !SAFE_ID.test(aid)) return null;
  let file = null;
  if (aid === 'main') file = opts.main ? path.resolve(String(opts.main)) : path.join(String(projectDir), sid + '.jsonl');
  else {
    const sub = path.join(String(projectDir), sid, 'subagents');
    const name = `agent-${aid}.jsonl`;
    if (isFile(path.join(sub, name))) file = path.join(sub, name);
    else for (const w of workflowDirs(sub)) { const f = path.join(w.dir, name); if (isFile(f)) { file = f; break; } }
  }
  if (!file || !/\.jsonl$/i.test(file) || !isFile(file) || !inside(rootFor(file, opts.root), file)) return null;
  return file;
}

/** Redact, then cut to `max` characters. Very long input is cut at a word break first. */
export function clean(input, max = TEXT_MAX) {
  let s = String(input ?? '');
  if (s.length > RAW_MAX) {
    s = s.slice(0, RAW_MAX);
    const sp = s.search(/\s\S*$/); // drop the partial last word: it may be the head of a secret
    s = sp > 0 ? s.slice(0, sp) : '';
  }
  s = redactText(s).trim();
  if (s.length > max) s = s.slice(0, Math.max(1, max - 1)) + '…';
  return s;
}

const REMINDER = /<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/gi;
const tsOf = (j) => { const t = j && j.timestamp ? Date.parse(j.timestamp) : NaN; return Number.isFinite(t) ? t : null; };
const blocks = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c.filter((b) => b && typeof b === 'object') : []);
const textOf = (c) => blocks(c).filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}="([^"]{0,200})"`)); return m ? m[1] : ''; };
const USER_ORIGINS = new Set(['human', 'channel']);
const KNOWN_ORIGINS = new Set(['peer', 'channel', 'human', 'coordinator', 'task-notification', 'auto-continuation']);

/** Compact tool input preview: only command / file_path / pattern / description. */
export function inputPreview(input) {
  const i = input && typeof input === 'object' ? input : {};
  const parts = [];
  for (const k of ['description', 'command', 'file_path', 'pattern']) {
    if (typeof i[k] === 'string' && i[k].trim()) parts.push(`${k}: ${i[k].replace(/\s+/g, ' ').trim()}`);
  }
  return parts.length ? clean(parts.join(' · '), INPUT_MAX) : '';
}

function promptSource(text, origin) {
  if (origin && origin.kind === 'channel') return /telegram/i.test(String(origin.source || origin.channel || text.slice(0, 400))) ? 'telegram' : 'channel';
  if (/<channel\b[^>]*source="(?:plugin:)?telegram/i.test(text.slice(0, 400))) return 'telegram';
  if (/<channel\b/i.test(text.slice(0, 400))) return 'channel';
  return 'terminal';
}

/**
 * Entries of one transcript record, oldest first. `opts.main` = this is the head's transcript
 * (only then are user prompts shown); `opts.peerName(id)` (optional) = the display name of another
 * session that `id` points to, or null (used to tell cross-session messages apart).
 */
export function recordEntries(j, opts = {}) {
  const out = [];
  if (!j || typeof j !== 'object') return out;
  if (opts.main && j.isSidechain === true) return out;
  const at = tsOf(j);
  const peerName = typeof opts.peerName === 'function' ? opts.peerName : () => null;

  if (j.type === 'assistant' && j.message && typeof j.message === 'object') {
    for (const b of blocks(j.message.content)) {
      if (b.type === 'thinking' || b.type === 'redacted_thinking') {
        const t = b.type === 'thinking' && typeof b.thinking === 'string' ? b.thinking.trim() : '';
        if (t) out.push({ at, kind: 'thinking', text: clean(t) });
        else out.push({ at, kind: 'thinking', redacted: true });
      } else if (b.type === 'text') {
        const t = typeof b.text === 'string' ? clean(b.text) : '';
        if (t) out.push({ at, kind: 'text', text: t });
      } else if (b.type === 'tool_use') {
        const name = String(b.name || '');
        const e = { at, kind: 'tool', tool: clean(name, 64), summary: summarize(name, b.input) };
        const p = inputPreview(b.input);
        if (p) e.input = p;
        if (typeof b.id === 'string') e._id = b.id;
        out.push(e);
        const i = b.input && typeof b.input === 'object' ? b.input : {};
        const to = i.to || i.recipient;
        if (/^(SendMessage|talk)$/i.test(name) && typeof to === 'string' && to !== 'main') {
          const peer = peerName(to);
          if (peer) out.push({ at, kind: 'xmsg', dir: 'out', peer: clean(peer, 40) });
        }
      }
    }
    return out;
  }

  if (j.type === 'user' && j.message && typeof j.message === 'object') {
    const c = j.message.content;
    const bl = blocks(c);
    if (bl.some((b) => b.type === 'tool_result')) {
      for (const b of bl) {
        if (b.type !== 'tool_result') continue;
        const e = { at, kind: 'result', ok: b.is_error !== true };
        if (!e.ok) {
          const t = typeof b.content === 'string' ? b.content : textOf(b.content);
          const s = clean(t.replace(REMINDER, ''), ERROR_MAX);
          if (s) e.text = s;
        }
        if (typeof b.tool_use_id === 'string') e._ref = b.tool_use_id;
        out.push(e);
      }
      return out;
    }
    if (j.isMeta === true) return out;
    const o = j.origin && typeof j.origin === 'object' ? j.origin : null;
    const raw = textOf(c);
    if (o && o.kind === 'peer') {
      const from = String(o.name || o.from || '');
      const other = o.from ? peerName(String(o.from)) : null;
      if (other) { out.push({ at, kind: 'xmsg', dir: 'in', peer: clean(other, 40), ...(o.handback ? { handback: true } : {}) }); return out; }
      const body = typeof o.handbackReportText === 'string' && o.handbackReportText ? o.handbackReportText
        : String(typeof o.body === 'string' ? o.body : raw).replace(/<\/?agent-message\b[^>]*>/gi, '');
      const e = { at, kind: 'peer', from: clean(from, 40), handback: o.handback === true };
      const t = clean(body.replace(REMINDER, ''), PEER_MAX);
      if (t) e.text = t;
      out.push(e);
      return out;
    }
    // a cross-session message: the record must START with the tag, carry no known origin, and the
    // tag must point at another live session (a prompt / notification that only quotes it is not one)
    const xs = o && KNOWN_ORIGINS.has(String(o.kind)) ? null : raw.match(/^\s*<cross-session-message\b[^>]*>/i);
    const xsPeer = xs ? (peerName(attr(xs[0], 'session')) || peerName(attr(xs[0], 'from'))) : null;
    const oPeer = o && !KNOWN_ORIGINS.has(String(o.kind)) && o.from ? peerName(String(o.from)) : null;
    if (xsPeer || oPeer) {
      out.push({ at, kind: 'xmsg', dir: 'in', peer: clean(xsPeer || oPeer, 40) });
      return out;
    }
    if (!opts.main) return out;
    if (o && o.kind && !USER_ORIGINS.has(String(o.kind))) return out; // task notifications, coordinator, auto-continuation
    const text = raw.replace(REMINDER, '').replace(/<\/?channel\b[^>]*>/gi, '').trim();
    if (!text) return out;
    out.push({ at, kind: 'user', source: promptSource(raw, o), text: clean(text) });
    return out;
  }
  return out;
}

/** End of the last complete line (offset after its '\n'), looking back at most SCAN_MAX bytes. */
function completeEnd(fd, size) {
  let pos = size;
  const buf = Buffer.alloc(Math.min(CHUNK, size || 1));
  while (pos > 0 && size - pos < SCAN_MAX) {
    const n = Math.min(buf.length, pos);
    fs.readSync(fd, buf, 0, n, pos - n);
    const i = buf.subarray(0, n).lastIndexOf(NL);
    if (i >= 0) return pos - n + i + 1;
    pos -= n;
  }
  return pos === 0 ? 0 : size;
}

function parseLine(buf) {
  if (!buf.length) return null;
  try { return JSON.parse(buf.toString('utf8')); } catch { return null; }
}

const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

/**
 * Read a transcript's thought log. Returns { entries (newest first), next, end, redactedThinking }.
 * opts: { before, after, limit = 40, main = false, peerName }.
 */
export function readThoughts(file, opts = {}) {
  const limit = Math.max(1, Math.min(LIMIT_MAX, Math.floor(Number(opts.limit) || LIMIT_DEFAULT)));
  const eopts = { main: opts.main === true, peerName: opts.peerName };
  const groups = []; // [{ start, end, entries }] in the order read
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return { entries: [], next: null, end: 0, redactedThinking: 0 }; }
  let end = 0, next = null;
  try {
    const size = fs.fstatSync(fd).size;
    end = completeEnd(fd, size);
    let count = 0, scanned = 0;
    const take = (lineBuf, start, stop) => {
      const j = parseLine(lineBuf);
      const es = j ? recordEntries(j, eopts) : [];
      for (const e of es) if (e.kind === 'tool' && SAFE_ID.test(e._id ?? '')) { e.line = start; e.id = e._id; } // where readCall finds it
      if (es.length) { groups.push({ start, end: stop, entries: es }); count += es.length; }
    };
    const after = num(opts.after);
    if (after !== null) {
      // forward: lines starting at `after` up to `end`
      let pos = Math.max(0, Math.min(Number.isFinite(after) ? Math.floor(after) : end, end));
      let carry = Buffer.alloc(0), carryAt = pos;
      while (pos < end) {
        if (count >= limit || scanned >= SCAN_MAX) { next = carryAt; break; }
        const n = Math.min(CHUNK, end - pos);
        const chunk = Buffer.alloc(n);
        fs.readSync(fd, chunk, 0, n, pos);
        pos += n; scanned += n;
        let buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        let from = 0;
        for (;;) {
          const i = buf.indexOf(NL, from);
          if (i < 0) break;
          take(buf.subarray(from, i), carryAt + from, carryAt + i + 1);
          from = i + 1;
          if (count >= limit) break;
        }
        carry = buf.subarray(from); carryAt += from;
        if (count >= limit && carryAt < end) { next = carryAt; break; }
        if (scanned >= SCAN_MAX && carryAt < end) {
          // a line longer than the scan cap: skip past it so the next call makes progress
          next = carry.length > SCAN_MAX / 2 ? pos : carryAt;
          break;
        }
      }
    } else {
      // backward: lines ending at or before `before`
      const b = num(opts.before);
      const before = Math.max(0, Math.min(b !== null && Number.isFinite(b) ? Math.floor(b) : end, end));
      let lo = before; // buf holds bytes [lo, lo + tail)
      let buf = Buffer.alloc(0), tail = 0;
      for (;;) {
        const i = tail > 0 ? buf.lastIndexOf(NL, tail - 1) : -1;
        if (i >= 0 || lo === 0) {
          const s = i >= 0 ? i + 1 : 0;
          take(buf.subarray(s, tail), lo + s, lo + tail);
          tail = i >= 0 ? i : 0;
          if (i < 0) { next = null; break; }
          if (count >= limit) { next = lo + s; break; }
          continue;
        }
        if (scanned >= SCAN_MAX) {
          // [lo, lo + tail) is the end of a line that started before lo: re-read it on the next page,
          // unless it is longer than the scan cap could ever take (then skip it, so paging makes progress)
          next = tail > SCAN_MAX / 2 ? lo : lo + tail;
          break;
        }
        const n = Math.min(CHUNK, lo);
        const chunk = Buffer.alloc(n);
        fs.readSync(fd, chunk, 0, n, lo - n);
        buf = Buffer.concat([chunk, buf.subarray(0, tail)]);
        lo -= n; tail += n; scanned += n;
      }
      if (next === 0) next = null;
    }
  } catch { /* unreadable mid-way: return what was read */ } finally { try { fs.closeSync(fd); } catch { /* */ } }

  const forward = num(opts.after) !== null;
  // newest first: forward groups are oldest-first, backward groups newest-first
  const ordered = forward ? groups.slice().reverse() : groups;
  const flat = () => ordered.flatMap((g) => g.entries.slice().reverse());
  // 64 KB response cap: drop whole lines (backward: the oldest, forward: the newest so paging carries on)
  const sizeOf = () => Buffer.byteLength(JSON.stringify(flat())) + 200;
  while (ordered.length > 1 && sizeOf() > RESPONSE_MAX) {
    if (forward) next = ordered.shift().start; // newest dropped: the next forward call starts there
    else { ordered.pop(); next = ordered[ordered.length - 1].start || null; } // oldest dropped: the next page reads them
  }
  if (ordered.length === 1) { const g = ordered[0]; while (g.entries.length > 1 && sizeOf() > RESPONSE_MAX) g.entries.shift(); }

  // name the tool of each result from the tool calls in the same response; drop internal ids
  const entries = flat();
  const names = new Map();
  for (const e of entries) if (e._id) names.set(e._id, e.tool);
  let redactedThinking = 0;
  for (const e of entries) {
    if (e._ref && names.has(e._ref)) e.tool = names.get(e._ref);
    delete e._id; delete e._ref;
    if (e.kind === 'thinking' && e.redacted) redactedThinking++;
  }
  return { entries, next, end, redactedThinking };
}

// ------------------------------------------------------------ one call in full (on demand)

export const CALL_SCAN = 16 * 1024 * 1024, FIELDS_MAX = 24, PART_MAX = 16_000;

/** The whole lines of a file from `pos` on, at most CALL_SCAN bytes of them. */
function* linesFrom(fd, pos) {
  const buf = Buffer.alloc(CHUNK), stop = pos + CALL_SCAN;
  let rest = [];
  while (pos < stop) {
    const n = fs.readSync(fd, buf, 0, CHUNK, pos);
    if (!n) return;
    pos += n;
    let from = 0;
    for (let i; (i = buf.subarray(0, n).indexOf(NL, from)) >= 0; from = i + 1) { yield Buffer.concat([...rest, buf.subarray(from, i)]); rest = []; }
    rest.push(Buffer.from(buf.subarray(from, n)));
  }
}

/** Text of several lines, masked. Of a long one the start and the end are shown. */
function partText(text) {
  let s = String(text), whole = true;
  if (s.length > RAW_MAX) { s = s.slice(0, RAW_MAX); s = s.slice(0, Math.max(0, s.lastIndexOf('\n'), s.lastIndexOf(' '))); whole = false; } // half a word may be the head of a secret
  s = cleanLines(s).trimEnd();
  if (s.length <= PART_MAX) return whole ? s : s + '\n…';
  const half = PART_MAX / 2;
  return whole ? `${s.slice(0, half)}\n…\n${s.slice(-half)}` : s.slice(0, PART_MAX) + '\n…';
}

/** A value as `name: value` lines: the masking knows that form, and it reads better than JSON. A value with the name of a secret is never shown. */
function plain(v, name = '', pad = '') {
  if (name && cleanLines(`${name}: x`) !== `${name}: x`) return '***';
  if (!v || typeof v !== 'object') return String(v);
  if (pad.length > 12) return '…';
  const list = Array.isArray(v), rows = Object.entries(v);
  if (!rows.length) return list ? '[]' : '{}';
  return rows.map(([k, x]) => {
    const inner = x && typeof x === 'object' && Object.keys(x).length > 0;
    return `${pad}${list ? '-' : k + ':'}${inner ? '\n' : ' '}${plain(x, list ? '' : k, inner ? pad + '  ' : pad)}`;
  }).join('\n');
}

/**
 * One tool call of a transcript: { tool, at, endedAt, ok, fields: [{ name, text }], output }, masked. `line` is the
 * offset of its record and `id` its id (both are in the entries of readThoughts). ok is null while it runs.
 * Null when there is no such call.
 */
export function readCall(file, line, id) {
  let fd, call = null;
  try {
    fd = fs.openSync(file, 'r');
    for (const buf of linesFrom(fd, line)) {
      if (call && !buf.includes(id)) continue;
      const j = parseLine(buf), found = blocks(j?.message?.content);
      if (!call) {
        const b = found.find((x) => x.type === 'tool_use' && x.id === id);
        if (!b) return null;
        const input = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? b.input : {};
        const fields = Object.entries(input).slice(0, FIELDS_MAX).map(([k, v]) => ({ name: clean(k, 64), text: partText(plain(v, k)) }));
        call = { tool: clean(String(b.name || ''), 64), at: tsOf(j), endedAt: null, ok: null, fields, output: '' };
        continue;
      }
      const r = found.find((x) => x.type === 'tool_result' && x.tool_use_id === id);
      if (!r) continue;
      const text = blocks(r.content).map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : `[${String(b.type)}]`)).join('\n');
      return { ...call, endedAt: tsOf(j), ok: r.is_error !== true, output: partText(text.replace(REMINDER, '')) };
    }
  } catch { /* gone: what was read */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
  return call;
}
