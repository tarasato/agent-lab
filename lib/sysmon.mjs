// System monitor sampler (Node only). Linux: /proc + /sys (read-only). macOS / Windows: CPU and
// memory from the os module, the rest is left out. No dependencies. The server runs it only
// while a browser is connected (about once a second).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseProcStat, cpuPercents, parseMeminfo, parseLoadavg, parseNetDev, parseDiskstats, rate,
  parsePidStat, procName, isClaudeProc, classifyProcs, linkShells, pickProcs, parseGpu,
} from './sysparse.mjs';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const CLK_TCK = 100; // USER_HZ is 100 on every mainstream Linux build
const PID_SCAN_MAX = 6000;

/** Cards with amdgpu-style sysfs files (gpu_busy_percent, mem_info_vram_*). */
function readGpus(sysRoot) {
  const out = [];
  const dir = path.join(sysRoot, 'class', 'drm');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /^card\d+$/.test(n)).sort(); } catch { return out; }
  for (const n of names.slice(0, 4)) {
    const d = path.join(dir, n, 'device');
    const g = parseGpu(n, { busy: read(path.join(d, 'gpu_busy_percent')), vramUsed: read(path.join(d, 'mem_info_vram_used')), vramTotal: read(path.join(d, 'mem_info_vram_total')) });
    if (g) out.push(g);
  }
  return out;
}

/**
 * createSampler({ procRoot, sysRoot, getAgents, sidRoot }) → { sample(nowMs) }
 * getAgents(): [{ sid, aid, tool, station, status, since }] (current lab state)
 * sidRoot: Map sid → Claude Code pid (filled by the server from hook posts)
 * The first call only sets the baseline (returns null); later calls return one sample.
 */
export function createSampler({ procRoot = '/proc', sysRoot = '/sys', getAgents = () => [], sidRoot = new Map(), platform = process.platform } = {}) {
  const linux = platform === 'linux' && fs.existsSync(path.join(procRoot, 'stat'));
  let prev = null;
  const pidPrev = new Map();   // pid → { ticks, start }
  const claudeCache = new Map(); // `${pid}:${start}` → bool (cmdline read once per process)
  const sticky = new Map();
  let bootMs = 0;
  const cmdCache = new Map(); // `${pid}:${start}` → shell command line (server-side only, for matching)

  function osCpus() {
    return [{ id: 'cpu', ...sum(os.cpus()) }, ...os.cpus().map((c, i) => ({ id: 'cpu' + i, ...one(c) }))];
    function one(c) { const t = c.times; const total = t.user + t.nice + t.sys + t.idle + t.irq; return { total, idle: t.idle }; }
    function sum(list) { return list.map(one).reduce((a, b) => ({ total: a.total + b.total, idle: a.idle + b.idle }), { total: 0, idle: 0 }); }
  }

  function scanProcs() {
    let ents = [];
    try { ents = fs.readdirSync(procRoot).filter((n) => /^\d+$/.test(n)).slice(0, PID_SCAN_MAX); } catch { return []; }
    const out = [];
    for (const n of ents) {
      const st = parsePidStat(read(path.join(procRoot, n, 'stat')));
      if (!st) continue;
      const ck = st.pid + ':' + st.start;
      let claude = claudeCache.get(ck);
      if (claude === undefined) {
        const nm = procName(st.comm);
        claude = nm === 'claude' || (nm === 'node' && isClaudeProc(st.comm, (read(path.join(procRoot, n, 'cmdline')) || '').replace(/\0/g, ' ')));
        claudeCache.set(ck, claude);
      }
      out.push({ ...st, claude });
    }
    return out;
  }

  function sample(nowMs = Date.now()) {
    const cur = { t: nowMs };
    if (linux) {
      const ps = parseProcStat(read(path.join(procRoot, 'stat')));
      cur.cpus = ps.cpus;
      // boot time from /proc/uptime (10 ms precision; btime in /proc/stat is whole seconds)
      const up = Number(String(read(path.join(procRoot, 'uptime')) || '').split(/\s+/)[0]);
      bootMs = Number.isFinite(up) && up > 0 ? nowMs - up * 1000 : ps.btime * 1000;
      cur.net = parseNetDev(read(path.join(procRoot, 'net', 'dev')));
      cur.disk = parseDiskstats(read(path.join(procRoot, 'diskstats')));
      cur.procs = scanProcs();
    } else cur.cpus = osCpus();
    const p = prev; prev = cur;
    if (!p) { for (const x of cur.procs || []) pidPrev.set(x.pid, { ticks: x.ticks, start: x.start }); return null; }
    const dt = cur.t - p.t;
    const out = { t: nowMs, platform, cpu: cpuPercents(p.cpus, cur.cpus), cores: os.cpus().length };
    if (linux) {
      out.load = parseLoadavg(read(path.join(procRoot, 'loadavg')));
      out.mem = parseMeminfo(read(path.join(procRoot, 'meminfo')));
      out.net = { rx: rate(p.net.rx, cur.net.rx, dt), tx: rate(p.net.tx, cur.net.tx, dt) };
      out.disk = { read: rate(p.disk.read, cur.disk.read, dt), write: rate(p.disk.write, cur.disk.write, dt) };
      out.gpu = readGpus(sysRoot);
      out.uptime = bootMs ? Math.round((nowMs - bootMs) / 1000) : null;
      out.procs = procRows(cur.procs, dt);
      out.nproc = cur.procs.length;
    } else {
      const l = os.loadavg();
      out.load = l.some((x) => x > 0) ? l.map((x) => Math.round(x * 100) / 100) : null;
      const total = os.totalmem();
      out.mem = { total, used: total - os.freemem(), avail: os.freemem(), swapTotal: 0, swapUsed: 0 };
      out.net = null; out.disk = null; out.gpu = []; out.procs = []; out.nproc = null; out.uptime = Math.round(os.uptime());
    }
    return out;
  }

  function procRows(procs, dtMs) {
    const tags = classifyProcs(procs);
    const seen = new Set();
    const rows = [];
    for (const x of procs) {
      seen.add(x.pid);
      const pp = pidPrev.get(x.pid);
      const dTicks = pp && pp.start === x.start ? x.ticks - pp.ticks : 0;
      pidPrev.set(x.pid, { ticks: x.ticks, start: x.start });
      const cpu = dtMs > 0 ? Math.round(((dTicks / CLK_TCK) / (dtMs / 1000)) * 1000) / 10 : 0;
      rows.push({ pid: x.pid, name: procName(x.comm), cpu: Math.max(0, cpu), ...tags.get(x.pid), start: x.start });
    }
    for (const k of [...pidPrev.keys()]) if (!seen.has(k)) pidPrev.delete(k);
    if (claudeCache.size > 4 * PID_SCAN_MAX) claudeCache.clear();
    // shells = direct children of Claude Code (one per Bash tool call)
    const shells = rows.filter((r) => r.role === 'agent' && r.shell === r.pid).map((r) => {
      const ck = r.pid + ':' + r.start;
      if (!cmdCache.has(ck)) cmdCache.set(ck, (read(path.join(procRoot, String(r.pid), 'cmdline')) || '').replace(/\0/g, ' ').slice(0, 4000));
      return { shell: r.pid, root: r.root, startMs: bootMs + (r.start / CLK_TCK) * 1000, cmd: cmdCache.get(ck) };
    });
    if (cmdCache.size > 512) cmdCache.clear();
    const links = linkShells(shells, getAgents(), { sidRoot, sticky });
    const rootSid = new Map();
    for (const [sid, root] of sidRoot) rootSid.set(root, sid);
    const shown = rows.map((r) => {
      let link = null;
      if (r.role === 'agent') link = links.get(r.shell) || null;
      else if (r.role === 'claude' && rootSid.has(r.pid)) link = { sid: rootSid.get(r.pid), aid: 'main' };
      return { pid: r.pid, name: r.name, cpu: r.cpu, role: r.role || '', test: !!r.test, link };
    });
    return pickProcs(shown);
  }

  return { sample, linux };
}

/**
 * Claude Code pid for a hook post: walk up from the hook's parent pid to the first Claude Code
 * process (the hook may run under a shell). Returns 0 when not found / not Linux.
 */
export function claudeAncestor(pid, procRoot = '/proc') {
  let cur = Number(pid);
  for (let hop = 0; hop < 8 && Number.isInteger(cur) && cur > 1; hop++) {
    const st = parsePidStat(read(path.join(procRoot, String(cur), 'stat')));
    if (!st) return 0;
    if (isClaudeProc(st.comm, (read(path.join(procRoot, String(cur), 'cmdline')) || '').replace(/\0/g, ' '))) return cur;
    cur = st.ppid;
  }
  return 0;
}
