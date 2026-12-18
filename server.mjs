#!/usr/bin/env node
// Agent Lab server: receives hook events (POST /hook), optionally tails transcripts
// or plays a demo, and streams lab events to browsers over SSE. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createState, applyEvent, snapshot } from './lib/state.mjs';
import { sanitizeEvent, statuslineFields } from './lib/mapping.mjs';
import { TranscriptTailer, latestProject, defaultProjectsRoot, readLatestUsage } from './lib/transcript.mjs';
import { findAgentMeta } from './lib/meta.mjs';
import { startDemo } from './lib/demo.mjs';
import { createSampler, claudeAncestor } from './lib/sysmon.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const DEMO_SCENARIOS = ['default', 'swarm'];

export function parseArgs(argv) {
  const o = { port: Number(process.env.AGENT_LAB_PORT) || 6767, lan: false, demo: false, tail: false, project: null, projectsRoot: defaultProjectsRoot(), quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--lan') o.lan = true;
    else if (a === '--demo') { o.demo = 'default'; if (DEMO_SCENARIOS.includes(argv[i + 1])) o.demo = argv[++i]; }
    else if (a.startsWith('--demo=')) o.demo = DEMO_SCENARIOS.includes(a.slice(7)) ? a.slice(7) : 'default';
    else if (a === '--tail') { o.tail = true; if (argv[i + 1] && !argv[i + 1].startsWith('--')) o.project = argv[++i]; }
    else if (a === '--projects-root') o.projectsRoot = argv[++i];
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--help' || a === '-h') o.help = true;
  }
  return o;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const SHARED = new Set(['/lib/state.mjs', '/lib/mapping.mjs', '/lib/redact.mjs', '/lib/legend.mjs', '/lib/statusline.mjs', '/lib/layout.mjs', '/lib/groups.mjs', '/lib/sysparse.mjs']);
const MAX_SESSIONS = 12;

export function createLabServer(opts) {
  const state = createState();
  const clients = new Set();
  const usageThrottle = new Map();
  const transcripts = new Map(); // sid -> transcript path (from hook posts)
  const AGENT_IDLE_MS = opts.agentIdleMs || 20 * 60 * 1000;
  const sidRoot = new Map(); // sid → Claude Code pid (learnt from hook posts, Linux only)
  const sysEvery = opts.sysEveryMs || 1000;
  const procRoot = opts.procRoot || '/proc'; // fixture roots for tests
  const sampler = opts.sysmon === false ? null : createSampler({ sidRoot, procRoot, sysRoot: opts.sysRoot, getAgents: () => labAgents(state) });
  let sysTimer = null;
  let lastSys = null;
  const modes = [];
  if (opts.demo) modes.push('demo'); else modes.push('hooks');
  if (opts.tail) modes.push('tail');

  function pruneSessions() {
    const list = Object.values(state.sessions).sort((a, b) => b.lastAt - a.lastAt);
    for (const s of list.slice(MAX_SESSIONS)) delete state.sessions[s.id];
  }

  function publish(events) {
    const out = [];
    for (const raw of events) {
      const ev = sanitizeEvent(raw);
      if (!ev) continue;
      applyEvent(state, ev);
      out.push(ev);
    }
    pruneSessions();
    if (!out.length) return;
    const data = `event: ev\ndata: ${JSON.stringify(out)}\n\n`;
    for (const res of clients) res.write(data);
  }

  function hookUsage(sid, transcriptPath) {
    if (!transcriptPath) return;
    const now = Date.now();
    if (!transcripts.has(sid)) { const rp = path.resolve(String(transcriptPath)); if (rp.toLowerCase().startsWith(path.resolve(opts.projectsRoot).toLowerCase())) transcripts.set(sid, rp); }
    if (now - (usageThrottle.get(sid) || 0) < 4000) return;
    usageThrottle.set(sid, now);
    const root = path.resolve(opts.projectsRoot).toLowerCase();
    const p = path.resolve(String(transcriptPath));
    if (!p.toLowerCase().startsWith(root)) return;
    const u = readLatestUsage(p);
    if (u) publish([{ ts: now, sid, aid: 'main', type: 'usage', tokens: { ctx: u.ctx }, model: u.model, branch: u.branch }]);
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
    if (!sampler || !sampler.linux || !Number.isInteger(ppid) || ppid <= 1) return;
    if (sidRoot.has(sid) && fs.existsSync(path.join(procRoot, String(sidRoot.get(sid))))) return; // a resumed session gets a new pid
    const root = claudeAncestor(ppid, procRoot);
    if (root) { sidRoot.set(sid, root); if (sidRoot.size > 64) sidRoot.delete(sidRoot.keys().next().value); }
  }

  function hostAllowed(req) {
    if (opts.lan) return true;
    const h = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  }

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
        const evs = Array.isArray(j.events) ? j.events.slice(0, 20) : [];
        publish(evs);
        if (evs[0] && evs[0].sid) { hookUsage(String(evs[0].sid), j.transcriptPath); learnRoot(String(evs[0].sid), j.ppid); }
        res.writeHead(204); res.end();
      });
      return;
    }

    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }

    if (url.pathname === '/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`event: snapshot\ndata: ${JSON.stringify({ state: snapshot(state), serverNow: Date.now(), modes })}\n\n`);
      if (lastSys) res.write(`event: sys\ndata: ${JSON.stringify(lastSys)}\n\n`);
      clients.add(res);
      sysWatch();
      req.on('close', () => { clients.delete(res); sysWatch(); });
      return;
    }

    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ state: snapshot(state), serverNow: Date.now(), modes }));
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

  // Close researchers whose stop event was missed (e.g. they started before the lab ran).
  function sweep(now = Date.now()) {
    const out = [];
    for (const ses of Object.values(state.sessions)) {
      for (const a of Object.values(ses.agents)) {
        if (a.id === 'main' || a.status === 'done') continue;
        let finished = false;
        const tp = transcripts.get(ses.id);
        if (tp) { const m = findAgentMeta(path.dirname(tp), ses.id, a.id); finished = !!(m && m.finished); }
        if (finished || now - a.lastAt > AGENT_IDLE_MS) out.push({ ts: now, sid: ses.id, aid: a.id, type: 'agent_stop' });
      }
    }
    if (out.length) publish(out);
    return out.length;
  }
  const sweeper = setInterval(sweep, 10000);

  const heartbeat = setInterval(() => { for (const r of clients) r.write(': hb\n\n'); }, 15000);
  const stoppers = [];

  return {
    server, state, publish, modes, sweep, transcripts, sidRoot, sampler,
    sysActive: () => !!sysTimer,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(opts.port, opts.lan ? '0.0.0.0' : '127.0.0.1', () => resolve(server.address()));
      });
    },
    startSources() {
      if (opts.demo) stoppers.push(startDemo((evs) => publish(evs), { scenario: opts.demo === true ? 'default' : opts.demo }));
      if (opts.tail) {
        const project = opts.project || latestProject(opts.projectsRoot);
        if (!project) throw new Error('no Claude Code project transcripts found under ' + opts.projectsRoot);
        const t = new TranscriptTailer({ projectDir: path.join(opts.projectsRoot, project), emit: (evs) => publish(evs) });
        t.start();
        stoppers.push(() => t.stop());
        return project;
      }
      return null;
    },
    close() {
      clearInterval(heartbeat);
      clearInterval(sweeper);
      if (sysTimer) { clearInterval(sysTimer); sysTimer = null; }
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
    console.log('agent-lab [--port 6767] [--lan] [--demo[=default|swarm]] [--tail [project-folder]] [--projects-root dir]');
    return;
  }
  const lab = createLabServer(opts);
  await lab.listen();
  const project = lab.startSources();
  console.log(`Agent Lab running: http://localhost:${opts.port}  (mode: ${lab.modes.join(' + ')}${project ? ', project ' + project : ''})`);
  if (opts.lan) {
    console.log('LAN mode: viewable from other devices at ' + lanAddresses().map((a) => `http://${a}:${opts.port}`).join(' , '));
    console.log('(hook posts are still accepted from this machine only)');
  }
  const bye = async () => { await lab.close(); process.exit(0); };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
