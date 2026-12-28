// Read-only "tail" mode: turn Claude Code session transcripts (JSONL) into lab events.
// Transcripts live in ~/.claude/projects/<project>/<session>.jsonl and
// sub-agents in <session>/subagents/agent-<id>.jsonl (+ .meta.json); workflow sub-agents in
// <session>/subagents/workflows/wf_<runId>/agent-<id>.jsonl (+ .meta.json with workflowPhase).
// Files are only ever opened for reading.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { stationFor, summarize, isAgentTool, talkInfo, promptSource, pushRefused, lineDelta, permMode } from './mapping.mjs';
import { short } from './redact.mjs';
import { toolPaths } from './repos.mjs';
import { markersFromRecord } from './xsession.mjs';
import { readAgentMeta, workflowDirs } from './meta.mjs';
import { JournalCache, runEnded, transcriptEnded, isEndRecord } from './workflow.mjs';

export { readAgentMeta };

const tsOf = (j, fallback) => {
  const t = j && j.timestamp ? Date.parse(j.timestamp) : NaN;
  return Number.isFinite(t) ? t : fallback;
};

function usageCtx(u) {
  return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join(' ') : '');

/**
 * Stateful parser for one transcript file.
 * `sid` = session id, `aid` = 'main' or the sub-agent id.
 */
export function createParser({ sid, aid = 'main', now = () => Date.now() }) {
  const seenMsg = new Set();
  const pending = new Map(); // tool_use_id -> {tool, station, summary}
  const isMain = aid === 'main';
  let lastTs = 0; // newest record time: records without one (permission-mode) happened after it
  let lastPerm;

  return function parse(j) {
    const out = [];
    if (!j || typeof j !== 'object') return out;
    if (isMain && j.isSidechain === true) return out;
    if (isMain && j.type === 'permission-mode') {
      // bookkeeping record without a time, rewritten all the time: an event only when the mode changed
      const pm = permMode(j.permissionMode);
      if (!pm || pm === lastPerm) return out;
      lastPerm = pm;
      out.push({ ts: lastTs || now(), sid, aid, type: 'usage', perm: pm });
      return out;
    }
    const ts = tsOf(j, now());
    if (j.timestamp && ts > lastTs) lastTs = ts;
    const base = { ts, sid, aid };
    if (j.cwd) base.cwd = path.basename(String(j.cwd));

    if (j.type === 'assistant' && j.message && typeof j.message === 'object') {
      const m = j.message;
      const content = Array.isArray(m.content) ? m.content : [];
      let hadTool = false;
      for (const b of content) {
        if (!b || typeof b !== 'object') continue;
        if (b.type === 'tool_use') {
          hadTool = true;
          const tool = String(b.name || '');
          const ev = { ...base, type: 'tool_start', tool, station: stationFor(tool, b.input), summary: summarize(tool, b.input), toolUseId: b.id };
          if (isAgentTool(tool)) { ev.spawnLabel = summarize(tool, b.input); if (b.input && b.input.subagent_type) ev.spawnType = short(b.input.subagent_type, 30); }
          const ld = lineDelta(tool, b.input);
          if (ld) ev.lines = ld;
          const talk = talkInfo(tool, b.input, aid);
          if (talk) Object.assign(ev, talk);
          // absolute paths for repo detection: server memory only, dropped by sanitizeEvent
          const paths = toolPaths(tool, b.input, typeof j.cwd === 'string' ? j.cwd : '');
          if (paths.length) ev._paths = paths;
          pending.set(b.id, { tool, station: ev.station, summary: ev.summary });
          out.push(ev);
        } else if (b.type === 'thinking' || b.type === 'text') {
          out.push({ ...base, type: 'think' });
        }
      }
      if (m.usage && m.id && !seenMsg.has(m.id)) {
        seenMsg.add(m.id);
        if (seenMsg.size > 5000) seenMsg.clear();
        const u = { ...base, type: 'usage', tokens: { ctx: usageCtx(m.usage), outDelta: m.usage.output_tokens || 0 } };
        if (typeof m.model === 'string') u.model = m.model;
        if (typeof j.gitBranch === 'string' && j.gitBranch) u.branch = j.gitBranch;
        out.push(u);
      }
      if (isMain && !hadTool && m.stop_reason === 'end_turn') out.push({ ...base, type: 'stop' });
      // messages to other sessions: unresolved markers (server memory only, resolved in publish())
      if (hadTool) for (const x of markersFromRecord(j, { sid, aid, ts })) out.push(x);
      return out;
    }

    if (j.type === 'user' && j.message && typeof j.message === 'object') {
      const c = j.message.content;
      if (Array.isArray(c) && c.some((b) => b && b.type === 'tool_result')) {
        for (const b of c) {
          if (!b || b.type !== 'tool_result') continue;
          const p = pending.get(b.tool_use_id);
          pending.delete(b.tool_use_id);
          const tool = p ? p.tool : '', station = p ? p.station : undefined;
          const failed = b.is_error === true || (station === 'rocket' && pushRefused(textOf(b.content)));
          const ok = failed ? false : j.toolUseResult && j.toolUseResult.backgroundTaskId ? undefined : true; // it goes on in the background
          out.push({ ...base, type: 'tool_end', tool, station, summary: p ? p.summary : '', ok, toolUseId: b.tool_use_id });
        }
        return out;
      }
      // inbound peer messages / hand-backs (origin fields + tag attributes only): markers for publish()
      for (const x of markersFromRecord(j, { sid, aid, ts })) out.push(x);
      if (j.isMeta) return out;
      const text = textOf(c);
      const ev = isMain ? { ...base, type: 'prompt', summary: '', source: promptSource(text) } : { ...base, type: 'think', summary: '' };
      if (isMain && typeof j.cwd === 'string' && path.isAbsolute(j.cwd)) ev._paths = [j.cwd];
      const pm = isMain ? permMode(j.permissionMode) : undefined;
      if (pm) { ev.perm = pm; lastPerm = pm; }
      out.push(ev);
      return out;
    }

    if (j.type === 'system') {
      if (j.subtype === 'compact_boundary') out.push({ ...base, type: 'compact' });
      else if (isMain && j.subtype === 'turn_duration') out.push({ ...base, type: 'stop' });
      return out;
    }
    return out;
  };
}

/** Parse a whole JSONL string (used by tests / backlog). */
export function parseJsonl(text, opts) {
  const parse = createParser(opts);
  const evs = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    evs.push(...parse(j));
  }
  return evs;
}

/** Read the last `bytes` of a file and return complete JSON objects. */
export function readTailObjects(file, bytes = 256 * 1024) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    const objs = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { objs.push(JSON.parse(line)); } catch { /* partial */ }
    }
    return { objs, size };
  } catch { return { objs: [], size: 0 }; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

/** Latest context size, model id, git branch, folder name and permission mode from a transcript (hook mode helper). */
export function readLatestUsage(file) {
  if (!/\.jsonl$/i.test(String(file || ''))) return null;
  const { objs } = readTailObjects(file, 256 * 1024);
  let perm;
  for (let i = objs.length - 1; i >= 0 && !perm; i--) perm = objs[i] && objs[i].isSidechain !== true ? permMode(objs[i].permissionMode) : undefined;
  for (let i = objs.length - 1; i >= 0; i--) {
    const m = objs[i] && objs[i].type === 'assistant' && objs[i].message;
    if (m && m.usage) {
      const out = { ctx: usageCtx(m.usage) };
      if (typeof m.model === 'string') out.model = m.model;
      if (typeof objs[i].gitBranch === 'string' && objs[i].gitBranch) out.branch = objs[i].gitBranch;
      if (typeof objs[i].cwd === 'string' && objs[i].cwd) out.cwd = path.basename(objs[i].cwd);
      if (perm) out.perm = perm;
      return out;
    }
  }
  return perm ? { perm } : null; // before the first reply only the mode is known
}

export function defaultProjectsRoot() {
  return path.join(os.homedir(), '.claude', 'projects');
}

/**
 * The projects folders of every Claude Code profile: `root`, and when it is a `.claude/projects`, those of
 * the other profiles beside it (`.claude-work/projects`, … used with CLAUDE_CONFIG_DIR).
 */
export function projectsRoots(root = defaultProjectsRoot()) {
  const r = path.resolve(root), profile = path.dirname(r), home = path.dirname(profile);
  if (path.basename(r) !== 'projects' || path.basename(profile) !== '.claude') return [r];
  const others = safeReaddir(home).filter((d) => d.startsWith('.claude-')).sort().map((d) => path.join(home, d, 'projects'));
  return [r, ...others.filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } })];
}

/** The projects folder that `file` belongs to: the one of its profile (see projectsRoots), else `root`. */
export function rootFor(file, root) {
  const r = path.resolve(root), profile = path.dirname(r), home = path.dirname(profile);
  if (path.basename(r) !== 'projects' || path.basename(profile) !== '.claude') return r;
  const [dir, sub] = path.relative(home, path.resolve(file)).split(path.sep);
  return dir.startsWith('.claude-') && sub === 'projects' ? path.join(home, dir, sub) : r;
}

/**
 * Ids of the sessions that are open now, from the `sessions/<pid>.json` files Claude Code keeps beside
 * `projects`, or null when it keeps none (an older version). A file of a process that died is ignored on Linux.
 */
export function openSessions(root) {
  const dir = path.join(path.dirname(root), 'sessions');
  let files;
  try { files = fs.readdirSync(dir); } catch { return null; }
  const out = new Set(), proc = fs.existsSync('/proc/self');
  for (const f of files) {
    const pid = /^(\d+)\.json$/.exec(f);
    if (!pid || (proc && !fs.existsSync(`/proc/${pid[1]}`))) continue;
    try {
      const { sessionId } = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (typeof sessionId === 'string') out.add(sessionId);
    } catch { return null; } // half written or another format: nothing is known
  }
  return out;
}

const START_BYTES = 256 * 1024;

/**
 * Name of the folder a session was started in: the first `cwd` near the top of its transcript that the
 * project folder is named after ("/home/me/my-app" → "-home-me-my-app"), else ''. Later records name the
 * folder the session walked into.
 */
export function startFolder(file) {
  const project = path.basename(path.dirname(file));
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    try { const b = Buffer.alloc(START_BYTES); text = b.toString('utf8', 0, fs.readSync(fd, b, 0, START_BYTES, 0)); } finally { fs.closeSync(fd); }
  } catch { return ''; }
  for (const m of text.matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)) {
    let cwd = ''; try { cwd = JSON.parse(m[1]); } catch { continue; }
    if (cwd.replace(/[^A-Za-z0-9]/g, '-') === project) return cwd.split(/[\\/]/).filter(Boolean).pop() || '';
  }
  return '';
}

/** Most recently modified project folder under the projects root. */
export function latestProject(root = defaultProjectsRoot()) {
  let best = null;
  for (const d of safeReaddir(root)) {
    const full = path.join(root, d);
    let st; try { st = fs.statSync(full); } catch { continue; }
    if (!st.isDirectory()) continue;
    let m = st.mtimeMs;
    for (const f of safeReaddir(full)) if (f.endsWith('.jsonl')) { try { m = Math.max(m, fs.statSync(path.join(full, f)).mtimeMs); } catch { /* */ } }
    if (!best || m > best.m) best = { d, m };
  }
  return best ? best.d : null;
}

const obj = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : {});
function resumePos(p) {
  return p && Number.isFinite(p.pos) && p.pos >= 0 ? { pos: p.pos, skip: p.skip === true } : null;
}

function safeReaddir(d) { try { return fs.readdirSync(d); } catch { return []; } }

/** Follows one growing file from an offset, calling onObj for each complete JSON line. */
class Follower {
  constructor(file, offset, onObj) { this.file = file; this.pos = offset; this.buf = ''; this.onObj = onObj; this.lastGrow = Date.now(); this.skipFirst = offset > 0; }
  /** Where the next complete line starts (bytes already read but not yet a full line are not counted). */
  committed() { return { pos: this.pos - Buffer.byteLength(this.buf), skip: this.skipFirst }; }
  poll() {
    let st; try { st = fs.statSync(this.file); } catch { return; }
    this.mtime = st.mtimeMs;
    if (st.size < this.pos) { this.pos = 0; this.buf = ''; this.skipFirst = false; }
    if (st.size === this.pos) return;
    let fd; try { fd = fs.openSync(this.file, 'r'); } catch { return; }
    try {
      const len = Math.min(st.size - this.pos, 8 * 1024 * 1024);
      const b = Buffer.alloc(len);
      fs.readSync(fd, b, 0, len, this.pos);
      this.pos += len;
      this.buf += b.toString('utf8');
    } finally { fs.closeSync(fd); }
    this.lastGrow = Date.now();
    const lines = this.buf.split(/\n/);
    this.buf = lines.pop();
    if (this.skipFirst) { lines.shift(); this.skipFirst = false; }
    for (const l of lines) {
      if (!l.trim()) continue;
      let j; try { j = JSON.parse(l); } catch { continue; }
      this.onObj(j);
    }
  }
}

/**
 * Tail a project folder. Calls emit(events[]) — backlog first (sorted by time), then live.
 */
export class TranscriptTailer {
  constructor({ projectDir, emit, activeWindowMs = 30 * 60 * 1000, backlogBytes = 384 * 1024, pollMs = 600, agentIdleMs = 15 * 60 * 1000 }) {
    Object.assign(this, { projectDir, emit, activeWindowMs, backlogBytes, pollMs, agentIdleMs });
    this.mains = new Map();   // sid -> follower
    this.agents = new Map();  // sid/aid -> {follower, metaFile, sid, aid, batch, done, endSeen, revivable}
    this.journals = new JournalCache();
    this.sink = [];
    this.timer = null;
    this.tick = 0;
  }

  /**
   * resume: a position() from a previous tailer whose events are already in the lab (dev restart).
   * Known files then carry on from where it stopped — no backlog replay, no agent_start again —
   * and files it did not know are read as new ones.
   */
  start({ resume = null } = {}) {
    this.sink = [];
    this.resume = resume && typeof resume === 'object' ? { mains: obj(resume.mains), agents: obj(resume.agents) } : null;
    this.scan(true);
    this.resume = null;
    const backlog = this.sink.sort((a, b) => a.ts - b.ts);
    this.sink = [];
    if (backlog.length) this.emit(backlog);
    this.timer = setInterval(() => this.pollAll(), this.pollMs);
  }

  /** Read positions of every followed file (for start({ resume })). Finished agents are null; ended plain ones that may still be resumed keep their position (done: true). */
  position() {
    const mains = {}, agents = {};
    for (const [sid, f] of this.mains) mains[sid] = f.committed();
    for (const [key, r] of this.agents) {
      if (!r.follower || (r.done && !r.revivable)) { agents[key] = null; continue; }
      agents[key] = { ...r.follower.committed(), endSeen: !!r.endSeen, ...(r.done ? { done: true } : {}) };
    }
    return { mains, agents };
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  follow(file, offset, parse) {
    return new Follower(file, offset, (j) => { for (const e of parse(j)) this.sink.push(e); });
  }

  scan(initial) {
    const now = Date.now();
    for (const f of safeReaddir(this.projectDir)) {
      if (!f.endsWith('.jsonl')) continue;
      const sid = f.slice(0, -6);
      if (!this.mains.has(sid)) {
        const full = path.join(this.projectDir, f);
        let st; try { st = fs.statSync(full); } catch { continue; }
        if (now - st.mtimeMs > this.activeWindowMs) continue;
        const at = this.resume && resumePos(this.resume.mains[sid]);
        const fresh = initial && !this.resume;
        const fol = this.follow(full, at ? at.pos : fresh ? Math.max(0, st.size - this.backlogBytes) : 0, createParser({ sid, aid: 'main' }));
        if (at) fol.skipFirst = at.skip;
        this.mains.set(sid, fol);
        fol.poll();
      }
      this.scanAgents(sid, initial);
    }
  }

  scanAgents(sid, initial) {
    const dir = path.join(this.projectDir, sid, 'subagents');
    this.scanAgentDir(sid, dir, '', initial);
    // workflow sub-agents: <sid>/subagents/workflows/wf_<runId>/agent-<id>.jsonl
    for (const w of workflowDirs(dir)) this.scanAgentDir(sid, w.dir, w.name, initial);
  }

  scanAgentDir(sid, dir, batch, initial) {
    const now = Date.now();
    const sessionDir = path.join(this.projectDir, sid);
    for (const f of safeReaddir(dir)) {
      const m = /^agent-([\w-]+)\.jsonl$/.exec(f);
      if (!m) continue;
      const aid = m[1];
      const key = sid + '/' + aid;
      if (this.agents.has(key)) continue;
      const full = path.join(dir, f);
      let st; try { st = fs.statSync(full); } catch { continue; }
      const metaFile = path.join(dir, `agent-${aid}.meta.json`);
      const rec = { metaFile, sid, aid, batch, sessionDir, journal: batch ? path.join(dir, 'journal.jsonl') : '', done: false, endSeen: false, revivable: false };
      if (this.resume && key in this.resume.agents) {
        // dev restart: carry on from the previous tailer (no agent_start again, no backlog)
        const r = this.resume.agents[key];
        const at = resumePos(r);
        if (!at) { this.agents.set(key, { done: true }); continue; }
        this.watchAgent(rec, full, at.pos);
        rec.follower.skipFirst = at.skip;
        rec.endSeen = r.endSeen === true;
        if (r.done === true) { rec.done = true; rec.revivable = true; } // ended plain agent, still resumable
        this.agents.set(key, rec);
        rec.follower.poll();
        continue;
      }
      const first = initial && !this.resume; // with resume: appeared after the previous tailer stopped = new
      const meta = readAgentMeta(metaFile, batch) || {};
      // Already finished (or long silent) when first seen: never walk in. This covers the initial
      // backlog and sessions that only become active later (their old agents stay out).
      // A plain sub-agent whose transcript just ends with an end record may still be resumed
      // (SendMessage keeps writing to the same file): it stays out but is watched from the end.
      if (now - st.mtimeMs > this.agentIdleMs || meta.finished || this.workflowDone(rec, st.mtimeMs)) {
        this.agents.set(key, { done: true });
        continue;
      }
      const ended = transcriptEnded(full, { endTurn: !batch });
      if (ended && batch) { this.agents.set(key, { done: true }); continue; }
      this.watchAgent(rec, full, ended ? st.size : first ? Math.max(0, st.size - 128 * 1024) : 0);
      this.agents.set(key, rec);
      if (ended) { rec.done = true; rec.revivable = true; rec.follower.skipFirst = false; continue; }
      this.sink.push(this.agentStart(rec, first ? (st.birthtimeMs || st.mtimeMs) : now));
      rec.follower.poll();
    }
  }

  agentStart(rec, ts) {
    const meta = readAgentMeta(rec.metaFile, rec.batch) || {};
    return { ts, sid: rec.sid, aid: rec.aid, type: 'agent_start', label: meta.description || undefined, agentType: meta.agentType || undefined, parentToolUseId: meta.toolUseId, phase: meta.phase || undefined, batch: rec.batch ? short(rec.batch, 24) : undefined };
  }

  /**
   * Follow a sub-agent transcript. A finished plain sub-agent (`revivable`) comes back when a real
   * user / assistant record that is not an end record shows up (resumed with SendMessage); trailing
   * end records or other lines while it is out are dropped.
   */
  watchAgent(rec, full, offset) {
    const parse = createParser({ sid: rec.sid, aid: rec.aid });
    rec.follower = this.follow(full, offset, (j) => {
      const end = isEndRecord(j, !rec.batch);
      if (rec.done) {
        if (!rec.revivable || end !== false) { parse(j); return []; }
        rec.done = false;
        rec.endSeen = false;
        this.sink.push(this.agentStart(rec, Date.now()));
      }
      if (end !== null) rec.endSeen = end;
      return parse(j);
    });
  }

  /** Workflow sub-agent finished according to its run: a journal result, or the whole run ended. `mtime`: last write of its transcript. */
  workflowDone(rec, mtime) {
    if (!rec.batch) return false;
    if (runEnded(rec.sessionDir, rec.batch, mtime)) return true;
    return this.journals.read(rec.journal).results.has(rec.aid);
  }

  pollAll() {
    this.tick++;
    for (const fol of this.mains.values()) fol.poll();
    for (const rec of this.agents.values()) if (!rec.done || rec.revivable) rec.follower.poll();
    if (this.tick % 3 === 0) {
      this.scan(false);
      const now = Date.now();
      for (const rec of this.agents.values()) {
        if (rec.done) {
          // stop watching a finished plain sub-agent once its transcript has been quiet for agentIdleMs
          if (rec.revivable && now - rec.follower.lastGrow > this.agentIdleMs) rec.revivable = false;
          continue;
        }
        const meta = readAgentMeta(rec.metaFile);
        const finished = !!(meta && meta.finished);
        if (finished || rec.endSeen || this.workflowDone(rec, rec.follower.mtime) || now - rec.follower.lastGrow > this.agentIdleMs) {
          rec.done = true;
          // only an end record of a plain sub-agent can be followed by a resume
          rec.revivable = !rec.batch && rec.endSeen && !finished && now - rec.follower.lastGrow <= this.agentIdleMs;
          this.sink.push({ ts: now, sid: rec.sid, aid: rec.aid, type: 'agent_stop' });
        }
      }
    }
    if (this.sink.length) { const out = this.sink; this.sink = []; this.emit(out); }
  }
}
