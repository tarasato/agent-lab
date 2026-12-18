// Cross-session messages: which session a SendMessage goes to, and which session an inbound
// peer message / hand-back came from. Node module (the scanner and the name cache read
// transcripts, read-only); the resolver functions are pure and exported for the tests.
//
// Only ids, display names, tag attributes and origin fields are read. Message bodies never
// leave this module (and are never put in events).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { short } from './redact.mjs';
import { resolveAgent } from './state.mjs';

export const NAME_TAIL_BYTES = 64 * 1024;
export const SCAN_BUDGET = 1024 * 1024; // bytes per sync tick, all transcripts together
export const SEEN_MAX = 500;
const KNOWN_ORIGINS = new Set(['peer', 'channel', 'human', 'coordinator', 'task-notification', 'auto-continuation']);
const TALK_TOOLS = new Set(['SendMessage']);
const TAG_RE = /<(cross-session-message|agent-message)\b([^>]{0,600})>/;
const ATTR_RE = /([\w-]{1,32})\s*=\s*"([^"]{0,128})"/g;

// ------------------------------------------------------------ names + country

/** {agentName, customTitle} from agent-name / custom-title records (the latest of each in `text`). */
export function namesFromText(text, prev = {}) {
  const out = { agentName: prev.agentName || '', customTitle: prev.customTitle || '' };
  for (const line of String(text).split('\n')) {
    if (!line.includes('"agent-name"') && !line.includes('"custom-title"')) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j && j.type === 'agent-name' && typeof j.agentName === 'string' && j.agentName.trim()) out.agentName = short(j.agentName, 64);
    if (j && j.type === 'custom-title' && typeof j.customTitle === 'string' && j.customTitle.trim()) out.customTitle = short(j.customTitle, 64);
  }
  return out;
}

/** Per-transcript name cache: stat mtime, re-read only the last 64 KB when it changed. */
export function createNameCache({ max = 64 } = {}) {
  const cache = new Map(); // file → {mtime, size, names}
  return {
    get(file) {
      let st; try { st = fs.statSync(file); } catch { return null; }
      const c = cache.get(file);
      if (c && c.mtime === st.mtimeMs && c.size === st.size) return c.names;
      let names = c ? c.names : {};
      let fd;
      try {
        fd = fs.openSync(file, 'r');
        const start = Math.max(0, st.size - NAME_TAIL_BYTES);
        const buf = Buffer.alloc(st.size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        names = namesFromText(buf.toString('utf8'), names);
      } catch { /* keep the old names */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
      cache.delete(file);
      cache.set(file, { mtime: st.mtimeMs, size: st.size, names });
      if (cache.size > max) cache.delete(cache.keys().next().value);
      return names;
    },
    size: () => cache.size,
  };
}

/** Hashed key of a project folder: the folder name is an encoded path, so it never leaves the server. */
export const countryKey = (projectDir) => 'p' + crypto.createHash('sha1').update(String(projectDir)).digest('hex').slice(0, 12);

/**
 * Last path segment of an encoded project folder ("-home-me-my-app" → "my-app" when the session's
 * folder is "my-app", else the part after the last '-').
 */
export function projectSegment(projectDir, cwdBase = '') {
  const d = String(projectDir || '').replace(/-+$/, '');
  const c = String(cwdBase || '');
  if (c && d.endsWith('-' + c.replace(/[^A-Za-z0-9]/g, '-'))) return c;
  const parts = d.split('-').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

/** {name, key} of a session: agentName ‖ custom title ‖ project folder ‖ cwd folder. */
export function countryOf(projectDir, names, cwdBase = '') {
  const n = names || {};
  const name = n.agentName || n.customTitle || projectSegment(projectDir, cwdBase) || cwdBase || '';
  return { name: short(name, 32), key: countryKey(projectDir) };
}

// ------------------------------------------------------------ session index + resolver

/**
 * Lookup from a message target / sender to a session: full sid, sid prefix (≥8 chars, unique),
 * agentName / custom title (case-insensitive; the most recently active wins) and, exactly, the
 * id of a sub-agent of a session. `names`: Map or object sid → {agentName, customTitle}.
 * resolve(ref) → {sid, aid} | null.
 */
export function sessionIndex(state, names = {}) {
  const nm = names instanceof Map ? names : new Map(Object.entries(names || {}));
  const sessions = (state && state.sessions) || {};
  const sids = new Set([...Object.keys(sessions), ...nm.keys()]);
  const recency = (sid) => (sessions[sid] ? sessions[sid].lastAt || 0 : 0);
  const byName = new Map();
  for (const [sid, n] of nm) {
    for (const v of [n && n.agentName, n && n.customTitle]) {
      if (!v) continue;
      const k = String(v).trim().toLowerCase();
      const cur = byName.get(k);
      if (!cur || recency(sid) > recency(cur)) byName.set(k, sid);
    }
  }
  const byAgent = new Map();
  for (const s of Object.values(sessions)) for (const aid of Object.keys(s.agents || {})) if (aid !== 'main' && aid.length >= 8) byAgent.set(aid, s.id);
  function resolve(ref) {
    const r = String(ref || '').trim();
    if (!r || r === 'main') return null;
    if (sids.has(r)) return { sid: r, aid: 'main' };
    if (r.length >= 8 && /^[\w-]+$/.test(r)) {
      const m = [...sids].filter((s) => s.startsWith(r));
      if (m.length === 1) return { sid: m[0], aid: 'main' };
    }
    const n = byName.get(r.toLowerCase());
    if (n) return { sid: n, aid: 'main' };
    if (byAgent.has(r)) return { sid: byAgent.get(r), aid: r };
    return null;
  }
  return { resolve, size: sids.size };
}

/** Attributes of the first <cross-session-message …> / <agent-message …> tag (attributes only). */
export function tagAttrs(text) {
  const m = TAG_RE.exec(String(text || '').slice(0, 4096));
  if (!m) return null;
  const attrs = {};
  let a;
  ATTR_RE.lastIndex = 0;
  while ((a = ATTR_RE.exec(m[2]))) attrs[a[1].toLowerCase()] = a[2];
  return { tag: m[1], attrs };
}

function userText(c) {
  if (typeof c === 'string') return c.slice(0, 4096);
  if (!Array.isArray(c)) return '';
  for (const b of c) if (b && b.type === 'text' && typeof b.text === 'string') return b.text.slice(0, 4096);
  return '';
}

/**
 * Unresolved message markers of one transcript record (server memory only):
 *  - outbound: {type:'xmsg', _xto, k} for a SendMessage tool call with a `to` / `recipient`
 *  - inbound: {type:'xmsg', _xin:{refs, handback}, k:'in:…'} for a peer origin / an origin with a
 *    `from`, or a cross-session-message / agent-message tag (attributes only)
 * publish() turns them into `xmsg` events with resolveMarker(), or drops them.
 */
export function markersFromRecord(j, { sid, aid = 'main', ts } = {}) {
  const out = [];
  if (!j || typeof j !== 'object' || !j.message || typeof j.message !== 'object') return out;
  const t = ts !== undefined ? ts : (Number.isFinite(Date.parse(j.timestamp)) ? Date.parse(j.timestamp) : Date.now());
  const base = { ts: t, sid, aid, type: 'xmsg' };
  if (j.type === 'assistant' && Array.isArray(j.message.content)) {
    for (const b of j.message.content) {
      if (!b || b.type !== 'tool_use' || !TALK_TOOLS.has(String(b.name)) || typeof b.id !== 'string') continue;
      const i = b.input && typeof b.input === 'object' ? b.input : {};
      const to = typeof i.to === 'string' && i.to ? i.to : typeof i.recipient === 'string' ? i.recipient : '';
      if (to && to !== 'main') out.push({ ...base, _xto: short(to, 64), k: short(b.id, 80) });
    }
    return out;
  }
  if (j.type !== 'user') return out;
  const c = j.message.content;
  if (Array.isArray(c) && c.some((b) => b && b.type === 'tool_result')) return out;
  const id = typeof j.uuid === 'string' && j.uuid ? j.uuid : '';
  const o = j.origin && typeof j.origin === 'object' ? j.origin : null;
  if (o && typeof o.from === 'string' && o.from && (o.kind === 'peer' || !KNOWN_ORIGINS.has(String(o.kind)))) {
    const k = 'in:' + short(id || String(o.senderTaskId || '') + t, 70);
    out.push({ ...base, _xin: { refs: [short(o.from, 64)], handback: !!o.handback }, k });
    return out;
  }
  const tg = tagAttrs(userText(c));
  if (tg) {
    const refs = [tg.attrs.session, tg.attrs.from, tg.attrs.name].filter((x) => typeof x === 'string' && x).map((x) => short(x, 64));
    if (refs.length) out.push({ ...base, _xin: { refs, handback: false }, k: 'in:' + short(id || refs[0] + t, 70) });
  }
  return out;
}

/**
 * Turn a marker into an `xmsg` event, or null.
 *  - outbound to an agent of the own session / 'main' / nothing known → null (the talk animation covers it)
 *  - outbound to another session → {toSid, toAid:'main' (or the agent), kind:'xsession', k: toolUseId}
 *  - inbound from an agent of the own session → same-session xmsg (the reducer turns it into talk 'report')
 *  - inbound from another session → from that session to this one, 'handback' if a hand-back else 'xsession'
 */
export function resolveMarker(state, idx, m) {
  if (!m || m.type !== 'xmsg' || !m.sid || !m.k) return null;
  // idx may be a function: the session index is built only when a ref is not the own session's
  let ix = typeof idx === 'function' ? null : idx;
  const index = () => ix || (ix = idx());
  const own = state.sessions[m.sid];
  const aid = m.aid || 'main';
  if (typeof m._xto === 'string') {
    const to = m._xto.trim();
    if (!to || to === 'main') return null;
    if (own && resolveAgent(own, to)) return null;
    const r = index().resolve(to);
    if (!r || r.sid === m.sid) return null;
    return { ts: m.ts, sid: m.sid, aid, type: 'xmsg', k: m.k, toSid: r.sid, toAid: r.aid || 'main', kind: 'xsession' };
  }
  if (m._xin && Array.isArray(m._xin.refs)) {
    const hb = !!m._xin.handback;
    for (const ref of m._xin.refs) {
      if (!ref || ref === 'main') continue;
      const mine = own && resolveAgent(own, ref);
      if (mine && mine !== 'main') {
        if (mine === aid) return null;
        return { ts: m.ts, sid: m.sid, aid: mine, type: 'xmsg', k: m.k, toSid: m.sid, toAid: aid, kind: hb ? 'handback' : 'send' };
      }
      const r = index().resolve(ref);
      if (r && r.sid !== m.sid) return { ts: m.ts, sid: r.sid, aid: r.aid || 'main', type: 'xmsg', k: m.k, toSid: m.sid, toAid: aid, kind: hb ? 'handback' : 'xsession' };
    }
  }
  return null;
}

/** A set that remembers the last `max` keys. add(k) → false when k was already there. */
export function seenSet(max = SEEN_MAX) {
  const s = new Set();
  return {
    add(k) {
      if (s.has(k)) return false;
      s.add(k);
      if (s.size > max) s.delete(s.values().next().value);
      return true;
    },
    has: (k) => s.has(k),
    get size() { return s.size; },
  };
}

// ------------------------------------------------------------ incremental scanner

const PREFILTER = ['SendMessage', '"origin"', 'cross-session-message', 'agent-message'];

/**
 * Reads only what was appended to each main transcript since the last call (a new transcript
 * starts at its end), at most `budget` bytes per call over all files. Lines are string-filtered
 * before JSON.parse. scan([{sid, file}]) → markers (deduped by k over the last SEEN_MAX keys).
 */
export function createScanner({ budget = SCAN_BUDGET, seenMax = SEEN_MAX, now = () => Date.now() } = {}) {
  const offsets = new Map(); // file → {pos, skip}
  const seen = seenSet(seenMax);
  const stats = { bytesRead: 0, parsed: 0 };
  function scan(list) {
    const out = [];
    let left = budget;
    const live = new Set();
    for (const { sid, file } of list || []) {
      if (!file) continue;
      live.add(file);
      let st; try { st = fs.statSync(file); } catch { continue; }
      let o = offsets.get(file);
      if (!o) { offsets.set(file, { pos: st.size, skip: false }); continue; }
      if (st.size < o.pos) { o.pos = st.size; o.skip = false; continue; } // truncated / replaced: carry on from its end
      if (st.size === o.pos || left <= 0) continue;
      const len = Math.min(st.size - o.pos, left);
      const buf = Buffer.alloc(len);
      let fd;
      try { fd = fs.openSync(file, 'r'); fs.readSync(fd, buf, 0, len, o.pos); } catch { continue; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
      stats.bytesRead += len;
      left -= len;
      const nl = buf.lastIndexOf(0x0a);
      if (nl < 0) {
        // no full line yet: wait for it, unless one line is bigger than the whole budget (skip it)
        if (len >= budget) { o.pos += len; o.skip = true; }
        continue;
      }
      o.pos += nl + 1;
      const lines = buf.subarray(0, nl).toString('utf8').split('\n');
      if (o.skip) { lines.shift(); o.skip = false; }
      for (const line of lines) {
        if (!line || !PREFILTER.some((p) => line.includes(p))) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        stats.parsed++;
        if (j && j.isSidechain === true) continue;
        for (const m of markersFromRecord(j, { sid, aid: 'main', ts: Number.isFinite(Date.parse(j.timestamp)) ? Date.parse(j.timestamp) : now() })) {
          if (seen.add(m.k)) out.push(m);
        }
      }
    }
    for (const f of offsets.keys()) if (!live.has(f)) offsets.delete(f);
    return out;
  }
  return { scan, offsets, stats, seen };
}
