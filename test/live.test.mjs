import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyChange, planBatch, createDebouncer, onChildExit, assetAction, reloadAllowed, encodeUiState, decodeUiState, keepOpen, keepStale, SHARED_LIB } from '../lib/live.mjs';
import { createLabServer, parseArgs, assetVersions } from '../server.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('classifyChange: server files restart, browser files reload, the rest is ignored', () => {
  assert.deepEqual(classifyChange('server.mjs'), { server: true, browser: null });
  assert.deepEqual(classifyChange('hooks/agent-lab-hook.mjs'), { server: true, browser: null });
  assert.deepEqual(classifyChange('lib/transcript.mjs'), { server: true, browser: null });
  assert.deepEqual(classifyChange('lib/groups.mjs'), { server: true, browser: 'js' }, 'shared with the browser: both');
  assert.deepEqual(classifyChange('public/app.js'), { server: false, browser: 'js' });
  assert.deepEqual(classifyChange('public/style.css'), { server: false, browser: 'css' });
  assert.deepEqual(classifyChange('lib\\layout.mjs'), { server: true, browser: 'js' }, 'windows separators');
  assert.deepEqual(classifyChange('rust/src/x.rs'), { server: true, browser: null }, 'the Rust server: rebuild + restart');
  assert.deepEqual(classifyChange('rust\\src\\server\\lab.rs'), { server: true, browser: null });
  assert.equal(classifyChange('rust/target/release/agent-lab'), null, 'build output');
  assert.equal(classifyChange('rust/src/.lab.rs.swp'), null);
  for (const p of ['', 'README.md', 'package.json', 'test/live.test.mjs', 'docs/screens/a.png', 'public/.app.js.swp', 'public/app.js~', 'lib/4913', '.git/index', 'public/app.js.tmp', 'node_modules/x/index.js']) {
    assert.equal(classifyChange(p), null, p);
  }
});

test('SHARED_LIB matches the files the server serves to the browser', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  const m = src.match(/const SHARED = new Set\(\[([^\]]*)\]\)/);
  const served = new Set([...m[1].matchAll(/'\/(lib\/[^']+)'/g)].map((x) => x[1]));
  assert.deepEqual([...served].sort(), [...SHARED_LIB].sort());
});

test('planBatch: one batch → one restart and/or one browser action', () => {
  assert.deepEqual(planBatch(['public/style.css', 'public/style.css']), { restart: false, css: true, js: false, files: ['public/style.css'] });
  const p = planBatch(['lib/state.mjs', 'public/app.js', 'README.md', 'public/style.css']);
  assert.equal(p.restart, true); assert.equal(p.js, true); assert.equal(p.css, true);
  assert.deepEqual(p.files, ['lib/state.mjs', 'public/app.js', 'public/style.css']);
  assert.deepEqual(planBatch(['README.md']).files, []);
});

function fakeClock() {
  let t = 0; const timers = new Map(); let id = 0;
  return {
    now: () => t,
    setTimer: (fn, ms) => { timers.set(++id, { fn, at: t + ms }); return id; },
    clearTimer: (i) => timers.delete(i),
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        t = due[1].at; timers.delete(due[0]); due[1].fn();
      }
      t = end;
    },
    get count() { return timers.size; },
  };
}

test('createDebouncer: a save burst flushes once, after the quiet period', () => {
  const c = fakeClock(); const out = [];
  const d = createDebouncer((b) => out.push(b), { wait: 150, maxWait: 1000, ...c });
  d.push('a'); c.advance(100); d.push('b'); c.advance(100); d.push('a');
  assert.equal(out.length, 0);
  c.advance(149); assert.equal(out.length, 0);
  c.advance(1); assert.deepEqual(out, [['a', 'b', 'a']]);
  assert.equal(c.count, 0, 'no timer left behind');
  d.push('c'); c.advance(150); assert.deepEqual(out[1], ['c']);
});

test('createDebouncer: a never-ending storm still flushes every maxWait', () => {
  const c = fakeClock(); const out = [];
  const d = createDebouncer((b) => out.push(b.length), { wait: 150, maxWait: 1000, ...c });
  for (let i = 0; i < 30; i++) { d.push(i); c.advance(100); } // a change every 100 ms for 3 s
  c.advance(200);
  assert.ok(out.length >= 3 && out.length <= 4, `flushed ${out.length} times`);
  assert.equal(out.reduce((a, b) => a + b, 0), 30, 'no change lost');
});

test('createDebouncer: cancel and flushNow', () => {
  const c = fakeClock(); const out = [];
  const d = createDebouncer((b) => out.push(b), { ...c });
  d.push(1); d.cancel(); c.advance(5000); assert.deepEqual(out, []);
  d.push(2); assert.equal(d.pending, 1); d.flushNow(); assert.deepEqual(out, [[2]]);
  d.flushNow(); assert.equal(out.length, 1, 'empty batches are not flushed');
});

test('onChildExit: restart only when asked; a crash waits for the next change', () => {
  assert.equal(onChildExit({ expected: true, shuttingDown: false }), 'start');
  assert.equal(onChildExit({ expected: false, shuttingDown: false }), 'wait-for-change');
  assert.equal(onChildExit({ expected: true, shuttingDown: true }), 'exit');
  assert.equal(onChildExit({ expected: false, shuttingDown: true }), 'exit');
});

test('assetAction and reloadAllowed', () => {
  assert.equal(assetAction(null, { css: 'a', js: 'b' }), 'none', 'first snapshot');
  assert.equal(assetAction({ css: 'a', js: 'b' }, { css: 'a', js: 'b' }), 'none');
  assert.equal(assetAction({ css: 'a', js: 'b' }, { css: 'x', js: 'b' }), 'css');
  assert.equal(assetAction({ css: 'a', js: 'b' }, { css: 'x', js: 'y' }), 'reload');
  assert.equal(reloadAllowed(0, 1000), true);
  assert.equal(reloadAllowed(1000, 2500, 2000), false);
  assert.equal(reloadAllowed(1000, 3000, 2000), true);
});

test('UI state round trip keeps only UI choices and expires', () => {
  const ui = { focus: 'sess-1', guide: true, closedGroups: ['g:Build'], expandedAgents: ['a1'], showAllDone: [''], expanded: [3, 7], allExpanded: false, scroll: 120, city: { x: 40, y: -12.5, w: 480, mode: 'manual' } };
  const raw = encodeUiState(ui, 1000);
  assert.deepEqual(decodeUiState(raw, 2000), ui);
  assert.equal(decodeUiState(raw, 1000 + 31000), null, 'too old');
  assert.equal(decodeUiState('nope', 1000), null);
  assert.equal(decodeUiState(null, 1000), null);
  const bad = decodeUiState(JSON.stringify({ v: 1, at: 1000, focus: 5, closedGroups: [1, 'x'], expanded: ['1', 2], scroll: -4 }), 1000);
  assert.deepEqual(bad, { focus: 'auto', guide: false, closedGroups: ['x'], expandedAgents: [], showAllDone: [], expanded: [2], allExpanded: false, scroll: 0, city: null });
  // city camera: numbers only, sane sizes, unknown modes fall back to auto
  const cv = (city) => decodeUiState(JSON.stringify({ v: 1, at: 1000, city }), 1000).city;
  assert.equal(cv({ x: 1, y: 2, w: 0 }), null);
  assert.equal(cv({ x: '1', y: 2, w: 300 }), null);
  assert.equal(cv({ x: 1, y: 2, w: 1e9 }), null);
  assert.deepEqual(cv({ x: 1, y: 2, w: 300, mode: 'follow' }), { x: 1, y: 2, w: 300, mode: 'auto' });
});

test('dev mode knows the City theme files: browser modules reload, lib/city.mjs restarts + reloads', () => {
  assert.deepEqual(classifyChange('public/city.js'), { server: false, browser: 'js' });
  assert.deepEqual(classifyChange('public/city-art.js'), { server: false, browser: 'js' });
  assert.deepEqual(classifyChange('public/thoughts.js'), { server: false, browser: 'js' });
  assert.deepEqual(classifyChange('lib/city.mjs'), { server: true, browser: 'js' });
  assert.ok(SHARED_LIB.has('lib/city.mjs'));
  // the world model is shared with the browser; repo detection, cross-session and the thought log are server-only
  assert.deepEqual(classifyChange('lib/world.mjs'), { server: true, browser: 'js' });
  assert.ok(SHARED_LIB.has('lib/world.mjs'));
  for (const f of ['lib/repos.mjs', 'lib/xsession.mjs', 'lib/thoughts.mjs']) {
    assert.deepEqual(classifyChange(f), { server: true, browser: null }, f);
    assert.ok(!SHARED_LIB.has(f), f);
  }
  // the asset version (what tells open pages to reload) changes with the city files too
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-city-'));
  try {
    fs.mkdirSync(path.join(tmp, 'public')); fs.mkdirSync(path.join(tmp, 'lib'));
    fs.writeFileSync(path.join(tmp, 'public', 'city.js'), 'a');
    fs.writeFileSync(path.join(tmp, 'lib', 'city.mjs'), 'a');
    const v0 = assetVersions(tmp);
    fs.writeFileSync(path.join(tmp, 'public', 'city.js'), 'b');
    const v1 = assetVersions(tmp);
    assert.notEqual(v1.js, v0.js, 'public/city.js');
    fs.writeFileSync(path.join(tmp, 'lib', 'city.mjs'), 'b');
    assert.notEqual(assetVersions(tmp).js, v1.js, 'lib/city.mjs');
    assert.equal(assetVersions(tmp).css, v0.css);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('keepStale: only a restarted, empty server keeps the last lab on screen', () => {
  assert.equal(keepStale({ prevBoot: 'a', nextBoot: 'b', prevSessions: 2, nextSessions: 0 }), true);
  assert.equal(keepStale({ prevBoot: 'a', nextBoot: 'a', prevSessions: 2, nextSessions: 0 }), false, 'same server (network blip)');
  assert.equal(keepStale({ prevBoot: 'a', nextBoot: 'b', prevSessions: 2, nextSessions: 1 }), false, 'server rebuilt something');
  assert.equal(keepStale({ prevBoot: 'a', nextBoot: 'b', prevSessions: 0, nextSessions: 0 }), false);
  assert.equal(keepStale({ prevBoot: null, nextBoot: 'b', prevSessions: 0, nextSessions: 0 }), false, 'first load');
});

test('keepStale: while rebuilding, a reconnect to the same (still empty) server keeps the stale lab', () => {
  // restart: a → b, empty → stale lab on screen (prevSessions = the stale lab)
  assert.equal(keepStale({ prevBoot: 'a', nextBoot: 'b', prevSessions: 3, nextSessions: 0, stale: false }), true);
  // wifi drop, EventSource reconnects to b: still no session → keep showing the stale lab
  assert.equal(keepStale({ prevBoot: 'b', nextBoot: 'b', prevSessions: 3, nextSessions: 0, stale: true }), true);
  // another restart while rebuilding
  assert.equal(keepStale({ prevBoot: 'b', nextBoot: 'c', prevSessions: 3, nextSessions: 0, stale: true }), true);
  // the server has seen a session: adopt it
  assert.equal(keepStale({ prevBoot: 'b', nextBoot: 'b', prevSessions: 3, nextSessions: 1, stale: true }), false);
  // not rebuilding: a same-boot reconnect adopts as before
  assert.equal(keepStale({ prevBoot: 'b', nextBoot: 'b', prevSessions: 3, nextSessions: 0, stale: false }), false);
});

test('keepOpen: a broken stream is opened again soon, a dead one when somebody looks', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  let opened = 0, closed = 0;
  const wait = (ms) => t.mock.timers.tick(ms), since = (f) => { const n = opened; f(); return opened - n; };
  const stream = keepOpen(() => { opened++; return { close() { closed++; } }; });
  assert.equal(since(() => stream.look()), 1, 'the first one');
  assert.equal(since(() => stream.look()), 0, 'pageshow comes right after it');
  assert.equal(since(() => { wait(4000); stream.check(); }), 0);
  assert.equal(since(() => { wait(1); stream.check(); }), 1, 'no answer');

  // it breaks: tries follow each other, further and further apart
  const waits = [];
  for (let i = 0; i < 6; i++) {
    stream.failed(); stream.failed();
    let ms = 0;
    for (const n = opened; opened === n; ms += 50) wait(50);
    waits.push(ms);
  }
  assert.deepEqual(waits, [250, 500, 1000, 2000, 2000, 2000]);
  stream.failed();
  assert.equal(since(() => stream.look()), 1, 'nobody waits for a try in front of the page');
  assert.equal(since(() => wait(5000)), 0, 'and it does not come twice');

  // a healthy one stays, for as long as its next sign of life may take
  stream.heard(Infinity);
  assert.equal(since(() => { wait(3_600_000); stream.check(); }), 0, 'a server without machine samples');
  stream.heard(8000);
  assert.equal(since(() => { for (let i = 0; i < 60; i++) { wait(1000); stream.heard(); stream.check(); stream.look(); } }), 0);
  assert.equal(since(() => { wait(8001); stream.check(); }), 1, 'samples stopped');
  stream.heard(8000); wait(3000);
  assert.equal(since(() => stream.look()), 1, 'back after a while: the samples of the last seconds are missing');
  assert.ok(closed >= opened - 1, 'never two at once');
});

test('server: --dev flag, boot id, handoff → restore keeps workflow sub-agents and phases', async () => {
  assert.equal(parseArgs(['--dev']).dev, true);
  assert.equal(parseArgs([]).dev, false);
  const a = createLabServer({ port: 0, projectsRoot: ROOT });
  const t = Date.now();
  a.publish([
    { ts: t, sid: 's1', aid: 'main', type: 'session' },
    { ts: t, sid: 's1', aid: 'ag1', type: 'agent_start', label: 'impl:A2', agentType: 'general-purpose', phase: 'Build', batch: 'wf1' },
    { ts: t, sid: 's1', aid: 'ag2', type: 'agent_start', label: 'review:A2', agentType: 'general-purpose', phase: 'Review', batch: 'wf1' },
  ]);
  a.transcripts.set('s1', path.join(ROOT, 'x.jsonl'));
  const h = JSON.parse(JSON.stringify(a.handoff())); // crosses IPC as JSON
  const b = createLabServer({ port: 0, projectsRoot: ROOT });
  assert.notEqual(a.boot, b.boot);
  assert.equal(b.restore(h), true);
  assert.deepEqual(Object.keys(b.state.sessions.s1.agents).sort(), ['ag1', 'ag2', 'main']);
  assert.equal(b.state.sessions.s1.agents.ag1.phase, 'Build');
  assert.equal(b.state.sessions.s1.agents.ag2.label, 'review:A2');
  assert.equal(b.state.sessions.s1.agents.ag2.phase, 'Review');
  assert.equal(b.state.sessions.s1.agents.ag2.batch, 'wf1');
  assert.equal(b.transcripts.get('s1'), path.join(ROOT, 'x.jsonl'));
  assert.equal(b.restore(null), false);
  assert.equal(b.restore({ state: { sessions: {} } }), false, 'malformed handoff');
  const c = createLabServer({ port: 0, projectsRoot: path.join(ROOT, 'lib') });
  c.restore(h);
  assert.equal(c.transcripts.size, 0, 'transcript paths outside the projects root are dropped');
  const { port } = await b.listen();
  const st = await fetch(`http://127.0.0.1:${port}/api/state`).then((x) => x.json());
  assert.equal(st.boot, b.boot); assert.equal(st.dev, false); assert.equal(st.assets, null);
  assert.ok(st.state.sessions.s1);
  const lib = await fetch(`http://127.0.0.1:${port}/lib/live.mjs`);
  assert.equal(lib.status, 200, 'live.mjs is served to the browser');
  assert.equal(b.assetsChanged(), null, 'no asset events outside dev mode');
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('server dev mode: asset versions in the snapshot', async () => {
  const v = assetVersions();
  assert.match(v.css, /^[0-9a-f]{12}$/); assert.match(v.js, /^[0-9a-f]{12}$/);
  assert.deepEqual(assetVersions(), v, 'stable while nothing changes');
  const lab = createLabServer({ port: 0, projectsRoot: ROOT, dev: true });
  const { port } = await lab.listen();
  const st = await fetch(`http://127.0.0.1:${port}/api/state`).then((x) => x.json());
  assert.equal(st.dev, true); assert.deepEqual(st.assets, v);
  assert.deepEqual(lab.assetsChanged(), v, 'unchanged files: same versions, nothing sent');
  await lab.close();
});

// ---------------------------------------------------------------- dev restart in tail / demo mode
const L = (o) => JSON.stringify(o);
const usage = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 90, output_tokens: 42 };
const toolLine = (id, name, input) => L({ type: 'assistant', message: { id: 'm' + id, role: 'assistant', usage, content: [{ type: 'tool_use', id: 't' + id, name, input } ] } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function metrics(lab) {
  const out = { feed: lab.state.feed.length, seq: lab.state.seq, sessions: {} };
  for (const s of Object.values(lab.state.sessions)) {
    out.sessions[s.id] = { add: s.status.add, del: s.status.del, agents: {} };
    for (const a of Object.values(s.agents)) out.sessions[s.id].agents[a.id] = { tools: a.toolTotal, out: a.tokens.out, phase: a.phase || '', label: a.label || '', status: a.status };
  }
  return out;
}

test('dev restart in tail mode: restored state is not double-counted, the new tailer carries on from the old positions', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-dev-'));
  const labs = [];
  const make = (o) => { const l = createLabServer(o); labs.push(l); return l; };
  t.after(async () => { await Promise.all(labs.map((l) => l.close())); fs.rmSync(root, { recursive: true, force: true }); }); // even when an assert fails
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj);
  const main = path.join(proj, 'sess1.jsonl');
  const lines = [L({ type: 'user', cwd: '/home/u/demo-app', message: { role: 'user', content: 'go' } })];
  for (let i = 0; i < 40; i++) lines.push(i % 2 ? toolLine(i, 'Bash', { command: 'npm test' }) : toolLine(i, 'Edit', { file_path: 'a.ts', old_string: 'a\nb', new_string: 'a\nb\nc' }));
  // the last line is still being written when the server restarts (no newline yet)
  const partial = toolLine(99, 'Grep', { pattern: 'x' });
  fs.writeFileSync(main, lines.join('\n') + '\n' + partial.slice(0, 30));
  const wf = path.join(proj, 'sess1', 'subagents', 'workflows', 'wf_run1');
  fs.mkdirSync(wf, { recursive: true });
  fs.writeFileSync(path.join(wf, 'agent-w1.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', description: 'impl:A2', workflowPhase: 'Build', inWorkflowRun: true }));
  fs.writeFileSync(path.join(wf, 'agent-w1.jsonl'), toolLine(200, 'Edit', { file_path: 'b.ts' }) + '\n');
  fs.writeFileSync(path.join(wf, 'journal.jsonl'), L({ type: 'started', agentId: 'w1', label: 'impl:A2', phase: 'Build' }) + '\n');

  const opts = { port: 0, tail: true, dev: true, project: null, projectsRoot: root, tailerOpts: { pollMs: 30 } };
  const a = make(opts);
  assert.equal(a.startSources(), 'proj');
  const before = metrics(a);
  assert.equal(before.sessions.sess1.agents.main.tools, 40, 'backlog read once');
  assert.equal(before.sessions.sess1.agents.w1.phase, 'Build');
  const h = JSON.parse(JSON.stringify(a.handoff())); // crosses IPC as JSON
  await a.close();
  assert.equal(h.tail.project, 'proj');

  const b = make(opts);
  assert.equal(b.restore(h), true);
  b.startSources();
  assert.deepEqual(metrics(b), before, 'restart: same tools, +/- lines, tokens, feed');
  await wait(200);
  assert.deepEqual(metrics(b), before, 'and no backlog arrives later either');

  // lines written after the handoff are read exactly once: the partial line, a new tool, a workflow sub-agent tool, a new agent
  fs.appendFileSync(main, partial.slice(30) + '\n' + toolLine(100, 'Bash', { command: 'ls' }) + '\n');
  fs.appendFileSync(path.join(wf, 'agent-w1.jsonl'), toolLine(201, 'Read', { file_path: 'c.ts' }) + '\n');
  fs.writeFileSync(path.join(wf, 'agent-w2.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', description: 'review:A2', workflowPhase: 'Review', inWorkflowRun: true }));
  fs.writeFileSync(path.join(wf, 'agent-w2.jsonl'), toolLine(300, 'Grep', { pattern: 'y' }) + '\n');
  await wait(400);
  const after = metrics(b);
  assert.equal(after.sessions.sess1.agents.main.tools, 42);
  assert.equal(after.sessions.sess1.agents.w1.tools, 2);
  assert.equal(after.sessions.sess1.agents.w2.tools, 1);
  assert.deepEqual([after.sessions.sess1.agents.w2.label, after.sessions.sess1.agents.w2.phase], ['review:A2', 'Review']);
  assert.equal(b.state.sessions.sess1.agents.main.tools.Grep, 1, 'the half-written line is not lost and not doubled');

  // a second restart carries on just the same
  const h2 = JSON.parse(JSON.stringify(b.handoff()));
  await b.close();
  const c = make(opts);
  assert.equal(c.restore(h2), true);
  c.startSources();
  await wait(200);
  assert.deepEqual(metrics(c), after);
});

test('dev restart: no restore without tail positions in tail mode, none in demo mode', async () => {
  const hooksOnly = createLabServer({ port: 0, projectsRoot: ROOT });
  hooksOnly.publish([{ ts: Date.now(), sid: 's1', aid: 'main', type: 'session' }]);
  const h = JSON.parse(JSON.stringify(hooksOnly.handoff()));
  assert.equal(h.tail, null);
  const tail = createLabServer({ port: 0, projectsRoot: ROOT, tail: true, dev: true });
  assert.equal(tail.restore(h), false, 'the tailer rebuilds from the backlog instead');
  assert.equal(tail.restore({ ...h, tail: { project: '../etc', pos: {} } }), false, 'project must be a plain folder name');
  assert.deepEqual(tail.state.sessions, {});
  const demo = createLabServer({ port: 0, projectsRoot: ROOT, demo: 'default', dev: true });
  assert.equal(demo.restore(h), false, 'the demo replays its scenario: restoring would run it twice');
  assert.deepEqual(demo.state.sessions, {});
  await Promise.all([hooksOnly.close(), tail.close(), demo.close()]);
});
