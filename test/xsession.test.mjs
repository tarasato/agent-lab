import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createState, applyEvent } from '../lib/state.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';
import { parseJsonl } from '../lib/transcript.mjs';
import {
  sessionIndex, resolveMarker, markersFromRecord, tagAttrs, createScanner, createNameCache,
  namesFromText, countryOf, countryKey, projectSegment, seenSet,
} from '../lib/xsession.mjs';
import { createLabServer } from '../server.mjs';

const T0 = 1_700_000_000_000;
const SA = 'aaaaaaaa-1111-4111-8111-000000000001';
const SB = 'bbbbbbbb-2222-4222-8222-000000000002';
const SB2 = 'bbbbbbbb-3333-4333-8333-000000000003'; // shares an 8-char prefix with SB
const SUB = 'a1b2c3d4e5f6a7b8c'; // a sub-agent of SA (17 chars, like real ids)

function world() {
  const st = createState();
  for (const sid of [SA, SB, SB2]) applyEvent(st, sanitizeEvent({ ts: T0, sid, aid: 'main', type: 'session' }));
  applyEvent(st, sanitizeEvent({ ts: T0, sid: SA, aid: SUB, type: 'agent_start', label: 'Helper' }));
  const names = new Map([[SA, { agentName: 'Aurora' }], [SB, { agentName: 'Brimstone', customTitle: 'api work' }], [SB2, {}]]);
  return { st, idx: sessionIndex(st, names) };
}
const out = (to, sid = SA, aid = 'main') => ({ ts: T0, sid, aid, type: 'xmsg', _xto: to, k: 'toolu_1' });
const inb = (refs, handback = false, sid = SA, aid = 'main') => ({ ts: T0, sid, aid, type: 'xmsg', _xin: { refs, handback }, k: 'in:u1' });

test('sessionIndex: sid, unique prefix ≥ 8, agentName / custom title, sub-agent id', () => {
  const { idx } = world();
  assert.deepEqual(idx.resolve(SB), { sid: SB, aid: 'main' });
  assert.deepEqual(idx.resolve(SB.slice(0, 13)), { sid: SB, aid: 'main' });
  assert.equal(idx.resolve('bbbbbbbb'), null, 'ambiguous prefix');
  assert.equal(idx.resolve('bbbbbbb'), null, 'prefix shorter than 8');
  assert.deepEqual(idx.resolve('brimstone'), { sid: SB, aid: 'main' });
  assert.deepEqual(idx.resolve('API work'), { sid: SB, aid: 'main' });
  assert.deepEqual(idx.resolve(SUB), { sid: SA, aid: SUB });
  assert.equal(idx.resolve('main'), null);
  assert.equal(idx.resolve('nobody'), null);
});

test('resolver outbound: same-session target → talk only, other session (sid / prefix / agentName) → xmsg', () => {
  const { st, idx } = world();
  assert.equal(resolveMarker(st, idx, out(SUB)), null, 'own sub-agent: the talk animation covers it');
  assert.equal(resolveMarker(st, idx, out('Helper')), null, 'own agent by label');
  assert.equal(resolveMarker(st, idx, out('main')), null);
  assert.equal(resolveMarker(st, idx, out('Aurora')), null, 'own session name');
  assert.equal(resolveMarker(st, idx, out('nobody')), null);
  for (const to of [SB, SB.slice(0, 12), 'Brimstone']) {
    const x = resolveMarker(st, idx, out(to));
    assert.deepEqual(x, { ts: T0, sid: SA, aid: 'main', type: 'xmsg', k: 'toolu_1', toSid: SB, toAid: 'main', kind: 'xsession' }, to);
    assert.ok(sanitizeEvent(x));
  }
  // a sub-agent of another session writes to our head
  const y = resolveMarker(st, idx, out('Aurora', SB, 'zzzzzzzzzzzzzzzzz'));
  assert.deepEqual([y.sid, y.aid, y.toSid, y.toAid], [SB, 'zzzzzzzzzzzzzzzzz', SA, 'main']);
});

test('resolver inbound: peer hand-back from another session vs from the own session', () => {
  const { st, idx } = world();
  const cross = resolveMarker(st, idx, inb([SB], true));
  assert.deepEqual(cross, { ts: T0, sid: SB, aid: 'main', type: 'xmsg', k: 'in:u1', toSid: SA, toAid: 'main', kind: 'handback' });
  assert.equal(resolveMarker(st, idx, inb(['Brimstone'], false)).kind, 'xsession');
  const same = resolveMarker(st, idx, inb([SUB], true));
  assert.deepEqual(same, { ts: T0, sid: SA, aid: SUB, type: 'xmsg', k: 'in:u1', toSid: SA, toAid: 'main', kind: 'handback' });
  // applied: the same-session one is the talk 'report' animation
  applyEvent(st, sanitizeEvent(same));
  assert.deepEqual(st.sessions[SA].talk, { from: SUB, to: 'main', kind: 'report', at: T0 });
  assert.equal(resolveMarker(st, idx, inb(['nobody'])), null);
  assert.equal(resolveMarker(st, idx, inb([SUB], true, SA, SUB)), null, 'from itself');
});

test('markers: SendMessage to/recipient, peer origin, tags (attributes only, never bodies)', () => {
  const asst = { type: 'assistant', timestamp: new Date(T0).toISOString(), message: { content: [
    { type: 'tool_use', id: 'toolu_9', name: 'SendMessage', input: { to: 'Brimstone', message: 'SECRET BODY' } },
    { type: 'tool_use', id: 'toolu_8', name: 'SendMessage', input: { recipient: SB, content: 'SECRET BODY' } },
    { type: 'tool_use', id: 'toolu_7', name: 'SendMessage', input: { to: 'main', message: 'x' } },
    { type: 'tool_use', id: 'toolu_6', name: 'Read', input: { file_path: '/x' } },
  ] } };
  const m = markersFromRecord(asst, { sid: SA });
  assert.deepEqual(m.map((x) => [x._xto, x.k]), [['Brimstone', 'toolu_9'], [SB, 'toolu_8']]);
  assert.ok(!JSON.stringify(m).includes('SECRET'));

  const peer = { type: 'user', uuid: 'u-1', origin: { kind: 'peer', from: SB, name: 'x', senderTaskId: 't', body: 'SECRET BODY', handback: true, handbackReportText: 'SECRET' }, message: { role: 'user', content: '<agent-message from="zzz">SECRET BODY</agent-message>' } };
  const p = markersFromRecord(peer, { sid: SA, ts: T0 });
  assert.deepEqual(p, [{ ts: T0, sid: SA, aid: 'main', type: 'xmsg', _xin: { refs: [SB], handback: true }, k: 'in:u-1' }]);
  assert.deepEqual(markersFromRecord({ ...peer, origin: { kind: 'channel', from: 'telegram' } }, { sid: SA, ts: T0 })[0]._xin.refs, ['zzz'], 'known non-peer origins fall back to the tag');
  assert.deepEqual(markersFromRecord({ ...peer, origin: { kind: 'relay', from: SB } }, { sid: SA, ts: T0 })[0]._xin.refs, [SB], 'unknown origin kind with a from');

  const tagged = { type: 'user', uuid: 'u-2', message: { role: 'user', content: [{ type: 'text', text: `<cross-session-message from="Brimstone" session="${SB}" name="bob">SECRET BODY</cross-session-message>` }] } };
  const t = markersFromRecord(tagged, { sid: SA, ts: T0 });
  assert.deepEqual(t[0]._xin.refs, [SB, 'Brimstone', 'bob']);
  assert.ok(!JSON.stringify(t).includes('SECRET'));
  assert.deepEqual(markersFromRecord({ type: 'user', message: { content: [{ type: 'tool_result', content: '<agent-message from="x">' }] } }, { sid: SA }), []);
});

test('tagAttrs: parses only the opening tag attributes', () => {
  assert.deepEqual(tagAttrs('hi <agent-message from="abc" summary="s">body from="evil"</agent-message>'), { tag: 'agent-message', attrs: { from: 'abc', summary: 's' } });
  assert.deepEqual(tagAttrs("<cross-session-message session='x'>"), { tag: 'cross-session-message', attrs: {} }, 'double quotes only');
  assert.equal(tagAttrs('no tags here'), null);
  assert.equal(tagAttrs('x'.repeat(5000) + '<agent-message from="late">'), null, 'only the head of the text');
});

test('parser (tail mode) emits markers that publish() resolves; same-session peer → talk report', async () => {
  const lines = [
    { type: 'assistant', timestamp: new Date(T0).toISOString(), message: { id: 'm1', content: [{ type: 'tool_use', id: 'toolu_x', name: 'SendMessage', input: { to: SB, message: 'SECRET' } }] } },
    { type: 'user', uuid: 'u-5', timestamp: new Date(T0 + 1).toISOString(), origin: { kind: 'peer', from: SUB, handback: true, body: 'SECRET' }, message: { role: 'user', content: 'SECRET' } },
  ].map((j) => JSON.stringify(j)).join('\n');
  const evs = parseJsonl(lines, { sid: SA, aid: 'main' });
  assert.equal(evs.filter((e) => e.type === 'xmsg').length, 2);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-'));
  const lab = createLabServer({ port: 0, demo: false, tail: false, projectsRoot: tmp, sysmon: false, repos: false, backfill: false });
  try {
    lab.publish([{ ts: T0, sid: SA, aid: 'main', type: 'session' }, { ts: T0, sid: SB, aid: 'main', type: 'session' }, { ts: T0, sid: SA, aid: SUB, type: 'agent_start' }]);
    lab.publish(evs);
    assert.deepEqual(lab.state.sessions[SA].talk.kind, 'report');
    lab.publish(evs); // replay: deduped
    const L = lab.state.links;
    assert.ok(L.some((l) => l.k === 'toolu_x' && l.kind === 'xsession' && l.to.sid === SB), 'cross-session send');
    assert.equal(L.filter((l) => l.k === 'toolu_x').length, 1);
    assert.equal(L.filter((l) => l.k === 'in:u-5').length, 1);
    assert.ok(!JSON.stringify(lab.state).includes('SECRET'));
  } finally { await lab.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('hook mode: a SendMessage talkTo naming another session becomes an xmsg in publish()', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-'));
  const lab = createLabServer({ port: 0, demo: false, tail: false, projectsRoot: tmp, sysmon: false, repos: false, backfill: false });
  try {
    lab.publish([{ ts: T0, sid: SA, aid: 'main', type: 'session' }, { ts: T0, sid: SB, aid: 'main', type: 'session' }]);
    lab.publish([{ ts: T0 + 5, sid: SA, aid: 'main', type: 'tool_start', tool: 'SendMessage', station: 'talk', toolUseId: 'toolu_h', talkTo: SB.slice(0, 10), talkKind: 'task' }]);
    assert.deepEqual(lab.state.links.map((l) => [l.k, l.from.sid, l.to.sid, l.kind]), [['toolu_h', SA, SB, 'xsession']]);
    // a sub-agent's message to another session (talkTo is 'main' for it: _xto from the hook)
    lab.publish([{ ts: T0 + 6, sid: SB, aid: 'subagent-zz', type: 'tool_start', tool: 'SendMessage', toolUseId: 'toolu_s', talkTo: 'main', talkKind: 'report', _xto: SA }]);
    assert.ok(lab.state.links.some((l) => l.k === 'toolu_s' && l.from.aid === 'subagent-zz' && l.to.sid === SA));
  } finally { await lab.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('scanner: reads only appended bytes, prefilters, dedupes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-'));
  const f = path.join(tmp, SA + '.jsonl');
  const send = (id) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'SendMessage', input: { to: SB, message: 'm' } }] } }) + '\n';
  const filler = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(2000) }] } }) + '\n';
  try {
    fs.writeFileSync(f, send('old1') + filler.repeat(50));
    const sc = createScanner();
    assert.deepEqual(sc.scan([{ sid: SA, file: f }]), [], 'a new transcript starts at its end');
    assert.equal(sc.stats.bytesRead, 0);
    const before = fs.statSync(f).size;
    fs.appendFileSync(f, filler + send('new1'));
    const m = sc.scan([{ sid: SA, file: f }]);
    assert.deepEqual(m.map((x) => x.k), ['new1']);
    assert.equal(sc.stats.bytesRead, fs.statSync(f).size - before, 'only the appended bytes');
    assert.equal(sc.stats.parsed, 1, 'the filler line never reaches JSON.parse');
    assert.deepEqual(sc.scan([{ sid: SA, file: f }]), [], 'nothing new');
    // a half-written line waits for its newline
    const line = send('new2');
    fs.appendFileSync(f, line.slice(0, 30));
    assert.deepEqual(sc.scan([{ sid: SA, file: f }]), []);
    fs.appendFileSync(f, line.slice(30) + send('new1'));
    assert.deepEqual(sc.scan([{ sid: SA, file: f }]).map((x) => x.k), ['new2'], 'new1 again is deduped');
    // budget: at most `budget` bytes per call
    const small = createScanner({ budget: 4096 });
    small.scan([{ sid: SA, file: f }]);
    fs.appendFileSync(f, filler.repeat(10) + send('late'));
    let got = [], calls = 0;
    while (!got.length && calls < 20) { got = small.scan([{ sid: SA, file: f }]); calls++; }
    assert.deepEqual(got.map((x) => x.k), ['late']);
    assert.ok(calls > 3, 'spread over several ticks');
    const s = seenSet(3);
    for (const k of ['a', 'b', 'c', 'd']) assert.equal(s.add(k), true);
    assert.equal(s.add('d'), false);
    assert.equal(s.add('a'), true, 'forgotten after max keys');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('names + country: agent-name / custom-title from the tail, cached by mtime; hashed key', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-'));
  const dir = path.join(tmp, '-home-me-works-my-app');
  fs.mkdirSync(dir);
  const f = path.join(dir, SA + '.jsonl');
  try {
    fs.writeFileSync(f, JSON.stringify({ type: 'custom-title', customTitle: 'Fix login', sessionId: SA }) + '\n');
    const nc = createNameCache();
    assert.deepEqual(nc.get(f), { agentName: '', customTitle: 'Fix login' });
    fs.appendFileSync(f, JSON.stringify({ type: 'agent-name', agentName: 'Aurora', sessionId: SA }) + '\n');
    const t = new Date(Date.now() + 5000); fs.utimesSync(f, t, t);
    assert.deepEqual(nc.get(f), { agentName: 'Aurora', customTitle: 'Fix login' });
    assert.equal(nc.get(path.join(dir, 'missing.jsonl')), null);
    assert.deepEqual(namesFromText('{"type":"agent-name","agentName":"  "}'), { agentName: '', customTitle: '' });

    assert.equal(projectSegment('-home-me-works-my-app', 'my-app'), 'my-app');
    assert.equal(projectSegment('-home-me-works-my-app', ''), 'app');
    assert.equal(projectSegment('-home-me-works-my.app', 'my.app'), 'my.app');
    const k = countryKey('-home-me-works-my-app');
    assert.match(k, /^p[0-9a-f]{12}$/);
    assert.deepEqual(countryOf('-home-me-works-my-app', { agentName: 'Aurora' }, 'my-app'), { name: 'Aurora', key: k });
    assert.equal(countryOf('-home-me-works-my-app', { customTitle: 'Fix login' }).name, 'Fix login');
    assert.equal(countryOf('-home-me-works-my-app', {}, 'my-app').name, 'my-app');
    assert.equal(countryOf('-x', { agentName: 'Long name '.repeat(8) }).name.length, 32);
    assert.ok(sanitizeEvent({ type: 'country', sid: SA, ...countryOf('-home-me-works-my-app', {}, 'my-app') }));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('server sync(): country from the transcript folder + names, scanner finds appended messages', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xs-'));
  const dir = path.join(tmp, '-home-me-works-aurora-app');
  fs.mkdirSync(dir);
  const fa = path.join(dir, SA + '.jsonl'), fb = path.join(dir, SB + '.jsonl');
  fs.writeFileSync(fa, JSON.stringify({ type: 'agent-name', agentName: 'Aurora', sessionId: SA }) + '\n');
  fs.writeFileSync(fb, JSON.stringify({ type: 'agent-name', agentName: 'Brimstone', sessionId: SB }) + '\n');
  const lab = createLabServer({ port: 0, demo: false, tail: false, projectsRoot: tmp, sysmon: false, repos: false, backfill: false, syncMs: 1e9 });
  try {
    lab.publish([{ ts: Date.now(), sid: SA, aid: 'main', type: 'session', cwd: 'aurora-app' }, { ts: Date.now(), sid: SB, aid: 'main', type: 'session' }]);
    lab.transcripts.set(SA, fa); lab.transcripts.set(SB, fb);
    lab.sync();
    assert.deepEqual(lab.state.sessions[SA].country, { name: 'Aurora', key: countryKey('-home-me-works-aurora-app') });
    assert.equal(lab.state.sessions[SB].country.name, 'Brimstone');
    fs.appendFileSync(fa, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: 'toolu_scan', name: 'SendMessage', input: { to: 'Brimstone', message: 'SECRET' } }] } }) + '\n');
    fs.appendFileSync(fb, JSON.stringify({ type: 'user', uuid: 'u-77', timestamp: new Date().toISOString(), origin: { kind: 'peer', from: 'Aurora', handback: true, body: 'SECRET' }, message: { content: 'SECRET' } }) + '\n');
    lab.sync();
    const L = lab.state.links;
    // the receiver's inbound record of the same message is merged into the sender's one
    assert.deepEqual(L.map((l) => [l.k, l.from.sid, l.to.sid, l.kind]), [['toolu_scan', SA, SB, 'xsession']]);
    assert.ok(!JSON.stringify(lab.state).includes('SECRET'));
    assert.ok(!JSON.stringify(lab.state).includes('/home/me'), 'no paths in the state');
  } finally { await lab.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('reducer: same-session inbound peer → talk report for a sub-agent, never overwrites the SendMessage talk', () => {
  const { st } = world();
  // hook first: the sub-agent's SendMessage to main → talk report + link
  applyEvent(st, sanitizeEvent({ ts: T0 + 10, sid: SA, aid: SUB, type: 'tool_start', tool: 'SendMessage', toolUseId: 'toolu_9', talkTo: 'main', talkKind: 'report' }));
  assert.equal(st.sessions[SA].talk.kind, 'report');
  const at = st.sessions[SA].talk.at;
  // then the scanner reads the main transcript's peer record (not a hand-back)
  applyEvent(st, { ts: T0 + 2000, sid: SA, aid: SUB, type: 'xmsg', k: 'in:u7', toSid: SA, toAid: 'main', kind: 'send' });
  assert.deepEqual({ ...st.sessions[SA].talk }, { from: SUB, to: 'main', kind: 'report', at });
  // no hook (tail mode): the peer record alone → report, not chat
  const w = world();
  applyEvent(w.st, { ts: T0 + 3000, sid: SA, aid: SUB, type: 'xmsg', k: 'in:u8', toSid: SA, toAid: 'main', kind: 'send' });
  assert.equal(w.st.sessions[SA].talk.kind, 'report');
});

test('resolveMarker: a lazy index is built only for refs outside the own session', () => {
  const { st, idx } = world();
  let built = 0;
  const lazy = () => { built++; return idx; };
  assert.equal(resolveMarker(st, lazy, out(SUB)), null);
  assert.equal(resolveMarker(st, lazy, out('main')), null);
  const same = resolveMarker(st, lazy, inb([SUB]));
  assert.equal(same.kind, 'send');
  assert.equal(built, 0, 'own-session targets: no index');
  assert.equal(resolveMarker(st, lazy, out(SB)).toSid, SB);
  assert.equal(built, 1);
});
