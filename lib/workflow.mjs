// Sub-agent liveness from the files Claude Code keeps (Node only, read-only).
//
// Workflow runs:  <project>/<sid>/subagents/workflows/wf_<run>/journal.jsonl
//                   {"type":"started","agentId","label","phase"} ... {"type":"result","agentId",...}
//                 <project>/<sid>/workflows/wf_<run>.json   (written when the run ends: {"status":"completed",...})
//                 A stopped run can be resumed under the same id: the old run file stays until the run ends again.
//                 <project>/<sid>/workflows/scripts/<name>-wf_<run>.js   (the run's script, there from the start:
//                   its file name gives the run a name, `meta.phases` its steps before they have an agent)
// Transcripts:    the last real record of a finished sub-agent is a tool_result with "toolEndsTurn": true
//                 (StructuredOutput / SubagentHandback); older plain sub-agents end with an end_turn reply.
//
// Used by the tailer (tail mode) and by the server (hook mode fallback + backfill after a restart).
// Only ids, short labels, phase names and file times leave this module.
import fs from 'node:fs';
import path from 'node:path';
import { readAgentMeta, workflowDirs } from './meta.mjs';
import { short, NAME_MAX } from './redact.mjs';

const SAFE_ID = /^[\w-]{1,128}$/;
const JOURNAL_MAX_FILES = 200;
const SCRIPT_HEAD_BYTES = 64 * 1024; // `meta` is the first statement of a script
const PHASES_MAX = 24;
// The last records of a stopped agent land about 0.1 s after the run file. An agent that writes later
// than this belongs to a resumed run.
const RUN_LATE_WRITE_MS = 2000;

function safeReaddir(d) { try { return fs.readdirSync(d); } catch { return []; } }
function statOf(f) { try { return fs.statSync(f); } catch { return null; } }

/** Incremental reader of workflow journals: only the appended bytes are read on each call. */
export class JournalCache {
  constructor() { this.files = new Map(); }

  /** @returns {{started: Map<string,{label:string,phase:string}>, results: Set<string>, failed: Set<string>}} */
  read(file) {
    let rec = this.files.get(file);
    const st = statOf(file);
    if (!rec || (st && st.size < rec.pos)) {
      rec = { pos: 0, buf: '', started: new Map(), results: new Set(), failed: new Set() };
      this.files.set(file, rec);
      if (this.files.size > JOURNAL_MAX_FILES) this.files.delete(this.files.keys().next().value);
    }
    if (!st || st.size === rec.pos) return rec;
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const len = Math.min(st.size - rec.pos, 8 * 1024 * 1024);
      const b = Buffer.alloc(len);
      fs.readSync(fd, b, 0, len, rec.pos);
      rec.pos += len;
      rec.buf += b.toString('utf8');
    } catch { return rec; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
    const lines = rec.buf.split('\n');
    rec.buf = lines.pop();
    for (const l of lines) {
      if (!l.trim()) continue;
      let j; try { j = JSON.parse(l); } catch { continue; }
      if (!j || typeof j.agentId !== 'string' || !SAFE_ID.test(j.agentId)) continue;
      if (j.type === 'started') {
        rec.results.delete(j.agentId);
        rec.failed.delete(j.agentId);
        rec.started.set(j.agentId, { label: short(typeof j.label === 'string' ? j.label : '', NAME_MAX), phase: short(typeof j.phase === 'string' ? j.phase : '', 24) });
      } else if (j.type === 'result') {
        rec.results.add(j.agentId);
        if (j.ok === false || j.status === 'failed' || j.isError === true) rec.failed.add(j.agentId);
      }
    }
    return rec;
  }
}

const runCache = new Map(); // run json path -> {mtime, size, state, name}
const NO_RUN = { mtime: 0, size: 0, state: '', name: '' };
const isFinal = (r) => !!r.state && r.state !== 'running';
/** Was the run resumed after its file was written? (`mtime`: last write of one of its transcripts.) */
const isResumed = (r, mtime) => isFinal(r) && mtime > r.mtime + RUN_LATE_WRITE_MS;

/**
 * Has the workflow run ended? (<sessionDir>/workflows/<run>.json exists with a final status.)
 * `mtime`: last write of the agent asked about. The file does not end an agent of a resumed run.
 */
export function runEnded(sessionDir, run, mtime) {
  const r = runFile(sessionDir, run);
  return isFinal(r) && !isResumed(r, mtime);
}

function runFile(sessionDir, run) {
  if (!SAFE_ID.test(String(run || ''))) return NO_RUN;
  const f = path.join(sessionDir, 'workflows', run + '.json');
  const st = statOf(f);
  if (!st) return NO_RUN;
  const c = runCache.get(f);
  if (c && c.mtime === st.mtimeMs && c.size === st.size) return c;
  let state = '', name = '';
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (j && typeof j.workflowName === 'string') name = j.workflowName;
    const s = j && typeof j.status === 'string' ? j.status.toLowerCase() : '';
    if (s) state = ['running', 'pending', 'started', 'queued'].includes(s) ? 'running'
      : ['failed', 'error'].includes(s) ? 'failed'
      : ['stopped', 'killed', 'aborted', 'canceled', 'cancelled', 'interrupted'].includes(s) ? 'stopped' : 'done';
  } catch { /* incomplete write */ }
  const r = { mtime: st.mtimeMs, size: st.size, state, name };
  runCache.set(f, r);
  if (runCache.size > 500) runCache.delete(runCache.keys().next().value);
  return r;
}

/** File name of the script of a run. '' when it has none (a script launched again under a new run id). */
const scriptFile = (sessionDir, run) => safeReaddir(path.join(sessionDir, 'workflows', 'scripts')).find((f) => f.endsWith(`-${run}.js`)) || '';

/**
 * The name the script of a workflow run gave itself: from the run file, before that from the file
 * name of the script. '' when unknown.
 */
export function runName(sessionDir, run) {
  return short(runFile(sessionDir, run).name || scriptFile(sessionDir, run).slice(0, -`-${run}.js`.length), 48);
}

/** The steps the script of a workflow run declares, in their order. [] when unknown. */
export function runPhases(sessionDir, run) {
  const name = scriptFile(sessionDir, run);
  let fd, src = '';
  if (name) try {
    fd = fs.openSync(path.join(sessionDir, 'workflows', 'scripts', name), 'r');
    const b = Buffer.alloc(SCRIPT_HEAD_BYTES);
    src = b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0));
  } catch { /* unreadable */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
  return [...new Set(scriptPhases(src).map((p) => short(p, 24)).filter(Boolean))].slice(0, PHASES_MAX);
}

/**
 * Titles of `phases` in the `meta` of a workflow script. `meta` has to be a plain literal, so this only
 * walks its strings, keys and brackets: the script is never run.
 */
export function scriptPhases(src) {
  const at = /const meta\s*=\s*(?={)/.exec(src);
  const out = [], open = []; // open: for each bracket, the key it is the value of
  let key = '', word = '';
  for (let i = at ? at.index + at[0].length : src.length; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && '/*'.includes(src[i + 1] || ' ')) {
      const line = src[i + 1] === '/', end = src.indexOf(line ? '\n' : '*/', i + 2);
      if (end < 0) break;
      i = line ? end : end + 1;
    } else if (c === '"' || c === "'" || c === '`') {
      for (word = '', i++; i < src.length && src[i] !== c; i++) word += src[i] === '\\' ? src[++i] || '' : src[i];
      if (key === 'title' && open.length === 3 && open[1] === 'phases') out.push(word);
    } else if (c === ':') { key = word; word = ''; } else if (c === ',') key = word = '';
    else if (c === '{' || c === '[') { open.push(key); key = word = ''; } else if (c === '}' || c === ']') {
      open.pop(); key = word = '';
      if (!open.length) break;
    } else if (/[\w$]/.test(c)) word += c;
  }
  return out;
}

/**
 * Does this transcript end like a finished sub-agent? Looks at the last user / assistant record only.
 * `endTurn`: also accept a final assistant reply with stop_reason end_turn (plain sub-agents).
 */
export function transcriptEnded(file, { endTurn = false, bytes = 96 * 1024 } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      let j; try { j = JSON.parse(lines[i]); } catch { continue; }
      if (!j || (j.type !== 'user' && j.type !== 'assistant')) continue;
      return isEndRecord(j, endTurn);
    }
    return false;
  } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

/** One transcript record: does it close the sub-agent's work? (true / false; other records: null) */
export function isEndRecord(j, endTurn = false) {
  if (!j || typeof j !== 'object') return null;
  if (j.type === 'user') return j.toolEndsTurn === true;
  if (j.type === 'assistant') {
    if (!endTurn) return false;
    const m = j.message || {};
    const c = Array.isArray(m.content) ? m.content : [];
    return m.stop_reason === 'end_turn' && !c.some((b) => b && b.type === 'tool_use');
  }
  return null;
}

/**
 * All sub-agents of one session with their liveness, from files only.
 * @returns {Array<{aid, file, metaFile, run, mtime, birth, done, stale}>}
 * `done`: a finish signal was found (journal result, run ended, meta.finished, transcript end record).
 * `runState`: state of the agent's workflow run: what its run file says, `running` before there is one and
 * again once a stopped run was resumed. `stopped` when it was left without a run file (all agents stale).
 * `stale`: the transcript has not grown for `idleMs` (transcript-end checks are skipped for these).
 * `plain`: include plain (non-workflow) sub-agents.
 */
export function sessionAgents(projectDir, sid, { journals = new JournalCache(), idleMs = 15 * 60 * 1000, now = Date.now(), plain = true } = {}) {
  if (!SAFE_ID.test(String(sid || ''))) return [];
  const sessionDir = path.join(projectDir, sid);
  const sub = path.join(sessionDir, 'subagents');
  const out = [];
  const look = (dir, run, jr, runRec) => {
    const from = out.length;
    for (const f of safeReaddir(dir)) {
      const m = /^agent-([\w-]{1,128})\.jsonl$/.exec(f);
      if (!m) continue;
      const aid = m[1];
      const file = path.join(dir, f);
      const st = statOf(file);
      if (!st) continue;
      const metaFile = path.join(dir, `agent-${aid}.meta.json`);
      const rec = { aid, file, metaFile, run, mtime: st.mtimeMs, birth: st.birthtimeMs || st.mtimeMs, done: false, stale: now - st.mtimeMs > idleMs };
      if (run) {
        rec.failed = jr.failed.has(aid);
        rec.started = jr.started.get(aid);
      }
      if (run && ((isFinal(runRec) && !isResumed(runRec, rec.mtime)) || jr.results.has(aid))) rec.done = true;
      else if (!rec.stale) {
        const meta = readAgentMeta(metaFile, run);
        if (meta && meta.finished) rec.done = true;
        else if (transcriptEnded(file, { endTurn: !run })) rec.done = true;
      }
      out.push(rec);
    }
    const recs = run ? out.slice(from) : [];
    const runState = recs.some((r) => isResumed(runRec, r.mtime)) ? 'running'
      : runRec.state || (recs.every((r) => r.stale) ? 'stopped' : 'running');
    for (const r of recs) r.runState = runState;
  };
  if (plain) look(sub, '', null, NO_RUN);
  for (const w of workflowDirs(sub)) {
    const runRec = runFile(sessionDir, w.name);
    const jr = journals.read(path.join(w.dir, 'journal.jsonl'));
    look(w.dir, w.name, jr, runRec);
  }
  return out;
}

/** Lab events (agent_start) for a sub-agent found on disk, with its redacted meta. */
export function startEvent(sid, rec, ts) {
  const meta = readAgentMeta(rec.metaFile, rec.run) || {};
  return {
    ts, sid, aid: rec.aid, type: 'agent_start',
    label: meta.description || rec.started?.label || undefined, agentType: meta.agentType || undefined, parentToolUseId: meta.toolUseId,
    phase: meta.phase || rec.started?.phase || undefined, batch: rec.run ? short(rec.run, 24) : undefined,
  };
}

/** Is sub-agent `aid` of session `sid` finished, judging by the files? (false when unknown) */
export function agentFinished(projectDir, sid, aid, { journals = new JournalCache() } = {}) {
  if (!projectDir || !SAFE_ID.test(String(sid || '')) || !SAFE_ID.test(String(aid || ''))) return false;
  const sessionDir = path.join(String(projectDir), String(sid));
  const sub = path.join(sessionDir, 'subagents');
  const name = `agent-${aid}`;
  if (fs.existsSync(path.join(sub, name + '.jsonl')) || fs.existsSync(path.join(sub, name + '.meta.json'))) {
    const meta = readAgentMeta(path.join(sub, name + '.meta.json'));
    return !!(meta && meta.finished) || transcriptEnded(path.join(sub, name + '.jsonl'), { endTurn: true });
  }
  for (const w of workflowDirs(sub)) {
    if (!fs.existsSync(path.join(w.dir, name + '.jsonl')) && !fs.existsSync(path.join(w.dir, name + '.meta.json'))) continue;
    if (runEnded(sessionDir, w.name, statOf(path.join(w.dir, name + '.jsonl'))?.mtimeMs)) return true;
    if (journals.read(path.join(w.dir, 'journal.jsonl')).results.has(aid)) return true;
    const meta = readAgentMeta(path.join(w.dir, name + '.meta.json'), w.name);
    return !!(meta && meta.finished) || transcriptEnded(path.join(w.dir, name + '.jsonl'));
  }
  return false;
}

/** When sub-agent `aid` of session `sid` last wrote to its transcript (0 when unknown). */
export function lastWrite(projectDir, sid, aid) {
  if (!projectDir || !SAFE_ID.test(String(sid || '')) || !SAFE_ID.test(String(aid || ''))) return 0;
  const sub = path.join(String(projectDir), String(sid), 'subagents');
  for (const dir of [sub, ...workflowDirs(sub).map((w) => w.dir)]) {
    const st = statOf(path.join(dir, `agent-${aid}.jsonl`));
    if (st) return st.mtimeMs;
  }
  return 0;
}

/** Sessions of a project whose main transcript changed within `windowMs`, newest first. */
export function recentSessions(projectDir, windowMs, now = Date.now()) {
  const out = [];
  for (const f of safeReaddir(projectDir)) {
    if (!f.endsWith('.jsonl')) continue;
    const sid = f.slice(0, -6);
    if (!SAFE_ID.test(sid)) continue;
    const st = statOf(path.join(projectDir, f));
    if (st && now - st.mtimeMs <= windowMs) out.push({ sid, file: path.join(projectDir, f), mtime: st.mtimeMs });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}
