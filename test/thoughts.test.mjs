import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

/** fs.symlinkSync, skipped where symlinks need rights this user lacks (Windows without Developer Mode). */
const symlink = (target, at) => { try { fs.symlinkSync(target, at); } catch (e) { if (e.code !== 'EPERM') throw e; } };
import { readThoughts, agentTranscript, recordEntries, clean, RESPONSE_MAX, TEXT_MAX } from '../lib/thoughts.mjs';
import { createLabServer } from '../server.mjs';

const T0 = Date.parse('2026-12-19T10:00:00Z');
const ts = (i) => new Date(T0 + i * 1000).toISOString();
const asst = (i, content) => ({ type: 'assistant', timestamp: ts(i), message: { role: 'assistant', content } });
const user = (i, content, extra = {}) => ({ type: 'user', timestamp: ts(i), message: { role: 'user', content }, ...extra });
const jsonl = (recs) => recs.map((r) => JSON.stringify(r)).join('\n') + '\n';

function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'lab-thoughts-')); }
function write(file, recs) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, jsonl(recs)); return file; }
function numbered(n) { return Array.from({ length: n }, (_, i) => asst(i, [{ type: 'text', text: `step ${i}` }])); }

test('newest first, before-cursor paging walks the whole file once', () => {
  const dir = tmpRoot();
  const f = write(path.join(dir, 'p', 's.jsonl'), numbered(25));
  const size = fs.statSync(f).size;
  const a = readThoughts(f, { limit: 10 });
  assert.equal(a.end, size);
  assert.deepEqual(a.entries.map((e) => e.text), Array.from({ length: 10 }, (_, i) => `step ${24 - i}`));
  assert.equal(a.entries[0].at, T0 + 24000);
  assert.ok(Number.isInteger(a.next) && a.next > 0);
  const seen = [...a.entries];
  let next = a.next, pages = 1;
  while (next !== null) { const p = readThoughts(f, { before: next, limit: 10 }); seen.push(...p.entries); next = p.next; pages++; assert.ok(pages < 10); }
  assert.equal(pages, 3);
  assert.deepEqual(seen.map((e) => e.text), Array.from({ length: 25 }, (_, i) => `step ${24 - i}`));
});

test('after reads forward from an offset (live updates), newest first, and carries on with next', () => {
  const dir = tmpRoot();
  const f = write(path.join(dir, 's.jsonl'), numbered(5));
  const first = readThoughts(f, {});
  fs.appendFileSync(f, jsonl(numbered(12).slice(5)));
  fs.appendFileSync(f, '{"type":"assistant","message":{"content":[{"type":"text","text":"half'); // line still being written
  const live = readThoughts(f, { after: first.end, limit: 4 });
  assert.deepEqual(live.entries.map((e) => e.text), ['step 8', 'step 7', 'step 6', 'step 5']);
  assert.ok(live.next > first.end);
  const rest = readThoughts(f, { after: live.next, limit: 40 });
  assert.deepEqual(rest.entries.map((e) => e.text), ['step 11', 'step 10', 'step 9']);
  assert.equal(rest.next, null);
  assert.equal(rest.end, fs.statSync(f).size - Buffer.byteLength('{"type":"assistant","message":{"content":[{"type":"text","text":"half'), 'end stops at the last complete line');
  assert.deepEqual(readThoughts(f, { after: rest.end }).entries, []);
});

test('thinking: real text is kept, empty or signature-only thinking is {redacted:true}', () => {
  const dir = tmpRoot();
  const f = write(path.join(dir, 's.jsonl'), [
    asst(1, [{ type: 'thinking', thinking: 'plan the fix', signature: 'abc' }]),
    asst(2, [{ type: 'thinking', thinking: '', signature: 'EqQBCkgIBxABGAIqQ' }]),
    asst(3, [{ type: 'redacted_thinking', data: 'xyz' }]),
    asst(4, [{ type: 'thinking', thinking: '   ' }]),
  ]);
  const r = readThoughts(f, {});
  assert.deepEqual(r.entries.map((e) => ({ ...e, at: undefined })), [
    { at: undefined, kind: 'thinking', redacted: true },
    { at: undefined, kind: 'thinking', redacted: true },
    { at: undefined, kind: 'thinking', redacted: true },
    { at: undefined, kind: 'thinking', text: 'plan the fix' },
  ]);
  for (const e of r.entries.filter((x) => x.redacted)) assert.ok(!('text' in e));
  assert.equal(r.redactedThinking, 3);
});

test('text / tool / result mapping', () => {
  const dir = tmpRoot();
  const long = 'x '.repeat(400);
  const f = write(path.join(dir, 's.jsonl'), [
    asst(1, [{ type: 'text', text: 'Let me run the tests.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test -- --grep thoughts', description: 'Run tests', timeout: 5000 } }]),
    user(2, [{ type: 'tool_result', tool_use_id: 't1', content: 'all passed '.repeat(50) }]),
    asst(3, [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/home/u/proj/lib/a.mjs', offset: 10 } }, { type: 'tool_use', id: 't3', name: 'Grep', input: { pattern: 'foo', content: long } }]),
    user(4, [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'File does not exist. ' + 'y'.repeat(400) }], is_error: true }, { type: 'tool_result', tool_use_id: 't3', content: 'ok' }]),
  ]);
  const r = readThoughts(f, {});
  const [res3, res2, grep, read, res1, bash, text] = r.entries;
  assert.deepEqual(text, { at: T0 + 1000, kind: 'text', text: 'Let me run the tests.' });
  assert.equal(bash.kind, 'tool');
  assert.equal(bash.tool, 'Bash');
  assert.equal(bash.summary, 'npm test');
  assert.equal(bash.input, 'description: Run tests · command: npm test -- --grep thoughts');
  assert.deepEqual(res1, { at: T0 + 2000, kind: 'result', ok: true, tool: 'Bash' }, 'a passing result carries no text');
  assert.equal(read.summary, 'a.mjs');
  assert.equal(read.input, 'file_path: /home/u/proj/lib/a.mjs');
  assert.equal(grep.input, 'pattern: foo', 'only command / file_path / pattern / description');
  assert.equal(res2.ok, false);
  assert.equal(res2.tool, 'Read');
  assert.ok(res2.text.startsWith('File does not exist.') && res2.text.length <= 200);
  assert.deepEqual(res3, { at: T0 + 4000, kind: 'result', ok: true, tool: 'Grep' });
  const big = recordEntries(asst(1, [{ type: 'tool_use', id: 'z', name: 'Bash', input: { command: 'echo ' + 'word '.repeat(200) } }]));
  assert.ok(big[0].input.length <= 300);
});

test('secrets are masked in every text (sk-, JWT, password=)', () => {
  const dir = tmpRoot();
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
  const f = write(path.join(dir, 's.jsonl'), [
    asst(1, [{ type: 'thinking', thinking: 'key is sk-ant-api03-abcdefghijkl and jwt ' + jwt }]),
    asst(2, [{ type: 'text', text: 'use password=hunter2 here' }, { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'curl -H "Authorization: Bearer abcdef123456" https://x', description: 'token: s3cr3tvalue' } }]),
    user(3, [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'failed with apikey=zzzzzz999' }]),
    user(4, 'my password=letmein please', {}),
  ]);
  const body = JSON.stringify(readThoughts(f, { main: true }));
  for (const s of ['sk-ant-api03-abcdefghijkl', jwt, 'eyJhbGciOiJIUzI1NiJ9', 'hunter2', 'abcdef123456', 's3cr3tvalue', 'zzzzzz999', 'letmein']) assert.ok(!body.includes(s), s);
  assert.ok(body.includes('***'));
});

test('caps: every text at most 2000 chars, the response at most 64 KB (oldest dropped, paging keeps them)', () => {
  const dir = tmpRoot();
  const words = (n, tag) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ');
  const recs = Array.from({ length: 60 }, (_, i) => asst(i, [{ type: 'text', text: words(2000, 'w' + i + '_') }]));
  const f = write(path.join(dir, 's.jsonl'), recs);
  const r = readThoughts(f, { limit: 60 });
  for (const e of r.entries) assert.ok(e.text.length <= TEXT_MAX);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= RESPONSE_MAX);
  assert.ok(r.entries.length < 60 && r.entries.length > 10);
  assert.equal(r.entries[0].at, T0 + 59000, 'the newest are kept');
  const oldestKept = (r.entries[r.entries.length - 1].at - T0) / 1000;
  const p2 = readThoughts(f, { before: r.next, limit: 60 });
  assert.equal(p2.entries[0].at, T0 + (oldestKept - 1) * 1000, 'the dropped ones come on the next page');
});

test('2 MB scan cap: a huge line is skipped across pages, both directions make progress', () => {
  const dir = tmpRoot();
  const huge = asst(1, [{ type: 'text', text: 'h'.repeat(3 * 1024 * 1024) }]);
  const f = write(path.join(dir, 's.jsonl'), [asst(0, [{ type: 'text', text: 'first' }]), huge, asst(2, [{ type: 'text', text: 'last' }])]);
  const got = [];
  let r = readThoughts(f, {}), n = 0;
  got.push(...r.entries);
  while (r.next !== null && n++ < 10) { r = readThoughts(f, { before: r.next }); got.push(...r.entries); }
  assert.equal(r.next, null);
  assert.deepEqual(got.map((e) => e.text), ['last', 'first']);
  const fw = [];
  r = readThoughts(f, { after: 0 }); n = 0;
  fw.push(...r.entries);
  while (r.next !== null && n++ < 10) { r = readThoughts(f, { after: r.next }); fw.push(...r.entries); }
  assert.deepEqual(fw.map((e) => e.text), ['first', 'last']);
});

test('system-reminder blocks and isMeta records are dropped; user prompts only for the head', () => {
  const dir = tmpRoot();
  const recs = [
    user(1, 'fix the login bug<system-reminder>secret context here</system-reminder>'),
    user(2, [{ type: 'text', text: '<system-reminder>only a reminder</system-reminder>' }]),
    user(3, 'Caveat: meta stuff', { isMeta: true }),
    user(4, '<channel source="plugin:telegram:telegram" chat_id="1">ship it</channel>', { origin: { kind: 'channel' } }),
    user(5, 'task finished', { origin: { kind: 'task-notification', producer: 'x' } }),
    user(6, 'keep going', { origin: { kind: 'auto-continuation' } }),
    asst(7, [{ type: 'text', text: 'on it' }]),
  ];
  const f = write(path.join(dir, 's.jsonl'), recs);
  const main = readThoughts(f, { main: true });
  assert.deepEqual(main.entries.map((e) => [e.kind, e.source, e.text]), [
    ['text', undefined, 'on it'],
    ['user', 'telegram', 'ship it'],
    ['user', 'terminal', 'fix the login bug'],
  ]);
  const body = JSON.stringify(main);
  assert.ok(!body.includes('secret context') && !body.includes('only a reminder') && !body.includes('meta stuff'));
  const sub = readThoughts(f, { main: false });
  assert.deepEqual(sub.entries.map((e) => e.kind), ['text'], 'no user entries for a sub-agent');
});

test('peer hand-backs and cross-session messages: report head only, peer named, no body', () => {
  const r = recordEntries(user(1, '<agent-message from="a1">report</agent-message>', { origin: { kind: 'peer', from: 'a1', name: 'researcher', handback: true, handbackReportText: 'R'.repeat(900) } }), { main: true });
  assert.equal(r[0].kind, 'peer');
  assert.equal(r[0].from, 'researcher');
  assert.equal(r[0].handback, true);
  assert.ok(r[0].text.length <= 500);
  const peerName = (to) => (to === 'other-session-id' ? 'Aurora' : null);
  const x = recordEntries(user(2, '<cross-session-message from="abc" session="other-session-id" name="aurora-web">hello secret body</cross-session-message>'), { main: true, peerName });
  assert.deepEqual(x, [{ at: T0 + 2000, kind: 'xmsg', dir: 'in', peer: 'Aurora' }]);
  const out = recordEntries(asst(3, [{ type: 'tool_use', id: 't', name: 'SendMessage', input: { to: 'other-session-id', message: 'hi there' } }]), { peerName });
  assert.deepEqual(out.map((e) => e.kind), ['tool', 'xmsg']);
  assert.deepEqual({ ...out[1] }, { at: T0 + 3000, kind: 'xmsg', dir: 'out', peer: 'Aurora' });
  assert.ok(!JSON.stringify(out).includes('hi there'));
});

test('a quoted <cross-session-message> tag is not a cross-session message', () => {
  const peerName = (to) => (to === 'other-session-id' ? 'Aurora' : null);
  const tag = '<cross-session-message from="x" session="other-session-id">';
  // a Telegram prompt quoting the tag: still the prompt
  const p = recordEntries(user(1, `<channel source="telegram">look at ${tag} parsing</channel>`, { origin: { kind: 'channel' } }), { main: true, peerName });
  assert.deepEqual(p.map((e) => e.kind), ['user']);
  assert.ok(p[0].text.includes('look at'));
  // a typed prompt that starts with the tag (human origin) stays a prompt
  assert.deepEqual(recordEntries(user(2, tag + ' what is this?', { origin: { kind: 'human' } }), { main: true, peerName }).map((e) => e.kind), ['user']);
  // a task notification carrying a report about the detector: filtered as before, no fake xmsg
  assert.deepEqual(recordEntries(user(3, '<task-notification>report: ' + tag + '</task-notification>', { origin: { kind: 'task-notification' } }), { main: true, peerName }), []);
  // a sub-agent's task prompt quoting the tag mid-text: nothing
  assert.deepEqual(recordEntries(user(4, 'Fix the detector for ' + tag), { main: false, peerName }), []);
  // the tag at the start but naming no live session: a plain prompt
  assert.deepEqual(recordEntries(user(5, '<cross-session-message from="nobody">hi</cross-session-message>'), { main: true, peerName }).map((e) => e.kind), ['user']);
});

test('agentTranscript: main, plain and workflow sub-agents, and nothing outside the root', () => {
  const root = tmpRoot();
  const pd = path.join(root, 'proj');
  const main = write(path.join(pd, 'sid1.jsonl'), numbered(1));
  const plain = write(path.join(pd, 'sid1', 'subagents', 'agent-a1.jsonl'), numbered(1));
  const wf = write(path.join(pd, 'sid1', 'subagents', 'workflows', 'wf_r1', 'agent-w1.jsonl'), numbered(1));
  const outside = write(path.join(tmpRoot(), 'x.jsonl'), numbered(1));
  symlink(outside, path.join(pd, 'sid1', 'subagents', 'agent-evil.jsonl'));
  const o = { root };
  assert.equal(agentTranscript(pd, 'sid1', 'main', o), main);
  assert.equal(agentTranscript(pd, 'sid1', 'main', { root, main }), main);
  assert.equal(agentTranscript(pd, 'sid1', 'a1', o), plain);
  assert.equal(agentTranscript(pd, 'sid1', 'w1', o), wf);
  assert.equal(agentTranscript(pd, 'sid1', 'evil', o), null, 'symlink out of the root');
  assert.equal(agentTranscript(pd, 'sid1', 'nope', o), null);
  assert.equal(agentTranscript(pd, 'sid1', '../x', o), null);
  assert.equal(agentTranscript(pd, 'sid1', 'main', { root, main: outside }), null);
  assert.equal(agentTranscript(pd, 'sid1', 'a1', {}), null, 'no root, no file');
});

// ---- server route ----

function fakeCall(lab, { url, host = 'localhost:6900', ip = '127.0.0.1', socket } = {}) {
  return new Promise((resolve) => {
    const req = { method: 'GET', url, headers: { host }, socket: socket || { remoteAddress: ip }, on() {} };
    const res = { headers: {}, writeHead(c, h) { this.status = c; Object.assign(this.headers, h || {}); }, setHeader(k, v) { this.headers[k] = v; }, write() {}, end(b) { resolve({ status: this.status, headers: this.headers, body: b ? String(b) : '' }); } };
    lab.server.emit('request', req, res);
  });
}

function setup(extra = {}) {
  const root = tmpRoot();
  const pd = path.join(root, 'proj');
  const main = write(path.join(pd, 'sid1.jsonl'), [user(1, 'hello'), asst(2, [{ type: 'text', text: 'hi from main' }])]);
  write(path.join(pd, 'sid1', 'subagents', 'agent-a1.jsonl'), [user(1, 'sub prompt'), asst(2, [{ type: 'text', text: 'sub says' }])]);
  symlink(write(path.join(tmpRoot(), 'leak.jsonl'), [asst(1, [{ type: 'text', text: 'leaked' }])]), path.join(pd, 'sid1', 'subagents', 'agent-evil.jsonl'));
  const lab = createLabServer({ port: 0, lan: false, demo: true, tail: false, projectsRoot: root, sysmon: false, ...extra });
  lab.transcripts.set('sid1', main);
  return lab;
}

test('server: thoughts for loopback, no-store, no CORS, user prompts only for the head', async () => {
  const lab = setup();
  const r = await fakeCall(lab, { url: '/api/agent/sid1/main/thoughts?limit=10' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['Cache-Control'], 'no-store');
  assert.ok(!Object.keys(r.headers).some((k) => /access-control/i.test(k)));
  const j = JSON.parse(r.body);
  assert.deepEqual(j.entries.map((e) => e.kind), ['text', 'user']);
  const s = JSON.parse((await fakeCall(lab, { url: '/api/agent/sid1/a1/thoughts' })).body);
  assert.deepEqual(s.entries.map((e) => [e.kind, e.text]), [['text', 'sub says']]);
  assert.equal((await fakeCall(lab, { url: '/api/agent/sid1/main/thoughts?before=abc' })).status, 400);
  // thought text never reaches the state / snapshot
  assert.ok(!JSON.stringify(lab.state).includes('hi from main'));
  await lab.close();
});

test('server: 403 {local:false} for a non-loopback socket and for the --lan host', async () => {
  const lab = setup();
  const r = await fakeCall(lab, { url: '/api/agent/sid1/main/thoughts', ip: '192.168.7.20' });
  assert.equal(r.status, 403);
  assert.deepEqual(JSON.parse(r.body), { local: false });
  assert.equal(r.headers['Cache-Control'], 'no-store');
  await lab.close();

  const lan = setup({ lan: true });
  // LAN device: its own address and the LAN host name
  const a = await fakeCall(lan, { url: '/api/agent/sid1/main/thoughts', ip: '192.168.7.20', host: '192.168.1.5:6900' });
  assert.equal(a.status, 403);
  assert.deepEqual(JSON.parse(a.body), { local: false });
  // even from this machine, through the LAN host name (DNS rebinding / LAN URL): refused
  const { port } = await lan.listen();
  const b = await new Promise((resolve) => {
    const q = http.request({ host: '127.0.0.1', port, path: '/api/agent/sid1/main/thoughts', headers: { Host: `192.168.1.5:${port}` } }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d })); });
    q.end();
  });
  assert.equal(b.status, 403);
  assert.deepEqual(JSON.parse(b.body), { local: false });
  const ok = await fetch(`http://localhost:${port}/api/agent/sid1/main/thoughts`);
  assert.equal(ok.status, 200, 'localhost still works in --lan mode');
  await lan.close();
});

test('server: 404 for a bad aid, an unknown session or a path escape', async () => {
  const lab = setup();
  for (const url of [
    '/api/agent/sid1/..%2F..%2Fetc/thoughts',
    '/api/agent/sid1/a.b/thoughts',
    '/api/agent/sid1/' + 'a'.repeat(65) + '/thoughts',
    '/api/agent/nosuch/main/thoughts',
    '/api/agent/sid1/nosuch/thoughts',
    '/api/agent/sid1/evil/thoughts',
  ]) {
    const r = await fakeCall(lab, { url });
    assert.equal(r.status, 404, url);
    assert.ok(!r.body.includes('leaked'));
  }
  await lab.close();
});

test('server: with --lan-all another device reads thoughts, if it asks for it by an address', async () => {
  const url = '/api/agent/sid1/main/thoughts', phone = { remoteAddress: '192.168.7.20', localAddress: '192.168.7.2' };
  const lab = setup({ lan: true, lanAll: true }), closed = setup({ lan: true });
  const ask = async (l, host) => (await fakeCall(l, { url, host, socket: { ...phone } })).status;
  for (const host of ['192.168.7.2:6767', '203.0.113.7:6767']) assert.equal(await ask(lab, host), 200, 'its own, or a public one');
  for (const host of ['evil.example', 'localhost', '192.168.7.2.nip.example']) assert.equal(await ask(lab, host), 403, host);
  assert.equal(await ask(closed, '192.168.7.2:6767'), 403);
  await lab.close(); await closed.close();
});

test('server: at most 5 thought requests per second per socket', async () => {
  const lab = setup();
  const socket = { remoteAddress: '127.0.0.1' };
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await fakeCall(lab, { url: '/api/agent/sid1/main/thoughts', socket })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
  assert.equal((await fakeCall(lab, { url: '/api/agent/sid1/main/thoughts' })).status, 200, 'another socket is not affected');
  await lab.close();
});

test('server: tail mode serves thoughts for the tailed project (sessions not in transcripts)', async () => {
  const root = tmpRoot();
  const pd = path.join(root, 'proj');
  write(path.join(pd, 'sid1.jsonl'), [user(1, 'hello'), asst(2, [{ type: 'text', text: 'hi from main' }])]);
  write(path.join(pd, 'sid1', 'subagents', 'agent-a1.jsonl'), [user(1, 'sub prompt'), asst(2, [{ type: 'text', text: 'sub says' }])]);
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: true, project: 'proj', projectsRoot: root, sysmon: false, backfill: false, tailerOpts: { pollMs: 30 } });
  lab.startSources();
  try {
  assert.ok(!lab.transcripts.has('sid1'));
  const m = await fakeCall(lab, { url: '/api/agent/sid1/main/thoughts' });
  assert.equal(m.status, 200);
  assert.ok(JSON.parse(m.body).entries.some((e) => e.text === 'hi from main'));
  const a = await fakeCall(lab, { url: '/api/agent/sid1/a1/thoughts' });
  assert.equal(a.status, 200);
  assert.deepEqual(JSON.parse(a.body).entries.map((e) => e.text), ['sub says']);
  assert.equal((await fakeCall(lab, { url: '/api/agent/nosuch/main/thoughts' })).status, 404);
  } finally { await lab.close(); }
});

test('clean(): env-style KEY / SALT / SIG names, CLI credentials, vendor keys and opaque values are masked', () => {
  // fake values built at runtime
  const b64 = Buffer.from('not a real secret 123456').toString('base64');
  const mixed = 'abcDEF123' + 'ghiJKL456' + 'mnoPQR789';
  const cases = [
    [`DELETE_SIG_KEY=${b64} is set`, b64],
    [`HKDF_SALT=${b64}`, b64],
    [`SUPABASE_SERVICE_ROLE_KEY: ${mixed}`, mixed],
    ['TEST_ENC_KEY="short1"', 'short1'],
    ['LINE_HANDOFF_KEY=abc', '=abc'],
    ['curl -u admin:Hunter' + '2pass https://x', 'Hunter2pass'],
    ['curl --user=admin:Pw' + '12345 https://x', 'Pw12345'],
    ['sshpass -p S3cret' + 'Pw ssh pc03', 'S3cretPw'],
    ['mysql -uroot -pS3' + 'cret db', 'S3cret'],
    ['psql --password=abc' + '12 x', 'abc12'],
    ['skey_' + 'test_5xab12cd34ef56gh78ij', '5xab12cd34ef56gh78ij'],
    [`value=${mixed}`, mixed],
  ];
  for (const [input, secret] of cases) {
    const out = clean(input);
    assert.ok(!out.includes(secret), `${input} → ${out}`);
    assert.match(out, /\*\*\*/);
  }
  // ordinary commands and text stay readable
  for (const s of ['mkdir -p src/lib && npm test', 'git log -p -3', 'ssh -p 22 pc03', 'cat .env | grep SIG', 'the primary key: id column',
    'url=https://example.com/a/b', 'ts=2026-12-19T10:00:00Z', 'echo version=v1.2.3-beta', 'DELETE_SIG_KEY is set']) {
    assert.equal(clean(s), s);
  }
});
