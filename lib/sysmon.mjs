// System monitor sampler (Node only). Linux: /proc + /sys (read-only). macOS / Windows: CPU and
// memory from the os module, the rest is left out. No dependencies. The server runs it only
// while a browser is connected (about once a second).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  parseProcStat, cpuPercents, parseMeminfo, parseLoadavg, parseNetDev, parseDiskList, diskRates, diskKind, diskMount, rate,
  parsePidStat, procName, isClaudeProc, classifyProcs, linkShells, pickProcs, parseGpu,
  parseUevent, pciName, parseFdinfo, gpuProcRows, nvidiaGpus, HWMON_FILES, NVIDIA_QUERY, NVIDIA_QUERY_MEDIA, NVIDIA_APPS,
} from './sysparse.mjs';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const CLK_TCK = 100; // USER_HZ is 100 on every mainstream Linux build
const PID_SCAN_MAX = 6000;

const GPU_PROC_EVERY = 2000; // ms between fdinfo scans (per-process GPU use) and nvidia-smi runs
const FD_RESCAN = 10000;     // ms before a process's open files are listed again
const GPU_PROC_MAX = 16;     // processes listed per GPU
const DRM_PIDS_MAX = 256;    // processes with GPU files read per scan
const FD_MAX = 4096;         // open files looked at per process

/** pci.ids candidates: the system's on the real /sys, else <sysRoot>/pci.ids (fixtures). */
function pciIdsPaths(sysRoot) {
  return path.resolve(sysRoot) === '/sys' ? ['/usr/share/hwdata/pci.ids', '/usr/share/misc/pci.ids', '/usr/share/pci.ids'] : [path.join(sysRoot, 'pci.ids')];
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
  // GPU (nvtop): per-process fdinfo scans every GPU_PROC_EVERY ms, nvidia-smi as often
  let gpuProcAt = -Infinity, gpuRows = [], clientPrev = new Map();
  const fdCache = new Map();   // `${pid}:${start}` → { at, fds } (open files that are /dev/dri/*)
  const modelCache = new Map(); // `${vendor}:${device}` → marketing name | null
  let pciIds; // pci.ids text (read once, on the first lookup)
  let nvAt = -Infinity, nvList = [], nvMedia = true, nvOff = false;
  const diskCache = new Map(); // disk name → { model, size } (read from /sys once per disk)

  /** disk[] of a sample: each physical disk with its model, mount point, size and rates. */
  function readDisks(prevList, curList, dt) {
    const mounts = read(path.join(procRoot, 'mounts'));
    return diskRates(prevList, curList, dt).map((r) => {
      let info = diskCache.get(r.name);
      if (!info) {
        const b = path.join(sysRoot, 'block', r.name);
        const model = String(read(path.join(b, 'device', 'model')) || '').trim() || null;
        const sectors = Number(String(read(path.join(b, 'size')) || '').trim());
        info = { model, size: sectors > 0 ? sectors * 512 : null };
        diskCache.set(r.name, info);
      }
      return { name: r.name, kind: diskKind(r.name), model: info.model, mount: diskMount(mounts, r.name), size: info.size, read: r.read, write: r.write, rops: r.rops, wops: r.wops };
    });
  }

  function modelOf(ue) {
    const k = ue.vendor + ':' + ue.device;
    if (!modelCache.has(k)) {
      if (pciIds === undefined) { pciIds = null; for (const f of pciIdsPaths(sysRoot)) { pciIds = read(f); if (pciIds) break; } }
      modelCache.set(k, pciIds ? pciName(pciIds, ue.vendor, ue.device) : null);
    }
    return modelCache.get(k);
  }

  /** Cards with amdgpu-style sysfs files (gpu_busy_percent, mem_info_vram_*), with hwmon sensors and clocks. */
  function readCards() {
    const out = [];
    const dir = path.join(sysRoot, 'class', 'drm');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /^card\d+$/.test(n)).sort(); } catch { return out; }
    for (const n of names.slice(0, 4)) {
      const d = path.join(dir, n, 'device');
      const f = (x) => read(path.join(d, x));
      const uevent = f('uevent'), ue = parseUevent(uevent);
      let hw = null;
      try { const h = fs.readdirSync(path.join(d, 'hwmon')).filter((x) => /^hwmon\d+$/.test(x)).sort()[0]; if (h) { hw = {}; for (const k of HWMON_FILES) hw[k] = read(path.join(d, 'hwmon', h, k)); } } catch { /* no hwmon */ }
      const busy = f('gpu_busy_percent'), vramTotal = f('mem_info_vram_total');
      if (busy === null && vramTotal === null) continue;
      const product = String(f('product_name') || '').trim();
      const g = parseGpu(n, {
        busy, vramUsed: f('mem_info_vram_used'), vramTotal, memBusy: f('mem_busy_percent'), gttUsed: f('mem_info_gtt_used'), gttTotal: f('mem_info_gtt_total'),
        vcn: f('vcn_busy_percent'), sclk: f('pp_dpm_sclk'), mclk: f('pp_dpm_mclk'), uevent, model: product || modelOf(ue), hwmon: hw,
      });
      if (g) out.push({ g, slot: ue.slot });
    }
    return out;
  }

  /** The fd numbers of a process's open /dev/dri/* files (unreadable = none). */
  function drmFds(pid) {
    const dir = path.join(procRoot, String(pid), 'fd');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /^\d+$/.test(n)).sort().slice(0, FD_MAX); } catch { return []; }
    const out = [];
    for (const n of names) { let t = ''; try { t = fs.readlinkSync(path.join(dir, n)); } catch { continue; } if (t.startsWith('/dev/dri/')) out.push(n); }
    return out;
  }

  /** Per-process GPU use from fdinfo (how nvtop does it for AMD / Intel): one row per (card, pid). */
  function scanGpuProcs(nowMs, procs, cards) {
    const slotCard = new Map(cards.filter((c) => c.slot).map((c) => [c.slot, c.g.name]));
    const only = cards.length === 1 ? cards[0].g.name : null;
    const seen = new Set(), live = new Set(), next = new Map(), clients = [];
    let withFds = 0;
    for (const x of procs) {
      const ck = x.pid + ':' + x.start;
      live.add(ck);
      let e = fdCache.get(ck);
      if (!e || nowMs - e.at >= FD_RESCAN) { e = { at: nowMs, fds: drmFds(x.pid) }; fdCache.set(ck, e); }
      if (!e.fds.length) continue;
      if (++withFds > DRM_PIDS_MAX) break;
      for (const fd of e.fds) {
        const c = parseFdinfo(read(path.join(procRoot, String(x.pid), 'fdinfo', fd)));
        if (!c) continue;
        const key = c.pdev + '|' + c.client;
        if (seen.has(key)) continue;
        seen.add(key);
        const card = c.pdev ? slotCard.get(c.pdev) : only;
        if (!card) continue;
        const pk = key + '|' + x.pid;
        next.set(pk, { gpuNs: c.gpuNs, mediaNs: c.mediaNs, at: nowMs });
        clients.push({ card, pid: x.pid, name: procName(x.comm), vram: c.vram, gtt: c.gtt, gpuNs: c.gpuNs, mediaNs: c.mediaNs, prev: clientPrev.get(pk) || null });
      }
    }
    for (const k of [...fdCache.keys()]) if (!live.has(k)) fdCache.delete(k);
    clientPrev = next;
    return gpuProcRows(clients, nowMs, GPU_PROC_MAX);
  }

  /** NVIDIA via nvidia-smi (only while the driver is loaded: /proc/driver/nvidia/gpus). */
  function nvidia(nowMs) {
    if (nvOff || nowMs - nvAt < GPU_PROC_EVERY) return nvList;
    nvAt = nowMs;
    if (!fs.existsSync(path.join(procRoot, 'driver', 'nvidia', 'gpus'))) { nvList = []; return nvList; }
    const run = (args) => spawnSync('nvidia-smi', args, { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
    let r = run([`--query-gpu=${nvMedia ? NVIDIA_QUERY_MEDIA : NVIDIA_QUERY}`, '--format=csv,noheader,nounits']);
    if (r.error && r.error.code === 'ENOENT') { nvOff = true; nvList = []; return nvList; }
    if (r.status !== 0 && nvMedia) { nvMedia = false; r = run([`--query-gpu=${NVIDIA_QUERY}`, '--format=csv,noheader,nounits']); }
    if (r.status !== 0) { nvList = []; return nvList; }
    const apps = run([`--query-compute-apps=${NVIDIA_APPS}`, '--format=csv,noheader,nounits']);
    nvList = nvidiaGpus(r.stdout, apps.status === 0 ? apps.stdout : '', GPU_PROC_MAX);
    return nvList;
  }

  /** gpu[] of a sample: the DRM cards (with their process lists) then the NVIDIA GPUs. */
  function readGpus(nowMs, procs) {
    const cards = readCards();
    if (cards.length && nowMs - gpuProcAt >= GPU_PROC_EVERY) { gpuRows = scanGpuProcs(nowMs, procs, cards); gpuProcAt = nowMs; }
    for (const r of gpuRows) {
      const c = cards.find((x) => x.g.name === r.card);
      if (c) c.g.procs.push({ pid: r.pid, name: r.name, vram: r.vram, gtt: r.gtt, gpu: r.gpu, media: r.media });
    }
    return [...cards.map((c) => c.g), ...nvidia(nowMs)];
  }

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
      cur.disks = parseDiskList(read(path.join(procRoot, 'diskstats')));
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
      const disks = readDisks(p.disks, cur.disks, dt);
      out.disk = { read: disks.reduce((a, x) => a + x.read, 0), write: disks.reduce((a, x) => a + x.write, 0), disks };
      out.gpu = readGpus(nowMs, cur.procs);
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
