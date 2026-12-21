import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRepoResolver, toolPaths, leadingCd, readHead, HEAD_RESTAT_MS, MISS_TTL_MS } from '../lib/repos.mjs';
import { sanitizeEvent, normalizeHook } from '../lib/mapping.mjs';
import { parseJsonl } from '../lib/transcript.mjs';
import { createLabServer } from '../server.mjs';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

/** tmp tree: main (plain .git dir) with a submodule (gitdir: ../.git/modules/x), a worktree and a detached checkout. */
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lab-repos-')));
  const w = (p, txt) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), txt); };
  w('main/.git/HEAD', 'ref: refs/heads/feat/world\n');
  w('main/src/deep/a.js', 'x');
  w('main/.git/modules/x/HEAD', 'ref: refs/heads/version-7\n');
  w('main/x/.git', 'gitdir: ../.git/modules/x\n');
  w('main/x/lib/b.js', 'x');
  w('main/.git/worktrees/wt1/HEAD', 'ref: refs/heads/fix/bug\n');
  w('wt1/.git', `gitdir: ${path.join(root, 'main/.git/worktrees/wt1')}\n`);
  w('wt1/c.js', 'x');
  w('det/.git/HEAD', SHA + '\n');
  w('plain/file.txt', 'x');
  return root;
}
const key = (p) => crypto.createHash('sha1').update(p).digest('hex').slice(0, 12);

test('repoOf: plain .git dir, submodule, worktree, detached HEAD; nothing absolute leaves', () => {
  const root = fixture();
  const { repoOf } = createRepoResolver();
  const m = repoOf(path.join(root, 'main/src/deep/a.js'));
  assert.deepEqual(m, { key: key(path.join(root, 'main')), name: 'main', branch: 'feat/world', kind: 'repo' });
  assert.deepEqual(repoOf(path.join(root, 'main')), m); // the root dir itself
  assert.deepEqual(repoOf(path.join(root, 'main/x/lib/b.js')), { key: key(path.join(root, 'main/x')), name: 'x', branch: 'version-7', kind: 'submodule' });
  assert.deepEqual(repoOf(path.join(root, 'wt1/c.js')), { key: key(path.join(root, 'wt1')), name: 'wt1', branch: 'fix/bug', kind: 'worktree' });
  assert.deepEqual(repoOf(path.join(root, 'det')), { key: key(path.join(root, 'det')), name: 'det', branch: SHA.slice(0, 7), kind: 'repo' });
  assert.equal(readHead(path.join(root, 'det/.git')), 'a1b2c3d');
  // a submodule inside a linked worktree, and a worktree of a submodule
  const w = (p, txt) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), txt); };
  w('main/.git/worktrees/wt1/modules/y/HEAD', 'ref: refs/heads/version-9\n');
  w('wt1/y/.git', 'gitdir: ../../main/.git/worktrees/wt1/modules/y\n');
  w('wt1/y/z.js', 'x');
  w('main/.git/modules/x/worktrees/xw/HEAD', 'ref: refs/heads/fix/x\n');
  w('xw/.git', `gitdir: ${path.join(root, 'main/.git/modules/x/worktrees/xw')}\n`);
  assert.equal(repoOf(path.join(root, 'wt1/y/z.js')).kind, 'submodule');
  assert.equal(repoOf(path.join(root, 'wt1/y/z.js')).branch, 'version-9');
  assert.equal(repoOf(path.join(root, 'xw')).kind, 'worktree');
  // a file about to be written: its folder counts
  assert.equal(repoOf(path.join(root, 'main/src/new-file.js')).name, 'main');
  assert.equal(repoOf('relative/path.js'), null);
  for (const r of [m, repoOf(path.join(root, 'wt1/c.js'))]) assert.ok(!JSON.stringify(r).includes(root));
});

test('repoOf caches: dir → root LRU, HEAD re-stat only after 5 s, misses cached 30 s', () => {
  const root = fixture();
  let t = 1_000_000;
  const R = createRepoResolver({ now: () => t });
  const f = path.join(root, 'main/src/deep/a.js');
  assert.equal(R.repoOf(f).branch, 'feat/world');
  const walks = R.stats.walks, reads = R.stats.headReads;
  assert.equal(R.repoOf(f).branch, 'feat/world');
  assert.equal(R.repoOf(path.join(root, 'main/src')).branch, 'feat/world'); // walked-through dir: cached
  assert.equal(R.stats.walks, walks, 'cache hit: no walk');
  assert.equal(R.stats.headReads, reads, 'cache hit: no HEAD read');

  // checkout: HEAD changes; within 5 s the cached branch stays, after 5 s it is re-read
  const head = path.join(root, 'main/.git/HEAD');
  fs.writeFileSync(head, 'ref: refs/heads/other\n');
  const later = new Date(Date.now() + 10_000); fs.utimesSync(head, later, later);
  t += HEAD_RESTAT_MS - 1;
  assert.equal(R.repoOf(f).branch, 'feat/world');
  t += 2;
  assert.equal(R.repoOf(f).branch, 'other');
  assert.equal(R.stats.headReads, reads + 1);
  t += HEAD_RESTAT_MS + 1; // re-stat, mtime unchanged: no re-read
  R.repoOf(f);
  assert.equal(R.stats.headReads, reads + 1);

  // a missing path → null, cached 30 s (even once it appears)
  const gone = path.join(root, 'nowhere/deeper/z.js');
  assert.equal(R.repoOf(gone), null);
  fs.mkdirSync(path.join(root, 'nowhere/deeper'), { recursive: true });
  fs.mkdirSync(path.join(root, 'nowhere/.git'));
  fs.writeFileSync(path.join(root, 'nowhere/.git/HEAD'), 'ref: refs/heads/late\n');
  t += MISS_TTL_MS - 1;
  assert.equal(R.repoOf(gone), null);
  t += 2;
  assert.equal(R.repoOf(gone).branch, 'late');

  // outside any repo → null
  assert.equal(R.repoOf(path.join(root, 'plain/file.txt')), null);
  assert.ok(R.sizes().dirs <= 2000);
});

test('toolPaths: file / notebook / glob / grep paths, a leading cd, the cwd last, ≤3, absolute only', () => {
  assert.deepEqual(toolPaths('Read', { file_path: '/r/a.js' }, '/cwd'), ['/r/a.js', '/cwd']);
  assert.deepEqual(toolPaths('NotebookEdit', { notebook_path: '/r/n.ipynb' }, '/cwd'), ['/r/n.ipynb', '/cwd']);
  assert.deepEqual(toolPaths('Grep', { pattern: 'x', path: '/r/src' }, '/cwd'), ['/r/src', '/cwd']);
  assert.deepEqual(toolPaths('Glob', { pattern: '*.js', path: 'rel' }, '/cwd'), ['/cwd']);
  assert.deepEqual(toolPaths('Bash', { command: 'cd /r/sub && npm test' }, '/cwd'), ['/r/sub', '/cwd']);
  assert.deepEqual(toolPaths('Bash', { command: 'npm test && cd /r/sub' }, '/cwd'), ['/cwd']);
  assert.deepEqual(toolPaths('Write', { file_path: '/cwd' }, '/cwd'), ['/cwd']);
  assert.deepEqual(toolPaths('Agent', { prompt: '/etc/passwd' }, ''), []);
  assert.equal(leadingCd('cd "/a b/c"; ls'), '/a b/c');
  assert.equal(leadingCd("  cd '/x'"), '/x');
  assert.equal(leadingCd('cd rel && ls'), '');
  assert.ok(toolPaths('Edit', { file_path: '/a' }, '/b').length <= 3);
});

test('sanitizeEvent: repo events keep key/name/branch/kind only; paths/_paths are stripped', () => {
  const r = sanitizeEvent({ type: 'repo', sid: 's', aid: 'main', ts: 1, repo: { key: 'abc123def456', name: 'x'.repeat(80), branch: 'b'.repeat(90), kind: 'worktree', root: '/secret/root' }, home: true, paths: ['/secret'], _paths: ['/secret'] });
  assert.equal(r.repo.key, 'abc123def456');
  assert.ok(r.repo.name.length <= 40 && r.repo.branch.length <= 60);
  assert.equal(r.repo.kind, 'worktree');
  assert.equal(r.home, true);
  assert.ok(!JSON.stringify(r).includes('/secret'));
  assert.equal(sanitizeEvent({ type: 'repo', sid: 's', repo: { key: '../x', name: 'n', kind: 'repo' } }), null);
  assert.equal(sanitizeEvent({ type: 'repo', sid: 's', repo: { key: 'k', name: 'n', kind: 'evil' } }), null);
  const t = sanitizeEvent({ type: 'tool_start', sid: 's', tool: 'Read', paths: ['/secret/a'], _paths: ['/secret/a'], repo: { key: 'k', name: 'n', kind: 'repo' } });
  assert.ok(!('paths' in t) && !('_paths' in t) && !('repo' in t));
});

test('parser attaches _paths to tool_start (and the head prompt); sanitize drops them', () => {
  const lines = [
    { type: 'user', cwd: '/home/u/proj', message: { role: 'user', content: 'hi' } },
    { type: 'assistant', cwd: '/home/u/proj', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/home/u/other/a.js', old_string: 'a', new_string: 'b' } }] } },
  ].map((j) => JSON.stringify(j)).join('\n');
  const evs = parseJsonl(lines, { sid: 's', aid: 'main' });
  const p = evs.find((e) => e.type === 'prompt');
  const ts = evs.find((e) => e.type === 'tool_start');
  assert.deepEqual(p._paths, ['/home/u/proj']);
  assert.deepEqual(ts._paths, ['/home/u/other/a.js', '/home/u/proj']);
  assert.ok(!JSON.stringify(sanitizeEvent(ts)).includes('/home/u'));
  assert.equal(sanitizeEvent(ts).cwd, 'proj'); // basename only, as before
  // hook events never carry paths either (the hook script sends them beside the events)
  const [h] = normalizeHook({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/home/u/proj', tool_name: 'Read', tool_input: { file_path: '/home/u/proj/a.js' } });
  assert.ok(!('_paths' in h) && !('paths' in h));
});

test('server: hook paths → repo events (home first, agent repo), throttled per agent, no absolute path broadcast', async () => {
  const root = fixture();
  let t = 5_000_000;
  const lab = createLabServer({ port: 0, projectsRoot: root, sysmon: false, backfill: false, now: () => t, repoResolver: createRepoResolver({ now: () => t }) });
  const { port } = await lab.listen();
  const seen = [];
  const sse = await fetch(`http://127.0.0.1:${port}/stream`);
  const reader = sse.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const pump = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value); } })().catch(() => {});
  const post = (body) => fetch(`http://127.0.0.1:${port}/hook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const main = path.join(root, 'main');
    await post({ events: [{ ts: 1, sid: 'S1', aid: 'main', type: 'prompt', _paths: ['/evil/injected'] }], paths: [main] });
    let s = lab.state.sessions.S1;
    assert.equal(s.homeRepo, key(main));
    assert.equal(s.agents.main.repo, key(main));
    assert.deepEqual(s.repos[key(main)], { name: 'main', branch: 'feat/world', kind: 'repo', at: 1, first: 1 });
    // the head edits a file in the submodule: agent repo changes, home stays
    t += 600;
    await post({ events: [{ ts: 2, sid: 'S1', aid: 'main', type: 'tool_start', tool: 'Edit' }], paths: [path.join(root, 'main/x/lib/b.js'), main] });
    s = lab.state.sessions.S1;
    assert.equal(s.homeRepo, key(main));
    assert.equal(s.agents.main.repo, key(path.join(root, 'main/x')));
    // within 500 ms: not resolved again
    t += 100;
    await post({ events: [{ ts: 3, sid: 'S1', aid: 'main', type: 'tool_start', tool: 'Read' }], paths: [path.join(root, 'wt1/c.js'), main] });
    assert.equal(lab.state.sessions.S1.agents.main.repo, key(path.join(root, 'main/x')));
    // a sub-agent in the worktree (its own throttle)
    await post({ events: [{ ts: 4, sid: 'S1', aid: 'a1', type: 'tool_start', tool: 'Read' }], paths: [path.join(root, 'wt1/c.js'), main] });
    assert.equal(lab.state.sessions.S1.agents.a1.repo, key(path.join(root, 'wt1')));
    assert.equal(Object.keys(lab.state.sessions.S1.repos).length, 3);
    // same repo again later: no new repo event
    t += 600;
    await new Promise((r) => setTimeout(r, 50)); // let the stream catch up
    const before = (buf.match(/"type":"repo"/g) || []).length;
    await post({ events: [{ ts: 5, sid: 'S1', aid: 'a1', type: 'tool_start', tool: 'Read' }], paths: [path.join(root, 'wt1/c.js')] });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((buf.match(/"type":"repo"/g) || []).length, before);
    assert.ok(before >= 4);
    assert.ok(!buf.includes(root), 'no absolute path on the stream');
    assert.ok(!buf.includes('/evil'));
    assert.ok(!JSON.stringify(lab.state).includes(root), 'no absolute path in the state');
    seen.push(buf);
  } finally {
    reader.cancel().catch(() => {});
    await pump;
    await lab.close();
  }
});

test('server: a call with no path of its own (cwd only) does not walk the agent out of its repo', async () => {
  const root = fixture();
  let t = 5_000_000;
  const lab = createLabServer({ port: 0, projectsRoot: root, sysmon: false, backfill: false, now: () => t, repoResolver: createRepoResolver({ now: () => t }) });
  const main = path.join(root, 'main');
  const sub = key(path.join(root, 'main/x'));
  const ev = (ts, aid, tool) => ({ ts, sid: 'S1', aid, type: 'tool_start', tool, toolUseId: 'tu' + ts });
  try {
    lab.publish([{ ...ev(1, 'main', 'Read'), _paths: [main] }]);
    // first call of a sub-agent with no path: the cwd places it
    t += 600; lab.publish([{ ...ev(2, 'a1', 'TodoWrite'), _paths: [main] }]);
    assert.equal(lab.state.sessions.S1.agents.a1.repo, key(main));
    t += 600; lab.publish([{ ...ev(3, 'a1', 'Edit'), _paths: [path.join(root, 'main/x/lib/b.js'), main] }]);
    assert.equal(lab.state.sessions.S1.agents.a1.repo, sub);
    // relative Bash / TodoWrite / SendMessage: only the cwd — the agent stays in the submodule
    for (const [i, tool] of [[4, 'Bash'], [5, 'TodoWrite'], [6, 'SendMessage']]) {
      t += 600; lab.publish([{ ...ev(i, 'a1', tool), _paths: [main] }]);
      assert.equal(lab.state.sessions.S1.agents.a1.repo, sub, tool);
    }
    // the head too; its home stays the cwd
    t += 600; lab.publish([{ ...ev(7, 'main', 'Edit'), _paths: [path.join(root, 'main/x/lib/b.js'), main] }]);
    t += 600; lab.publish([{ ...ev(8, 'main', 'Bash'), _paths: [main] }]);
    assert.equal(lab.state.sessions.S1.agents.main.repo, sub);
    assert.equal(lab.state.sessions.S1.homeRepo, key(main));
    // an explicit path in the home repo brings it back
    t += 600; lab.publish([{ ...ev(9, 'a1', 'Read'), _paths: [path.join(root, 'main/src/deep/a.js'), main] }]);
    assert.equal(lab.state.sessions.S1.agents.a1.repo, key(main));
  } finally { await lab.close(); }
});

test('hook script sends ≤3 absolute paths in the POST body, not in the events', async () => {
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  let got = null;
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got = JSON.parse(b); res.writeHead(204); res.end(); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const hook = fileURLToPath(new URL('../hooks/agent-lab-hook.mjs', import.meta.url));
  await new Promise((resolve) => {
    const p = spawn(process.execPath, [hook], { env: { ...process.env, AGENT_LAB_PORT: String(port) } });
    p.on('exit', resolve);
    p.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'S', cwd: '/home/u/proj', tool_name: 'Bash', tool_input: { command: 'cd /home/u/other && ls' }, tool_use_id: 't' }));
  });
  srv.close();
  assert.deepEqual(got.paths, ['/home/u/other', '/home/u/proj']);
  assert.ok(!JSON.stringify(got.events).includes('/home/u'));
});
