// Commands that Claude Code runs in the background (a Bash call with run_in_background, one that was
// moved there, a Monitor), read from the transcripts: no hook says when such a command is over.
//
//   start    the result of the call names the task, the call before it has the time and a description
//   end      a <task-notification> in the main transcript, for the tasks of sub-agents too, or the
//            result of a TaskStop call
//   how far  what the program itself prints: "6/12" or "45%" near the end of its output file, else its
//            last line
//
// Only an id, a masked description, times, a state, numbers and that one line (masked, cut) leave this
// module, never the command or a path to its files. Nothing is guessed: a program that prints no numbers
// has none. Node only, read-only. Rust twin: rust/src/bgtasks.rs (parity corpus: progressOf, lastLine, jobEvents,
// scriptsIn, outputEnd).
//
// The one exception is jobDetail: how a job was called, the script that it runs and the end of its output,
// masked, for a reader who may also see the thought logs (server.mjs). It is read on demand and never streamed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { short, shortLine, redactText, NAME_MAX } from './redact.mjs';
import { commandHead, pushRefused, stationFor } from './mapping.mjs';
import { DONE_KEEP_MS, JOBS_MAX, jobRank } from './state.mjs';

/** Bytes read per update over all transcripts: the first look at a long one takes more than one update. */
export const JOB_BUDGET = 256 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024;
/** Calls of a transcript that may still get their result, and ends remembered per session. */
const CALLS_MAX = 64, ENDS_MAX = 5000, STARTS_MAX = 500;
/** The notice of a job that ended with its sub-agent can come a little later than the end of the agent. */
const GRACE_MS = 30_000;
const SAFE_ID = /^[\w-]{1,64}$/;
const TOOLS = ['Bash', 'PowerShell', 'Monitor'];

// ------------------------------------------------------------ how far (pure)

/** The end of an output file that is looked at. A number further up is about something that is over. */
const TAIL_BYTES = 4096, TAIL_LINES = 20, LINE_MAX = 400; // no progress line is longer
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-Z\\^-~]/g;
const N = '([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,9})', P = '([0-9]{1,3}(?:\\.[0-9]+)?) ?%';
const END = '(?:$|[^0-9/.,]|[.,](?:$|[^0-9]))', WORD = '(?:^|[^A-Za-z])';
/** Said while it works, so the numbers count what is done. */
const DOING = 'step|epoch|stage|phase|layer|frame|chunk|batch|round|iteration|shard|block|progress|executed|building|compiling|processing|downloading|uploading|rendering|encoding|copying|installing|converting';
/** Said while it works or in a summary: "tests 12/40" but not "tests 38/40 passed". */
const THINGS = 'test|tests|case|cases|file|files|item|items|page|pages|task|tasks|image|images|clip|clips|package|packages|module|modules|target|targets|processed|downloaded|uploaded|rendered|encoded|copied|installed|converted|completed|complete|finished|done';
const SHARE = `${DOING}|processed|downloaded|uploaded|rendered|encoded|copied|installed|converted|completed|complete|finished|done|download|upload|extracting|exporting|importing|training|loading|fetching|objects|deltas|files`;
const VERDICT = /(?:^|[^A-Za-z])(?:pass|passed|passing|ok|fail|failed|failing|failure|failures|succeeded|skipped|correct)(?:[^A-Za-z]|$)/i;
const BLOCKS = '█▓▒░━■▰▱▉▊▋▌▍▎▏╸╺';
/** `n of m`: [pattern, not when a verdict follows]. */
const COUNTS = [
  [`[0-9]{1,3}% \\(${N}/${N}\\)`],                                 // git
  [`${N}/${N} \\[[0-9:]+<`],                                       // tqdm
  [`\\[(?:[A-Za-z0-9_.-]+ +)? *${N} ?/ ?${N} *\\]`, 1],            // ninja, docker, playwright
  [`\\( *${N} ?/ ?${N} *\\)`, 1],                                  // git rebase
  [`[=#>. -]\\] ?${N}/${N}${END}`],                                // cargo
  [`${WORD}(?:${DOING})[: #]+${N} ?(?:/| of | out of ) ?${N}${END}`],
  [`^ *${N} ?/ ?${N}(?: *$|:? +[^0-9 /])`, 1],
  [`${WORD}(?:${THINGS})[: #]+${N} ?(?:/| of | out of ) ?${N}${END}`, 1],
].map(([re, strict]) => [new RegExp(re, 'di'), !!strict]);
const SHARES = [
  `\\[ *${P} *\\]`, `${P}\\|`,                                     // pytest, cmake · tqdm
  `[\\[<|][=#>. -]{3,}[\\]>|] *${P}`, `#{5}[# ]*${P}`, `[${BLOCKS}]{3}[${BLOCKS} |\\])]*${P}`,
  `${P} *[\\[<|][=#>. -]{3}`, `${P} *[${BLOCKS}]{3}`,
  `${WORD}(?:${SHARE})\\]?[: ]+${P}`, `^ *${P} *(?:$|complete|done)`,
].map((re) => new RegExp(re, 'i'));

function progressIn(line) {
  for (const [re, strict] of COUNTS) {
    const m = re.exec(line);
    if (!m || (strict && VERDICT.test(line.slice(m.indices[2][1])))) continue;
    const [n, of] = [m[1], m[2]].map((x) => Number(x.replace(/,/g, '')));
    if (of > 1 && n <= of) return { n, of };
  }
  for (const re of SHARES) {
    const m = re.exec(line), pct = m ? Number(m[1]) : NaN;
    if (pct <= 100) return { pct };
  }
  return null;
}

/**
 * How far a program says it is at the end of its output: { n, of }, { pct } or null. The last line with
 * such a number counts. Once that is complete it says nothing about what runs now.
 */
export function progressOf(text) {
  const lines = String(text).replace(ANSI, '').split(/[\r\n\x08]/).filter((l) => l && l.length <= LINE_MAX).slice(-TAIL_LINES);
  for (const line of lines.reverse()) {
    const p = progressIn(line);
    if (p) return (p.of ? p.n < p.of : p.pct < 100) ? p : null;
  }
  return null;
}

/** A date with a time, or a time in brackets or with AM / PM, in front of a line: the lab knows when it came. */
const STAMP = /^\s*(?:[[(]?[0-9]{4}[-/][0-9]{2}[-/][0-9]{2}[T ][0-9]{2}:[0-9]{2}(?::[0-9]{2})?(?:[.,][0-9]+)?(?:Z| ?[+-][0-9]{2}:?[0-9]{2})?[\])]?|[[(][0-9]{1,2}:[0-9]{2}:[0-9]{2}(?:[.,][0-9]+)?(?: ?[AP]M)?[\])]|[0-9]{1,2}:[0-9]{2}:[0-9]{2} ?[AP]M)[\s:|,-]*/;
const HOME = /(?:\/home|\/Users|[A-Za-z]:\\Users)[\\/][^\\/\s:"']+/g;
const WORDS = /[\p{L}\p{N}]/u;
/** Claude Code closes the output file of a command that is over with a line like this. */
const CLOSING = /^\[(?:exited with code -?[0-9]+|killed)\]$/;

/** The last line of an output with something to read in it, masked and cut, else ''. A spinner or a ruler says nothing. */
export function lastLine(text) {
  const all = redactText(String(text).replace(ANSI, '')).split(/[\r\n\x08]/); // a key can take several lines
  const line = all.findLast((l) => WORDS.test(l) && !CLOSING.test(l)) ?? '', bare = line.replace(STAMP, '');
  return shortLine((WORDS.test(bare) ? bare : line).replace(HOME, '~').replace(/[\x00-\x1f\x7f]+/g, ' '));
}

// ------------------------------------------------------------ what a job is (on demand)

const COMMAND_MAX = 20_000, TEXT_MAX = 20_000, SCRIPT_BYTES = 64 * 1024, OUTPUT_BYTES = 32 * 1024, OUTPUT_LINES = 60;
const SCRIPT = /\.(?:sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|php|lua|r|js|mjs|cjs|jsx|ts|mts|cts|tsx)$/i;
const TOKEN = /(?:"[^"]*"|'[^']*'|[^\s;&|()<>"'`])+/g, SETS = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/, VAR = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g;

/** A path that is one beyond doubt. To the masking a long one looks like a key, so each `/` in it gets a mark for that time. */
const PATHS = /(^|[^A-Za-z0-9+/_.~-])((?:~|\.\.?|\/(?:home|Users|root|tmp|mnt|media|srv|var|opt|usr|etc|run|data|private|Volumes|workspaces?|app))(?:\/[^\s\/"'`;&|<>()=:,]+)+|(?:[A-Za-z0-9_.@-]+\/)+[A-Za-z0-9_.@-]+\.(?:sh|bash|py|rb|js|mjs|cjs|ts|mts|tsx|rs|go|json|md|txt|log|html|css|png|jpg|toml|ya?ml)\b)/g;
/** Text of several lines, masked; its colours and other control characters are dropped. */
export const clean = (text) => redactText(String(text).replace(ANSI, '').replace(/[\x00-\x08\x0b-\x1f\x7f]+/g, '').replace(PATHS, (_, a, p) => a + p.replace(/\//g, '/\x01')))
  .replace(/\x01/g, '').replace(HOME, '~');
const cut = (text, max) => (text.length > max ? text.slice(0, max) + '\n…' : text);

/** The script files that a command names, in its order: `cd` and variables that it sets itself are followed, nothing is run. */
export function scriptsIn(command, cwd, home) {
  const vars = new Map([['HOME', home], ['PWD', cwd]]), out = [];
  let dir = cwd, before = '';
  const full = (p) => (/^(?:\/|[A-Za-z]:[\\/])/.test(p) ? p : p.startsWith('~/') ? home + p.slice(1) : dir + '/' + p.replace(/^(?:\.\/)+/, ''));
  for (const [raw] of String(command).split('<<', 1)[0].matchAll(TOKEN)) {
    let known = true;
    const token = raw.replace(/["']/g, '').replace(VAR, (_, k) => { if (!vars.has(k)) known = false; return vars.get(k) ?? ''; });
    const set = SETS.exec(token);
    if (known && set) vars.set(set[1], set[2]);
    else if (known && before === 'cd') dir = full(token);
    else if (known && SCRIPT.test(token) && !/[*?{}[\]$\n]/.test(token) && !out.includes(full(token))) out.push(full(token));
    before = token;
  }
  return out.slice(0, 8);
}

/** The end of an output as one reads it: what a line wrote over itself is gone, long lines are cut. */
export function outputEnd(text) {
  const lines = clean(String(text).replace(ANSI, '').split('\n').map((l) => l.replace(/\r+$/, '').replace(/^[^]*\r/, '')).join('\n')).split('\n');
  return lines.filter((l) => !CLOSING.test(l)).join('\n').replace(/[ \t\n]+$/, '').split('\n').slice(-OUTPUT_LINES).map((l) => (l.length > LINE_MAX ? l.slice(0, LINE_MAX) + '…' : l)).join('\n');
}

/** Up to `bytes` of a file, from its start or up to its end. Null: gone, or no file. */
function part(file, bytes, end) {
  let fd;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    const from = end ? Math.max(0, st.size - bytes) : 0, buf = Buffer.alloc(Math.min(bytes, st.size - from));
    fd = fs.openSync(file, 'r');
    const text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, from));
    return from ? text.replace(/^[^\n]*\n?/, '') : text; // not half a line
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

/** { tool, command, cwd, script: { name, text } | null, output } of a job (JobReader.source), masked. */
export function jobDetail({ tool, command, cwd, file }, home = os.homedir()) {
  let script = null;
  for (const f of scriptsIn(command, cwd, home)) {
    const text = part(f, SCRIPT_BYTES, false);
    if (text === null || text.includes('\0')) continue;
    script = { name: clean(f), text: cut(clean(text), TEXT_MAX) };
    break;
  }
  return { tool, command: cut(clean(command), TEXT_MAX), cwd: clean(cwd), script, output: outputEnd((file && part(file, OUTPUT_BYTES, true)) || '') };
}

// ------------------------------------------------------------ what the lab does not know yet (pure)

/**
 * The events that bring the list of a session up to date with its files.
 * jobs: [{ id, aid, tool, label, station, at, endedAt, state, n?, of?, pct?, said?, last? }]
 */
export function jobEvents(ses, jobs, now) {
  const rows = new Map((ses.background || []).map((j) => [j.id, j])), out = [];
  const kept = jobs.filter((j) => j.endedAt === null || now - j.endedAt <= DONE_KEEP_MS).sort(jobRank).slice(0, JOBS_MAX);
  for (const j of kept) {
    const row = rows.get(j.id), { id, aid, tool, station, label, n, of, pct, said, last } = j;
    if (row && row.endedAt !== null) continue;
    const tell = (ts, runState) => out.push({ ts, sid: ses.id, aid, type: 'background', tool, station, label, runState, bg: { id, n, of, pct, said, last } });
    if (!row) tell(j.at, 'running');
    if (j.endedAt !== null) tell(j.endedAt, j.state);
    else if (row && (row.n !== n || row.of !== of || row.pct !== pct || (said || 0) > (row.said || 0))) tell(now, 'running');
  }
  // one that the files do not know (any more) cannot be followed
  for (const { id, aid, endedAt } of rows.values()) {
    if (endedAt === null && !jobs.some((j) => j.id === id)) out.push({ ts: now, sid: ses.id, aid, type: 'background', runState: 'stopped', bg: { id } });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

// ------------------------------------------------------------ the files

const NEEDLES = [...TOOLS.map((t) => `"name":"${t}"`), '"backgroundTaskId":"', '"toolUseResult":{"taskId":"', '<task-notification>', '"task_type":"', 'cli:agent:'].map((s) => Buffer.from(s));
const NONE = Buffer.alloc(0);

/** The lines of `buf` (whole lines) that can tell something about a background job, in the order of the file. */
function marked(buf) {
  const at = new Map();
  for (const n of NEEDLES) {
    for (let i = buf.indexOf(n); i >= 0;) {
      const end = buf.indexOf(10, i);
      at.set(buf.lastIndexOf(10, i) + 1, end);
      i = buf.indexOf(n, end);
    }
  }
  return [...at].sort((a, b) => a[0] - b[0]).map(([from, to]) => buf.toString('utf8', from, to));
}

function over(r, id, state, at) {
  if (r.ends.has(id)) return;
  r.ends.set(id, { state, at });
  if (r.ends.size > ENDS_MAX) r.ends.delete(r.ends.keys().next().value);
}

const STATES = { completed: 'done', failed: 'failed', killed: 'stopped', stopped: 'stopped' };
/** The end of one or more tasks. What a watch saw is a notice too, but it ends nothing, until its time is up. */
function notice(r, text, at) {
  if (!text.startsWith('<task-notification>')) return;
  const head = text.split('<summary>', 1)[0], m = /<status>([a-z]+)<\/status>/.exec(head);
  const state = m ? STATES[m[1]] : text.includes('<event>[Monitor expired') ? 'stopped' : undefined;
  if (state) for (const [, id] of head.matchAll(/<task-id>([\w-]{1,64})<\/task-id>/g)) over(r, id, state, at);
}

/**
 * The sessions that an agent opened in a pane of its terminal: `herdr agent start` answers with one line of JSON that
 * has the id of the new session, its terminal and the name that the agent gave it. After a /clear there the terminal has another
 * session: a later answer about it (`agent prompt`, `get`, `wait`) tells which. Only a whole line of an answer counts, not a text that quotes one.
 */
export function startedIn(text) {
  const out = [];
  for (const [line] of String(text).matchAll(/^\{"id":"cli:agent:(?:start|prompt|get|wait)",.*$/gm)) {
    const id = /"agent_session":\{[^{}]*"value":"([\w-]{1,64})"/.exec(line), name = /[,{]"name":"([^"\\]{1,64})"/.exec(line);
    const term = /"terminal_id":"([\w-]{1,64})"/.exec(line);
    if (id) out.push({ sid: id[1], name: name ? name[1] : '', term: term ? term[1] : '', opened: line.startsWith('{"id":"cli:agent:start"') });
  }
  return out;
}

/** One record of a transcript: a call that may go on in the background, its result, or the end of a job. */
function take(r, log, aid, line) {
  let j; try { j = JSON.parse(line); } catch { return; }
  if (!j || typeof j !== 'object' || j.forkedFrom) return; // copied from another session: its jobs run there
  const at = Date.parse(j.timestamp), blocks = j.message && Array.isArray(j.message.content) ? j.message.content : [];
  if (!Number.isFinite(at)) return;
  if (j.type === 'queue-operation') { if (j.operation === 'enqueue') notice(r, String(j.content || ''), at); return; }
  if (j.type === 'assistant') {
    for (const b of blocks) {
      if (!b || b.type !== 'tool_use' || !TOOLS.includes(b.name) || typeof b.id !== 'string') continue;
      const input = b.input && typeof b.input === 'object' ? b.input : {};
      log.calls.set(b.id, { tool: b.name, station: stationFor(b.name, input), label: short(input.description || '', NAME_MAX) || commandHead(input.command), at,
        command: String(input.command || '').slice(0, COMMAND_MAX), cwd: typeof j.cwd === 'string' ? j.cwd : '' });
      if (log.calls.size > CALLS_MAX) log.calls.delete(log.calls.keys().next().value);
    }
    return;
  }
  const t = j.toolUseResult;
  if (j.type !== 'user' || !t || typeof t !== 'object') return;
  if (typeof t.stdout === 'string' && t.stdout.includes('cli:agent:')) {
    for (const s of startedIn(t.stdout)) {
      if (s.opened && s.term) r.terms.add(s.term);
      if (s.opened || r.terms.has(s.term)) r.starts.push(s);
    }
  }
  if (typeof t.task_id === 'string' && t.task_type) { over(r, t.task_id, 'stopped', at); return; }
  const watch = typeof t.taskId === 'string' && 'timeoutMs' in t, id = watch ? t.taskId : t.backgroundTaskId;
  if (typeof id !== 'string' || !SAFE_ID.test(id) || r.jobs.has(id)) return;
  const answer = blocks.find((b) => b && b.type === 'tool_result'), call = log.calls.get(answer && answer.tool_use_id);
  const out = String(t.backgroundOutputPath || ''), dir = path.dirname(out);
  const file = path.basename(out) === id + '.output' && path.basename(dir) === 'tasks' ? out : '';
  if (file) r.dir = dir;
  r.jobs.set(id, { id, aid, tool: watch ? 'Monitor' : 'Bash', label: '', station: 'flask', at, command: '', cwd: '', ...call, endedAt: null, state: 'running', file });
}

/** Where the output of a job goes. */
const outputOf = (r, job) => (job.tool === 'Monitor' && r.dir ? path.join(r.dir, job.id + '.output') : job.file);
/** When a job last wrote something, and how far it says it is, else what it wrote. */
function look(r, job) {
  const watch = job.tool === 'Monitor', file = outputOf(r, job);
  let fd;
  try {
    const st = file ? fs.statSync(file) : null;
    if (!st || !st.isFile() || !st.size || (st.size === job.size && st.mtimeMs === job.mtime)) return;
    job.size = st.size; job.mtime = st.mtimeMs; job.said = Math.round(st.mtimeMs);
    const from = Math.max(0, st.size - TAIL_BYTES), buf = Buffer.alloc(st.size - from);
    fd = fs.openSync(file, 'r');
    const all = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, from)), text = from ? all.replace(/^[^\r\n\x08]*/, '') : all; // not half a line
    const far = watch ? null : progressOf(text); // the lines of a watch are news, not progress
    Object.assign(job, { n: undefined, of: undefined, pct: undefined, ...far, last: far ? undefined : lastLine(text) || undefined });
    job.refused = job.station === 'rocket' && pushRefused(text);
  } catch { /* gone, or not ours */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

/** Follows the transcripts of the sessions: whole files once, then what was appended. */
export class JobReader {
  constructor({ budget = JOB_BUDGET } = {}) { this.budget = budget; this.left = 0; this.sessions = new Map(); /** session → { by, name }: opened by an agent of the session `by`. It stays known when that one is gone. */ this.starts = new Map(); }

  /** What jobDetail needs to know about a job, or null. */
  source(sid, id) {
    const r = this.sessions.get(sid), job = r && r.jobs.get(id);
    return job ? { tool: job.tool, command: job.command, cwd: job.cwd, file: outputOf(r, job) } : null;
  }

  /** Read what is new in a transcript. False: there is more than this update may read. */
  #follow(r, aid, file) {
    let log = r.logs.get(file), fd;
    try {
      const { size } = fs.statSync(file);
      if (!log || size < log.pos) r.logs.set(file, log = { pos: 0, rest: NONE, calls: new Map() });
      while (log.pos < size) {
        if (this.left <= 0) return false;
        const buf = Buffer.allocUnsafe(Math.min(CHUNK, size - log.pos, this.left));
        fd ??= fs.openSync(file, 'r');
        const n = fs.readSync(fd, buf, 0, buf.length, log.pos);
        if (!n) break;
        log.pos += n; this.left -= n;
        const all = log.rest.length ? Buffer.concat([log.rest, buf.subarray(0, n)]) : buf.subarray(0, n), end = all.lastIndexOf(10) + 1;
        for (const line of marked(all.subarray(0, end))) take(r, log, aid, line);
        log.rest = end < all.length ? Buffer.from(all.subarray(end)) : NONE;
      }
    } catch { /* gone: nothing more to read */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
    return true;
  }

  /**
   * list: [{ ses, files: [{ aid, file }], gone }]: the transcripts of the head and of the sub-agents at
   * work (a job ends with the agent that started it). gone: its Claude Code process is not there any more.
   * Returns `background` events. A session tells nothing before its files are read to the end.
   */
  update(list, now = Date.now()) {
    this.left = this.budget;
    const out = [];
    for (const { ses, files, gone } of list) {
      let r = this.sessions.get(ses.id);
      if (!r && ses.ended) continue;
      if (!r) this.sessions.set(ses.id, r = { logs: new Map(), jobs: new Map(), ends: new Map(), starts: [], terms: new Set(), dir: '' });
      const read = files.map(({ aid, file }) => this.#follow(r, aid, file));
      for (const { sid, name } of r.starts.splice(0)) if (sid !== ses.id && !this.starts.has(sid)) this.starts.set(sid, { by: ses.id, name });
      while (this.starts.size > STARTS_MAX) this.starts.delete(this.starts.keys().next().value);
      if (read.includes(false)) continue;
      for (const f of r.logs.keys()) if (!files.some((x) => x.file === f)) r.logs.delete(f);
      const dead = ses.ended || gone || (r.dir && !fs.existsSync(r.dir));
      for (const job of r.jobs.values()) {
        const a = ses.agents[job.aid];
        if (dead || (job.aid !== 'main' && (!a || (a.status === 'done' && now - (a.endedAt ?? now) > GRACE_MS)))) over(r, job.id, 'stopped', now);
        const end = r.ends.get(job.id);
        if (end && now - end.at > DONE_KEEP_MS) r.jobs.delete(job.id); // nobody asks for it any more
        else if (job.endedAt === null) {
          look(r, job);
          if (end) { job.endedAt = Math.max(job.at, end.at); job.state = end.state === 'done' && job.refused ? 'failed' : end.state; }
        }
      }
      out.push(...jobEvents(ses, [...r.jobs.values()], now));
    }
    for (const sid of this.sessions.keys()) if (!list.some((x) => x.ses.id === sid)) this.sessions.delete(sid);
    return out;
  }
}
