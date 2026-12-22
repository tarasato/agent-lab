// Tokens per second of the latest finished reply, from a Claude Code transcript (read-only).
//
//   rate = output tokens of the reply / (time of its last record - time it was asked for)
//
// "Asked for" is the record before the reply: the api-request record when the transcript has one,
// else the last user / tool result record (or the reply before it). So the wait before the first
// token counts, but tool runs, approvals and the user's own time do not. One reply is written as
// several records (thinking, text, tool calls) that repeat message.id and output_tokens: it counts
// once. Replies too small or too short to time honestly, synthetic / error messages and replies
// whose start is unknown give no rate. Only numbers leave this module, never text.
// Rust twin: rust/src/tokrate.rs (parity corpus: tokenRate).
import fs from 'node:fs';

export const RATE_MIN_TOKENS = 50;
export const RATE_MIN_MS = 1000;
/** Bytes read from the end of a transcript; the second size only when the first has no usable reply. */
export const RATE_TAILS = [256 * 1024, 2 * 1024 * 1024];

const obj = (x) => (x && typeof x === 'object' ? x : null);

/**
 * Stateful: feed records in file order. `cut` = the records do not start at the beginning of the file,
 * so the first reply counts only when its own api-request record is there. push(record) returns { tps, at }
 * when the record completes a measurable reply, else null.
 */
export function createRateMeter({ main = true, cut = false } = {}) {
  let asked = null;   // last user record / end of the previous reply
  let request = null; // last api-request record
  let cur = null;     // { id, start, end }
  return function push(j) {
    if (!obj(j) || (main && j.isSidechain === true)) return null;
    const ts = typeof j.timestamp === 'string' ? Date.parse(j.timestamp) : NaN;
    if (!Number.isFinite(ts)) return null;
    if (j.type === 'api-request') { request = ts; return null; }
    if (j.type === 'user') { asked = ts; return null; }
    const m = j.type === 'assistant' ? obj(j.message) : null;
    if (!m || typeof m.id !== 'string' || !m.id || m.model === '<synthetic>' || j.isApiErrorMessage === true) return null;
    if (!cur || cur.id !== m.id) {
      if (cur && (asked === null || cur.end > asked)) asked = cur.end;
      // an api-request record older than the last user record belongs to an earlier reply; one newer than the reply was written late
      const start = request !== null && request <= ts && (asked === null || request >= asked) ? request : asked;
      cur = { id: m.id, start: cut && !cur && start !== request ? null : start, end: ts };
    } else if (ts > cur.end) cur.end = ts;
    // stop_reason is only there once the reply is finished
    if (typeof m.stop_reason !== 'string' || !m.stop_reason || cur.start === null) return null;
    const out = obj(m.usage) ? m.usage.output_tokens : null;
    const ms = cur.end - cur.start;
    if (typeof out !== 'number' || !(out >= RATE_MIN_TOKENS) || !(ms >= RATE_MIN_MS)) return null;
    return { tps: Math.round((out * 10000) / ms) / 10, at: cur.end };
  };
}

/** The last rate a list of records gives, or null. */
export function rateOf(records, opts) {
  const push = createRateMeter(opts);
  let last = null;
  for (const j of records) last = push(j) || last;
  return last;
}

/** Bookkeeping records (they start with their type): skipped without parsing. */
const OTHER = /^\{"type":"(?!(?:api-request|user|assistant)")/;

/** Complete JSON records in the last `bytes` of a file: { records, whole }. Lines of other types are not parsed. */
function tailRecords(file, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    const records = [];
    for (const line of lines) {
      if (OTHER.test(line)) continue;
      try { records.push(JSON.parse(line)); } catch { /* partial line */ }
    }
    return { records, whole: start === 0 };
  } catch { return { records: [], whole: true }; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

/** { tps, at } of the latest measurable reply in a transcript, or null. `main: false` for a sub-agent's file. */
export function latestRate(file, { main = true, tails = RATE_TAILS } = {}) {
  for (const bytes of tails) {
    const { records, whole } = tailRecords(file, bytes);
    const r = rateOf(records, { main, cut: !whole });
    if (r || whole) return r;
  }
  return null;
}

/** latestRate per file, read again only when the file changed. */
export class RateCache {
  constructor() { this.seen = new Map(); }
  /** The rate when it is new since the last call for this file, else null. */
  fresh(file, opts) {
    let st; try { st = fs.statSync(file); } catch { return null; }
    const was = this.seen.get(file);
    if (was && was.size === st.size) return null;
    const r = latestRate(file, opts);
    this.seen.delete(file);
    this.seen.set(file, { size: st.size, at: r ? r.at : was ? was.at : 0 });
    if (this.seen.size > 500) this.seen.delete(this.seen.keys().next().value);
    return r && (!was || r.at !== was.at) ? r : null;
  }
}
