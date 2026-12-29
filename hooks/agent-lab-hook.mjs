#!/usr/bin/env node
// Claude Code hook -> Agent Lab (fire-and-forget).
// - reads the hook JSON from stdin
// - keeps only short, redacted summaries (raw tool input never leaves this process)
// - POSTs them to http://127.0.0.1:6767/hook (override: AGENT_LAB_PORT, or AGENT_LAB_URL on
//   this machine only, e.g. http://localhost:6767) with a short timeout
// - prints nothing and always exits 0, so Claude Code is never blocked or changed
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PORT = 6767;
export const LEGACY_PORT = 4777; // previous default, still tried as a fallback

/** Where to post. Only loopback targets are allowed: data never leaves the machine. */
export function target(env = process.env) {
  let host = '127.0.0.1';
  let port = Number(env.AGENT_LAB_PORT) || DEFAULT_PORT;
  if (env.AGENT_LAB_URL) {
    try {
      const u = new URL(env.AGENT_LAB_URL);
      const h = u.hostname.replace(/^\[|\]$/g, '');
      if (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(h)) { host = h === 'localhost' ? '127.0.0.1' : h; port = Number(u.port) || 80; }
    } catch { /* keep defaults */ }
  }
  return { host, port };
}

/** Is this the hook of the plugin while the settings have the hook as well (install-hooks.mjs)? Then that one posts. */
export function twice(env = process.env, home = os.homedir()) {
  if (!env.CLAUDE_PLUGIN_ROOT) return false;
  try { return JSON.stringify(JSON.parse(fs.readFileSync(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json'), 'utf8')).hooks || {}).includes('agent-lab-hook.mjs'); } catch { return false; }
}

const done = () => process.exit(0);
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) main();

function main() {
  if (twice()) return done();
  setTimeout(done, 1500); // hard cap, whatever happens

  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { if (input.length < 4 * 1024 * 1024) input += c; });
  process.stdin.on('error', done);
  process.stdin.on('end', async () => {
    try {
      const { normalizeHook } = await import('../lib/mapping.mjs');
      const p = JSON.parse(input);
      const { findAgentMeta } = await import('../lib/meta.mjs');
      const readMeta = (agentId) => {
        if (!p.transcript_path || !p.session_id) return null;
        return findAgentMeta(path.dirname(String(p.transcript_path)), String(p.session_id), String(agentId));
      };
      const events = normalizeHook(p, { readMeta });
      if (!events.length) return done();
      // absolute paths for repo detection (tool paths, then cwd; ≤3): body only, never in events
      const { toolPaths } = await import('../lib/repos.mjs');
      const paths = toolPaths(p.tool_name, p.tool_input, typeof p.cwd === 'string' ? p.cwd : '');
      const body = JSON.stringify({ events, transcriptPath: p.transcript_path || undefined, ppid: process.ppid, paths: paths.length ? paths : undefined });
      const targets = [target()];
      // Transition from the old default port: also try 4777 when nothing is listening on 6767.
      if (!process.env.AGENT_LAB_PORT && !process.env.AGENT_LAB_URL) targets.push({ host: '127.0.0.1', port: LEGACY_PORT });
      const post = (i) => {
        if (i >= targets.length) return done();
        const req = http.request({
          ...targets[i], path: '/hook', method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 600,
        }, (res) => { res.resume(); res.on('end', done); });
        req.on('timeout', () => { req.destroy(); done(); });
        req.on('error', () => post(i + 1));
        req.end(body);
      };
      post(0);
    } catch { done(); }
  });
}
