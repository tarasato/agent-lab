import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLabServer } from '../server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(ROOT, 'hooks', 'agent-lab-hook.mjs');

test('every notification sound is served as MP3', async (t) => {
  const lab = createLabServer({ port: 0, projectsRoot: ROOT });
  t.after(() => lab.close());
  const { port } = await lab.listen();
  for (const sound of ['main-success', 'success', 'failed']) {
    const res = await fetch(`http://127.0.0.1:${port}/sounds/${sound}.mp3`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'audio/mpeg');
    assert.ok((await res.arrayBuffer()).byteLength > 0);
  }
});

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

test('hook posts its parent pid (the server maps it to the Claude Code process)', async () => {
  const http = await import('node:http');
  let body = null;
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { body = JSON.parse(b); res.writeHead(204); res.end(); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const res = await runHook({ hook_event_name: 'PreToolUse', session_id: 'sp', tool_name: 'Bash', tool_input: { command: 'npm test' } }, srv.address().port);
  await new Promise((r) => srv.close(r));
  assert.equal(res.c, 0);
  assert.equal(body.ppid, process.pid);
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

/**
 * Walk the browser's module graph from index.html's <script src> tags: every static / dynamic
 * import of every reached module (app.js, art.js, i18n.js, /lib/*), resolved against the importing
 * module's URL like the browser does. get(path) → { status, text }. Returns { seen, missing }.
 */
async function walkModules(get) {
  const imports = (src, from) => [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"]+)\1/g)]
    .map((m) => m[2]).filter((p) => p.startsWith('/') || p.startsWith('.')).map((p) => new URL(p, 'http://lab' + from).pathname);
  const html = (await get('/')).text;
  const todo = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => new URL(m[1], 'http://lab/').pathname);
  const seen = new Set(), missing = [];
  while (todo.length) {
    const p = todo.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    const r = await get(p);
    if (r.status !== 200) { missing.push(p); continue; }
    todo.push(...imports(r.text, p));
  }
  return { seen, missing };
}

test('every module the browser imports (transitively, from every served script) is served', async () => {
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: ROOT });
  const { port } = await lab.listen();
  try {
    const { seen, missing } = await walkModules(async (p) => { const r = await fetch(`http://127.0.0.1:${port}${p}`); return { status: r.status, text: await r.text() }; });
    assert.deepEqual(missing, []);
    for (const p of ['/app.js', '/art.js', '/i18n.js', '/lib/state.mjs', '/lib/ambience.mjs', '/lib/groups.mjs']) assert.ok(seen.has(p), p);
  } finally { await lab.close(); }
});

test('module walker: a /lib import made only by art.js is checked too', async () => {
  const files = {
    '/': '<script type="module" src="app.js"></script>',
    '/app.js': "import { a } from '/lib/state.mjs';\nimport * as A from './art.js';\nimport { I18N } from './i18n.js';",
    '/art.js': "import { toneOf } from '/lib/new.mjs';",
    '/i18n.js': "export const I18N = {}; const later = () => import('./lib/lazy.mjs');",
    '/lib/state.mjs': "import { x } from './groups.mjs';",
    '/lib/groups.mjs': 'export const x = 1;',
  };
  const { seen, missing } = await walkModules(async (p) => (p in files ? { status: 200, text: files[p] } : { status: 404, text: '' }));
  assert.deepEqual(missing.sort(), ['/lib/lazy.mjs', '/lib/new.mjs']);
  assert.ok(seen.has('/lib/groups.mjs'));
});
