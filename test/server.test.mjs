import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLabServer } from '../server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(ROOT, 'hooks', 'agent-lab-hook.mjs');

function runHook(payload, port) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_LAB_PORT: String(port) } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('exit', (c) => resolve({ c, out }));
    p.stdin.end(JSON.stringify(payload));
  });
}

test('hook script -> server -> state, and browser-style posts are refused', async () => {
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: ROOT });
  const { port } = await lab.listen();
  const res = await runHook({ hook_event_name: 'PreToolUse', session_id: 'sx', cwd: '/w/demo', tool_name: 'Bash', tool_input: { command: 'git push origin main --token=abc' } }, port);
  assert.deepEqual(res, { c: 0, out: '' }, 'hook prints nothing and exits 0');
  const head = lab.state.sessions.sx.agents.main;
  assert.equal(head.station, 'rocket');
  assert.equal(head.summary, 'git push');
  const r = await fetch(`http://127.0.0.1:${port}/hook`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: 'http://evil.example' }, body: '{}' });
  assert.equal(r.status, 403);
  const st = await fetch(`http://127.0.0.1:${port}/api/state`).then((x) => x.json());
  assert.ok(st.state.sessions.sx);
  await lab.close();
});

test('hook exits fast and quietly when the server is not running', async () => {
  const t0 = Date.now();
  const res = await runHook({ hook_event_name: 'Stop', session_id: 'q' }, 9);
  assert.deepEqual(res, { c: 0, out: '' });
  assert.ok(Date.now() - t0 < 1800);
});

test('parseArgs: demo scenarios', async () => {
  const { parseArgs } = await import('../server.mjs');
  assert.equal(parseArgs(['--demo']).demo, 'default');
  assert.equal(parseArgs(['--demo=swarm']).demo, 'swarm');
  assert.equal(parseArgs(['--demo', 'swarm']).demo, 'swarm');
  const o = parseArgs(['--demo', '--lan']);
  assert.deepEqual([o.demo, o.lan], ['default', true]);
  assert.equal(parseArgs(['--demo=nope']).demo, 'default');
  assert.equal(parseArgs([]).demo, false);
});

test('every /lib module the browser imports (transitively) is served', async () => {
  const fs = await import('node:fs');
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: ROOT });
  const { port } = await lab.listen();
  const seen = new Set();
  const todo = [];
  const imports = (src, base) => [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]).filter((p) => p.startsWith('/lib/') || (base === 'lib' && p.startsWith('./'))).map((p) => (p.startsWith('./') ? '/lib/' + p.slice(2) : p));
  todo.push(...imports(fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8'), 'public'));
  while (todo.length) {
    const p = todo.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    const r = await fetch(`http://127.0.0.1:${port}${p}`);
    assert.equal(r.status, 200, p);
    todo.push(...imports(await r.text(), 'lib'));
  }
  assert.ok(seen.has('/lib/ambience.mjs'));
  await lab.close();
});
