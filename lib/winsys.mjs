// Windows sampler helper (Node only): runs lib/winsys.ps1 in ONE long-lived PowerShell process
// (no admin rights, no modules) and keeps its latest JSON line. Started on the first poll (the
// server samples only while a browser is connected), stopped after idleMs without a poll, on
// stop(), and by itself when this process goes away (its stdin closes).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { NVIDIA_QUERY, NVIDIA_QUERY_MEDIA, NVIDIA_APPS } from './sysparse.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** -EncodedCommand bootstrap: the script itself travels in an environment variable (not a file, so no execution policy applies). */
export const WIN_BOOT = Buffer.from('iex $env:ALAB_WIN_PS', 'utf16le').toString('base64');

/** The PowerShell command line (args) and environment for the helper. */
export function winHelperSpawnArgs(script, everyMs = 2000, env = process.env) {
  return {
    cmd: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_BOOT],
    env: { ...env, ALAB_WIN_PS: script, ALAB_WIN_EVERY: String(everyMs), ALAB_NV_QUERY: NVIDIA_QUERY, ALAB_NV_QUERY_MEDIA: NVIDIA_QUERY_MEDIA, ALAB_NV_APPS: NVIDIA_APPS },
  };
}

/**
 * createWinHelper({ everyMs, idleMs, spawnFn }) → { poll(), quick(), stop(), running() }
 * poll(): marks it in use (starts it when needed) and returns { seq, line } of the latest full
 *         snapshot, or null before the first one.
 * quick(): asks for a process-only snapshot now; resolves with its line (null after 2 s / no helper).
 */
export function createWinHelper({ everyMs = 2000, idleMs = 30000, spawnFn = spawn, script = null } = {}) {
  let child = null, buf = '', latest = null, seq = 0, lastUse = 0, idleTimer = null;
  let waiters = [];
  const src = () => script ?? fs.readFileSync(path.join(HERE, 'winsys.ps1'), 'utf8');

  function start() {
    let s;
    try { s = src(); } catch { return; }
    const { cmd, args, env } = winHelperSpawnArgs(s, everyMs);
    try { child = spawnFn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env }); } catch { child = null; return; }
    const me = child;
    buf = '';
    me.on('error', () => { if (child === me) child = null; });
    me.on('exit', () => { if (child === me) child = null; flush(null); });
    if (me.stdin) me.stdin.on('error', () => {});
    me.stdout.setEncoding('utf8');
    me.stdout.on('data', (d) => {
      buf += d;
      if (buf.length > 8 * 1024 * 1024) buf = '';
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('{')) continue;
        if (line.startsWith('{"v":1,"quick":1')) flush(line);
        else { latest = { seq: ++seq, line }; flush(line); }
      }
    });
    if (typeof me.unref === 'function') me.unref();
    for (const st of [me.stdin, me.stdout]) if (st && typeof st.unref === 'function') st.unref();
    if (!idleTimer) {
      idleTimer = setInterval(() => { if (child && Date.now() - lastUse > idleMs) stop(); }, Math.min(idleMs, 5000));
      if (idleTimer.unref) idleTimer.unref();
    }
  }
  function flush(line) { const w = waiters; waiters = []; for (const f of w) f(line); }

  function poll() {
    lastUse = Date.now();
    if (!child) start();
    return latest;
  }
  function quick(timeoutMs = 2000) {
    lastUse = Date.now();
    if (!child) start();
    if (!child || !child.stdin) return Promise.resolve(null);
    return new Promise((resolve) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; clearTimeout(tm); resolve(v); } };
      const tm = setTimeout(() => fin(null), timeoutMs);
      if (tm.unref) tm.unref();
      waiters.push(fin);
      try { child.stdin.write('now\n'); } catch { fin(null); }
    });
  }
  function stop() {
    if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
    const c = child;
    child = null; latest = null;
    if (c) { try { c.stdin && c.stdin.end(); } catch { /* gone */ } try { c.kill(); } catch { /* gone */ } }
    flush(null);
  }
  return { poll, quick, stop, running: () => !!child };
}
