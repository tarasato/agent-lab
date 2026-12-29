// --pwd: the login page and nothing else until a browser gave the password (lib/login.mjs, server.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createLabServer, parseArgs } from '../server.mjs';
import { createLogin, TRIES, WINDOW_MS } from '../lib/login.mjs';

const call = (port, url, { method = 'GET', headers = {}, body = '' } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: url, method, headers }, (res) => {
    if (/event-stream/.test(res.headers['content-type'])) { res.destroy(); return resolve({ status: res.statusCode, headers: res.headers, text: '' }); }
    let text = ''; res.setEncoding('utf8'); res.on('data', (c) => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on('error', reject); req.end(body);
});

test('--pwd: nothing but the login page before the password, everything after it, hooks as before', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alab-login-'));
  const lab = createLabServer({ port: 0, projectsRoot: root, sys: false, backfill: false, repos: false, lan: true, lanAll: true, pwd: 'open ก=1' });
  await lab.listen();
  t.after(async () => { await lab.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const port = lab.server.address().port, login = (pwd) => call(port, '/login', { method: 'POST', body: `pwd=${pwd}\r\n` });
  const first = await call(port, '/');
  assert.equal(first.status, 401);
  assert.match(first.text, /data-login=""[\s\S]*type="password"/);
  for (const url of ['/stream', '/api/state', '/api/sounds', '/sounds/a/b.mp3', '/app.js', '/index.html', '/lib/state.mjs', '/api/job/a/b', '/api/agent/a/main/thoughts', '/login', '/nothing']) {
    const r = await call(port, url);
    assert.deepEqual([r.status, r.text], [401, ''], url);
  }
  assert.equal((await call(port, '/sounds/a/b.mp3', { method: 'PUT', body: 'x' })).status, 401);
  assert.equal((await call(port, '/hook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"events":[]}' })).status, 204);
  const no = await login('open');
  assert.deepEqual([no.status, no.headers['set-cookie'], /data-login="wrong"/.test(no.text)], [401, undefined, true]);
  const yes = await login('open ก=1'), set = yes.headers['set-cookie'][0];
  assert.deepEqual([yes.status, yes.headers.location], [303, '/']);
  assert.match(set, /^agentlab_[0-9a-f]{8}=[0-9a-f]{32}; Path=\/; HttpOnly; SameSite=Lax$/);
  const headers = { cookie: `x=1; ${set.split(';')[0]}` };
  for (const [url, code] of [['/', 200], ['/stream', 200], ['/api/state', 200], ['/app.js', 200], ['/login', 204]]) assert.equal((await call(port, url, { headers })).status, code, url);
  assert.equal((await call(port, '/api/job/a/b', { headers: { ...headers, host: 'lab.example' } })).status, 404, 'with --lan-all, by a name too');
  assert.equal((await call(port, '/', { headers: { cookie: headers.cookie.slice(0, -1) } })).status, 401);
  await assert.rejects(login('x'.repeat(2000)));
});

test('five wrong passwords in a minute, then that address waits; the others do not', () => {
  let now = 1000; const l = createLogin('right', { now: () => now }), other = createLogin('right');
  for (let i = 0; i < TRIES; i++) assert.equal(l.check('a', i ? 'pwd=wrong\r\n' : 'right'), 'wrong');
  assert.deepEqual([l.check('a', 'pwd=right\r\n'), l.check('b', 'pwd=right\r\n')], ['slow', 'ok']);
  now += WINDOW_MS;
  assert.equal(l.check('a', 'pwd=right\n'), 'ok');
  assert.notEqual(l.cookie.split('=')[0], other.cookie.split('=')[0], 'two labs on one host do not log each other out');
});

test('--pwd without a password does not start an open server', () => {
  const was = process.env.AGENT_LAB_PWD; delete process.env.AGENT_LAB_PWD;
  assert.deepEqual([parseArgs([]).pwd, parseArgs(['--pwd', 'a b']).pwd], [null, 'a b']);
  for (const argv of [['--pwd'], ['--pwd', ''], ['--pwd', '--lan']]) assert.throws(() => parseArgs(argv), /needs a password/);
  process.env.AGENT_LAB_PWD = 'from env';
  assert.deepEqual([parseArgs([]).pwd, parseArgs(['--pwd', 'x']).pwd], ['from env', 'x']);
  if (was === undefined) delete process.env.AGENT_LAB_PWD; else process.env.AGENT_LAB_PWD = was;
});
