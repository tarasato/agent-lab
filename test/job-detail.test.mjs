// The boxes of background jobs that open (public/job-detail.js) with a fake fetch and a tiny fake DOM, and who may read them.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLabServer } from '../server.mjs';

function el(tag) {
  const e = { tag, className: '', textContent: '', dataset: {}, kids: [], parentNode: null, isConnected: true, scrollTop: 0, clientHeight: 100, scrollHeight: 500, on: {},
    appendChild(k) { k.parentNode?.kids.splice(k.parentNode.kids.indexOf(k), 1); k.parentNode = e; k.scrollTop = 0; e.kids.push(k); return k; },
    addEventListener(t, f) { e.on[t] = f; },
    set innerHTML(_) { e.kids = []; } };
  return e;
}
const T = { jobs: { how: 'How', script: 'Script', output: 'Output', silent: 'no output yet', loading: 'Reading', local: 'only here', missing: 'gone', error: 'no answer' } };
const flush = async () => { for (let i = 0; i < 6; i++) await null; };

test('a box is read when it opens, follows a job that runs, and once more when it is over', async () => {
  globalThis.document = { createElement: el };
  const { createJobDetails } = await import('../public/job-detail.js');
  let clock = 1_000_000, answer = { status: 200, body: { tool: 'Bash', command: 'sh <b>.sh', cwd: '~/app', script: { name: '~/app/<b>.sh', text: 'draw' }, output: 'map 1' } };
  const asked = [], d = createJobDetails({ T, now: () => clock, fetch: async (url) => { asked.push(url); return { status: answer.status, ok: answer.status === 200, json: async () => answer.body }; } });
  const host = el('div'), job = { id: 'b1', endedAt: null }, text = () => host.kids[0].kids.map((k) => k.textContent), round = async () => { clock += 2000; d.poll(); await flush(); };
  d.mount(host, 'panel', 's 1', job);
  assert.deepEqual(text(), ['Reading']);
  await flush();
  assert.deepEqual([asked, text()], [['/api/job/s%201/b1'], ['How', 'sh <b>.sh', 'Script', 'draw', 'Output', 'map 1']]);
  const pre = (part) => host.kids[0].kids.find((k) => k.dataset.part === part);
  assert.equal(pre('output').scrollTop, 500, 'the output stands at its end');
  Object.assign(pre('script'), { scrollTop: 40 }).on.scroll();
  answer.body = { ...answer.body, output: '' };
  await round();
  assert.deepEqual([asked.length, text().at(-1), pre('script').scrollTop], [2, 'no output yet', 40], 'what was scrolled stays there');
  const pre2 = (box, part) => { const e = box.kids.find((k) => k.dataset.part === part); return e.scrollTop; };
  const next = el('div'), mine = host.kids[0];
  d.mount(next, 'panel', 's 1', job);
  assert.ok(next.kids[0] === mine && !host.kids.length, 'a list that is written anew gets the same element');
  mine.isConnected = false; d.mount(el('div'), 'panel', 's 1', job); mine.isConnected = true; await flush();
  assert.deepEqual([pre2(mine, 'script'), pre2(mine, 'output')], [40, 500], 'also when the list comes into the page later');
  d.mount(next, 'panel', 's 1', job);
  d.mount(host, 'card', 's 1', job); await flush();
  assert.equal(asked.length, 3, 'the card has one of its own');
  host.kids[0].isConnected = false;
  d.mount(next, 'panel', 's 1', { ...job, endedAt: 5 });
  await round(); await round();
  assert.equal(asked.length, 4, 'nothing new comes after the end');
  for (const [status, word] of [[403, 'only here'], [404, 'gone'], [500, 'no answer']]) {
    answer = { status }; const h = el('div');
    d.mount(h, 'panel', 's', { id: 'x' + status, endedAt: null }); await flush();
    assert.deepEqual(h.kids[0].kids.map((k) => k.textContent), [word]);
  }
});

test('who may read a job: as with the thought log, this machine, other devices only with --lan-all', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alab-detail-')), here = '192.168.7.2', phone = '192.168.7.20';
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ask = (more, from, host, url = '/api/job/s1/b1', method = 'GET') => {
    const l = createLabServer({ port: 0, projectsRoot: root, sys: false, backfill: false, repos: false, lan: true, ...more });
    let code = 0; const res = { writeHead(c) { code = c; return res; }, end() {}, on() { return res; }, once() { return res; } };
    const req = Object.assign(new http.IncomingMessage(null), { method, url, headers: { host } });
    Object.defineProperty(req, 'socket', { value: { remoteAddress: from, localAddress: from === '127.0.0.1' ? from : here, setTimeout() {}, setNoDelay() {}, setKeepAlive() {}, on() {} } });
    l.server.emit('request', req, res); l.close();
    return code;
  };
  assert.equal(ask({}, '127.0.0.1', 'localhost:6767'), 404, 'allowed, but nobody knows that job');
  assert.equal(ask({}, phone, here + ':6767'), 403);
  assert.equal(ask({ lanOutput: true }, phone, here + ':6767'), 403, '--lan-output is about one line only');
  assert.equal(ask({ lanAll: true }, phone, here + ':6767'), 404);
  assert.equal(ask({ lanAll: true }, phone, 'evil.example'), 403);
  assert.equal(ask({}, '127.0.0.1', 'localhost', '/api/job/s1/..%2f'), 404);
  assert.equal(ask({}, '127.0.0.1', 'localhost', '/api/job/s1/b1', 'POST'), 405);
});
