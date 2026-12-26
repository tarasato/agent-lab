import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JournalCache, runEnded, runName, transcriptEnded, sessionAgents, agentFinished } from '../lib/workflow.mjs';
import { TranscriptTailer } from '../lib/transcript.mjs';
import { createLabServer } from '../server.mjs';

// All fixtures are fake files in a temp dir; real ~/.claude data is never read here.
const L = (o) => JSON.stringify(o);
const usage = { input_tokens: 10, output_tokens: 5 };
const working = (id) => L({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, usage, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't' + id, name: 'Read', input: { file_path: 'a.ts' } }] } });
const finished = () => [
  L({ type: 'assistant', message: { id: 'fin', usage, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'so', name: 'StructuredOutput', input: {} }] } }),
  L({ type: 'attachment', attachment: {} }),
  L({ type: 'user', toolEndsTurn: true, message: { content: [{ type: 'tool_result', tool_use_id: 'so', content: 'ok' }] } }),
].join('\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** project/<sid>.jsonl + one workflow run with agents: {aid: {phase, label, state: 'running'|'result'|'ended-transcript'}} */
function fixture({ sid = 'sess1', run = 'wf_run1', agents, runStatus = null }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-wfl-'));
  const dir = path.join(root, '-w-proj');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, sid + '.jsonl'), L({ type: 'assistant', cwd: '/w/proj', message: { id: 'm1', usage, content: [{ type: 'text', text: 'hi' }] } }) + '\n');
  const wf = path.join(dir, sid, 'subagents', 'workflows', run);
  fs.mkdirSync(wf, { recursive: true });
  const journal = [L({ type: 'launched' })];
  for (const [aid, a] of Object.entries(agents)) {
    journal.push(L({ type: 'started', key: 'k' + aid, agentId: aid, label: a.label, phase: a.phase }));
    fs.writeFileSync(path.join(wf, `agent-${aid}.meta.json`), L({ agentType: 'workflow-subagent', description: a.label, workflowPhase: a.phase, inWorkflowRun: true }));
    fs.writeFileSync(path.join(wf, `agent-${aid}.jsonl`), working(aid) + '\n' + (a.state === 'ended-transcript' || a.state === 'result' ? finished() + '\n' : ''));
    if (a.state === 'result') journal.push(L({ type: 'result', key: 'k' + aid, agentId: aid, result: { secret: 'never read' } }));
  }
  fs.writeFileSync(path.join(wf, 'journal.jsonl'), journal.join('\n') + '\n');
  if (runStatus) {
    fs.mkdirSync(path.join(dir, sid, 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, sid, 'workflows', run + '.json'), L({ runId: run, status: runStatus }));
  }
  return { root, dir, sid, run, wf, sessionDir: path.join(dir, sid) };
}

test('journal cache reads started / result incrementally; run status and transcript end markers', () => {
  const f = fixture({ agents: { a1: { phase: 'Build', label: 'build', state: 'result' }, a2: { phase: 'Verify', label: 'verify', state: 'running' } } });
  const jc = new JournalCache();
  const j = jc.read(path.join(f.wf, 'journal.jsonl'));
  assert.deepEqual([...j.started.keys()], ['a1', 'a2']);
  assert.deepEqual([...j.results], ['a1']);
  fs.appendFileSync(path.join(f.wf, 'journal.jsonl'), L({ type: 'result', agentId: 'a2' }) + '\n');
  assert.deepEqual([...jc.read(path.join(f.wf, 'journal.jsonl')).results], ['a1', 'a2'], 'appended result is seen');
  assert.equal(runEnded(f.sessionDir, f.run), false, 'no run file yet');
  fs.mkdirSync(path.join(f.sessionDir, 'workflows'));
  fs.writeFileSync(path.join(f.sessionDir, 'workflows', f.run + '.json'), L({ status: 'running' }));
  assert.equal(runEnded(f.sessionDir, f.run), false);
  fs.writeFileSync(path.join(f.sessionDir, 'workflows', f.run + '.json'), L({ status: 'completed', extra: 'x' }));
  assert.equal(runEnded(f.sessionDir, f.run), true);
  assert.equal(transcriptEnded(path.join(f.wf, 'agent-a1.jsonl')), true, 'toolEndsTurn record ends it');
  assert.equal(transcriptEnded(path.join(f.wf, 'agent-a2.jsonl')), false);
  // plain sub-agent ending with an end_turn reply
  const p = path.join(f.dir, 'plain.jsonl');
  fs.writeFileSync(p, L({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }) + '\n');
  assert.equal(transcriptEnded(p), false, 'end_turn only counts when asked');
  assert.equal(transcriptEnded(p, { endTurn: true }), true);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('sessionAgents / agentFinished: journal result, transcript end, whole run ended', () => {
  const f = fixture({ agents: { b1: { phase: 'Build', label: 'build', state: 'result' }, r1: { phase: 'Review', label: 'review', state: 'ended-transcript' }, v1: { phase: 'Verify', label: 'final-verify', state: 'running' } } });
  const recs = Object.fromEntries(sessionAgents(f.dir, f.sid).map((r) => [r.aid, r.done]));
  assert.deepEqual(recs, { b1: true, r1: true, v1: false });
  assert.equal(agentFinished(f.dir, f.sid, 'v1'), false);
  assert.equal(agentFinished(f.dir, f.sid, 'b1'), true);
  assert.equal(agentFinished(f.dir, f.sid, '../x'), false, 'ids are not paths');
  fs.mkdirSync(path.join(f.sessionDir, 'workflows'));
  fs.writeFileSync(path.join(f.sessionDir, 'workflows', f.run + '.json'), L({ status: 'completed' }));
  assert.ok(sessionAgents(f.dir, f.sid).every((r) => r.done), 'run ended -> every agent done');
  assert.equal(agentFinished(f.dir, f.sid, 'v1'), true);
  fs.rmSync(f.root, { recursive: true, force: true });
});

// A stopped run goes on under the same id and its old run file is still there. Times are ms after the run file.
const writeAt = (file, ms) => fs.utimesSync(file, ms / 1000, ms / 1000);
function resumable(agents) {
  const f = fixture({ agents, runStatus: 'killed' });
  const runFile = path.join(f.sessionDir, 'workflows', f.run + '.json');
  const t0 = Math.floor(Date.now() / 1000) * 1000 - 60000;
  for (const aid of Object.keys(agents)) writeAt(path.join(f.wf, `agent-${aid}.jsonl`), t0);
  writeAt(runFile, t0);
  return {
    ...f,
    late: (aid, ms) => writeAt(path.join(f.wf, `agent-${aid}.jsonl`), t0 + ms),
    work: (aid, label, ms) => {
      fs.writeFileSync(path.join(f.wf, `agent-${aid}.meta.json`), L({ description: label, workflowPhase: 'Check' }));
      fs.appendFileSync(path.join(f.wf, `agent-${aid}.jsonl`), working(aid) + '\n');
      writeAt(path.join(f.wf, `agent-${aid}.jsonl`), t0 + ms);
    },
    end: (status, ms) => { fs.writeFileSync(runFile, L({ status })); writeAt(runFile, t0 + ms); },
  };
}

test('resumed run: running again until its file is written again, only the agents of the stopped pass stay out', (t) => {
  const f = resumable({ k1: { phase: 'Check', label: 'check one', state: 'running' }, k2: { phase: 'Check', label: 'check two', state: 'running' } });
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const look = () => Object.fromEntries(sessionAgents(f.dir, f.sid).map((r) => [r.aid, [r.done, r.runState, agentFinished(f.dir, f.sid, r.aid)]]));
  f.late('k1', 109); // the last records of a stopped agent land just after the run file
  assert.deepEqual(look(), { k1: [true, 'stopped', true], k2: [true, 'stopped', true] });
  f.work('k2', 'check two', 30000); // goes on in its old transcript
  f.work('n1', 'check three', 30000);
  assert.deepEqual(look(), { k1: [true, 'running', true], k2: [false, 'running', false], n1: [false, 'running', false] });
  f.end('completed', 50000);
  assert.deepEqual(look(), { k1: [true, 'done', true], k2: [true, 'done', true], n1: [true, 'done', true] });
});

test('resumed run: the server shows its agents again and the run card reopens', (t) => {
  const f = resumable({ k1: { phase: 'Check', label: 'check one', state: 'running' } });
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: f.root });
  t.after(async () => { await lab.close(); fs.rmSync(f.root, { recursive: true, force: true }); });
  lab.transcripts.set(f.sid, path.join(f.dir, f.sid + '.jsonl'));
  lab.publish([{ ts: Date.now(), sid: f.sid, aid: 'k1', type: 'agent_start', phase: 'Check', batch: f.run }]);
  lab.sync();
  const s = lab.state.sessions[f.sid];
  assert.equal(s.agents.k1.status, 'done');
  f.work('n1', 'check two', 30000);
  lab.sync(); lab.sync(); lab.sweep();
  assert.deepEqual([s.agents.n1.status, s.agents.k1.status], ['working', 'done'], 'neither sync nor sweep closes it');
  f.end('completed', 50000);
  lab.sync();
  assert.equal(s.agents.n1.status, 'done');
  assert.deepEqual(s.workflow.map((e) => e.runState), ['stopped', 'running', 'done']);
});

test('a run gets the name of its script while it runs, or of its run file once it ended; sent once', (t) => {
  const f = fixture({ agents: { a1: { phase: 'Build', label: 'build', state: 'running' } } });
  const lab = createLabServer({ port: 0, projectsRoot: f.root });
  t.after(async () => { await lab.close(); fs.rmSync(f.root, { recursive: true, force: true }); });
  const workflows = path.join(f.sessionDir, 'workflows');
  const script = path.join(workflows, 'scripts', `release-notes-${f.run}.js`);
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(path.join(workflows, 'scripts', 'other-wf_run2.js'), '');
  lab.backfill();
  const s = lab.state.sessions[f.sid];
  const rows = () => s.workflow.map((e) => [e.batch, e.label, e.runState]);
  assert.equal(lab.sync(), 0, 'no name known, nothing to tell');
  fs.writeFileSync(script, '');
  assert.deepEqual([lab.sync(), lab.sync()], [1, 0]);
  assert.deepEqual(rows(), [[f.run, 'release-notes', undefined]]);
  // launched again from the script of another run: only the run file knows the name
  fs.rmSync(script);
  s.workflow = [];
  fs.writeFileSync(path.join(workflows, f.run + '.json'), L({ status: 'completed', workflowName: 'notes token=abc123def456 ' + 'and more '.repeat(9) }));
  assert.deepEqual([lab.sync(), lab.sync()], [2, 0]);
  assert.deepEqual(rows(), [[f.run, runName(f.sessionDir, f.run), 'done']]);
  assert.match(rows()[0][1], /^notes (?!.*abc123def456).*…$/, 'redacted and cut');
});

test('tail: new agents of a resumed run walk in', async (t) => {
  const f = resumable({ k1: { phase: 'Check', label: 'check one', state: 'running' } });
  const got = [];
  const tail = new TranscriptTailer({ projectDir: f.dir, emit: (e) => got.push(...e), pollMs: 20 });
  t.after(() => { tail.stop(); fs.rmSync(f.root, { recursive: true, force: true }); });
  tail.start();
  const of = (type) => got.filter((e) => e.type === type).map((e) => e.aid);
  assert.deepEqual(of('agent_start'), [], 'the stopped pass stays out');
  f.work('n1', 'check two', 30000);
  await sleep(250);
  assert.deepEqual([of('agent_start'), of('agent_stop')], [['n1'], []]);
  f.end('completed', 50000);
  await sleep(250);
  assert.deepEqual(of('agent_stop'), ['n1']);
});

test('tail: finished workflow agents never walk in; live ones leave on journal result / end record / run end', async () => {
  const f = fixture({ agents: {
    b1: { phase: 'Build', label: 'build', state: 'result' },
    r1: { phase: 'Review', label: 'review', state: 'ended-transcript' },
    x1: { phase: 'Fix', label: 'fix', state: 'running' },
    i1: { phase: 'Integrate', label: 'integrate', state: 'running' },
    v1: { phase: 'Verify', label: 'final-verify', state: 'running' },
  } });
  const got = [];
  const t = new TranscriptTailer({ projectDir: f.dir, emit: (e) => got.push(...e), pollMs: 20 });
  t.start();
  const started = () => got.filter((e) => e.type === 'agent_start').map((e) => e.aid).sort();
  const stopped = () => got.filter((e) => e.type === 'agent_stop').map((e) => e.aid).sort();
  assert.deepEqual(started(), ['i1', 'v1', 'x1'], 'only running agents are backfilled');
  // x1 gets its journal result, i1 writes its final StructuredOutput result
  fs.appendFileSync(path.join(f.wf, 'journal.jsonl'), L({ type: 'result', agentId: 'x1' }) + '\n');
  fs.appendFileSync(path.join(f.wf, 'agent-i1.jsonl'), finished() + '\n');
  await sleep(250);
  assert.deepEqual(stopped(), ['i1', 'x1']);
  // a new agent of a later phase appears while the run goes on
  fs.writeFileSync(path.join(f.wf, 'agent-n1.meta.json'), L({ description: 'late', workflowPhase: 'Verify' }));
  fs.writeFileSync(path.join(f.wf, 'agent-n1.jsonl'), working('n1') + '\n');
  await sleep(250);
  assert.ok(started().includes('n1'));
  // the whole run ends: everyone still inside leaves
  fs.mkdirSync(path.join(f.sessionDir, 'workflows'));
  fs.writeFileSync(path.join(f.sessionDir, 'workflows', f.run + '.json'), L({ status: 'completed' }));
  await sleep(250);
  t.stop();
  assert.deepEqual(stopped(), ['i1', 'n1', 'v1', 'x1']);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('workflow results and final state are safe and idempotent, even without a phase', async t => {
  const f = fixture({ agents: { a: { phase: '', label: 'job', state: 'running' } } });
  const lab = createLabServer({ port: 0, projectsRoot: f.root });
  t.after(async () => { await lab.close(); fs.rmSync(f.root, { recursive: true, force: true }); });
  lab.backfill();
  const s = lab.state.sessions[f.sid];
  assert.equal(s.agents.a.batch, f.run);
  fs.appendFileSync(path.join(f.wf, 'journal.jsonl'), L({ type: 'result', agentId: 'a', ok: false, result: 'private' }) + '\n');
  fs.mkdirSync(path.join(f.sessionDir, 'workflows'));
  fs.writeFileSync(path.join(f.sessionDir, 'workflows', f.run + '.json'), L({ status: 'cancelled' }));
  lab.sync();
  assert.equal(s.agents.a.outcome, 'failed');
  assert.equal(s.workflow[0].runState, 'stopped');
  assert.ok(!JSON.stringify(s).includes('private'));
  assert.equal(lab.sync(), 0);
});

test('server restart (hooks only): backfill rebuilds head + running workflow agents from files', async () => {
  const f = fixture({ agents: { b1: { phase: 'Build', label: 'build', state: 'result' }, v1: { phase: 'Verify', label: 'final-verify', state: 'running' } } });
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: f.root });
  lab.backfill();
  const s = lab.state.sessions[f.sid];
  assert.ok(s, 'session rebuilt');
  assert.equal(s.label, 'proj');
  assert.ok(s.agents.main);
  assert.deepEqual(Object.keys(s.agents).filter((k) => k !== 'main'), ['v1'], 'finished agent is not brought back');
  assert.deepEqual([s.agents.v1.status, s.agents.v1.label, s.agents.v1.phase], ['working', 'final-verify', 'Verify']);
  // hook fallback: no SubagentStart / SubagentStop hooks for workflow agents -> journal drives them
  fs.writeFileSync(path.join(f.wf, 'agent-w2.meta.json'), L({ description: 'second', workflowPhase: 'Verify' }));
  fs.writeFileSync(path.join(f.wf, 'agent-w2.jsonl'), working('w2') + '\n');
  fs.appendFileSync(path.join(f.wf, 'journal.jsonl'), L({ type: 'started', agentId: 'w2', label: 'second', phase: 'Verify' }) + '\n');
  lab.sync();
  assert.equal(s.agents.w2.status, 'working');
  fs.appendFileSync(path.join(f.wf, 'journal.jsonl'), L({ type: 'result', agentId: 'v1' }) + '\n');
  lab.sync();
  assert.equal(s.agents.v1.status, 'done');
  assert.equal(s.agents.w2.status, 'working');
  fs.mkdirSync(path.join(f.sessionDir, 'workflows'));
  fs.writeFileSync(path.join(f.sessionDir, 'workflows', f.run + '.json'), L({ status: 'completed' }));
  lab.sweep();
  assert.equal(s.agents.w2.status, 'done', 'sweep closes agents of an ended run');
  await lab.close();
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('hook-known session: a workflow agent first seen through a tool hook is closed by its journal result', async () => {
  const f = fixture({ agents: { v1: { phase: 'Verify', label: 'final-verify', state: 'running' } } });
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: f.root });
  lab.transcripts.set(f.sid, path.join(f.dir, f.sid + '.jsonl'));
  lab.publish([{ ts: Date.now(), sid: f.sid, aid: 'v1', type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'a.ts' }]);
  assert.equal(lab.state.sessions[f.sid].agents.v1.status, 'working');
  lab.sweep();
  assert.equal(lab.state.sessions[f.sid].agents.v1.status, 'working');
  fs.appendFileSync(path.join(f.wf, 'journal.jsonl'), L({ type: 'result', agentId: 'v1' }) + '\n');
  lab.sweep();
  assert.equal(lab.state.sessions[f.sid].agents.v1.status, 'done');
  await lab.close();
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('tail: a plain sub-agent that ended comes back when it is resumed (SendMessage)', async () => {
  const f = fixture({ agents: {} });
  const sub = path.join(f.sessionDir, 'subagents');
  const endTurn = (id) => L({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, usage, stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } });
  const resume = () => L({ type: 'user', isMeta: true, timestamp: new Date().toISOString(), message: { content: 'The coordinator sent a message while you were working' } });
  fs.writeFileSync(path.join(sub, 'agent-p1.meta.json'), L({ agentType: 'general-purpose', description: 'plain one' }));
  fs.writeFileSync(path.join(sub, 'agent-p1.jsonl'), working('p1') + '\n');
  // p2 already ended when the tailer starts: stays out until it is resumed
  fs.writeFileSync(path.join(sub, 'agent-p2.jsonl'), working('p2') + '\n' + endTurn('p2e') + '\n');
  const got = [];
  const t = new TranscriptTailer({ projectDir: f.dir, emit: (e) => got.push(...e), pollMs: 20 });
  t.start();
  try {
    const of = (type, aid) => got.filter((e) => e.type === type && e.aid === aid).length;
    assert.equal(of('agent_start', 'p1'), 1);
    assert.equal(of('agent_start', 'p2'), 0, 'ended plain agent does not walk in');
    fs.appendFileSync(path.join(sub, 'agent-p1.jsonl'), endTurn('p1e') + '\n');
    await sleep(250);
    assert.equal(of('agent_stop', 'p1'), 1, 'end_turn closes it');
    // a trailing end record while it is out does not bring it back
    fs.appendFileSync(path.join(sub, 'agent-p1.jsonl'), endTurn('p1f') + '\n');
    await sleep(150);
    assert.equal(of('agent_start', 'p1'), 1);
    // resumed: the coordinator's message and more work land in the same file
    fs.appendFileSync(path.join(sub, 'agent-p1.jsonl'), resume() + '\n' + working('p1r') + '\n');
    fs.appendFileSync(path.join(sub, 'agent-p2.jsonl'), resume() + '\n' + working('p2r') + '\n');
    await sleep(250);
    assert.equal(of('agent_start', 'p1'), 2, 'p1 walks back in');
    assert.equal(of('agent_start', 'p2'), 1, 'p2 walks in on resume');
    assert.equal(got.findLast((e) => e.type === 'agent_start' && e.aid === 'p1').label, 'plain one', 'label kept');
    assert.ok(got.some((e) => e.type === 'tool_start' && e.aid === 'p1' && e.toolUseId === 'tp1r'), 'resumed work is shown');
    assert.ok(got.some((e) => e.type === 'tool_start' && e.aid === 'p2' && e.toolUseId === 'tp2r'));
    const iStart = got.findLastIndex((e) => e.type === 'agent_start' && e.aid === 'p1');
    const iTool = got.findIndex((e) => e.type === 'tool_start' && e.toolUseId === 'tp1r');
    assert.ok(iStart < iTool, 'agent_start comes before the resumed work');
    // and it can finish again
    fs.appendFileSync(path.join(sub, 'agent-p1.jsonl'), endTurn('p1g') + '\n');
    await sleep(250);
    assert.equal(of('agent_stop', 'p1'), 2);
  } finally {
    t.stop();
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('tail dev restart: an ended plain sub-agent handed over by position() still walks back in on resume', async () => {
  const f = fixture({ agents: {} });
  const sub = path.join(f.sessionDir, 'subagents');
  const endTurn = (id) => L({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, usage, stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } });
  const resume = () => L({ type: 'user', isMeta: true, timestamp: new Date().toISOString(), message: { content: 'The coordinator sent a message while you were working' } });
  fs.writeFileSync(path.join(sub, 'agent-p1.jsonl'), working('p1') + '\n');
  const got = [];
  const t1 = new TranscriptTailer({ projectDir: f.dir, emit: (e) => got.push(...e), pollMs: 20 });
  t1.start();
  let t2 = null;
  try {
    const of = (type, aid) => got.filter((e) => e.type === type && e.aid === aid).length;
    fs.appendFileSync(path.join(sub, 'agent-p1.jsonl'), endTurn('p1e') + '\n');
    await sleep(250);
    assert.equal(of('agent_stop', 'p1'), 1);
    const pos = t1.position();
    t1.stop();
    assert.equal(pos.agents[Object.keys(pos.agents)[0]].done, true, 'revivable agent keeps its position');
    t2 = new TranscriptTailer({ projectDir: f.dir, emit: (e) => got.push(...e), pollMs: 20 });
    t2.start({ resume: pos });
    await sleep(100);
    assert.equal(of('agent_start', 'p1'), 1, 'no second walk-in on restart');
    fs.appendFileSync(path.join(sub, 'agent-p1.jsonl'), resume() + '\n' + working('p1r') + '\n');
    await sleep(250);
    assert.equal(of('agent_start', 'p1'), 2, 'walks back in after the restart');
    assert.ok(got.some((e) => e.type === 'tool_start' && e.toolUseId === 'tp1r'));
  } finally {
    t1.stop(); if (t2) t2.stop();
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
