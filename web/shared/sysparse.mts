// System monitor ("btop" view): pure parsers for Linux /proc and /sys text, process
// classification and the process → agent link. No Node or DOM imports, so the tests can feed
// fixture text. Privacy: process command lines never leave the server; only a short process
// name (first word of the kernel comm, e.g. "node") and numbers are sent to browsers.

import type { Gpu, LinkEnd } from './types.mjs';

export interface CpuTimes { id: string; total: number; idle: number }
export interface PidStat { pid: number; comm: string; state: string; ppid: number; ticks: number; start: number }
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
  return { pid, comm: s.slice(a + 1, b), state: f[0], ppid: Number(f[1]) || 0, ticks: (Number(f[11]) || 0) + (Number(f[12]) || 0), start: Number(f[19]) || 0 };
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

/** AMD (amdgpu) card from sysfs text values; missing files → null fields. */
export function parseGpu(name: string, { busy, vramUsed, vramTotal }: { busy?: unknown; vramUsed?: unknown; vramTotal?: unknown } = {}): Gpu | null {
  const n = (v: unknown) => { const x = Number(String(v ?? '').trim()); return String(v ?? '').trim() !== '' && Number.isFinite(x) ? x : null; };
  const g = { name, busy: n(busy), vramUsed: n(vramUsed), vramTotal: n(vramTotal) };
  return g.busy === null && g.vramTotal === null ? null : g;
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
