// System monitor sampler (Node only). Linux: /proc + /sys (read-only). Windows: CPU and memory
// from the os module, the rest from one long-lived PowerShell helper (lib/winsys.ps1, see
// lib/winsys.mjs). macOS: CPU and memory only. No dependencies. The server runs it only while a
// browser is connected (about once a second).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  parseProcStat, cpuPercents, parseMeminfo, parseLoadavg, parseNetDev, parseDiskList, diskRates, diskKind, diskMount, rate,
  parsePidStat, procName, isClaudeProc, classifyProcs, linkShells, pickProcs, parseGpu,
  parseUevent, pciName, parseFdinfo, gpuProcRows, nvidiaGpus, HWMON_FILES, NVIDIA_QUERY, NVIDIA_QUERY_MEDIA, NVIDIA_APPS,
  parseMemParts, parseSwaps, parseMmStat, parseCompAlgo, parseCpuModel, CPU_HWMON, milliC, cpuMhz, parseNetList, netRates, parseWireless, memTopRows, parseDimms,
  parseWinSnap,
} from './sysparse.mjs';
import { createWinHelper } from './winsys.mjs';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const CLK_TCK = 100; // USER_HZ is 100 on every mainstream Linux build
const PID_SCAN_MAX = 6000;

const GPU_PROC_EVERY = 2000; // ms between fdinfo scans (per-process GPU use) and nvidia-smi runs
const FD_RESCAN = 10000;     // ms before a process's open files are listed again
const GPU_PROC_MAX = 16;     // processes listed per GPU
const SWAPS_MAX = 8;         // swap devices listed
const IFACES_MAX = 8;        // network interfaces listed
const MEM_TOP = 5;           // processes in the "top RAM" list
const DRM_PIDS_MAX = 256;    // processes with GPU files read per scan
const FD_MAX = 4096;         // open files looked at per process

/** The memory-slot report a root boot service publishes (dmidecode -t memory text): the real one on the real /proc, else <procRoot>/../run/… (fixtures). */
export function dimmPath(procRoot) {
  return path.resolve(procRoot) === '/proc' ? '/run/doodee-lab/dimm.txt' : path.join(path.dirname(path.resolve(procRoot)), 'run', 'doodee-lab', 'dimm.txt');
}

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
export function createSampler({ procRoot = '/proc', sysRoot = '/sys', getAgents = () => [], sidRoot = new Map(), platform = process.platform, winHelper = null } = {}) {
  const linux = platform === 'linux' && fs.existsSync(path.join(procRoot, 'stat'));
  const windows = platform === 'win32';
  // Windows: the helper's latest snapshot (seq), the one before it (rates) and what it gave
  const helper = windows ? (winHelper || createWinHelper()) : null;
  let winSeq = 0, winPrev = null, winOut = null, winSnap = null;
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
  let cpuModel; // /proc/cpuinfo model name (read once)
  let cpuHwmon; // the CPU's hwmon directory ('' = none; found once)
  let dimms = null; // the memory slots (dimm.txt, read until found, then kept: it changes only at boot)

  /** mem of a sample: the totals, where the RAM goes (parts) and each swap device (zram with its compression). */
  function readMem() {
    const text = read(path.join(procRoot, 'meminfo'));
    const swaps = parseSwaps(read(path.join(procRoot, 'swaps'))).slice(0, SWAPS_MAX).map((s) => {
      let zram = null;
      if (s.kind === 'zram') {
        const b = path.join(sysRoot, 'block', s.name);
        const mm = parseMmStat(read(path.join(b, 'mm_stat')));
        if (mm) zram = { orig: mm.orig, compr: mm.compr, mem: mm.mem, algo: parseCompAlgo(read(path.join(b, 'comp_algorithm'))) };
      }
      return { ...s, zram };
    });
    return { ...parseMeminfo(text), parts: parseMemParts(text), swaps };
  }

  /** cpuHw of a sample: model, package temperature (hwmon), each core's clock (cpufreq). */
  function readCpuHw(cpus) {
    if (cpuModel === undefined) cpuModel = parseCpuModel(read(path.join(procRoot, 'cpuinfo')));
    if (cpuHwmon === undefined) {
      cpuHwmon = '';
      const dir = path.join(sysRoot, 'class', 'hwmon');
      let names = [];
      try { names = fs.readdirSync(dir).filter((n) => /^hwmon\d+$/.test(n)).sort(); } catch { /* no hwmon */ }
      const named = names.map((n) => [n, String(read(path.join(dir, n, 'name')) || '').trim()]);
      for (const want of CPU_HWMON) { const hit = named.find((x) => x[1] === want); if (hit) { cpuHwmon = path.join(dir, hit[0]); break; } }
    }
    const temp = cpuHwmon ? milliC(read(path.join(cpuHwmon, 'temp1_input'))) : null;
    const f = cpus.slice(1).map((c) => cpuMhz(read(path.join(sysRoot, 'devices', 'system', 'cpu', c.id, 'cpufreq', 'scaling_cur_freq'))));
    return { model: cpuModel, temp, freq: f.some((x) => x > 0) ? f : [] };
  }

  /** net.ifaces of a sample: each real interface with its rates, kind, link state, speed and Wi-Fi signal. */
  function readIfaces(prevList, curList, dt) {
    const wl = parseWireless(read(path.join(procRoot, 'net', 'wireless')));
    return netRates(prevList, curList, dt).slice(0, IFACES_MAX).map((r) => {
      const b = path.join(sysRoot, 'class', 'net', r.name);
      const wifi = fs.existsSync(path.join(b, 'wireless')) || wl.some((w) => w.name === r.name);
      const kind = wifi ? 'wifi' : fs.existsSync(path.join(b, 'device')) ? 'eth' : 'virtual';
      const state = String(read(path.join(b, 'operstate')) || '').trim();
      const up = state === 'up' || (state === 'unknown' && String(read(path.join(b, 'carrier')) || '').trim() === '1');
      const sp = Number(String(read(path.join(b, 'speed')) || '').trim());
      const w = wl.find((x) => x.name === r.name);
      return { name: r.name, kind, up, speed: up && sp > 0 ? sp : null, signal: w ? w.signal : null, rx: r.rx, tx: r.tx };
    });
  }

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

  /** Windows: a snapshot's processes in the scanProcs shape (start = creation time in epoch ms). */
  function winProcs(snap) {
    return snap.procs.map((x) => {
      const nm = procName(x.comm);
      return { pid: x.pid, ppid: x.ppid, comm: x.comm, ticks: x.ticks, start: x.startMs, rss: x.rss, claude: nm === 'claude' || (nm === 'node' && isClaudeProc(x.comm, snap.cmds.get(x.pid) || '')) };
    });
  }

  /** Windows: the sample fields that come from the helper, computed once per new snapshot (rates over the snapshots' own interval). */
  function winDerive(snap, nowMs) {
    const p = winPrev; winPrev = snap;
    const dt = p ? snap.t - p.t : 0;
    const procs = winProcs(snap);
    const ifaces = netRates(p && p.nets, snap.nets, dt).map((r, i) => {
      const n = snap.nets[i];
      return { name: n.name, kind: n.kind, up: n.up, speed: n.speed, signal: null, rx: r.rx, tx: r.tx };
    });
    const real = ifaces.filter((x) => x.kind !== 'virtual');
    const disks = diskRates(p && p.disks, snap.disks, dt).map((r, i) => {
      const d = snap.disks[i];
      return { name: d.name, kind: d.kind, model: d.model, mount: d.mount, size: d.size, read: r.read, write: r.write, rops: r.rops, wops: r.wops };
    });
    const swapTotal = snap.swaps.reduce((a, x) => a + x.size, 0), swapUsed = snap.swaps.reduce((a, x) => a + x.used, 0);
    return {
      swapTotal, swapUsed, parts: snap.memParts, swaps: snap.swaps.slice(0, SWAPS_MAX).map((x) => ({ ...x, zram: null })),
      net: { rx: real.reduce((a, x) => a + x.rx, 0), tx: real.reduce((a, x) => a + x.tx, 0), ifaces: ifaces.slice(0, IFACES_MAX) },
      disk: { read: disks.reduce((a, x) => a + x.read, 0), write: disks.reduce((a, x) => a + x.write, 0), disks },
      gpu: snap.nv ? nvidiaGpus(snap.nv, snap.nvApps || '', GPU_PROC_MAX) : [],
      procs: procRows(procs, dt, { cmdOf: (pid) => snap.cmds.get(pid) || '', startMsOf: (r) => r.start }),
      nproc: procs.length,
      cpuHw: { model: snap.cpuModel, temp: null, freq: snap.freq },
      memTop: memTopRows(procs, MEM_TOP),
      dimms: snap.dimms.length ? snap.dimms : null,
    };
  }

  /** Windows: the latest helper snapshot's processes (pid → { ppid, comm, cmd }), for claudeAncestor. */
  function winTable(line) {
    const snap = line ? parseWinSnap(line) : winSnap;
    if (!snap) return null;
    return new Map(snap.procs.map((x) => [x.pid, { ppid: x.ppid, comm: x.comm, cmd: snap.cmds.get(x.pid) || '' }]));
  }

  function sample(nowMs = Date.now()) {
    const cur = { t: nowMs };
    if (linux) {
      const ps = parseProcStat(read(path.join(procRoot, 'stat')));
      cur.cpus = ps.cpus;
      // boot time from /proc/uptime (10 ms precision; btime in /proc/stat is whole seconds)
      const up = Number(String(read(path.join(procRoot, 'uptime')) || '').split(/\s+/)[0]);
      bootMs = Number.isFinite(up) && up > 0 ? nowMs - up * 1000 : ps.btime * 1000;
      const netText = read(path.join(procRoot, 'net', 'dev'));
      cur.net = parseNetDev(netText);
      cur.nets = parseNetList(netText);
      cur.disks = parseDiskList(read(path.join(procRoot, 'diskstats')));
      cur.procs = scanProcs();
    } else cur.cpus = osCpus();
    const p = prev; prev = cur;
    if (!p) { for (const x of cur.procs || []) pidPrev.set(x.pid, { ticks: x.ticks, start: x.start }); return null; }
    const dt = cur.t - p.t;
    const out = { t: nowMs, platform, cpu: cpuPercents(p.cpus, cur.cpus), cores: os.cpus().length };
    if (linux) {
      out.load = parseLoadavg(read(path.join(procRoot, 'loadavg')));
      out.mem = readMem();
      out.net = { rx: rate(p.net.rx, cur.net.rx, dt), tx: rate(p.net.tx, cur.net.tx, dt), ifaces: readIfaces(p.nets, cur.nets, dt) };
      const disks = readDisks(p.disks, cur.disks, dt);
      out.disk = { read: disks.reduce((a, x) => a + x.read, 0), write: disks.reduce((a, x) => a + x.write, 0), disks };
      out.gpu = readGpus(nowMs, cur.procs);
      out.uptime = bootMs ? Math.round((nowMs - bootMs) / 1000) : null;
      out.procs = procRows(cur.procs, dt);
      out.nproc = cur.procs.length;
      out.cpuHw = readCpuHw(cur.cpus);
      out.memTop = memTopRows(cur.procs, MEM_TOP);
      if (!dimms) { const t = read(dimmPath(procRoot)); const list = t ? parseDimms(t) : []; if (list.length) dimms = list; }
      out.dimms = dimms;
    } else {
      const l = os.loadavg();
      out.load = l.some((x) => x > 0) ? l.map((x) => Math.round(x * 100) / 100) : null;
      const total = os.totalmem();
      out.mem = { total, used: total - os.freemem(), avail: os.freemem(), swapTotal: 0, swapUsed: 0 };
      out.net = null; out.disk = null; out.gpu = []; out.procs = []; out.nproc = null; out.uptime = Math.round(os.uptime());
      if (helper) {
        const got = helper.poll();
        if (got && got.seq !== winSeq) {
          const snap = parseWinSnap(got.line, total);
          if (snap) { winSeq = got.seq; winSnap = snap; bootMs = nowMs - os.uptime() * 1000; winOut = winDerive(snap, nowMs); }
        } else if (!got) { winOut = null; winPrev = null; winSeq = 0; }
        if (winOut) {
          const w = winOut;
          out.mem = { ...out.mem, swapTotal: w.swapTotal, swapUsed: w.swapUsed, parts: w.parts, swaps: w.swaps };
          Object.assign(out, { net: w.net, disk: w.disk, gpu: w.gpu, procs: w.procs, nproc: w.nproc, cpuHw: w.cpuHw, memTop: w.memTop, dimms: w.dimms });
        }
      }
    }
    return out;
  }

  /** cmdOf(pid): a shell's command line; startMsOf(row): when it started (epoch ms). Defaults read /proc. */
  function procRows(procs, dtMs, { cmdOf = (pid) => (read(path.join(procRoot, String(pid), 'cmdline')) || '').replace(/\0/g, ' '), startMsOf = (r) => bootMs + (r.start / CLK_TCK) * 1000 } = {}) {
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
      if (!cmdCache.has(ck)) cmdCache.set(ck, cmdOf(r.pid).slice(0, 4000));
      return { shell: r.pid, root: r.root, startMs: startMsOf(r), cmd: cmdCache.get(ck) };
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

  /** Stop the Windows helper (server close). */
  function stop() { if (helper) helper.stop(); winSeq = 0; winPrev = null; winOut = null; winSnap = null; }

  /** Windows: Claude Code pid above a hook's parent pid, from the latest snapshot or (not there yet) a quick one. 0 = unknown. */
  async function claudeAncestorWin(pid) {
    let hit = claudeAncestorIn(pid, winTable());
    if (!hit && helper) hit = claudeAncestorIn(pid, winTable(await helper.quick()));
    return hit;
  }
  /** Windows: is this pid still alive (in the latest snapshot)? */
  const winAlive = (pid) => !!(winSnap && winSnap.procs.some((x) => x.pid === pid));

  return { sample, linux, windows, stop, claudeAncestorWin, winAlive };
}

/** claudeAncestor over a process table Map pid → { ppid, comm, cmd } (Windows snapshots). */
export function claudeAncestorIn(pid, table) {
  if (!table) return 0;
  let cur = Number(pid);
  for (let hop = 0; hop < 8 && Number.isInteger(cur) && cur > 4; hop++) {
    const p = table.get(cur);
    if (!p) return 0;
    if (isClaudeProc(p.comm, p.cmd)) return cur;
    cur = p.ppid;
  }
  return 0;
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
