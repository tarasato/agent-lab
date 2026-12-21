// System monitor ("btop" view): pure parsers for Linux /proc and /sys text, process
// classification and the process → agent link. No Node or DOM imports, so the tests can feed
// fixture text. Privacy: process command lines never leave the server; only a short process
// name (first word of the kernel comm, e.g. "node") and numbers are sent to browsers.

import type { Gpu, GpuProc, LinkEnd, MemParts, SwapRow, MemTop, Dimm } from './types.mjs';

export interface CpuTimes { id: string; total: number; idle: number }
export interface PidStat { pid: number; comm: string; state: string; ppid: number; ticks: number; start: number; rss: number }
export type ProcRole = 'claude' | 'agent' | 'runner' | '';
export interface ProcTag { role: ProcRole; root: number; shell: number; test: boolean }
export interface Shell { shell: number; root: number; startMs: number; cmd?: string }
export interface ShellAgent { sid: string; aid: string; tool: string; station: string; status: string; since: number; summary?: string }
/** pickProcs() row (what browsers get). */
export interface ProcRow { pid: number; name: string; cpu: number; role: string; test: boolean; link: LinkEnd | null }

/** /proc/stat → { cpus: [{ id, total, idle }] (aggregate first), btime } (jiffies / epoch s). */
export function parseProcStat(text: unknown): { cpus: CpuTimes[]; btime: number } {
  const cpus: CpuTimes[] = [];
  let btime = 0;
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('cpu')) {
      const p = line.trim().split(/\s+/);
      const v = p.slice(1, 9).map((x) => Number(x) || 0); // user nice system idle iowait irq softirq steal
      const idle = v[3] + v[4];
      cpus.push({ id: p[0], total: v.reduce((a, b) => a + b, 0), idle });
    } else if (line.startsWith('btime ')) btime = Number(line.slice(6)) || 0;
  }
  return { cpus, btime };
}

/** Busy % between two parseProcStat().cpus lists: { total, cores: [..] } (0..100, 1 decimal). */
export function cpuPercents(prev: CpuTimes[] | null | undefined, cur: CpuTimes[] | null | undefined): { total: number; cores: number[] } {
  const pct = (a: CpuTimes | undefined, b: CpuTimes) => {
    if (!a || !b) return 0;
    const dt = b.total - a.total, di = b.idle - a.idle;
    return dt > 0 ? Math.round(Math.max(0, Math.min(1, 1 - di / dt)) * 1000) / 10 : 0;
  };
  const byId = new Map((prev || []).map((c) => [c.id, c]));
  const all = (cur || []).map((c) => pct(byId.get(c.id), c));
  return { total: all[0] || 0, cores: all.slice(1) };
}

/** /proc/meminfo → bytes { total, used, avail, swapTotal, swapUsed }. */
export function parseMeminfo(text: unknown): { total: number; used: number; avail: number; swapTotal: number; swapUsed: number } {
  const kv: Record<string, number> = {};
  for (const line of String(text || '').split('\n')) {
    const m = /^(\w+(?:\(\w+\))?):\s+(\d+)/.exec(line);
    if (m) kv[m[1]] = Number(m[2]) * 1024;
  }
  const total = kv.MemTotal || 0;
  const avail = kv.MemAvailable ?? (kv.MemFree || 0) + (kv.Buffers || 0) + (kv.Cached || 0);
  const swapTotal = kv.SwapTotal || 0;
  return { total, used: Math.max(0, total - avail), avail, swapTotal, swapUsed: Math.max(0, swapTotal - (kv.SwapFree || 0)) };
}

/**
 * /proc/meminfo → where the RAM goes, in bytes, one category each (they add up to MemTotal):
 * apps (process memory: what is left after the rest), shared (Shmem: tmpfs such as /tmp, shared
 * memory), kernel (unreclaimable slab + kernel stacks + page tables), buffers, cache (page cache +
 * reclaimable slab, without Shmem, which Cached also counts), free, huge (reserved huge pages; their
 * unused part is hugeFree). null = no MemTotal.
 */
export function parseMemParts(text: unknown): MemParts | null {
  const kv: Record<string, number> = {};
  for (const line of String(text || '').split('\n')) {
    const m = /^(\w+(?:\(\w+\))?):\s+(\d+)/.exec(line);
    if (m) kv[m[1]] = Number(m[2]);
  }
  const k = (n: string) => (kv[n] || 0) * 1024;
  const total = k('MemTotal');
  if (!total) return null;
  const hugeSz = k('Hugepagesize');
  const huge = (kv.HugePages_Total || 0) * hugeSz, hugeFree = (kv.HugePages_Free || 0) * hugeSz;
  const free = k('MemFree'), buffers = k('Buffers'), shared = k('Shmem');
  const cache = Math.max(0, k('Cached') + k('SReclaimable') - shared);
  const kernel = k('SUnreclaim') + k('KernelStack') + k('PageTables');
  const apps = Math.max(0, total - free - buffers - cache - shared - kernel - huge);
  return { apps, shared, kernel, buffers, cache, free, huge, hugeFree };
}

/**
 * /proc/swaps → one entry per swap device (sizes in bytes): zram devices by their name ("zram0"),
 * partitions and files by their path (\ooo escapes decoded).
 */
export function parseSwaps(text: unknown): SwapRow[] {
  const out: SwapRow[] = [];
  for (const line of String(text || '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 5 || f[0] === 'Filename') continue;
    const name = f[0].replace(/\\([0-7]{3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));
    const z = /^\/dev\/(zram\d+)$/.exec(name);
    out.push({ name: z ? z[1] : name, kind: z ? 'zram' : f[1] === 'file' ? 'file' : 'partition', size: (Number(f[2]) || 0) * 1024, used: (Number(f[3]) || 0) * 1024, prio: Number(f[4]) || 0 });
  }
  return out;
}

/** /sys/block/zram<N>/mm_stat → { orig (data stored), compr (its compressed size), mem (RAM it takes) } bytes, or null. */
export function parseMmStat(text: unknown): { orig: number; compr: number; mem: number } | null {
  const f = String(text || '').trim().split(/\s+/).slice(0, 3).map((x) => Number(x));
  return f.length === 3 && f.every((x) => Number.isFinite(x)) ? { orig: f[0], compr: f[1], mem: f[2] } : null;
}

/** /sys/block/zram<N>/comp_algorithm ("lzo lz4 [zstd]") → the one in use, or null. */
export function parseCompAlgo(text: unknown): string | null {
  const m = /\[([^\]\s]+)\]/.exec(String(text || ''));
  return m ? m[1] : null;
}

/** /proc/cpuinfo → the first "model name" (x86) / "Model" (ARM boards), spaces squeezed, or null. */
export function parseCpuModel(text: unknown): string | null {
  for (const line of String(text || '').split('\n')) {
    const m = /^(?:model name|Model)\s*:\s*(.+)$/.exec(line);
    if (m) { const v = m[1].trim().replace(/\s+/g, ' '); if (v) return v; }
  }
  return null;
}

/** hwmon driver names that report the CPU package temperature, the most specific first. */
export const CPU_HWMON = ['k10temp', 'zenpower', 'coretemp', 'cpu_thermal'];

/** hwmon temp*_input text (millidegrees) → °C with one decimal, or null. */
export function milliC(text: unknown): number | null {
  const x = sysNum(text);
  return x == null ? null : Math.round(x / 100) / 10;
}

/** cpufreq scaling_cur_freq text (kHz) → MHz, 0 when unreadable. */
export function cpuMhz(text: unknown): number {
  const x = sysNum(text);
  return x == null || x < 0 ? 0 : Math.round(x / 1000);
}

/** dmidecode size text ("16 GiB", "8192 MB", "No Module Installed") → bytes (1024-based, as dmidecode means it), or null. */
export function dmiSize(text: unknown): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(bytes|B|kB|KB|KiB|MB|MiB|GB|GiB|TB|TiB)$/.exec(String(text || '').trim());
  if (!m) return null;
  const u = m[2][0].toUpperCase();
  const k = u === 'K' ? 1 : u === 'M' ? 2 : u === 'G' ? 3 : u === 'T' ? 4 : 0;
  return Math.round(Number(m[1]) * Math.pow(1024, k));
}

/** The leading number of a dmidecode value ("5200 MT/s", "1.1 V") or null ("Unknown"). */
function dmiNum(text: unknown): number | null {
  const m = /^(\d+(?:\.\d+)?)(?:\s|$)/.exec(String(text || '').trim());
  return m ? Number(m[1]) : null;
}

/** A dmidecode text value, null when it says nothing ("Not Specified", "Unknown", "None", ''). */
function dmiStr(text: unknown): string | null {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  return t === '' || /^(Not Specified|Unknown|None|Not Provided|To Be Filled By O\.E\.M\.)$/i.test(t) ? null : t;
}

/**
 * `dmidecode -t memory` text → one entry per memory slot (DMI type 17 "Memory Device"), in file
 * order: locator ("DIMM 0"), bank ("P0 CHANNEL A"), size bytes (null = empty slot), type ("DDR5"),
 * rated / configured speed MT/s, manufacturer, part number, rank, configured voltage. Serial numbers
 * and asset tags are not kept.
 */
export function parseDimms(text: unknown): Dimm[] {
  const out: Dimm[] = [];
  for (const block of String(text || '').split(/\n[ \t]*\n/)) {
    const lines = block.split('\n');
    if (!lines.some((l) => l.trim() === 'Memory Device')) continue;
    const kv = new Map<string, string>();
    for (const l of lines) {
      const m = /^\t([^\t:][^:]*):[ \t]*(.*)$/.exec(l);
      if (m && !kv.has(m[1])) kv.set(m[1], m[2]);
    }
    const size = dmiSize(kv.get('Size'));
    out.push({
      locator: dmiStr(kv.get('Locator')) || '?', bank: dmiStr(kv.get('Bank Locator')), size,
      type: size == null ? null : dmiStr(kv.get('Type')), speed: dmiNum(kv.get('Speed')),
      conf: dmiNum(kv.get('Configured Memory Speed') ?? kv.get('Configured Clock Speed')),
      maker: dmiStr(kv.get('Manufacturer')), part: dmiStr(kv.get('Part Number')), rank: dmiNum(kv.get('Rank')),
      volt: dmiNum(kv.get('Configured Voltage')),
    });
    if (out.length >= 16) break;
  }
  return out;
}

/** One network interface's /proc/net/dev byte counters. */
export interface NetCounters { name: string; rx: number; tx: number }

/** /proc/net/dev → one entry per real interface (loopback, docker, bridges, veth left out), in file order. */
export function parseNetList(text: unknown): NetCounters[] {
  const out: NetCounters[] = [];
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const name = line.slice(0, i).trim();
    if (!name || SKIP_IF.test(name) || out.some((x) => x.name === name)) continue;
    const f = line.slice(i + 1).trim().split(/\s+/).map(Number);
    if (f.length < 9) continue;
    out.push({ name, rx: f[0] || 0, tx: f[8] || 0 });
  }
  return out;
}

/** Each interface's bytes / s between two samples (0 when new, reset or a bad interval). */
export function netRates(prev: NetCounters[] | null | undefined, cur: NetCounters[], dtMs: number): NetCounters[] {
  const per = (a: number, b: number) => (dtMs > 0 && b >= a ? Math.round(((b - a) * 1000) / dtMs) : 0);
  return cur.map((d) => {
    const p = (prev || []).find((x) => x.name === d.name);
    return p ? { name: d.name, rx: per(p.rx, d.rx), tx: per(p.tx, d.tx) } : { name: d.name, rx: 0, tx: 0 };
  });
}

/** /proc/net/wireless → [{ name, signal dBm }] (the level column; "-50." → -50). */
export function parseWireless(text: unknown): { name: string; signal: number }[] {
  const out: { name: string; signal: number }[] = [];
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const name = line.slice(0, i).trim();
    const f = line.slice(i + 1).trim().split(/\s+/);
    if (!name || f.length < 3 || /\|/.test(name)) continue;
    const x = Number(f[2].replace(/\.$/, ''));
    if (Number.isFinite(x) && f[2] !== '') out.push({ name, signal: x });
  }
  return out;
}

/** /proc/loadavg → [1, 5, 15] minute load. */
export function parseLoadavg(text: unknown): number[] | null {
  const p = String(text || '').trim().split(/\s+/).slice(0, 3).map(Number);
  return p.length === 3 && p.every(Number.isFinite) ? p : null;
}

/** Interfaces that do not count as network traffic (loopback, containers, VPN-less bridges). */
const SKIP_IF = /^(lo|docker\d*|br-|veth|virbr)/;

/** /proc/net/dev → { rx, tx } bytes summed over real interfaces. */
export function parseNetDev(text: unknown): { rx: number; tx: number } {
  let rx = 0, tx = 0;
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const name = line.slice(0, i).trim();
    if (!name || SKIP_IF.test(name)) continue;
    const f = line.slice(i + 1).trim().split(/\s+/).map(Number);
    if (f.length < 9) continue;
    rx += f[0] || 0; tx += f[8] || 0;
  }
  return { rx, tx };
}

/** Whole disks only (partitions, loop and ram devices would count the same bytes twice). */
const DISK_RE = /^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;

/** /proc/diskstats → { read, write } bytes (sectors are always 512 bytes here). */
export function parseDiskstats(text: unknown): { read: number; write: number } {
  let read = 0, write = 0;
  for (const line of String(text || '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || !DISK_RE.test(f[2])) continue;
    read += (Number(f[5]) || 0) * 512; write += (Number(f[9]) || 0) * 512;
  }
  return { read, write };
}

/** One whole disk's /proc/diskstats counters: bytes read / written, reads / writes completed. */
export interface DiskCounters { name: string; read: number; write: number; rio: number; wio: number }

/**
 * /proc/diskstats → one entry per physical disk, sorted by name. A whole disk's line already
 * counts every partition on it, so partitions are left out (adding them would count the same
 * bytes twice), and so are loop / zram / ram / device-mapper devices (not disks).
 * Fields after the name: [3] reads completed, [5] sectors read, [7] writes completed,
 * [9] sectors written (a diskstats sector is always 512 bytes, whatever the drive's block size).
 */
export function parseDiskList(text: unknown): DiskCounters[] {
  const out: DiskCounters[] = [];
  for (const line of String(text || '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || !DISK_RE.test(f[2]) || out.some((d) => d.name === f[2])) continue;
    out.push({ name: f[2], read: (Number(f[5]) || 0) * 512, write: (Number(f[9]) || 0) * 512, rio: Number(f[3]) || 0, wio: Number(f[7]) || 0 });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The kind of slot a disk sits in, by its kernel name: nvme (M.2), sata (sd / hd), mmc, virtio. */
export function diskKind(name: unknown): 'nvme' | 'sata' | 'mmc' | 'virtio' {
  const n = String(name || '');
  return n.startsWith('nvme') ? 'nvme' : n.startsWith('mmcblk') ? 'mmc' : /^x?vd/.test(n) ? 'virtio' : 'sata';
}

/** A block device (`/dev/nvme0n1p6`, `sda1`, `nvme1n1`) → the whole disk it is on, or null (not a disk). */
export function diskOfDev(dev: unknown): string | null {
  const n = String(dev || '').replace(/^\/dev\//, '');
  let m = /^(nvme\d+n\d+|mmcblk\d+)p\d+$/.exec(n);
  if (m) return m[1];
  m = /^((?:sd|hd|vd|xvd)[a-z]+)\d+$/.exec(n);
  if (m) return m[1];
  return DISK_RE.test(n) ? n : null;
}

/**
 * /proc/mounts → where a disk is mounted (any of its partitions or the whole disk): "/" when it
 * holds the root file system, else its shortest mount point; '' when nothing on it is mounted.
 * Mount points are unescaped (\040 = space).
 */
export function diskMount(text: unknown, disk: unknown): string {
  let best = '';
  for (const line of String(text || '').split('\n')) {
    const f = line.split(' ');
    if (f.length < 2 || !f[0].startsWith('/dev/') || diskOfDev(f[0]) !== disk) continue;
    const mp = f[1].replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));
    if (mp === '/') return '/';
    if (!best || mp.length < best.length || (mp.length === best.length && mp < best)) best = mp;
  }
  return best;
}

/** One disk's rates between two samples: bytes / s and operations / s (reads, writes). */
export interface DiskRate { name: string; read: number; write: number; rops: number; wops: number }

/**
 * Per-disk rates between two parseDiskList samples. A counter of 0 is a real value here (a disk
 * nothing was written to yet), unlike rate(): only a disk missing from the previous sample, a
 * counter that went backwards or a bad interval gives 0.
 */
export function diskRates(prev: DiskCounters[] | null | undefined, cur: DiskCounters[], dtMs: number): DiskRate[] {
  const per = (a: number, b: number) => (dtMs > 0 && b >= a ? Math.round(((b - a) * 1000) / dtMs) : 0);
  return (cur || []).map((d) => {
    const p = (prev || []).find((x) => x.name === d.name);
    if (!p) return { name: d.name, read: 0, write: 0, rops: 0, wops: 0 };
    return { name: d.name, read: per(p.read, d.read), write: per(p.write, d.write), rops: per(p.rio, d.rio), wops: per(p.wio, d.wio) };
  });
}

/** Bytes per second between two counters (counter resets give 0). */
export function rate(prev: number, cur: number, dtMs: number): number {
  if (!prev || !cur || !(dtMs > 0)) return 0;
  return Math.max(0, Math.round(((cur - prev) * 1000) / dtMs));
}

/**
 * /proc/<pid>/stat → { pid, comm, state, ppid, ticks, start } (ticks = utime + stime, start in
 * jiffies after boot). The comm may contain spaces and parentheses: it ends at the LAST ')'.
 */
export function parsePidStat(text: unknown): PidStat | null {
  const s = String(text || '');
  const a = s.indexOf('('), b = s.lastIndexOf(')');
  if (a < 0 || b < a) return null;
  const pid = Number(s.slice(0, a).trim());
  const f = s.slice(b + 2).split(' '); // f[0] = state (field 3)
  if (!Number.isFinite(pid) || f.length < 20) return null;
  return { pid, comm: s.slice(a + 1, b), state: f[0], ppid: Number(f[1]) || 0, ticks: (Number(f[11]) || 0) + (Number(f[12]) || 0), start: Number(f[19]) || 0, rss: Number(f[21]) || 0 };
}

/** Bytes per memory page (as USER_HZ = 100: 4 KiB on every mainstream Linux build). */
export const PAGE_BYTES = 4096;

/**
 * The n processes holding the most RAM (resident set, from the /proc/<pid>/stat already read for
 * the CPU list): { pid, name, rss bytes }, the biggest first (ties: lower pid first).
 */
export function memTopRows(procs: { pid: number; comm: string; rss: number }[], n = 5): MemTop[] {
  return procs.filter((p) => p.rss > 0).sort((a, b) => b.rss - a.rss || a.pid - b.pid).slice(0, n)
    .map((p) => ({ pid: p.pid, name: procName(p.comm), rss: p.rss * PAGE_BYTES }));
}

/**
 * Short display name from a kernel comm: first word only ("npm test" → "npm"), thread-name
 * suffixes dropped ("node-MainThread" → "node"), safe characters, at most 15.
 */
export function procName(comm: unknown): string {
  let n = String(comm || '').trim().split(/\s+/)[0] || '';
  n = n.replace(/-MainThread$/, '').replace(/[^\w.+@:-]/g, '');
  return n.slice(0, 15) || '?';
}

/** Process names highlighted as dev tooling / test runners even outside Claude Code. */
export const RUNNER_NAMES = ['node', 'npm', 'npx', 'pnpm', 'yarn', 'deno', 'bun', 'flutter', 'dart', 'flutter_tester', 'chromium', 'chrome', 'headless_shell', 'pytest', 'jest', 'vitest', 'playwright', 'cargo', 'rustc', 'go', 'gradle', 'java', 'python', 'python3', 'tsc', 'esbuild'];
const RUNNER = new Set(RUNNER_NAMES);
const TEST_RE = /(^|[\s/_-])(test|tests|jest|vitest|mocha|pytest|playwright|flutter_tester)(\b|_|$)/i;

/** True when a kernel comm / title looks like a test run ("npm test", "flutter_tester", "jest"). */
export const looksLikeTest = (comm: unknown): boolean => TEST_RE.test(String(comm || ''));

/** Is this process Claude Code itself? (native "claude", or node running the claude-code package) */
export function isClaudeProc(comm: unknown, cmdline: unknown = ''): boolean {
  const n = procName(comm);
  if (n === 'claude') return true;
  return n === 'node' && /claude-code|@anthropic-ai[\\/]claude|[\\/]claude(\.m?js)?(\s|$)/.test(String(cmdline || ''));
}

/**
 * Tag every process with its Claude Code relation.
 * procs: [{ pid, ppid, comm, claude?: bool }] (claude = isClaudeProc decided by the caller).
 * Returns Map pid → { role: 'claude' | 'agent' | 'runner' | '', root, shell, test }
 * - claude: Claude Code itself (root = its pid)
 * - agent:  a descendant of Claude Code (a Bash tool run); shell = the ancestor that is a direct
 *           child of Claude Code, i.e. one tool call
 * - runner: a known dev / test tool name outside Claude Code
 * test = this process or an ancestor up to the shell looks like a test run.
 */
export function classifyProcs(procs: { pid: number; ppid: number; comm: string; claude?: boolean }[]): Map<number, ProcTag> {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const out = new Map<number, ProcTag>();
  for (const p of procs) {
    if (p.claude) { out.set(p.pid, { role: 'claude', root: p.pid, shell: 0, test: false }); continue; }
    let test = looksLikeTest(p.comm);
    let cur: typeof p | undefined = p, child = p, root = 0;
    for (let hop = 0; hop < 64 && cur; hop++) {
      const par = byPid.get(cur.ppid);
      if (!par || par.pid === cur.pid) break;
      if (par.claude) { root = par.pid; child = cur; break; }
      if (!test && looksLikeTest(par.comm)) test = true;
      cur = par;
    }
    if (root) out.set(p.pid, { role: 'agent', root, shell: child.pid, test });
    else out.set(p.pid, { role: RUNNER.has(procName(p.comm)) ? 'runner' : '', root: 0, shell: 0, test });
  }
  return out;
}

/** Shell / test stations: an agent there is running a Bash command right now. */
const BASH_STATIONS = new Set(['flask', 'centrifuge', 'rocket']);

/**
 * Does a shell command line (server-side only) run what the lab shows as the agent's summary?
 * The summary is the command head ("npm test", "git push"): every word must appear as a word.
 */
export function cmdMatches(summary: unknown, cmd: unknown): boolean {
  const words = String(summary || '').split(/\s+/).filter((w) => /^[\w:.+-]+$/.test(w));
  if (!words.length || !cmd) return false;
  const c = ' ' + String(cmd).replace(/["'()]/g, ' ') + ' ';
  return words.every((w) => new RegExp(`[\\s/]${w.replace(/[.+]/g, '\\$&')}[\\s;&|]`).test(c));
}

/**
 * Tie tool-call shells (direct children of Claude Code) to the agent that started them: the
 * working agent whose current Bash activity began closest to the shell's start (the hook fires
 * just before the shell starts: from 2 s before to 5 s after), in the session that belongs to
 * that Claude Code process when known. Parallel agents that start a command in the same moment
 * are told apart by the command head the lab already shows (matched against the shell's
 * command line on the server; the command line itself is never sent).
 * An agent may own several live shells: a background run (dev server, watcher) keeps its link
 * while the agent goes on to run other commands, and a burst of parallel Bash calls in one
 * message all go to the agent when it is the only one that could have started them.
 * shells:  [{ shell, root, startMs, cmd? }]
 * agents:  [{ sid, aid, tool, station, status, since, summary? }] (since = start of the current
 *          tool call)
 * sidRoot: Map sid → Claude Code pid (from hook posts) — sessions with a different pid are skipped
 * sticky:  Map shell pid → { sid, aid, at } kept from earlier samples (wins; updated in place;
 *          at = the agent's since when linked)
 * Returns Map shell pid → { sid, aid }.
 */
export function linkShells(
  shells: Shell[],
  agents: ShellAgent[],
  { sidRoot = new Map(), sticky = new Map(), before = 2000, after = 5000 }:
  { sidRoot?: Map<string, number>; sticky?: Map<number, LinkEnd & { at: number }>; before?: number; after?: number } = {},
): Map<number, LinkEnd> {
  const out = new Map<number, LinkEnd>();
  // An agent is "taken" only by the tool call it is in right now: a shell linked to an earlier
  // call (still running in the background) does not stop its next command from linking.
  const takenAgent = new Set<string>();
  const sinceOf = new Map(agents.map((a) => [key(a), a.since]));
  for (const s of shells) {
    const st = sticky.get(s.shell);
    if (!st) continue;
    out.set(s.shell, { sid: st.sid, aid: st.aid });
    if (sinceOf.get(key(st)) === st.at) takenAgent.add(key(st));
  }
  type Pair = { s: Shell; a: ShellAgent; d: number; m: number };
  const pairs: Pair[] = [];
  const cands = new Map<number, Pair[]>(); // shell pid → candidate pairs
  for (const s of shells) {
    if (out.has(s.shell)) continue;
    for (const a of agents) {
      if (a.status === 'done' || a.status === 'idle') continue;
      if (a.tool !== 'Bash' && !BASH_STATIONS.has(a.station)) continue;
      const r = sidRoot.get(a.sid);
      if (r && s.root && r !== s.root) continue;
      const dt = s.startMs - a.since;
      if (dt < -before || dt > after) continue;
      const p = { s, a, d: Math.abs(dt), m: cmdMatches(a.summary, s.cmd) ? 0 : 1 };
      pairs.push(p);
      if (!cands.has(s.shell)) cands.set(s.shell, []);
      cands.get(s.shell)!.push(p);
    }
  }
  const put = (s: Shell, a: ShellAgent) => {
    const link = { sid: a.sid, aid: a.aid };
    out.set(s.shell, link); sticky.set(s.shell, { ...link, at: a.since }); takenAgent.add(key(a));
  };
  // one shell per agent first (this is what tells parallel agents apart) ...
  pairs.sort((p, q) => p.m - q.m || p.d - q.d);
  for (const { s, a } of pairs) if (!out.has(s.shell) && !takenAgent.has(key(a))) put(s, a);
  // ... then parallel calls of one agent: a leftover shell goes to its agent when no other
  // agent could have started it, or when exactly one candidate runs this command head.
  for (const s of shells) {
    if (out.has(s.shell) || !cands.has(s.shell)) continue;
    const c = cands.get(s.shell)!;
    const ids = new Set(c.map((p) => key(p.a)));
    const hit = c.filter((p) => p.m === 0);
    if (ids.size === 1) put(s, c[0].a);
    else if (hit.length === 1) put(s, hit[0].a);
  }
  // forget shells that are gone
  const alive = new Set(shells.map((s) => s.shell));
  for (const k of [...sticky.keys()]) if (!alive.has(k)) sticky.delete(k);
  return out;
}
const key = (l: LinkEnd): string => l.sid + '\u0000' + l.aid;

/**
 * The process rows a browser gets: the busiest `top`, plus Claude Code related ones that are
 * busy or linked (so highlights still show), at most `max`. Only name / numbers / role / link.
 * rows: [{ pid, name, cpu, role, test, link }]
 */
export function pickProcs<R extends ProcRow>(rows: R[], { top = 14, max = 24, minAgentCpu = 0.5 }: { top?: number; max?: number; minAgentCpu?: number } = {}): R[] {
  const sorted = [...rows].sort((a, b) => b.cpu - a.cpu || a.pid - b.pid);
  const out = sorted.slice(0, top);
  const inOut = new Set(out.map((r) => r.pid));
  for (const r of sorted) {
    if (out.length >= max) break;
    if (inOut.has(r.pid)) continue;
    if (r.link || r.role === 'claude' || (r.role === 'agent' && r.cpu >= minAgentCpu)) { out.push(r); inOut.add(r.pid); }
  }
  return out.sort((a, b) => b.cpu - a.cpu || a.pid - b.pid);
}

// ------------------------------------------------------------ GPU (the board's nvtop view)

/** sysfs text values of one DRM card (missing file = null / undefined); `hwmon` = file name → text. */
export interface GpuFiles {
  busy?: unknown; vramUsed?: unknown; vramTotal?: unknown; memBusy?: unknown; gttUsed?: unknown; gttTotal?: unknown;
  vcn?: unknown; sclk?: unknown; mclk?: unknown; uevent?: unknown; model?: unknown; hwmon?: Record<string, unknown> | null;
}
/** The hwmon files a card's sampler reads (the same list in both servers). */
export const HWMON_FILES = [
  'temp1_input', 'temp1_label', 'temp2_input', 'temp2_label', 'temp3_input', 'temp3_label',
  'power1_average', 'power1_input', 'power1_cap', 'fan1_input', 'fan1_max', 'pwm1', 'pwm1_max',
  'freq1_input', 'freq1_label', 'freq2_input', 'freq2_label',
];
const DRIVER_VENDOR: Record<string, string> = { amdgpu: 'amd', radeon: 'amd', i915: 'intel', xe: 'intel', nvidia: 'nvidia', nouveau: 'nvidia' };
const PCI_VENDOR: Record<string, string> = { '1002': 'AMD', '10de': 'NVIDIA', '8086': 'Intel' };

/** A sysfs text value as a number: trimmed, non-empty and finite, else null. */
function sysNum(v: unknown): number | null {
  const t = String(v ?? '').trim();
  const x = Number(t);
  return t !== '' && Number.isFinite(x) ? x : null;
}
const r1 = (x: number) => Math.round(x * 10) / 10;

/** device/uevent → { driver, slot (PCI_SLOT_NAME), vendor, device } (lower-case hex ids; '' when missing). */
export function parseUevent(text: unknown): { driver: string; slot: string; vendor: string; device: string } {
  const o = { driver: '', slot: '', vendor: '', device: '' };
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
    if (k === 'DRIVER') o.driver = v;
    else if (k === 'PCI_SLOT_NAME') o.slot = v.toLowerCase();
    else if (k === 'PCI_ID') { const j = v.indexOf(':'); if (j > 0) { o.vendor = v.slice(0, j).toLowerCase(); o.device = v.slice(j + 1).toLowerCase(); } }
  }
  return o;
}

/** pp_dpm_sclk / pp_dpm_mclk ("1: 1955Mhz *") → { cur (the starred level, or null), max } MHz, or null. */
export function parseDpm(text: unknown): { cur: number | null; max: number } | null {
  let cur: number | null = null, max: number | null = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*[0-9]+:\s*([0-9]+)\s*[Mm][Hh][Zz]\s*(\*)?/.exec(line);
    if (!m) continue;
    const v = Number(m[1]);
    if (max === null || v > max) max = v;
    if (m[2] && cur === null) cur = v;
  }
  return max === null ? null : { cur, max };
}

/**
 * The marketing name of a PCI device from pci.ids text: the bracketed name when there is one
 * ("Navi 44 [Radeon RX 9050 / 9060 XT]" → "AMD Radeon RX 9050 / 9060 XT"), with the vendor in front.
 */
export function pciName(text: unknown, vendor: unknown, device: unknown): string | null {
  const v = String(vendor || '').toLowerCase(), d = String(device || '').toLowerCase();
  if (!/^[0-9a-f]{4}$/.test(v) || !/^[0-9a-f]{4}$/.test(d)) return null;
  let inV = false;
  for (const line of String(text || '').split('\n')) {
    if (!line || line[0] === '#') continue;
    if (line[0] !== '\t') {
      if (inV) break;
      inV = line.slice(0, 4).toLowerCase() === v && (line[4] === ' ' || line[4] === '\t');
      continue;
    }
    if (!inV || line[1] === '\t') continue;
    if (line.slice(1, 5).toLowerCase() === d && (line[5] === ' ' || line[5] === '\t')) {
      const name = line.slice(6).trim();
      const m = /\[([^\]]+)\]/.exec(name);
      const core = m ? m[1].trim() : name;
      if (!core) return null;
      const pre = PCI_VENDOR[v] || '';
      return pre && !core.startsWith(pre) ? pre + ' ' + core : core;
    }
  }
  return null;
}

/**
 * A DRM card from its sysfs text values (AMD amdgpu files; Intel / NVIDIA proprietary cards have no
 * gpu_busy_percent / mem_info_vram_*: no row). Temperatures °C, power W, clocks MHz, fan RPM / %.
 * `procs` is filled by the sampler (fdinfo).
 */
export function parseGpu(name: string, f: GpuFiles = {}): Gpu | null {
  const busy = sysNum(f.busy), vramTotal = sysNum(f.vramTotal);
  if (busy === null && vramTotal === null) return null;
  const hw = f.hwmon || {};
  const h = (k: string) => sysNum(hw[k]);
  const label = (k: string) => String(hw[k] ?? '').trim().toLowerCase();
  let temp: number | null = null, tempHot: number | null = null, tempMem: number | null = null;
  for (let i = 1; i <= 3; i++) {
    const v = h(`temp${i}_input`);
    if (v === null) continue;
    const c = r1(v / 1000), lab = label(`temp${i}_label`);
    if (lab === 'junction' || lab === 'hotspot') { if (tempHot === null) tempHot = c; }
    else if (lab === 'mem' || lab === 'memory') { if (tempMem === null) tempMem = c; }
    else if (temp === null) temp = c;
  }
  const pw = h('power1_average') ?? h('power1_input'), cap = h('power1_cap');
  const pwm = h('pwm1'), pwmMax = h('pwm1_max') ?? 255;
  let sclkHz: number | null = null, mclkHz: number | null = null;
  for (let i = 1; i <= 2; i++) {
    const lab = label(`freq${i}_label`), v = h(`freq${i}_input`);
    if (lab === 'sclk' && sclkHz === null) sclkHz = v;
    else if (lab === 'mclk' && mclkHz === null) mclkHz = v;
  }
  const ds = parseDpm(f.sclk), dm = parseDpm(f.mclk);
  const vcn = sysNum(f.vcn);
  const model = String(f.model ?? '').trim();
  return {
    name, busy, vramUsed: sysNum(f.vramUsed), vramTotal,
    vendor: DRIVER_VENDOR[parseUevent(f.uevent).driver] || null,
    model: model || null,
    memBusy: sysNum(f.memBusy), gttUsed: sysNum(f.gttUsed), gttTotal: sysNum(f.gttTotal),
    sclk: sclkHz !== null ? Math.round(sclkHz / 1e6) : ds ? ds.cur : null, sclkMax: ds ? ds.max : null,
    mclk: mclkHz !== null ? Math.round(mclkHz / 1e6) : dm ? dm.cur : null, mclkMax: dm ? dm.max : null,
    enc: vcn, dec: vcn, encShared: vcn !== null,
    temp, tempHot, tempMem,
    power: pw === null ? null : r1(pw / 1e6), powerCap: cap === null ? null : r1(cap / 1e6),
    fan: h('fan1_input'), fanMax: h('fan1_max'), fanPct: pwm === null || !(pwmMax > 0) ? null : Math.round((pwm / pwmMax) * 100),
    procs: [],
  };
}

/** One DRM client (an open GPU file) from /proc/<pid>/fdinfo/<fd>: memory in bytes, engine busy time in ns. */
export interface DrmClient { driver: string; pdev: string; client: string; vram: number | null; gtt: number | null; gpuNs: number | null; mediaNs: number | null }
const SIZE_UNIT: Record<string, number> = { B: 1, KiB: 1024, MiB: 1048576, GiB: 1073741824 };
const MEDIA_ENGINES = ['enc', 'dec', 'vcn', 'jpeg', 'video', 'vce', 'uvd', 'vcs', 'vecs'];
const COPY_ENGINES = ['sdma', 'dma', 'copy', 'bcs'];

/**
 * fdinfo text → DrmClient, or null when it is not a DRM client (no drm-client-id). The GPU time
 * sums the 3D / compute engines (gfx, compute, render, …), media sums encode / decode (enc, dec,
 * vcn, jpeg, video); copy engines (sdma) are left out, like nvtop.
 */
export function parseFdinfo(text: unknown): DrmClient | null {
  const kv = new Map<string, string>();
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    if (!kv.has(k)) kv.set(k, line.slice(i + 1).trim());
  }
  const client = kv.get('drm-client-id');
  if (!client) return null;
  const size = (k: string): number | null => {
    const s = kv.get(k);
    if (s === undefined) return null;
    const m = /^([0-9]+)\s*(B|KiB|MiB|GiB)?$/.exec(s);
    return m ? Number(m[1]) * SIZE_UNIT[m[2] || 'B'] : null;
  };
  let gpuNs: number | null = null, mediaNs: number | null = null;
  for (const [k, v] of kv) {
    if (!k.startsWith('drm-engine-') || k.startsWith('drm-engine-capacity-')) continue;
    const m = /^([0-9]+)\s*ns$/.exec(v);
    if (!m) continue;
    const eng = k.slice(11), ns = Number(m[1]);
    if (MEDIA_ENGINES.some((p) => eng.startsWith(p))) mediaNs = (mediaNs ?? 0) + ns;
    else if (!COPY_ENGINES.some((p) => eng.startsWith(p))) gpuNs = (gpuNs ?? 0) + ns;
  }
  return {
    driver: kv.get('drm-driver') ?? '', pdev: (kv.get('drm-pdev') ?? '').toLowerCase(), client,
    vram: size('drm-memory-vram') ?? size('drm-resident-vram') ?? size('drm-total-vram'),
    gtt: size('drm-memory-gtt') ?? size('drm-resident-gtt') ?? size('drm-total-gtt'),
    gpuNs, mediaNs,
  };
}

/** A deduplicated DRM client of one process on one card, with its previous engine times (sampler). */
export interface GpuClient {
  card: string; pid: number; name: string; vram: number | null; gtt: number | null; gpuNs: number | null; mediaNs: number | null;
  prev: { gpuNs: number | null; mediaNs: number | null; at: number } | null;
}
export type GpuProcRow = GpuProc & { card: string };

/**
 * The GPU process list (nvtop): clients summed per (card, pid); GPU % / media % = engine time
 * since the previous scan over the wall time (null on a client's first scan), capped at 100;
 * busiest first, then by VRAM; at most `max` per card.
 */
export function gpuProcRows(clients: GpuClient[], now: number, max = 16): GpuProcRow[] {
  const by = new Map<string, GpuProcRow>();
  const add = (a: number | null, b: number | null) => (b === null ? a : (a ?? 0) + b);
  for (const c of clients) {
    const dtNs = c.prev ? (now - c.prev.at) * 1e6 : 0;
    const pct = (cur: number | null, old: number | null) => (cur === null || old === null || !(dtNs > 0) || cur < old ? null : ((cur - old) / dtNs) * 100);
    const g = c.prev ? pct(c.gpuNs, c.prev.gpuNs) : null, m = c.prev ? pct(c.mediaNs, c.prev.mediaNs) : null;
    const k = c.card + '\u0000' + c.pid;
    let r = by.get(k);
    if (!r) { r = { card: c.card, pid: c.pid, name: c.name, vram: null, gtt: null, gpu: null, media: null }; by.set(k, r); }
    r.vram = add(r.vram, c.vram); r.gtt = add(r.gtt, c.gtt); r.gpu = add(r.gpu, g); r.media = add(r.media, m);
  }
  const rows = [...by.values()].map((r) => ({ ...r, gpu: r.gpu === null ? null : r1(Math.min(100, r.gpu)), media: r.media === null ? null : r1(Math.min(100, r.media)) }));
  rows.sort((a, b) => (b.gpu ?? -1) - (a.gpu ?? -1) || (b.vram ?? -1) - (a.vram ?? -1) || a.pid - b.pid);
  const per = new Map<string, number>();
  return rows.filter((r) => { const n = per.get(r.card) || 0; per.set(r.card, n + 1); return n < max; });
}

/** nvidia-smi --query-gpu fields, in order (utilization.encoder / .decoder last: older drivers lack them). */
export const NVIDIA_QUERY = 'index,name,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed,clocks.gr,clocks.mem,clocks.max.gr,clocks.max.mem,pci.bus_id';
export const NVIDIA_QUERY_MEDIA = NVIDIA_QUERY + ',utilization.encoder,utilization.decoder';
export const NVIDIA_APPS = 'pid,process_name,used_memory,gpu_bus_id';

/**
 * NVIDIA GPUs from `nvidia-smi --query-gpu=<NVIDIA_QUERY[_MEDIA]> --format=csv,noheader,nounits`
 * and its compute apps (`--query-compute-apps=<NVIDIA_APPS>`, matched by PCI bus id): memory in
 * bytes, no per-process GPU % (nvidia-smi does not give it cheaply).
 */
export function nvidiaGpus(smi: unknown, apps: unknown, max = 16): Gpu[] {
  const MIB = 1048576;
  const procs = new Map<string, GpuProc[]>();
  for (const line of String(apps || '').split('\n')) {
    const f = line.split(',').map((x) => x.trim());
    if (f.length < 4) continue;
    const pid = sysNum(f[0]);
    if (pid === null || !Number.isInteger(pid) || pid <= 0) continue;
    const mem = sysNum(f[2]), bus = f[3].toLowerCase();
    const list = procs.get(bus) || [];
    list.push({ pid, name: f[1].split('/').pop() || f[1], vram: mem === null ? null : mem * MIB, gtt: null, gpu: null, media: null });
    procs.set(bus, list);
  }
  const out: Gpu[] = [];
  for (const line of String(smi || '').split('\n')) {
    const f = line.split(',').map((x) => x.trim());
    if (f.length < 15) continue;
    const n = (i: number) => (i < f.length ? sysNum(f[i]) : null);
    const busy = n(2), used = n(4), total = n(5);
    if (busy === null && total === null) continue;
    const pw = n(7), cap = n(8), enc = n(15), dec = n(16);
    const list = (procs.get(f[14].toLowerCase()) || []).slice().sort((a, b) => (b.vram ?? -1) - (a.vram ?? -1) || a.pid - b.pid).slice(0, max);
    out.push({
      name: 'nvidia' + f[0], busy, vramUsed: used === null ? null : used * MIB, vramTotal: total === null ? null : total * MIB,
      vendor: 'nvidia', model: f[1] || null,
      memBusy: n(3), gttUsed: null, gttTotal: null,
      sclk: n(10), sclkMax: n(12), mclk: n(11), mclkMax: n(13),
      enc, dec, encShared: false,
      temp: n(6), tempHot: null, tempMem: null,
      power: pw === null ? null : r1(pw), powerCap: cap === null ? null : r1(cap),
      fan: null, fanMax: null, fanPct: n(9),
      procs: list,
    });
  }
  return out;
}

// ------------------------------------------------------------ Windows (lib/winsys.ps1)

/** One process of a Windows snapshot, shaped like parsePidStat (ticks = CPU time in 10 ms, rss in PAGE_BYTES pages). */
export interface WinProc { pid: number; ppid: number; comm: string; ticks: number; startMs: number; rss: number }
/** A Windows disk: counters (bytes / operations since boot) + what the board shows. */
export type WinDisk = DiskCounters & { kind: 'nvme' | 'sata' | 'mmc' | 'virtio'; model: string | null; mount: string; size: number | null };
/** A Windows network interface: byte counters + kind, link state, speed Mb/s. */
export type WinNet = NetCounters & { kind: 'eth' | 'wifi' | 'virtual'; up: boolean; speed: number | null };
/** parseWinSnap(): one line of lib/winsys.ps1, in the shapes the Linux parsers give. */
export interface WinSnap {
  t: number; quick: boolean;
  procs: WinProc[];
  /** pid → command line (server-side only: Claude Code detection and shell matching) */
  cmds: Map<number, string>;
  disks: WinDisk[]; nets: WinNet[];
  cpuModel: string | null; freq: number[];
  memParts: MemParts | null; swaps: SwapRow[]; dimms: Dimm[];
  nv: string | null; nvApps: string | null;
}

/** Adapters that are not a real link (VPN, hypervisor switches, Wi-Fi Direct, tethering, TAP). */
const WIN_VIRTUAL_NIC = /virtual|hyper-v|vpn|vmware|virtualbox|tap-|wan miniport|wi-fi direct|tunnel|bluetooth|loopback|fortinet|wireguard|tailscale|zerotier/i;
/** SMBIOS memory type (Win32_PhysicalMemory.SMBIOSMemoryType) → the name dmidecode prints. */
const SMBIOS_MEM: Record<number, string> = { 18: 'DDR', 19: 'DDR2', 20: 'DDR', 21: 'DDR2', 22: 'DDR2 FB-DIMM', 24: 'DDR3', 26: 'DDR4', 27: 'LPDDR', 28: 'LPDDR2', 29: 'LPDDR3', 30: 'LPDDR4', 34: 'DDR5', 35: 'LPDDR5' };

const winNum = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const winStr = (v: unknown): string | null => { const s = String(v ?? '').trim().replace(/\s+/g, ' '); return s ? s : null; };

/** A Windows image name as a short process name: "node.exe" → "node" (what procName then sees). */
export function winComm(name: unknown): string {
  return String(name || '').replace(/\.exe$/i, '');
}

/** Win32_PhysicalMemory DeviceLocator "Controller0-ChannelA-DIMM0" → { bank "MC0 CH A", locator "DIMM 0" } (else as given). */
export function winDimmSlot(loc: unknown, bank: unknown): { locator: string; bank: string | null } {
  const m = /^Controller(\d+)-Channel([A-Z0-9]+)-DIMM(\d+)$/i.exec(String(loc || '').trim());
  if (m) return { locator: 'DIMM ' + m[3], bank: `MC${m[1]} CH ${m[2].toUpperCase()}` };
  return { locator: winStr(loc) || '?', bank: winStr(bank) };
}

/**
 * One JSON line of lib/winsys.ps1 → the same shapes the Linux /proc parsers give, so the rest of
 * the sampler (CPU % per process, Claude Code tree, shell links, disk / net rates) is shared.
 * total = physical RAM in bytes (os.totalmem) for the RAM parts. null = not a snapshot line.
 */
export function parseWinSnap(text: unknown, total = 0): WinSnap | null {
  let j: any;
  try { j = JSON.parse(String(text || '')); } catch { return null; }
  if (!j || typeof j !== 'object' || !Array.isArray(j.procs)) return null;
  const procs: WinProc[] = [];
  for (const r of j.procs) {
    if (!Array.isArray(r) || r.length < 6) continue;
    const pid = winNum(r[0]);
    if (!(pid > 0)) continue;
    // 100 ns CPU time → 10 ms ticks (CLK_TCK = 100); working set → 4 KiB pages
    procs.push({ pid, ppid: winNum(r[1]), comm: winComm(r[2]), ticks: winNum(r[3]) / 1e5, startMs: winNum(r[5]), rss: Math.round(winNum(r[4]) / PAGE_BYTES) });
  }
  const cmds = new Map<number, string>();
  for (const r of Array.isArray(j.cmd) ? j.cmd : []) if (Array.isArray(r) && r.length >= 2 && winNum(r[0]) > 0) cmds.set(winNum(r[0]), String(r[1] ?? ''));
  const disks: WinDisk[] = [];
  for (const d of Array.isArray(j.disks) ? j.disks : []) {
    const id = String(d?.id ?? '').trim();
    const m = /^(\d+)\s*(.*)$/.exec(id);
    if (!m) continue;
    const bus = winNum(d.bus);
    disks.push({
      name: 'disk' + m[1], read: winNum(d.rb), write: winNum(d.wb), rio: winNum(d.ro), wio: winNum(d.wo),
      kind: bus === 17 ? 'nvme' : bus === 12 || bus === 13 ? 'mmc' : 'sata',
      model: winStr(d.model), mount: m[2].trim().split(/\s+/).filter((x) => /^[A-Z]:$/i.test(x)).join(' '), size: winNum(d.size) > 0 ? winNum(d.size) : null,
    });
  }
  disks.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const nets: WinNet[] = [];
  for (const n of Array.isArray(j.nics) ? j.nics : []) {
    const name = winStr(n?.name);
    if (!name || nets.some((x) => x.name === name)) continue;
    const virt = WIN_VIRTUAL_NIC.test(String(n.desc || '') + ' ' + name);
    const kind = virt ? 'virtual' : n.type === 'Wireless80211' ? 'wifi' : 'eth';
    const up = n.up === true;
    if (kind === 'virtual' && !up) continue; // idle VPN / Wi-Fi Direct / Bluetooth adapters
    const sp = winNum(n.speed);
    nets.push({ name, rx: winNum(n.rx), tx: winNum(n.tx), kind, up, speed: up && sp > 0 ? Math.round(sp / 1e6) : null });
  }
  nets.sort((a, b) => Number(a.kind === 'virtual') - Number(b.kind === 'virtual') || Number(b.up) - Number(a.up));
  const cpu = j.cpu && typeof j.cpu === 'object' ? j.cpu : {};
  const freq = Array.isArray(cpu.mhz) ? cpu.mhz.map(winNum) : [];
  let memParts: MemParts | null = null;
  const mm = j.mem;
  if (mm && typeof mm === 'object' && total > 0) {
    const free = Math.min(total, winNum(mm.free));
    const cache = Math.min(total - free, winNum(mm.standby) + winNum(mm.modified));
    const kernel = Math.min(total - free - cache, winNum(mm.pool));
    memParts = { apps: Math.max(0, total - free - cache - kernel), shared: 0, kernel, buffers: 0, cache, free, huge: 0, hugeFree: 0 };
  }
  const MIB = 1048576;
  const swaps: SwapRow[] = (Array.isArray(j.pf) ? j.pf : []).filter((p: any) => p && winStr(p.name))
    .map((p: any) => ({ name: winStr(p.name)!, kind: 'file' as const, size: winNum(p.size) * MIB, used: winNum(p.used) * MIB, prio: 0 }));
  const dimms: Dimm[] = [];
  for (const d of Array.isArray(j.dimms) ? j.dimms : []) {
    if (!d || typeof d !== 'object') continue;
    const size = winNum(d.size) > 0 ? winNum(d.size) : null;
    const mv = winNum(d.mv);
    dimms.push({
      ...winDimmSlot(d.loc, d.bank), size, type: size == null ? null : SMBIOS_MEM[winNum(d.type)] || null,
      speed: winNum(d.speed) || null, conf: winNum(d.conf) || null, maker: winStr(d.maker), part: winStr(d.part),
      rank: winNum(d.rank) || null, volt: mv > 0 ? mv / 1000 : null,
    });
    if (dimms.length >= 16) break;
  }
  for (let k = dimms.length, slots = Math.min(16, winNum(j.slots)); k < slots; k++) {
    dimms.push({ locator: 'DIMM ' + k, bank: null, size: null, type: null, speed: null, conf: null, maker: null, part: null, rank: null, volt: null });
  }
  return {
    t: winNum(j.t), quick: !!j.quick, procs, cmds, disks, nets,
    cpuModel: winStr(cpu.model), freq: freq.some((x: number) => x > 0) ? freq : [],
    memParts, swaps, dimms,
    nv: typeof j.nv === 'string' && j.nv.trim() ? j.nv : null, nvApps: typeof j.nvApps === 'string' ? j.nvApps : null,
  };
}

// ------------------------------------------------------------ formatting (browser + tests)

/** 1536 → "1.5K", 3.2e9 → "3.0G" (binary units, like btop). */
export function fmtBytes(n: unknown): string {
  const u = ['B', 'K', 'M', 'G', 'T'];
  let v = Math.max(0, Number(n) || 0), i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (i === 0 ? String(Math.round(v)) : v >= 100 ? v.toFixed(0) : v.toFixed(1)) + u[i];
}

/** Sparkline from 0..1 values using eight block heights. */
export function sparkline(values: number[], width: number): string {
  const B = ' ▁▂▃▄▅▆▇█';
  const v = values.slice(-width);
  return ' '.repeat(Math.max(0, width - v.length)) + v.map((x) => B[Math.max(0, Math.min(8, Math.round((Number(x) || 0) * 8)))]).join('');
}
