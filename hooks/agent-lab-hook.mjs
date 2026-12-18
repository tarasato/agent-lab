#!/usr/bin/env node
// Claude Code hook -> Agent Lab (fire-and-forget).
// - reads the hook JSON from stdin
// - keeps only short, redacted summaries (raw tool input never leaves this process)
// - POSTs them to http://127.0.0.1:<AGENT_LAB_PORT|4777>/hook with a short timeout
// - prints nothing and always exits 0, so Claude Code is never blocked or changed
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const done = () => process.exit(0);
setTimeout(done, 1500); // hard cap, whatever happens

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { if (input.length < 4 * 1024 * 1024) input += c; });
process.stdin.on('error', done);
process.stdin.on('end', async () => {
  try {
    const { normalizeHook } = await import('../lib/mapping.mjs');
    const p = JSON.parse(input);
    const readMeta = (agentId) => {
      if (!p.transcript_path || !p.session_id) return null;
      const f = path.join(path.dirname(String(p.transcript_path)), String(p.session_id), 'subagents', `agent-${agentId}.meta.json`);
      if (!fs.existsSync(f)) return null;
      const m = JSON.parse(fs.readFileSync(f, 'utf8'));
      return { description: m.description, agentType: m.agentType, toolUseId: m.toolUseId };
    };
    const events = normalizeHook(p, { readMeta });
    if (!events.length) return done();
    const body = JSON.stringify({ events, transcriptPath: p.transcript_path || undefined });
    const req = http.request({
      host: '127.0.0.1', port: Number(process.env.AGENT_LAB_PORT) || 4777, path: '/hook', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 800,
    }, (res) => { res.resume(); res.on('end', done); });
    req.on('timeout', () => { req.destroy(); done(); });
    req.on('error', done);
    req.end(body);
  } catch { done(); }
});
