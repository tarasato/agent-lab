// Background jobs (lib/bgtasks.mjs): from the transcripts and output files to the list of a session.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { JobReader, jobDetail, jobEvents, lastLine, outputEnd, progressOf, scriptsIn, startedIn } from '../lib/bgtasks.mjs';
import { createState, applyEvent, snapshot, DONE_KEEP_MS, JOBS_MAX } from '../lib/state.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';
import { createLabServer, parseArgs } from '../server.mjs';

const T0 = Date.parse('2026-12-19T10:00:00Z'), SID = 'abc-1';
const iso = (s) => new Date(T0 + s * 1000).toISOString();

/** A session on disk: its transcripts, the output files of its jobs and what the lab knows of it. */
function lab(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alab-jobs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tasks = path.join(root, 'claude', 'demo', SID, 'tasks'), main = path.join(root, SID + '.jsonl');
  fs.mkdirSync(tasks, { recursive: true });
  fs.writeFileSync(main, '');
  const state = createState();
  applyEvent(state, { ts: T0, sid: SID, aid: 'main', type: 'prompt' });
  const h = {
    root, tasks, main, state, reader: new JobReader(), files: { main }, sent: [],
    get ses() { return state.sessions[SID]; },
    get jobs() { return h.ses.background || []; },
    say: (rec, aid = 'main') => fs.appendFileSync(h.files[aid], JSON.stringify(rec) + '\n'),
    agent(aid, s = 0) {
      h.files[aid] = path.join(root, `agent-${aid}.jsonl`); fs.writeFileSync(h.files[aid], '');
      applyEvent(state, { ts: T0 + s * 1000, sid: SID, aid, type: 'agent_start', label: 'Check the maps' });
    },
    call: (s, use, name, input, aid) => h.say({ type: 'assistant', timestamp: iso(s), message: { content: [{ type: 'tool_use', id: use, name, input }] } }, aid),
    result: (s, use, toolUseResult, aid) => h.say({ type: 'user', timestamp: iso(s), message: { content: [{ type: 'tool_result', tool_use_id: use, content: 'x' }] }, toolUseResult }, aid),
    /** A Bash call that goes on in the background as task `id`. */
    start(s, id, input, aid, later = 0) {
      h.call(s, 'use-' + id, 'Bash', { run_in_background: true, ...input }, aid);
      h.result(s + later, 'use-' + id, { stdout: '', stderr: '', backgroundTaskId: id, backgroundOutputPath: path.join(tasks, id + '.output') }, aid);
      h.write(id, '', s);
    },
    write(id, text, s) { const f = path.join(tasks, id + '.output'); fs.writeFileSync(f, text); fs.utimesSync(f, T0 / 1000 + s, T0 / 1000 + s); },
    notice: (s, body) => h.say({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(s), sessionId: SID, content: `<task-notification>\n${body}\n</task-notification>` }),
    end: (s, id, status) => h.notice(s, `<task-id>${id}</task-id>\n<tool-use-id>use-${id}</tool-use-id>\n<status>${status}</status>\n<summary>Background command "x" ${status}</summary>`),
    /** One round of the server at `s` seconds: what the reader finds goes into the lab. */
    round(s, extra = {}) {
      const files = Object.entries(h.files).filter(([aid]) => aid === 'main' || (h.ses.agents[aid] && h.ses.agents[aid].status !== 'done')).map(([aid, file]) => ({ aid, file }));
      const evs = h.reader.update([{ ses: h.ses, files, gone: false, ...extra }], T0 + s * 1000).map(sanitizeEvent);
      h.sent = evs;
      for (const ev of evs) applyEvent(state, ev);
      return evs.map((e) => [e.runState, e.bg.id]);
    },
  };
  return h;
}

test('how far: only numbers a program prints itself, in the forms of real tools', () => {
  const cases = [
    ['Rebasing (6/12)', { n: 6, of: 12 }],
    ['Receiving objects:  45% (450/1,000), 1.20 MiB | 1.1 MiB/s', { n: 450, of: 1000 }],
    ['Fetching 7 files: 14%|█▍        | 1/7 [00:00<00:01, 3.56it/s]', { n: 1, of: 7 }],
    ['model.bin: 45%|████▌     | 4.5M/10.0M [00:01<00:02, 3.1MB/s]', { pct: 45 }],
    ['[12/40] Building CXX object map.o', { n: 12, of: 40 }],
    ['#12 [ 3/10] RUN npm ci', { n: 3, of: 10 }],
    ['#12 [web 3/10] COPY . .', { n: 3, of: 10 }],
    ['    Building [=====>          ] 12/40: serde', { n: 12, of: 40 }],
    ['Chrome Headless (Linux): Executed 45 of 120 (skipped 3) SUCCESS (0.5 secs / 0.4 secs)', { n: 45, of: 120 }],
    ['Step 3/12 : RUN make', { n: 3, of: 12 }],
    ['Epoch 3/10', { n: 3, of: 10 }],
    ['45/938 [==>...........................] - ETA: 12s', { n: 45, of: 938 }],
    ['12/40 maps/harbour.png', { n: 12, of: 40 }],
    ['frame: 100/2400', { n: 100, of: 2400 }],
    ['tests 12/40', { n: 12, of: 40 }],
    ['tests/test_map.py ............ [ 45%]', { pct: 45 }],
    ['[ 45%] Linking', { pct: 45 }],
    ['[=====>    ] 45%', { pct: 45 }], ['45% [=====>    ] 1.2M/s', { pct: 45 }],
    ['<=====--------> 45% EXECUTING [12s]', { pct: 45 }],
    ['##########                  45.2%', { pct: 45.2 }],
    ['█████░░░░░ 45%', { pct: 45 }], ['━━━━━━━━ 45%', { pct: 45 }],
    ['[download]  45.0% of 10.00MiB at 1.00MiB/s', { pct: 45 }],
    ['Progress: 45 %', { pct: 45 }], ['Rendering 45%', { pct: 45 }], [' 45%', { pct: 45 }], ['45% complete', { pct: 45 }],
    ['\x1b[32m[12/40]\x1b[0m map', { n: 12, of: 40 }], ['\x1b]0;title\x07 45%', { pct: 45 }],
    ['0/12', { n: 0, of: 12 }],
  ];
  for (const [line, want] of cases) assert.deepEqual(progressOf('start\n' + line), want, line);
  for (const line of [
    '', 'hello', 'one 50 %, two 25 %', 'white 0.85% -> 0.87%', '0.17 % of one core', 'coverage 81% of lines', '=== 45% of the lines ===',
    'tests 38/40 passed', '(38/40) passed', '38/40 passed', 'tests 38/40: 2 failed', '12/27 10:45 started', '2026/12/27', '12/27/2026',
    'open 24/7', 'a/1/2', 'v1.2/3', '40/12', '1/1', 'step 3/12/27', 'progress 145%', 'file 3/12.5',
  ]) assert.equal(progressOf('start\n' + line), null, line);
});

test('how far: the last word counts, a finished part says nothing about the next, old lines are over', () => {
  assert.deepEqual(progressOf('[1/9] a\n[2/9] b\nnote\n'), { n: 2, of: 9 });
  assert.deepEqual(progressOf(' 10%\r 20%\r 30%'), { pct: 30 });
  assert.deepEqual(progressOf(' 10%\x08\x08\x08\x08 20%'), { pct: 20 });
  assert.equal(progressOf('[8/9] a\n[9/9] b\nlinking\n'), null);
  assert.equal(progressOf('Receiving objects: 100% (10/10), done.\n'), null);
  assert.deepEqual(progressOf('Receiving objects: 100% (10/10), done.\nResolving deltas:  50% (2/4)\r'), { n: 2, of: 4 });
  assert.equal(progressOf('[1/9] a\n' + 'x\n'.repeat(20)), null);
  assert.deepEqual(progressOf('[1/9] a\n' + '\n\r\n'.repeat(90) + 'x\n'.repeat(19)), { n: 1, of: 9 });
});

test('what it wrote last: a line with something to read, without its time, masked and cut', () => {
  for (const [text, want] of [
    ['one\ntwo\n\n', 'two'], [' 10 files\r 20 files\r', '20 files'], ['ready\n⠋\x08⠙\x08⠹', 'ready'], ['done\n=====\n  \n', 'done'], ['', ''], ['***\n---', ''],
    ['\x1b[32m✓\x1b[0m built in 231 ms\x1b(B\x1b[m', '✓ built in 231 ms'], ['\x1b[>4;2mhi\x1b]0;title\x07', 'hi'], ['a\tb\x07c', 'a b c'], ['สวัสดี', 'สวัสดี'],
    ['2026-12-19T10:00:05.123Z INFO ready', 'INFO ready'], ['[2026-12-19 10:00:05] ready', 'ready'], ['2026-12-19 10:00:05,5 - ready', 'ready'], ['[10:00:05] ready', 'ready'], ['1:00:05 PM [vite] ready', '[vite] ready'],
    ['00:12:30 elapsed', '00:12:30 elapsed'], ['2026-12-19 10:00:05', '2026-12-19 10:00:05'], // a duration, and a line that is nothing else
    ['error in /home/anna/app/src/map.ts:12', 'error in ~/app/src/map.ts:12'], ['C:\\Users\\Bob\\app and "/Users/eve"', '~\\app and "~"'],
    ['login with password=hunter2hunter2 as anna', 'login with password=*** as anna'], ['export API_KEY=hunter2', 'export API_KEY=***'], ['-----BEGIN PRIVATE KEY-----\nMIIEabc\nxyz12\n', ''],
    ['ready on :3000\n\n[exited with code 0]\n', 'ready on :3000'], ['ready\n[killed]\n', 'ready'], ['\n[exited with code -1]\n', ''], ['[killed] 3 jobs\n', '[killed] 3 jobs'], // the first three end with a line of Claude Code
    ['word '.repeat(60), 'word '.repeat(23) + 'word…'],
  ]) assert.equal(lastLine(text), want, JSON.stringify(text));
});

test('a job: who, what, since when and how it ended; never its command or a path to its files', (t) => {
  const h = lab(t);
  h.start(5, 'b1', { command: 'cd /srv/maps && ./draw --key hunter2hunter2 harbour > /srv/out.log', description: 'Draw the harbour, password=hunter2hunter2' });
  h.start(6, 'b2', { command: 'npm run build -- --secret-flag' }, 'main', 120); // moved there after two minutes
  assert.deepEqual(h.round(130), [['running', 'b1'], ['running', 'b2']]);
  const [a, b] = h.jobs;
  assert.deepEqual([a.aid, a.kind, a.station, a.at, a.endedAt, a.state], ['main', 'shell', 'flask', T0 + 5000, null, 'running']);
  assert.equal(a.label, 'Draw the harbour, password=***');
  assert.deepEqual([b.label, b.station, b.at], ['npm run build', 'centrifuge', T0 + 6000]);
  assert.deepEqual(h.round(135), [], 'nothing new');
  h.end(140, 'b1', 'completed'); h.end(141, 'b2', 'failed');
  assert.deepEqual(h.round(145), [['done', 'b1'], ['failed', 'b2']]);
  assert.deepEqual(h.jobs.map((j) => [j.state, j.endedAt]), [['done', T0 + 140000], ['failed', T0 + 141000]]);
  assert.deepEqual(h.state.feed.slice(-2).map((f) => [f.type, f.summary, f.ok, f.ts]), [['background', 'Draw the harbour, password=***', true, T0 + 140000], ['background', 'npm run build', false, T0 + 141000]]);
  assert.equal(h.ses.lastAt, T0, 'a job wakes nobody up');
  assert.doesNotMatch(JSON.stringify([snapshot(h.state), h.sent]), /hunter2|srv|draw --|output|secret-flag/);
  assert.deepEqual(h.round(1000), []);
});

test('a job of a sub-agent is started in its own transcript and ends in the main one', (t) => {
  const h = lab(t);
  h.agent('a7');
  h.start(3, 'b1', { command: 'make', description: 'Build the maps' }, 'a7');
  h.end(1, 'zz', 'completed'); h.notice(2, '<task-id>a7</task-id>\n<status>completed</status>\n<summary>Agent "x" completed</summary>');
  assert.deepEqual(h.round(5), [['running', 'b1']]);
  assert.equal(h.jobs[0].aid, 'a7');
  h.end(9, 'b1', 'killed');
  assert.deepEqual(h.round(10), [['stopped', 'b1']]);
  const f = h.state.feed.at(-1);
  assert.deepEqual([f.aid, f.label, 'ok' in f], ['a7', 'Check the maps', false]);
});

test('TaskStop ends a job without a notice; one notice can end several', (t) => {
  const h = lab(t);
  for (const id of ['b1', 'b2', 'b3', 'b4']) h.start(1, id, { command: 'sleep 900' });
  h.round(2);
  h.result(3, 'stop', { message: 'Stopped', task_id: 'b1', task_type: 'local_bash', command: 'sleep 900' });
  assert.deepEqual(h.round(4), [['stopped', 'b1']]);
  h.notice(5, '<task-id>b2</task-id>\n<task-id>b3</task-id>\n<status>stopped</status>\n<summary>2 background shell command tasks did not finish</summary>');
  assert.deepEqual(h.round(6), [['stopped', 'b2'], ['stopped', 'b3']]);
  assert.deepEqual(h.jobs.map((j) => j.state), ['stopped', 'stopped', 'stopped', 'running']);
});

test('a watch: what it sees ends nothing, its time does', (t) => {
  const h = lab(t);
  h.start(0, 'b1', { command: 'true' });
  const watch = (s, id) => { h.call(s, 'use-' + id, 'Monitor', { command: 'tail -f x', description: 'Watch the harbour', timeout_ms: 1800000 }); h.result(s, 'use-' + id, { taskId: id, timeoutMs: 1800000, persistent: false }); };
  watch(1, 'w1'); watch(2, 'w2');
  h.write('w1', 'ship 3/9 came in\n', 4);
  h.round(5);
  const w = h.jobs.find((j) => j.id === 'w1');
  assert.deepEqual([w.kind, w.label, w.station, w.said, w.n, w.last], ['watch', 'Watch the harbour', 'flask', T0 + 4000, undefined, 'ship 3/9 came in']);
  h.notice(6, '<task-id>w1</task-id>\n<summary>Monitor event: "Watch the harbour"</summary>\n<event><status>failed</status></event>');
  assert.deepEqual(h.round(7), []);
  h.notice(1801, '<task-id>w1</task-id>\n<summary>Monitor event: "Watch the harbour"</summary>\n<event>[Monitor expired after 30m with 1 event]</event>');
  h.end(1802, 'w2', 'completed');
  assert.deepEqual(h.round(1803), [['stopped', 'w1'], ['done', 'w2']]);
});

test('the numbers of a job: what it prints and when it last did', (t) => {
  const h = lab(t);
  h.start(1, 'b1', { command: 'make' });
  h.round(2);
  assert.deepEqual([h.jobs[0].n, h.jobs[0].said], [undefined, undefined], 'an empty output says nothing');
  h.write('b1', '[1/9] a\n[2/9] b\n', 3);
  h.round(5);
  assert.deepEqual([h.jobs[0].n, h.jobs[0].of, h.jobs[0].said], [2, 9, T0 + 3000]);
  assert.deepEqual(h.round(10), []);
  h.write('b1', 'x'.repeat(5000) + '[3/9] c\n', 11);
  h.round(12);
  assert.deepEqual([h.jobs[0].n, h.jobs[0].said], [undefined, T0 + 11000], 'the end of one long line is not read as a line');
  h.write('b1', 'x\n'.repeat(5000) + ' 40%\r 55.5%', 13);
  h.round(14);
  assert.deepEqual([h.jobs[0].n, h.jobs[0].pct], [undefined, 55.5]);
  h.end(15, 'b1', 'failed');
  h.round(16);
  assert.deepEqual([h.jobs[0].state, h.jobs[0].pct], ['failed', 55.5], 'it ended there');
});

test('a job without numbers tells what it wrote last, also after its end; one with numbers does not', (t) => {
  const h = lab(t), last = () => h.jobs[0].last;
  h.start(1, 'b1', { command: 'make' });
  h.write('b1', 'listening on :8080\n', 2);
  h.round(3);
  assert.equal(last(), 'listening on :8080');
  h.write('b1', 'token=hunter2hunter2 for /home/anna/x\n', 4);
  h.round(5);
  assert.deepEqual([last(), h.jobs[0].said], ['token=*** for ~/x', T0 + 4000]);
  assert.deepEqual(h.round(6), []);
  h.write('b1', '[1/9] a\n', 7);
  h.round(8);
  assert.deepEqual([last(), h.jobs[0].n], [undefined, 1]);
  h.write('b1', 'cannot find map.ts\n', 9);
  h.round(10);
  h.write('b1', 'cannot find map.ts\n\n[exited with code 1]\n', 11); h.end(11, 'b1', 'failed');
  assert.deepEqual(h.round(12), [['failed', 'b1']]);
  assert.equal(last(), 'cannot find map.ts');
  assert.doesNotMatch(JSON.stringify([snapshot(h.state), h.sent]), /hunter2|anna/);
  const ev = (bg) => sanitizeEvent({ ts: T0, sid: SID, type: 'background', runState: 'running', bg: { id: 'b', ...bg } }).bg;
  assert.deepEqual([ev({ last: 5 }), ev({ last: ' ' }), ev({ last: 'password=hunter2hunter2\nx' })], [{ id: 'b' }, { id: 'b' }, { id: 'b', last: 'password=*** x' }], 'masked once more on its way in');
});

test('the scripts that a command names: cd and its own variables are followed, what is not known is left out', () => {
  for (const [command, want] of [
    ['bash tools/draw.sh --all', ['/work/tools/draw.sh']], ['cd /srv && ./go.sh; cd sub; node x.mjs', ['/srv/go.sh', '/srv/sub/x.mjs']],
    ['S=/tmp/maps; node "$S/run all.mjs" ${S}/b.py', ['/tmp/maps/run all.mjs', '/tmp/maps/b.py']], ['~/bin/a.sh > a.log 2>&1 | tail', ['/home/anna/bin/a.sh']],
    ['node $WHO/x.mjs *.sh --loader=a.txt', []], ["python3 - <<'E'\nopen('x.py')\nE", []], ['npm start', []], ['', []],
  ]) assert.deepEqual(scriptsIn(command, '/work', '/home/anna'), want, command);
});

test('the end of an output as one reads it', () => {
  assert.equal(outputEnd('\x1b[32mone\x1b[0m\r\n  two\n 10%\r 20%\n\n[exited with code 0]\n'), 'one\n  two\n 20%');
  for (const p of ['cd /srv/maps-of-the-harbour/1234/drawn-at-night-by-hand', 'S=/tmp/maps-of-the-harbour/1234/drawn-at-night-by-hand', 'at tools/of-the-harbour-1/draw-the-maps-2/all.mjs:3']) assert.equal(outputEnd(p), p, 'a long path is no key');
  assert.equal(outputEnd('x AbCdEfGh1234/AbCdEfGh1234/AbCdEfGh1234/AbCdEf'), 'x ***');
  assert.equal(outputEnd('TOKEN=/tmp/abc/hunter2'), 'TOKEN=***');
  assert.equal(outputEnd('x\n'.repeat(99)).split('\n').length, 60);
  assert.equal(outputEnd('y '.repeat(999)), 'y '.repeat(200) + '…');
});

test('what a job is: how it was called, its script and its output, masked; nothing of it is streamed', (t) => {
  const h = lab(t), dir = path.join(h.root, 'maps'), script = path.join(dir, 'draw.sh');
  fs.mkdirSync(dir); fs.writeFileSync(script, '#!/bin/sh\n# draws\nexport API_KEY=hunter2hunter2\n\tdraw /home/anna/x\n');
  h.say({ type: 'assistant', timestamp: iso(1), cwd: h.root, message: { content: [{ type: 'tool_use', id: 'use-b1', name: 'Bash', input: { command: 'cd maps && \\\n  TOKEN=hunter2hunter2 sh draw.sh', description: 'Draw the maps' } }] } });
  h.result(1, 'use-b1', { backgroundTaskId: 'b1', backgroundOutputPath: path.join(h.tasks, 'b1.output') });
  h.write('b1', 'map 1\n  map 2\npassword=hunter2hunter2\n', 2);
  h.round(3);
  const d = jobDetail(h.reader.source(SID, 'b1'));
  assert.match(d.command, /^cd maps && \\\n  TOKEN=\*\*\* sh draw\.sh$/);
  assert.deepEqual([d.tool, d.cwd, d.output], ['Bash', h.root, 'map 1\n  map 2\npassword=***']);
  assert.deepEqual(d.script, { name: script, text: '#!/bin/sh\n# draws\nexport API_KEY=***\n\tdraw ~/x\n' });
  assert.doesNotMatch(JSON.stringify([d, snapshot(h.state), h.sent]), /hunter2|anna/);
  assert.doesNotMatch(JSON.stringify([snapshot(h.state), h.sent]), /draw\.sh|map 1/);
  fs.writeFileSync(script, 'a\0b'); fs.rmSync(path.join(h.tasks, 'b1.output'));
  const gone = jobDetail(h.reader.source(SID, 'b1'));
  assert.deepEqual([gone.script, gone.output], [null, '']);
  assert.deepEqual([h.reader.source(SID, 'b2'), h.reader.source('x', 'b1')], [null, null]);
});

test('a push in the background that git refused has failed, whatever its exit code says', (t) => {
  const h = lab(t), refused = "error: failed to push some refs to 'git.example:anna/harbour.git'\n", ends = () => Object.fromEntries(h.jobs.map((j) => [j.id, j.state]));
  const push = (s, id, command, text) => { h.start(s, id, { command }); h.write(id, text, s + 1); h.round(s + 2); assert.equal(ends()[id], 'running'); h.end(s + 3, id, 'completed'); h.round(s + 4); };
  push(10, 'b1', 'git push 2>&1 | tail -1', refused);
  push(20, 'b2', 'git push', '   1a2b3c4..5d6e7f8  main -> main\n');
  push(30, 'b3', 'tail -1 push.log', refused);
  assert.deepEqual(ends(), { b1: 'failed', b2: 'done', b3: 'done' });
  h.start(40, 'b4', { command: 'git push' }); h.write('b4', refused, 41); h.end(42, 'b4', 'killed'); h.round(43);
  assert.equal(ends().b4, 'stopped');
});

test('what a job wrote last goes to a browser on this machine, to other devices only with --lan-output', async (t) => {
  const make = (more) => {
    const l = createLabServer({ port: 0, projectsRoot: os.tmpdir(), sys: false, backfill: false, repos: false, ...more });
    const job = (last) => l.publish([{ ts: Date.now(), sid: SID, aid: 'main', type: 'background', runState: 'running', label: 'App', station: 'flask', bg: { id: 'b1', said: Date.now(), last } }]);
    t.after(() => l.close());
    l.publish([{ ts: Date.now(), sid: SID, aid: 'main', type: 'prompt' }]); job('ready on :3000');
    return { l, job };
  };
  /** Who asks: from this address, to that one, by this name. What comes: the job in the state, in the stream, and in its news. */
  const ask = ({ l, job }, from, to, host) => {
    const got = [], call = (url) => {
      let body = '';
      const res = { writeHead() { return res; }, write(s) { body += s; got.push(s); return true; }, end(s = '') { body += s; }, on() { return res; }, once() { return res; } };
      const req = Object.assign(new http.IncomingMessage(null), { method: 'GET', url, headers: { host } });
      Object.defineProperty(req, 'socket', { value: { remoteAddress: from, localAddress: to, setTimeout() {}, setNoDelay() {}, setKeepAlive() {}, on() {} } });
      l.server.emit('request', req, res);
      return body;
    };
    const state = JSON.parse(call('/api/state')).state.sessions[SID].background[0];
    call('/stream'); job('GET /login 200');
    const frame = (event) => JSON.parse(got.find((s) => s.startsWith(`event: ${event}\n`)).split('data: ')[1]);
    assert.equal(state.label, 'App'); assert.ok(frame('ev')[0].bg.said, 'everything else is told');
    const seen = [state.last, frame('snapshot').state.sessions[SID].background[0].last, frame('ev')[0].bg.last];
    assert.ok(seen.every((x) => !!x === !!seen[0]), seen.join());
    return !!seen[0];
  };
  const lan = make({ lan: true }), here = '192.168.7.2', phone = '192.168.7.20';
  assert.ok(ask(lan, '127.0.0.1', '127.0.0.1', 'localhost:6767') && ask(lan, '::1', '::1', '[::1]:6767') && ask(make({}), '127.0.0.1', '127.0.0.1', '127.0.0.1'));
  assert.ok(ask(lan, here, here, here + ':6767'), 'the machine itself, by its LAN address');
  assert.equal(ask(lan, phone, here, here + ':6767'), false, 'a phone');
  assert.equal(ask(lan, phone, here, phone), false);
  assert.equal(ask(lan, phone, here, 'localhost'), false);
  assert.equal(ask(lan, '127.0.0.1', '127.0.0.1', here + ':6767'), false, 'a tunnel');
  for (const from of ['127.0.0.1', here]) assert.equal(ask(lan, from, from, 'evil.example'), false, 'a page that got a name for this address');
  assert.ok(ask(make({ lan: true, lanOutput: true }), phone, here, here + ':6767'));
  const all = make({ lan: true, lanAll: true });
  assert.ok(ask(all, phone, here, here + ':6767') && ask(all, phone, '::ffff:' + here, here + ':6767'), 'with --lan-all');
  for (const host of ['evil.example', 'evil.example:6767', '']) assert.equal(ask(all, phone, here, host), false, 'only by an address: ' + host);
  assert.deepEqual([parseArgs(['--lan']).lanAll, parseArgs(['--lan', '--lan-all']).lanAll], [false, true]);
  assert.deepEqual([parseArgs(['--lan']).lanOutput, parseArgs(['--lan', '--lan-output']).lanOutput], [false, true]);
});

test('half lines wait, long transcripts take several rounds, a replaced file starts again', (t) => {
  const h = lab(t);
  h.start(1, 'b1', { command: 'make' });
  const text = fs.readFileSync(h.main, 'utf8'), cut = text.length - 40;
  fs.writeFileSync(h.main, text.slice(0, cut));
  assert.deepEqual(h.round(2), []);
  fs.appendFileSync(h.main, text.slice(cut));
  assert.deepEqual(h.round(3), [['running', 'b1']]);
  h.reader = new JobReader({ budget: 100 });
  h.ses.background = [];
  let rounds = 0;
  while (!h.round(4).length) rounds++;
  assert.ok(rounds >= Math.floor(text.length / 100) - 1, `${rounds} rounds`);
  h.end(5, 'b1', 'completed');
  while (!h.round(6).length);
  fs.writeFileSync(h.main, '');
  h.start(7, 'b2', { command: 'make' });
  h.reader.budget = 1e6;
  assert.deepEqual(h.round(8), [['running', 'b2']]);
});

test('after a restart of the lab: what still runs is there, what ended meanwhile is closed', (t) => {
  const h = lab(t);
  h.start(1, 'b1', { command: 'make' }); h.start(2, 'b2', { command: 'make' }); h.start(3, 'b3', { command: 'make' });
  h.round(4);
  h.end(5, 'b2', 'completed'); h.start(6, 'b4', { command: 'make' }); h.end(7, 'b4', 'failed');
  h.reader = new JobReader(); // the list came with the handoff
  assert.deepEqual(h.round(8), [['done', 'b2'], ['running', 'b4'], ['failed', 'b4']]);
  h.reader = new JobReader(); h.ses.background = undefined; // it did not
  h.round(9);
  assert.deepEqual(h.jobs.map((j) => [j.id, j.state]), [['b1', 'running'], ['b2', 'done'], ['b3', 'running'], ['b4', 'failed']]);
  h.reader = new JobReader(); h.ses.background = undefined;
  h.round(8 + DONE_KEEP_MS / 1000);
  assert.deepEqual(h.jobs.map((j) => j.id), ['b1', 'b3'], 'those that ended long ago stay away');
  fs.rmSync(h.main); h.reader = new JobReader();
  assert.deepEqual(h.round(700), [['stopped', 'b1'], ['stopped', 'b3']], 'nobody can follow them any more');
});

test('jobs end with their session, its process, its folder and the agent that started them', (t) => {
  const over = (name, f) => {
    const h = lab(t);
    h.agent('a7');
    h.start(1, 'b1', { command: 'make' }, 'a7');
    h.round(2);
    assert.equal(h.jobs[0].state, 'running', name);
    f(h);
    assert.deepEqual(h.jobs.map((j) => j.state), ['stopped'], name);
    h.ses.ended = false;
    assert.deepEqual(h.round(9), [], name + ': it does not come back');
    h.ses.background = [];
    assert.deepEqual(h.round(10).filter(([s]) => s === 'running').length, 1, name);
    assert.equal(h.jobs[0].state, 'stopped', name);
  };
  over('session', (h) => { applyEvent(h.state, { ts: T0 + 3000, sid: SID, aid: 'main', type: 'session_end' }); h.round(4); });
  over('process', (h) => h.round(4, { gone: true }));
  over('folder', (h) => { fs.rmSync(h.tasks, { recursive: true }); h.round(4); });
  const h = lab(t);
  h.agent('a7');
  h.start(1, 'b1', { command: 'make' }, 'a7');
  h.round(2);
  applyEvent(h.state, { ts: T0 + 3000, sid: SID, aid: 'a7', type: 'agent_stop' });
  assert.deepEqual(h.round(4), [], 'its notice may still come');
  assert.deepEqual(h.round(40), [['stopped', 'b1']]);
  const ended = new JobReader();
  h.ses.ended = true;
  assert.deepEqual([ended.update([{ ses: h.ses, files: [{ aid: 'main', file: h.main }], gone: false }], T0), ended.sessions.size], [[], 0], 'the files of a session that ended are not even read');
});

test('too many jobs: the list keeps the ones that run and is quiet about the rest', (t) => {
  const h = lab(t);
  for (let i = 0; i < JOBS_MAX + 9; i++) { h.start(i, 'b' + i, { command: 'make' }); if (i % 2) h.end(100, 'b' + i, 'completed'); }
  h.round(101);
  assert.equal(h.jobs.length, JOBS_MAX);
  assert.equal(h.jobs.filter((j) => j.state === 'running').length, Math.ceil((JOBS_MAX + 9) / 2));
  for (let s = 102; s < 106; s++) assert.deepEqual(h.round(s), []);
  for (let i = 0; i < JOBS_MAX + 9; i++) h.start(200 + i, 'c' + i, { command: 'make' });
  h.round(300);
  assert.equal(h.jobs.length, JOBS_MAX);
  assert.ok(h.jobs.every((j) => j.id.startsWith('c')), 'the newest');
  assert.deepEqual(h.round(301), []);
});

test('records copied from another session, broken lines and foreign ids are nothing', (t) => {
  const h = lab(t);
  h.start(1, 'b1', { command: 'make' });
  const lines = fs.readFileSync(h.main, 'utf8').trim().split('\n').map((l) => JSON.stringify({ ...JSON.parse(l), forkedFrom: { sessionId: 'abc-0', messageUuid: 'u' } }));
  fs.writeFileSync(h.main, lines.join('\n') + '\n{"backgroundTaskId":"b2"\n');
  h.result(2, 'u', { backgroundTaskId: '../../etc', backgroundOutputPath: '/etc/passwd' });
  h.result(3, 'u', { backgroundTaskId: 'b3', backgroundOutputPath: '/etc/passwd' });
  h.say({ type: 'user', timestamp: 'junk', toolUseResult: { backgroundTaskId: 'b4' } });
  h.say({ type: 'user', timestamp: iso(4), toolUseResult: { taskId: 'x1', status: 'async_launched' } });
  assert.deepEqual(h.round(5), [['running', 'b3']]);
  assert.deepEqual([h.jobs[0].label, h.jobs[0].said], ['', undefined], 'no call seen, and only its own output file is read');
});

test('jobEvents: nothing for a list that is up to date', () => {
  const job = { id: 'b1', aid: 'main', tool: 'Bash', label: 'x', station: 'flask', at: 5, endedAt: null, state: 'running', n: 1, of: 3, said: 9 };
  const row = { id: 'b1', aid: 'main', kind: 'shell', label: 'x', station: 'flask', at: 5, endedAt: null, state: 'running', n: 1, of: 3, said: 9 };
  assert.deepEqual(jobEvents({ id: 's', background: [row] }, [job], 20), []);
  assert.equal(jobEvents({ id: 's', background: [row] }, [{ ...job, n: 2 }], 20)[0].bg.n, 2);
  assert.equal(jobEvents({ id: 's', background: [row] }, [{ ...job, n: undefined, of: undefined }], 20)[0].bg.n, undefined);
  assert.equal(jobEvents({ id: 's', background: [{ ...row, said: 8 }] }, [{ ...job, last: 'x' }], 20)[0].bg.last, 'x');
  assert.deepEqual(jobEvents({ id: 's', background: [row] }, [{ ...job, last: 'x' }], 20), [], 'a text without a newer time is no news');
  assert.deepEqual(jobEvents({ id: 's' }, [{ ...job, endedAt: 7, state: 'done' }], 20).map((e) => [e.ts, e.runState]), [[5, 'running'], [7, 'done']]);
});

test('the server follows the jobs of the head and of its sub-agents', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alab-jobs-srv-')), dir = path.join(root, 'demo'), tasks = path.join(root, 'tmp', SID, 'tasks');
  const subs = path.join(dir, SID, 'subagents');
  for (const d of [subs, tasks]) fs.mkdirSync(d, { recursive: true });
  const files = { main: path.join(dir, SID + '.jsonl'), a7: path.join(subs, 'agent-a7.jsonl') }, now = Date.now(), at = (ago) => new Date(now - ago).toISOString();
  const start = (aid, id, ago) => fs.appendFileSync(files[aid], [
    { type: 'assistant', timestamp: at(ago), message: { content: [{ type: 'tool_use', id: 'u' + id, name: 'Bash', input: { command: 'make', description: 'Build ' + id } }] } },
    { type: 'user', timestamp: at(ago), message: { content: [{ type: 'tool_result', tool_use_id: 'u' + id, content: '' }] }, toolUseResult: { backgroundTaskId: id, backgroundOutputPath: path.join(tasks, id + '.output') } },
  ].map((r) => JSON.stringify(r) + '\n').join(''));
  start('main', 'b1', 9000); start('a7', 'b2', 8000);
  fs.writeFileSync(path.join(tasks, 'b2.output'), '[2/9] map\n');
  const l = createLabServer({ port: 0, projectsRoot: root, sys: false, backfill: false });
  t.after(async () => { await l.close(); fs.rmSync(root, { recursive: true, force: true }); });
  l.transcripts.set(SID, files.main);
  l.publish([{ ts: now, sid: SID, aid: 'main', type: 'prompt' }, { ts: now, sid: SID, aid: 'a7', type: 'agent_start' }]);
  l.sync(now);
  const jobs = () => l.state.sessions[SID].background;
  assert.deepEqual(jobs().map((j) => [j.id, j.aid, j.label, j.state, j.n]), [['b1', 'main', 'Build b1', 'running', undefined], ['b2', 'a7', 'Build b2', 'running', 2]]);
  fs.appendFileSync(files.main, JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: at(0), content: '<task-notification>\n<task-id>b2</task-id>\n<status>completed</status>\n<summary>x</summary>\n</task-notification>' }) + '\n');
  l.sync(now + 5000);
  assert.deepEqual(jobs().map((j) => j.state), ['running', 'done']);
  l.publish([{ ts: now + 6000, sid: SID, aid: 'main', type: 'session_end' }]);
  assert.deepEqual(jobs().map((j) => j.state), ['stopped', 'done']);
});

test('a session that an agent opened in another pane is known by its answer, and only by that', (t) => {
  const line = (sid, name, term = 't1', cmd = 'start') => `{"id":"cli:agent:${cmd}","result":{"agent":{"agent":"claude","agent_session":{"agent":"claude","kind":"id","value":"${sid}"},"cwd":"/home/anna/app","name":"${name}","pane_id":"w1:p2","terminal_id":"${term}"},"type":"agent_started"}}`;
  assert.deepEqual(startedIn(`ok\n${line('c-1', 'reader')}\n${line('c-2', 'tester')}\n`), [{ sid: 'c-1', name: 'reader', term: 't1', opened: true }, { sid: 'c-2', name: 'tester', term: 't1', opened: true }]);
  assert.deepEqual([startedIn('  ' + line('c-1', 'x')), startedIn(JSON.stringify(line('c-1', 'x'))), startedIn('{"id":"cli:agent:get","result":{}}'), startedIn('{"id":"cli:agent:start","error":"no pane"}')], [[], [], [], []], 'a text that quotes one, another command, one that failed');
  const h = lab(t), say = (stdout) => fs.appendFileSync(h.main, JSON.stringify({ type: 'user', timestamp: new Date(T0 + 1000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u1', content: '' }] }, toolUseResult: { stdout } }) + '\n');
  say(line('c-1', 'reader') + '\n' + line(SID, 'itself')); say(line('c-1', 'again')); h.round(2);
  assert.deepEqual([...h.reader.starts], [['c-1', { by: SID, name: 'reader' }]]);
  // a /clear in that terminal: a later answer has the new id; an answer about a terminal that the user opened says nothing
  say(line('c-3', 'reader', 't1', 'prompt') + '\n' + line('mine', 'app', 't2', 'prompt') + '\n' + line('c-9', 'x', 't1', 'list')); h.round(3);
  assert.deepEqual([...h.reader.starts.keys()], ['c-1', 'c-3']);
  h.reader.update([]); assert.equal(h.reader.starts.size, 2, 'it stays known when the other one is gone');
});
