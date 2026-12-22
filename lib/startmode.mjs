// The permission mode a Claude Code process started with (Node only, read-only): from its command
// line (--dangerously-skip-permissions, --permission-mode <mode>), else "permissions.defaultMode"
// in the settings files. Used by lib/sessmode.mjs while the transcript cannot tell yet: before the
// first prompt there is no transcript, and after `claude --resume` its last record is from the
// process before. Only a pid, a start time and a mode word are kept, never the command line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const MODE = /^[A-Za-z][\w-]{0,23}$/;
const RETRY_MS = 30 * 1000;
const CACHE_MAX = 50;

/** A Windows command line as arguments (quotes keep an argument together). */
export function splitArgs(line) {
  return (String(line || '').match(/(?:[^\s"]|"(?:\\.|[^"\\])*(?:"|$))+/g) || []).map((x) => x.replace(/"/g, ''));
}

/** Permission mode the arguments ask for, else null. */
export function flagMode(args) {
  let mode = null;
  for (let i = 1; i < args.length && args[i] !== '--'; i++) {
    const a = args[i];
    if (a === '--dangerously-skip-permissions') return 'bypassPermissions';
    const m = a === '--permission-mode' ? args[i + 1] : a.startsWith('--permission-mode=') ? a.slice(18) : null;
    if (m && MODE.test(m)) mode = m;
  }
  return mode;
}

/** permissions.defaultMode: project local, project, then user settings; null when none sets it. */
export function settingsMode(cwd, configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')) {
  const files = cwd ? [path.join(cwd, '.claude', 'settings.local.json'), path.join(cwd, '.claude', 'settings.json')] : [];
  for (const f of [...files, path.join(configDir, 'settings.json')]) {
    try {
      const m = JSON.parse(fs.readFileSync(f, 'utf8')).permissions.defaultMode;
      if (typeof m === 'string' && MODE.test(m)) return m;
    } catch { /* missing file or key */ }
  }
  return null;
}

const isClaude = (name) => /^claude(\.exe)?$/i.test(path.basename(String(name || '')));

/** Linux: the nearest claude ancestor of `pid` as { pid, at, flag }, else null. */
export function claudeProcLinux(pid = process.ppid, proc = '/proc') {
  try {
    const btime = Number((/^btime (\d+)$/m.exec(fs.readFileSync(path.join(proc, 'stat'), 'utf8')) || [])[1]);
    if (!btime) return null;
    for (let depth = 0; pid > 1 && depth < 8; depth++) {
      const stat = fs.readFileSync(path.join(proc, String(pid), 'stat'), 'utf8');
      const close = stat.lastIndexOf(')');
      const comm = stat.slice(stat.indexOf('(') + 1, close);
      const f = stat.slice(close + 2).split(' '); // f[0] = state (field 3) … f[19] = starttime (field 22)
      let args = [];
      try { args = fs.readFileSync(path.join(proc, String(pid), 'cmdline'), 'utf8').split('\0'); } catch { /* */ }
      if (comm === 'claude' || isClaude(args[0])) return { pid, at: (btime + Number(f[19]) / 100) * 1000, flag: flagMode(args) }; // USER_HZ = 100
      pid = Number(f[1]);
    }
  } catch { /* not Linux, or the process is gone */ }
  return null;
}

/** The nearest claude ancestor of `pid` in process rows [{ p: pid, pp: parent, n: name, t: start ms, c: command line }]. */
export function claudeProcIn(rows, pid) {
  const by = new Map(rows.map((r) => [r.p, r]));
  for (let depth = 0, r = by.get(pid); r && depth < 9; depth++, r = by.get(r.pp)) {
    if (isClaude(r.n)) return { pid: r.p, at: r.t, flag: flagMode(splitArgs(r.c)) };
  }
  return null;
}

const PS = "$e=[DateTimeOffset]::FromUnixTimeMilliseconds(0).UtcDateTime;@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,CommandLine | ForEach-Object { @{p=[long]$_.ProcessId;pp=[long]$_.ParentProcessId;n=$_.Name;t=$(if($_.CreationDate){[long]($_.CreationDate.ToUniversalTime()-$e).TotalMilliseconds}else{0});c=$(if($_.Name -match '^claude'){$_.CommandLine}else{''})} }) | ConvertTo-Json -Compress";

function winLookup(pid) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], { windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      try { resolve(claudeProcIn(JSON.parse(out), pid)); } catch { resolve(null); }
    });
  });
}

export function defaultProcCache() {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'agent-lab', 'claudeproc.json');
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/**
 * The Claude Code process of session `sid` above this one: { pid, at, flag }, or null when unknown.
 * Windows has no /proc: one PowerShell query (about half a second) per session and claude process,
 * then a small cache file answers while that process is alive. A failed query is retried after 30 s.
 */
export async function claudeProc(sid, { cacheFile = defaultProcCache(), lookup = winLookup, now = Date.now() } = {}) {
  if (process.platform === 'linux') return claudeProcLinux();
  if (process.platform !== 'win32' || typeof sid !== 'string' || !sid) return null;
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) || {}; } catch { /* first use */ }
  const was = cache[sid];
  if (was && was.pid && alive(was.pid)) return { pid: was.pid, at: was.at, flag: was.flag || null };
  if (was && !was.pid && now - was.tried < RETRY_MS) return null;
  const found = await lookup(process.pid);
  delete cache[sid];
  for (const k of Object.keys(cache).slice(0, Math.max(0, Object.keys(cache).length - CACHE_MAX + 1))) delete cache[k];
  cache[sid] = found || { tried: now };
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cache));
    fs.renameSync(tmp, cacheFile);
  } catch { /* a read-only cache dir only costs another query */ }
  return found;
}
