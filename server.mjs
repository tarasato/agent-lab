#!/usr/bin/env node
// Agent Lab server: receives hook events (POST /hook), optionally tails transcripts
// or plays a demo, and streams lab events to browsers over SSE. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createState, applyEvent, sessionPriority, snapshot } from './lib/state.mjs';
import { sanitizeEvent, statuslineFields } from './lib/mapping.mjs';
import { createLogin } from './lib/login.mjs';
import { TranscriptTailer, latestProject, defaultProjectsRoot, openSessions, projectsRoots, readLatestUsage, rootFor, startFolder } from './lib/transcript.mjs';
import { JournalCache, sessionAgents, startEvent, agentFinished, lastWrite, recentSessions, runName, runPhases } from './lib/workflow.mjs';
import { startDemo } from './lib/demo.mjs';
import { createSampler, claudeAncestor } from './lib/sysmon.mjs';
import { RateCache } from './lib/tokrate.mjs';
import { JobReader, jobDetail } from './lib/bgtasks.mjs';
import { agentTranscript, readCall, readThoughts } from './lib/thoughts.mjs';
import { createRepoResolver, PATHS_MAX } from './lib/repos.mjs';
import { MAP, MAP_MAX, SETTINGS, isList, listPresets, maxBytes, readList, removeSound, saveSound, soundTarget } from './lib/sound-files.mjs';
import { short } from './lib/redact.mjs';
import { createNameCache, createScanner, countryOf, sessionIndex, resolveMarker, seenSet } from './lib/xsession.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const DEMO_SCENARIOS = ['default', 'swarm', 'world'];

const PWD_MISSING = '--pwd needs a password (one that does not start with --)';

export function parseArgs(argv) {
  const o = { port: Number(process.env.AGENT_LAB_PORT) || 6767, lan: false, demo: false, tail: false, project: null, projectsRoot: defaultProjectsRoot(), quiet: false, dev: false, lanOutput: false, lanAll: false, pwd: process.env.AGENT_LAB_PWD || null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--lan') o.lan = true;
    else if (a === '--lan-output') o.lanOutput = true;
    else if (a === '--lan-all') o.lanAll = true;
    else if (a === '--pwd') o.pwd = argv[++i] || '';
    else if (a === '--demo') { o.demo = 'default'; if (DEMO_SCENARIOS.includes(argv[i + 1])) o.demo = argv[++i]; }
    else if (a.startsWith('--demo=')) o.demo = DEMO_SCENARIOS.includes(a.slice(7)) ? a.slice(7) : 'default';
    else if (a === '--tail') { o.tail = true; if (argv[i + 1] && !argv[i + 1].startsWith('--')) o.project = argv[++i]; }
    else if (a === '--projects-root') o.projectsRoot = argv[++i];
    else if (a === '--sounds') o.sounds = argv[++i];
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--dev') o.dev = true;
    else if (a === '--help' || a === '-h') o.help = true;
  }
  if (!o.help && o.pwd !== null && (!o.pwd || (o.pwd.startsWith('--') && argv.includes('--pwd')))) throw new Error(PWD_MISSING); // never open by mistake
  return o;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.json': 'application/json; charset=utf-8' };
const SHARED = new Set(['/lib/state.mjs', '/lib/mapping.mjs', '/lib/redact.mjs', '/lib/legend.mjs', '/lib/statusline.mjs', '/lib/layout.mjs', '/lib/groups.mjs', '/lib/runs.mjs', '/lib/live.mjs', '/lib/ambience.mjs', '/lib/sysparse.mjs', '/lib/touch.mjs', '/lib/city.mjs', '/lib/world.mjs', '/lib/board.mjs', '/lib/agents.mjs']);
const MAX_SESSIONS = 12;
const BACKFILL_WINDOW_MS = 30 * 60 * 1000; // sessions whose main transcript changed this recently

/** Dev mode: versions of what the browser loads — css (hot-swapped) and everything else (reload). */
export function assetVersions(root = ROOT) {
  const css = crypto.createHash('sha1'), js = crypto.createHash('sha1');
  const files = [];
  const walk = (dir) => {
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of list) {
      if (d.name.startsWith('.')) continue;
      const f = path.join(dir, d.name);
      if (d.isDirectory()) walk(f); else files.push(f);
    }
  };
  walk(path.join(root, 'public'));
  for (const s of SHARED) files.push(path.join(root, s));
  files.sort();
  for (const f of files) {
    let buf; try { buf = fs.readFileSync(f); } catch { continue; }
    const h = /\.css$/i.test(f) ? css : js;
    h.update(path.relative(root, f)); h.update('\0'); h.update(buf);
  }
  return { css: css.digest('hex').slice(0, 12), js: js.digest('hex').slice(0, 12) };
}

// What a job wrote last is text of a program: a browser on another device gets everything else.
const noLast = ({ last, ...rest }) => rest;
const eventsWithoutOutput = (evs) => evs.map((e) => (e.bg ? { ...e, bg: noLast(e.bg) } : e));
const stateWithoutOutput = (st) => ({ ...st, sessions: Object.fromEntries(Object.entries(st.sessions).map(([id, s]) => [id, s.background ? { ...s, background: s.background.map(noLast) } : s])) });

export function createLabServer(opts) {
  const state = createState();
  const clients = new Set(), others = new WeakSet(); // others: those that do not get the output of jobs
  const usageThrottle = new Map();
  const transcripts = new Map(); // sid -> transcript path (from hook posts)
  const AGENT_IDLE_MS = opts.agentIdleMs || 20 * 60 * 1000;
  const sidRoot = new Map(); // sid → Claude Code pid (learnt from hook posts, Linux and Windows)
  const sysEvery = opts.sysEveryMs || 1000;
  const procRoot = opts.procRoot || '/proc'; // fixture roots for tests
  // an explicit procRoot is a Linux /proc fixture (tests), whatever this machine runs
  const sysPlatform = opts.sysPlatform || (opts.procRoot ? 'linux' : process.platform);
  const sampler = opts.sysmon === false ? null : createSampler({ sidRoot, procRoot, sysRoot: opts.sysRoot, platform: sysPlatform, getAgents: () => labAgents(state), winHelper: opts.winHelper });
  let sysTimer = null;
  let lastSys = null;
  const modes = [];
  if (opts.demo) modes.push('demo'); else modes.push('hooks');
  if (opts.tail) modes.push('tail');
  const boot = crypto.randomBytes(6).toString('hex'); // changes on every server start: browsers spot a restart
  let assets = opts.dev ? assetVersions() : null;
  const hello = (full) => ({ state: full ? snapshot(state) : stateWithoutOutput(snapshot(state)), serverNow: Date.now(), modes, boot, dev: !!opts.dev, assets });

  function pruneSessions() {
    const list = Object.values(state.sessions).sort(sessionPriority);
    for (const s of list.slice(MAX_SESSIONS)) delete state.sessions[s.id];
  }

  // Repo detection: absolute paths (raw._paths, server memory only) → `repo` events carrying a
  // hashed key + folder name + branch. At most one resolve per agent every 500 ms.
  const repoRes = opts.repos === false ? null : (opts.repoResolver || createRepoResolver());
  const repoClock = opts.now || Date.now;
  const repoLast = new Map(); // sid \0 aid → last resolve time
  function repoEvents(ev, paths) {
    if (!repoRes || !Array.isArray(paths) || !paths.length) return [];
    const list = paths.filter((p) => typeof p === 'string' && p.length <= 4096 && path.isAbsolute(p)).slice(0, PATHS_MAX);
    if (!list.length) return [];
    const k = ev.sid + '\0' + ev.aid, t = repoClock();
    if (t - (repoLast.get(k) || -Infinity) < 500) return [];
    repoLast.delete(k); repoLast.set(k, t);
    if (repoLast.size > 2000) repoLast.delete(repoLast.keys().next().value);
    const ses = state.sessions[ev.sid];
    const known = (r) => ses && ses.repos && ses.repos[r.key] && ses.repos[r.key].branch === r.branch && ses.repos[r.key].kind === r.kind;
    const out = [];
    const base = { ts: ev.ts, sid: ev.sid, aid: ev.aid, type: 'repo' };
    // tool paths come first, the session cwd last (lib/repos.mjs toolPaths); a lone path is the cwd
    const a = ses && ses.agents[ev.aid];
    const cwdRepo = repoRes.repoOf(list[list.length - 1]);
    let first = null;
    for (const p of list.slice(0, -1)) { first = repoRes.repoOf(p); if (first) break; }
    // a call with no path of its own (Bash without a leading cd, TodoWrite, Agent …) does not move
    // the agent: the cwd only places an agent that has no repo yet
    if (!first && (!a || !a.repo)) first = cwdRepo;
    if (ev.aid === 'main') {
      // home = the head's cwd
      const home = cwdRepo;
      if (home && (!ses || ses.homeRepo !== home.key || !known(home))) out.push({ ...base, repo: home, home: true });
    }
    if (first && (!a || a.repo !== first.key || !known(first))) out.push({ ...base, repo: first });
    return out;
  }

  // Cross-session messages + country names. Names come from agent-name / custom-title records
  // (tail 64 KB per transcript, cached by mtime); the scanner reads only appended bytes of the
  // main transcripts every sync(). Ids, names and tag attributes only, never message bodies.
  const nameCache = createNameCache();
  const scanner = createScanner();
  const xseen = seenSet();
  let tailProject = null;
  /** `p` lies in the projects folder of a Claude Code profile. */
  const inProjects = (p) => p.toLowerCase().startsWith(rootFor(p, opts.projectsRoot).toLowerCase());
  const countryFile = (sid) => transcripts.get(sid) || (tailProject ? path.join(opts.projectsRoot, tailProject, sid + '.jsonl') : null);
  function sessionNames() {
    const m = new Map();
    for (const sid of Object.keys(state.sessions)) {
      const f = countryFile(sid);
      const n = f && nameCache.get(f);
      if (n) m.set(sid, n);
    }
    return m;
  }
  let xIndex = null; // built lazily once per publish() batch
  function xmsgOf(raw, ev) {
    let m = null;
    if (raw.type === 'xmsg' && (raw._xto !== undefined || raw._xin)) m = raw;
    else if (ev.type === 'tool_start' && ev.toolUseId) {
      const to = typeof raw._xto === 'string' ? raw._xto : ev.talkKind === 'task' ? ev.talkTo : '';
      if (to) m = { ts: ev.ts, sid: ev.sid, aid: ev.aid, type: 'xmsg', _xto: to, k: ev.toolUseId };
    }
    if (!m) return null;
    // lazily: a message to an agent of the sender's own session (most of them) needs no index
    const x = resolveMarker(state, () => xIndex || (xIndex = sessionIndex(state, sessionNames())), { ...m, sid: ev.sid, aid: ev.aid, ts: ev.ts, k: String(m.k || '') });
    if (!x || !xseen.add(x.k)) return null;
    return sanitizeEvent(x);
  }
  /** After a /clear the same process has a new session: who opened the old one opened this one too. */
  function sameProcess(sid) {
    const pid = sidRoot.get(sid);
    if (!pid) return undefined;
    for (const [other, p] of sidRoot) {
      const start = p === pid && other !== sid && jobs.starts.get(other);
      if (start && start.by !== sid) { jobs.starts.set(sid, start); return start; }
    }
    return undefined;
  }
  function countryEvents(now = Date.now(), only = null) {
    const out = [];
    for (const s of Object.values(state.sessions)) {
      if (only && s.id !== only) continue;
      const f = countryFile(s.id);
      if (!f) continue;
      const c = countryOf(path.basename(path.dirname(f)), nameCache.get(f), s.label || '');
      const start = jobs.starts.get(s.id) || sameProcess(s.id), by = start?.by, name = (start && short(start.name, 32)) || c.name;
      if (!s.country || s.country.name !== name || s.country.key !== c.key || s.country.by !== by) out.push({ ts: now, sid: s.id, aid: 'main', type: 'country', name, key: c.key, by });
    }
    return out;
  }

  function publish(events) {
    const out = [];
    xIndex = null;
    for (const raw of events) {
      if (raw && raw.type === 'xmsg' && (raw._xto !== undefined || raw._xin)) {
        // unresolved marker from the parser / scanner: becomes an xmsg event or nothing
        const base = sanitizeEvent({ ...raw, type: 'think' });
        const x = base && xmsgOf(raw, base);
        if (x) { applyEvent(state, x); out.push(x); }
        continue;
      }
      const ev = sanitizeEvent(raw);
      if (!ev) continue;
      if (raw && raw._paths) {
        let rs = [];
        try { rs = repoEvents(ev, raw._paths); } catch { rs = []; }
        for (const r of rs) { const re = sanitizeEvent(r); if (re) { applyEvent(state, re); out.push(re); } }
      }
      // a message to another session: its link goes in first (the reducer then keeps the
      // tool call's own in-session link out, same key)
      let x = null;
      if (ev.type === 'tool_start' && (ev.talkKind || raw._xto)) { try { x = xmsgOf(raw, ev); } catch { x = null; } }
      if (x) { applyEvent(state, x); out.push(x); }
      applyEvent(state, ev);
      out.push(ev);
    }
    pruneSessions();
    if (!out.length) return;
    if (opts.onChange) opts.onChange();
    const frame = (evs) => `event: ev\ndata: ${JSON.stringify(evs)}\n\n`, data = frame(out);
    const less = out.some((e) => e.bg && e.bg.last) ? frame(eventsWithoutOutput(out)) : data;
    for (const res of clients) res.write(others.has(res) ? less : data);
  }

  function hookUsage(sid, transcriptPath) {
    if (!transcriptPath) return;
    const now = Date.now();
    if (!transcripts.has(sid)) {
      const rp = path.resolve(String(transcriptPath));
      if (inProjects(rp)) {
        transcripts.set(sid, rp);
        const ce = countryEvents(now, sid);
        if (ce.length) publish(ce);
      }
    }
    if (now - (usageThrottle.get(sid) || 0) < 4000) return;
    usageThrottle.set(sid, now);
    const p = path.resolve(String(transcriptPath));
    if (!inProjects(p)) return;
    const u = readLatestUsage(p);
    if (u) publish([{ ts: now, sid, aid: 'main', type: 'usage', tokens: { ctx: u.ctx }, model: u.model, branch: u.branch, perm: u.perm }]);
  }

  // btop view: sample the machine about once a second, only while a browser is connected
  function sysTick() {
    let d = null;
    try { d = sampler.sample(); } catch { d = null; }
    if (!d) return;
    lastSys = d;
    const data = `event: sys\ndata: ${JSON.stringify(d)}\n\n`;
    for (const res of clients) res.write(data);
  }
  function sysWatch() {
    if (!sampler) return;
    if (clients.size && !sysTimer) { lastSys = null; sysTick(); sysTimer = setInterval(sysTick, sysEvery); }
    else if (!clients.size && sysTimer) { clearInterval(sysTimer); sysTimer = null; }
  }
  function learnRoot(sid, ppid) {
    if (!sampler || !Number.isInteger(ppid) || ppid <= 1) return;
    if (sampler.windows && !sampler.linux) {
      // Windows: the helper's process snapshot (a quick one when the hook's parent is newer than it)
      if (sidRoot.has(sid) && sampler.winAlive(sidRoot.get(sid))) return;
      sampler.claudeAncestorWin(ppid).then((root) => {
        if (root) { sidRoot.set(sid, root); if (sidRoot.size > 64) sidRoot.delete(sidRoot.keys().next().value); }
      }, () => {});
      return;
    }
    if (!sampler.linux) return;
    if (sidRoot.has(sid) && fs.existsSync(path.join(procRoot, String(sidRoot.get(sid))))) return; // a resumed session gets a new pid
    const root = claudeAncestor(ppid, procRoot);
    if (root) { sidRoot.set(sid, root); if (sidRoot.size > 64) sidRoot.delete(sidRoot.keys().next().value); }
  }

  // Thought log: the only route that serves message text. Loopback socket AND a loopback Host
  // header (also in --lan mode, where hostAllowed() lets every host in; --lan-all: see seesAll), no CORS, no-store,
  // 5 requests per second per socket. Text is read on demand and never stored or broadcast.
  const JOB_RE = /^\/api\/job\/([^/]+)\/([^/]+)$/;
  const THOUGHTS_RE = /^\/api\/agent\/([^/]+)\/([^/]+)\/(thoughts|call)$/;
  const SAFE_ID = /^[\w-]{1,64}$/;
  const thoughtHits = new WeakMap(); // socket → recent request times
  const hostName = (req) => String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  function localOnly(req) {
    const ip = String(req.socket && req.socket.remoteAddress || '');
    const loop = /^(?:127\.|::ffff:127\.)/.test(ip) || ip === '::1';
    const h = hostName(req);
    return loop && (h === 'localhost' || h === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(h));
  }
  /**
   * Is this a browser on this machine? By loopback, or by the LAN address of the machine itself (a
   * connection from the very address that it came to). The Host has to name that address, so a page from
   * elsewhere or a tunnel does not pass.
   */
  function onThisMachine(req) {
    const { remoteAddress: from, localAddress: to } = req.socket || {};
    return localOnly(req) || (!!from && from === to && hostName(req) === from);
  }
  /**
   * With --lan-all another device sees what this machine sees, if it asks for it by an address (its own one, or the
   * public one in front of it): a page from elsewhere that got a name for that address (DNS rebinding) does not pass.
   * With --pwd a name will do: such a page does not have the cookie.
   */
  const seesAll = (req) => !!opts.lanAll && (!!login || net.isIPv4(hostName(req)));
  /** May this browser see what background jobs wrote last? Other devices need --lan-output or --lan-all. */
  const seesOutput = (req) => !!opts.lanOutput || seesAll(req) || onThisMachine(req);

  // The user's own sounds. Whoever sees the page hears them; only the page on this machine changes them.
  const soundsDir = opts.sounds || path.join(ROOT, 'sounds');
  function soundsRoute(req, res, pathname) {
    const send = (code, body = '', type = MIME['.json']) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    const { origin, host } = req.headers, own = onThisMachine(req) && (!origin || origin === `http://${host}`);
    const all = pathname === '/api/sounds';
    if (all && req.method === 'GET') return send(200, JSON.stringify({ edit: own, settings: readList(soundsDir, SETTINGS), presets: listPresets(soundsDir) }));
    if (all && req.method !== 'PUT') return send(405);
    const at = all ? SETTINGS : soundTarget(pathname);
    if (req.method === 'GET') {
      if (!at || !at.file) return send(404);
      return fs.readFile(path.join(soundsDir, at.id, at.file), (err, buf) => (err ? send(404) : send(200, buf, MIME[path.extname(at.file).toLowerCase()])));
    }
    if (req.method !== 'DELETE' && !(req.method === 'PUT' && (!at || at.file))) return send(405);
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (own && at && at.file && size <= maxBytes(at.file)) chunks.push(c); });
    req.on('end', () => {
      if (!own) return send(403);
      if (!at) return send(400);
      if (req.method === 'DELETE') {
        try { removeSound(soundsDir, at); return send(204); } catch { return send(404); }
      }
      if (size > maxBytes(at.file)) return send(413);
      const data = Buffer.concat(chunks);
      if (isList(at.file)) try { JSON.parse(data.toString()); } catch { return send(400); }
      try { saveSound(soundsDir, at, data); return send(204); } catch { return send(500); }
    });
  }
  /**
   * The map that all devices share. A change is {by, choices} or {by, world}, which are kept, or {by, act}, which is
   * only passed on: something that a viewer did to the wild islanders. Every page hears of it on the stream.
   */
  function mapRoute(req, res) {
    const send = (code, body = '') => {
      res.writeHead(code, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    const { origin } = req.headers, own = (onThisMachine(req) || seesAll(req)) && (!origin || origin.replace(/^https?:\/\//, '') === req.headers.host);
    if (req.method === 'GET') {
      const [choices, world] = [MAP.choices, MAP.world].map((at) => readList(soundsDir, at, MAP_MAX));
      return send(200, JSON.stringify({ edit: own, choices, world }));
    }
    if (req.method !== 'PUT') return send(405);
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (own && size <= MAP_MAX) chunks.push(c); });
    req.on('end', () => {
      if (!own) return send(403);
      if (size > MAP_MAX) return send(413);
      let j; try { j = JSON.parse(Buffer.concat(chunks).toString()); } catch { return send(400); }
      const what = ['choices', 'world', 'act'].find((k) => j && j[k] !== undefined && j[k] !== null);
      if (!what) return send(400);
      if (MAP[what]) try { saveSound(soundsDir, MAP[what], JSON.stringify(j[what])); } catch { return send(500); }
      const data = `event: map\ndata: ${JSON.stringify({ by: typeof j.by === 'string' ? j.by : '', [what]: j[what] })}\n\n`;
      for (const c of clients) c.write(data);
      return send(204);
    });
  }
  /** Private text (a thought log, a job): who may read it, and how often. Null: the answer is sent. */
  function privateRoute(req, res, [, sid, id]) {
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(body));
      return null;
    };
    if (!localOnly(req) && !seesAll(req)) return send(403, { local: false });
    const sock = req.socket, now = Date.now();
    const hits = (thoughtHits.get(sock) || []).filter((t) => now - t < 1000);
    if (hits.length >= 5) { thoughtHits.set(sock, hits); return send(429, { error: 'slow down' }); }
    hits.push(now); thoughtHits.set(sock, hits);
    if (!SAFE_ID.test(sid) || !SAFE_ID.test(id)) return send(404, { error: 'not found' });
    return send;
  }
  /** How a background job was called, its script and the end of its output. */
  function jobRoute(req, res, m) {
    const send = privateRoute(req, res, m);
    if (!send) return;
    const source = jobs.source(m[1], m[2]);
    send(source ? 200 : 404, source ? jobDetail(source) : { error: 'not found' });
  }
  function thoughtsRoute(req, res, m, url) {
    const send = privateRoute(req, res, m), [, sid, aid] = m;
    if (!send) return;
    const main = countryFile(sid); // tail mode: the tailed project's sessions are not in `transcripts`
    const file = main && agentTranscript(path.dirname(main), sid, aid, { root: opts.projectsRoot, main });
    if (!file) return send(404, { error: 'not found' });
    const q = (k) => { const v = url.searchParams.get(k); return v === null || v === '' ? undefined : v; };
    if (m[3] === 'call') { // one tool call of that log in full
      const line = q('line'), id = q('id');
      if (!/^\d{1,15}$/.test(line ?? '') || !SAFE_ID.test(id ?? '')) return send(400, { error: 'bad call' });
      const call = readCall(file, Number(line), id);
      return send(call ? 200 : 404, call || { error: 'not found' });
    }
    const before = q('before'), after = q('after'), limit = q('limit');
    for (const v of [before, after, limit]) if (v !== undefined && !/^\d{1,15}$/.test(v)) return send(400, { error: 'bad cursor' });
    const peerName = (to) => {
      const t = String(to || '');
      if (t.length < 8 || t === sid) return null;
      const ses = state.sessions[sid];
      if (ses && ses.agents && ses.agents[t]) return null;
      const other = Object.values(state.sessions).find((s) => s.id !== sid && (s.id === t || s.id.startsWith(t)));
      return other ? ((other.country && other.country.name) || other.id.slice(0, 8)) : null;
    };
    const r = readThoughts(file, { before: before && Number(before), after: after && Number(after), limit: limit && Number(limit), main: aid === 'main', peerName });
    return send(200, r);
  }

  function hostAllowed(req) {
    if (opts.lan) return true;
    const h = hostName(req);
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  }

  const login = opts.pwd ? createLogin(opts.pwd) : null;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!hostAllowed(req)) { res.writeHead(403); return res.end('forbidden host'); }

    if (req.method === 'POST' && (url.pathname === '/hook' || url.pathname === '/statusline')) {
      // Only local processes (the hook script) may post. Browsers are refused (no CORS, Origin check).
      const ip = req.socket.remoteAddress || '';
      const local = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
      if (!local || req.headers.origin || !/application\/json/i.test(String(req.headers['content-type'] || ''))) {
        res.writeHead(403); return res.end();
      }
      let body = '';
      let tooBig = false;
      req.on('data', (c) => { body += c; if (body.length > 64 * 1024) { tooBig = true; req.destroy(); } });
      req.on('end', () => {
        if (tooBig) return;
        let j; try { j = JSON.parse(body); } catch { res.writeHead(400); return res.end(); }
        if (url.pathname === '/statusline') {
          // Claude Code status line JSON (via scripts/statusline-tee.mjs): keep only the shown fields.
          if (j && typeof j.session_id === 'string') publish([{ ts: Date.now(), sid: j.session_id, aid: 'main', type: 'statusline', sl: statuslineFields(j) }]);
          res.writeHead(204); return res.end();
        }
        const evs = Array.isArray(j.events) ? j.events.slice(0, 20).filter((e) => e && typeof e === 'object') : [];
        // repo detection: the hook sends ≤3 absolute paths next to the events (never inside them)
        for (const e of evs) { delete e._paths; if (typeof e._xto !== 'string' || e.type !== 'tool_start') delete e._xto; delete e._xin; }
        if (evs[0] && Array.isArray(j.paths)) evs[0]._paths = j.paths.slice(0, PATHS_MAX);
        publish(evs);
        if (evs[0] && evs[0].sid && state.sessions[evs[0].sid]) { hookUsage(String(evs[0].sid), j.transcriptPath); learnRoot(String(evs[0].sid), j.ppid); }
        res.writeHead(204); res.end();
      });
      return;
    }

    if (login && login.guard(req, res, url.pathname, () => fs.readFileSync(path.join(ROOT, 'public', 'login.html'), 'utf8'))) return;

    if (url.pathname === '/api/sounds' || url.pathname.startsWith('/sounds/')) return soundsRoute(req, res, url.pathname);

    if (url.pathname === '/api/map') return mapRoute(req, res);

    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }

    const tm = url.pathname.match(THOUGHTS_RE);
    if (tm) return thoughtsRoute(req, res, tm, url);
    const jm = url.pathname.match(JOB_RE);
    if (jm) return jobRoute(req, res, jm);

    if (url.pathname === '/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      if (opts.dev) res.write('retry: 700\n\n'); // dev restarts: reconnect quickly
      const full = seesOutput(req);
      if (!full) others.add(res);
      res.write(`event: snapshot\ndata: ${JSON.stringify(hello(full))}\n\n`);
      if (lastSys) res.write(`event: sys\ndata: ${JSON.stringify(lastSys)}\n\n`);
      clients.add(res);
      sysWatch();
      req.on('close', () => { clients.delete(res); sysWatch(); });
      return;
    }

    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(hello(seesOutput(req))));
    }

    let rel = url.pathname === '/' ? '/index.html' : url.pathname;
    let file;
    if (SHARED.has(rel)) file = path.join(ROOT, rel);
    else {
      file = path.join(ROOT, 'public', path.normalize(rel).replace(/^([/\\])+/, ''));
      if (!file.startsWith(path.join(ROOT, 'public'))) { res.writeHead(403); return res.end(); }
    }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  });

  const journals = new JournalCache();
  const rates = new RateCache();
  const jobs = new JobReader();
  const synced = new Set(); // sessions whose plain sub-agents were backfilled once

  // Sub-agents from the files (read-only): start the ones still running that the lab does not know
  // (after a restart, or workflow agents whose SubagentStart hook never came) and stop the ones whose
  // workflow journal / run / transcript says they finished. An unknown agent that has already finished
  // comes in too while its run goes on, because the board of a run shows every agent of every step.
  // Plain sub-agents are backfilled once per session; afterwards their hooks drive them.
  function sync(now = Date.now()) {
    // country names come first (agent-name / custom-title can change)
    try { const names = countryEvents(now); if (names.length) publish(names); } catch { /* best effort */ }
    const out = [];
    for (const ses of Object.values(state.sessions)) {
      const tp = countryFile(ses.id);
      if (!tp) continue;
      const first = transcripts.has(ses.id) && !synced.has(ses.id);
      synced.add(ses.id);
      const announced = new Set();
      const stop = (rec, ts) => out.push({ ts, sid: ses.id, aid: rec.aid, type: 'agent_stop', ...(rec.failed ? { ok: false } : {}) });
      for (const rec of sessionAgents(path.dirname(tp), ses.id, { journals, idleMs: AGENT_IDLE_MS, now, plain: first })) {
        const a = ses.agents[rec.aid];
        if (!a) {
          const back = rec.done && rec.runState === 'running' && !(ses.retired || []).some((r) => r.id === rec.aid);
          const born = Math.min(now, rec.birth);
          if (back || (!rec.done && !rec.stale)) out.push(startEvent(ses.id, rec, born));
          if (back) stop(rec, Math.max(born, Math.min(now, rec.mtime)));
        } else {
          if (rec.done && (a.status !== 'done' || (rec.failed && a.outcome !== 'failed'))) stop(rec, a.endedAt ?? now);
          if (a.batch && rec.run && !announced.has(a.batch)) {
            announced.add(a.batch);
            const rows = (ses.workflow || []).filter((e) => e.batch === a.batch), dir = path.join(path.dirname(tp), ses.id);
            const label = rows.some((e) => e.label) ? '' : runName(dir, rec.run);
            const runState = rows.findLast((e) => e.runState)?.runState === rec.runState ? '' : rec.runState;
            // the steps still to come, so that the map can show them waiting: one event each
            const [phase, ...later] = rec.runState !== 'running' || rows.some((e) => e.phase) ? [] : runPhases(dir, rec.run);
            const run = { ts: now, sid: ses.id, aid: 'main', type: 'workflow', batch: a.batch };
            if (label || runState || phase) out.push({ ...run, ...(label && { label }), ...(phase && { phase }), ...(runState && { runState }) });
            for (const p of later) out.push({ ...run, phase: p });
          }
        }
      }
    }
    if (synced.size > 200) synced.clear();
    if (out.length) publish(out.sort((x, y) => x.ts - y.ts));
    // messages appended since the last tick
    let extra = [];
    try {
      const list = Object.keys(state.sessions).map((sid) => ({ sid, file: transcripts.get(sid) })).filter((x) => x.file);
      extra = scanner.scan(list);
    } catch { /* best effort */ }
    // token rates of the session heads and of the sub-agents at work (files that grew since the last
    // tick), and what they run in the background
    try {
      const work = [];
      for (const ses of Object.values(state.sessions)) {
        const main = countryFile(ses.id), files = [], pid = sidRoot.get(ses.id);
        if (!main) continue;
        for (const a of Object.values(ses.agents)) {
          if (a.status === 'done') continue;
          const file = a.id === 'main' ? main : agentTranscript(path.dirname(main), ses.id, a.id, { root: opts.projectsRoot, main });
          if (!file) continue;
          files.push({ aid: a.id, file });
          const rate = rates.fresh(file, { main: a.id === 'main' });
          if (rate) extra.push({ ts: Math.min(now, rate.at), sid: ses.id, aid: a.id, type: 'usage', rate });
        }
        work.push({ ses, files, gone: !!pid && sampler.linux && !fs.existsSync(path.join(procRoot, String(pid))) });
      }
      extra.push(...jobs.update(work, now));
    } catch { /* best effort */ }
    if (extra.length) publish(extra);
    return out.length;
  }

  // Close researchers whose stop event was missed (e.g. they started before the lab ran). One that is
  // still at work but has sent no event since a restart is known by its growing transcript.
  function sweep(now = Date.now()) {
    const out = [];
    for (const ses of Object.values(state.sessions)) {
      for (const a of Object.values(ses.agents)) {
        if (a.id === 'main' || a.status === 'done') continue;
        const tp = transcripts.get(ses.id), dir = tp ? path.dirname(tp) : '';
        const finished = agentFinished(dir, ses.id, a.id, { journals });
        if (finished || (now - a.lastAt > AGENT_IDLE_MS && now - lastWrite(dir, ses.id, a.id) > AGENT_IDLE_MS)) out.push({ ts: now, sid: ses.id, aid: a.id, type: 'agent_stop', silent: !finished });
      }
    }
    if (out.length) publish(out);
    return out.length;
  }
  const sweeper = setInterval(sweep, 10000);
  const syncer = opts.demo ? null : setInterval(sync, opts.syncMs || 5000);

  // After a restart: rebuild recent sessions (head, running sub-agents, runs) from the transcript files,
  // so the lab does not show just an idle head until the next hook arrives. Read-only.
  function backfill(now = Date.now(), skipProject = null) {
    const found = [];
    for (const root of projectsRoots(opts.projectsRoot)) {
      let dirs = [];
      try { dirs = fs.readdirSync(root); } catch { continue; }
      const open = openSessions(root); // a session that was closed is not brought back
      for (const d of dirs) {
        if (d === skipProject && root === path.resolve(opts.projectsRoot)) continue;
        for (const r of recentSessions(path.join(root, d), BACKFILL_WINDOW_MS, now)) if (!open || open.has(r.sid)) found.push(r);
      }
    }
    if (!found.length) { sync(now); return 0; }
    found.sort((a, b) => b.mtime - a.mtime);
    const evs = [];
    for (const r of found.slice(0, MAX_SESSIONS)) {
      if (!transcripts.has(r.sid)) transcripts.set(r.sid, path.resolve(r.file));
      if (state.sessions[r.sid]) continue;
      const u = readLatestUsage(r.file) || { ctx: 0 };
      const ev = { ts: Math.min(now, r.mtime), sid: r.sid, aid: 'main', type: 'usage', tokens: { ctx: u.ctx } };
      if (u.model) ev.model = u.model;
      if (u.branch) ev.branch = u.branch;
      const folder = startFolder(r.file) || u.cwd;
      if (folder) ev.cwd = folder;
      if (u.perm) ev.perm = u.perm;
      evs.push(ev);
    }
    if (evs.length) publish(evs);
    sync(now);
    return evs.length;
  }

  const heartbeat = setInterval(() => { for (const r of clients) r.write(': hb\n\n'); }, 15000);
  const stoppers = [];
  let tailer = null;
  let resumeTail = null; // dev restart: where the previous server's tailer stopped

  return {
    server, state, publish, modes, sweep, sync, backfill, transcripts, boot, sidRoot, sampler, scanner,
    sysActive: () => !!sysTimer,
    /** Dev mode: what the next server process needs to carry on (kept in the supervisor's memory). */
    handoff() {
      // tail mode: the read positions go with the state, so the next tailer carries on from them
      // instead of replaying the backlog on top of the restored lab (state + positions taken together)
      const tail = tailer ? { project: tailProject, pos: tailer.position() } : null;
      return { state: snapshot(state), transcripts: [...transcripts], tail };
    },
    /**
     * Dev mode: pick up where the previous server process stopped. Returns true when restored.
     * Not in demo mode (the demo replays its own scenario, it would run again over the restored one),
     * and in tail mode only with the previous tailer's read positions (otherwise the backlog rebuilds it).
     */
    restore(h) {
      if (opts.demo) return false;
      if (!h || !h.state || typeof h.state.sessions !== 'object' || !Array.isArray(h.state.feed)) return false;
      if (opts.tail) {
        const t = h.tail;
        const ok = t && typeof t.project === 'string' && t.project && path.basename(t.project) === t.project
          && (!opts.project || opts.project === t.project) && t.pos && typeof t.pos === 'object';
        if (!ok) return false;
        resumeTail = { project: t.project, pos: t.pos };
      }
      state.sessions = h.state.sessions; state.feed = h.state.feed; state.seq = Number(h.state.seq) || 0;
      state.links = Array.isArray(h.state.links) ? h.state.links : [];
      for (const [sid, p] of Array.isArray(h.transcripts) ? h.transcripts : []) {
        if (typeof sid === 'string' && typeof p === 'string' && inProjects(path.resolve(p))) transcripts.set(sid, path.resolve(p));
      }
      pruneSessions();
      return true;
    },
    /** Dev mode: browser files changed — tell open pages (css → hot swap, anything else → reload). */
    assetsChanged() {
      if (!opts.dev) return null;
      const next = assetVersions();
      if (assets && next.css === assets.css && next.js === assets.js) return assets;
      assets = next;
      const data = `event: assets\ndata: ${JSON.stringify(assets)}\n\n`;
      for (const r of clients) r.write(data);
      return assets;
    },
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(opts.port, opts.lan ? '0.0.0.0' : '127.0.0.1', () => resolve(server.address()));
      });
    },
    startSources() {
      // tail mode: the tailed project (the restored one after a dev restart) is rebuilt by the tailer, not backfilled
      const project = opts.tail ? (opts.project || (resumeTail && resumeTail.project) || latestProject(opts.projectsRoot)) : null;
      if (!opts.demo && opts.backfill !== false) {
        try { backfill(Date.now(), project); } catch { /* best effort */ }
      }
      if (opts.demo) stoppers.push(startDemo((evs) => publish(evs), { scenario: opts.demo === true ? 'default' : opts.demo }));
      if (opts.tail) {
        if (!project) throw new Error('no Claude Code project transcripts found under ' + opts.projectsRoot);
        let replay = true;
        const t = new TranscriptTailer({
          projectDir: path.join(opts.projectsRoot, project),
          emit: (evs) => publish(replay ? evs.map(e => ({ ...e, silent: true })) : evs),
          ...(opts.tailerOpts || {}),
        });
        tailer = t; tailProject = project;
        t.start({ resume: resumeTail && resumeTail.project === project ? resumeTail.pos : null });
        replay = false;
        resumeTail = null;
        stoppers.push(() => t.stop());
        return project;
      }
      return null;
    },
    close() {
      clearInterval(heartbeat);
      clearInterval(sweeper);
      if (syncer) clearInterval(syncer);
      if (sysTimer) { clearInterval(sysTimer); sysTimer = null; }
      if (sampler && sampler.stop) sampler.stop();
      for (const s of stoppers) s();
      for (const r of clients) r.end();
      return new Promise((r) => server.close(() => r()));
    },
  };
}

/** Lab agents in the shape the process linker wants. */
export function labAgents(state) {
  const out = [];
  for (const s of Object.values(state.sessions)) for (const a of Object.values(s.agents)) out.push({ sid: s.id, aid: a.id, tool: a.tool, station: a.station, status: a.status, since: a.toolAt || a.since, summary: a.summary });
  return out;
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) out.push(n.address);
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('agent-lab [--port 6767] [--lan] [--lan-output] [--lan-all] [--pwd password] [--demo[=default|swarm|world]] [--tail [project-folder]] [--projects-root dir] [--sounds dir] [--no-agents] [--dev]');
    return;
  }
  // Dev mode under scripts/dev.mjs: state survives restarts through the supervisor (IPC, memory only).
  const ipc = opts.dev && typeof process.send === 'function';
  let handoffTimer = null;
  const sendHandoff = (cb) => { try { process.send({ type: 'handoff', handoff: lab.handoff() }, cb); } catch { if (cb) cb(); } };
  if (ipc) opts.onChange = () => { if (!handoffTimer) handoffTimer = setTimeout(() => { handoffTimer = null; sendHandoff(); }, 2000); };
  const lab = createLabServer(opts);
  if (ipc) {
    const h = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 1500);
      process.on('message', function first(m) { if (m && m.type === 'restore') { clearTimeout(t); process.off('message', first); resolve(m.handoff); } });
      process.send({ type: 'hello' });
    });
    if (lab.restore(h) && !opts.quiet) console.log(`[dev] restored ${Object.keys(lab.state.sessions).length} session(s) from the previous server`);
    process.on('message', (m) => { if (m && m.type === 'assets') lab.assetsChanged(); });
    process.on('disconnect', () => process.exit(0)); // supervisor gone: do not linger on the port
  }
  await lab.listen();
  const project = lab.startSources();
  console.log(`Agent Lab running: http://localhost:${opts.port}  (mode: ${lab.modes.join(' + ')}${project ? ', project ' + project : ''})`);
  if (opts.lan) {
    console.log('LAN mode: viewable from other devices at ' + lanAddresses().map((a) => `http://${a}:${opts.port}`).join(' , '));
    console.log('(hook posts are still accepted from this machine only)');
    if (opts.lanAll) console.log('(other devices also see the thought logs and the background jobs: command, script and output)');
    else if (opts.lanOutput) console.log('(other devices also see the last line that a background command wrote)');
    if (!opts.pwd) console.log('(no password: whoever reaches this port sees the page; --pwd <password> asks for one)');
  }
  if (opts.pwd) console.log('(every browser has to give the password first)');
  const bye = async () => {
    if (ipc) { clearTimeout(handoffTimer); await new Promise((r) => sendHandoff(r)); }
    await lab.close(); process.exit(0);
  };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
