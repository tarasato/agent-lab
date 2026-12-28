// Several Claude Code profiles (CLAUDE_CONFIG_DIR): ~/.claude and ~/.claude-<name> beside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSessions, projectsRoots, rootFor, startFolder } from '../lib/transcript.mjs';
import { createLabServer } from '../server.mjs';

const line = (sid) => JSON.stringify({ type: 'assistant', sessionId: sid, cwd: '/home/u/app', gitBranch: 'main', timestamp: new Date().toISOString(), message: { model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 5 }, content: [] } }) + '\n';

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-profiles-'));
  for (const [dir, sid] of [['.claude', 'one'], ['.claude-work', 'two'], ['.other', 'three']]) {
    const d = path.join(h, dir, 'projects', '-home-u-app');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, sid + '.jsonl'), line(sid));
  }
  fs.mkdirSync(path.join(h, '.claude-empty'));
  return h;
}

test('the projects folders of all profiles, only beside a standard root', () => {
  const h = home(), root = path.join(h, '.claude', 'projects'), work = path.join(h, '.claude-work', 'projects');
  assert.deepEqual(projectsRoots(root), [root, work]);
  assert.deepEqual(projectsRoots(path.join(h, '.other', 'projects')), [path.join(h, '.other', 'projects')]);
  assert.equal(rootFor(path.join(work, 'p', 'x.jsonl'), root), work);
  assert.equal(rootFor(path.join(h, '.other', 'projects', 'x.jsonl'), root), root);
  assert.equal(rootFor(path.join(h, '.claude-work', 'x.jsonl'), root), root);
  assert.equal(rootFor(path.join(work, 'x.jsonl'), h), h, 'a root of another shape stands alone');
  fs.rmSync(h, { recursive: true, force: true });
});

test('sessions of every profile are rebuilt at the start, other folders are left alone', async (t) => {
  const h = home();
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, quiet: true, projectsRoot: path.join(h, '.claude', 'projects') });
  await lab.listen();
  t.after(async () => { await lab.close(); fs.rmSync(h, { recursive: true, force: true }); });
  lab.backfill();
  assert.deepEqual(Object.keys(lab.state.sessions).sort(), ['one', 'two']);
  assert.equal(lab.state.sessions.two.status.model, 'claude-opus-5-5');
});

test('a session keeps the name of the folder it was started in', async (t) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-start-'));
  const d = path.join(h, '.claude', 'projects', '-home-u-my-app'), f = path.join(d, 's1.jsonl');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(f, '{"type":"summary"}\n' + line('s1').replace('/home/u/app', '/home/u/my-app') + line('s1').replace('/home/u/app', '/home/u/my-app/web'));
  assert.equal(startFolder(f), 'my-app');
  assert.equal(startFolder(path.join(d, 'none.jsonl')), '');
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, quiet: true, projectsRoot: path.join(h, '.claude', 'projects') });
  await lab.listen();
  t.after(async () => { await lab.close(); fs.rmSync(h, { recursive: true, force: true }); });
  lab.backfill();
  assert.equal(lab.state.sessions.s1.label, 'my-app');
});

test('a restart does not bring back a session that was closed', async (t) => {
  const h = home(), root = path.join(h, '.claude', 'projects'), open = path.join(h, '.claude', 'sessions');
  fs.writeFileSync(path.join(root, '-home-u-app', 'closed.jsonl'), line('closed'));
  assert.equal(openSessions(root), null, 'an older Claude Code keeps no list');
  fs.mkdirSync(open);
  fs.writeFileSync(path.join(open, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'one' }));
  fs.writeFileSync(path.join(open, `${process.pid}.abc.key`), 'x');
  assert.deepEqual([...openSessions(root)], ['one']);
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, quiet: true, projectsRoot: root });
  await lab.listen();
  t.after(async () => { await lab.close(); fs.rmSync(h, { recursive: true, force: true }); });
  lab.backfill();
  assert.deepEqual(Object.keys(lab.state.sessions).sort(), ['one', 'two']);
});
