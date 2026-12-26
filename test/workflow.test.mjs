import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JournalCache, runEnded, runName, scriptPhases, transcriptEnded, sessionAgents, agentFinished } from '../lib/workflow.mjs';
import { runsFor } from '../lib/runs.mjs';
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

test('a run left without a run file (session killed) is stopped once its agents went quiet', (t) => {
  const f = fixture({ agents: { a1: { phase: 'Build', label: 'build', state: 'running' }, a2: { phase: 'Build', label: 'docs', state: 'running' } } });
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const now = Date.now(), look = () => sessionAgents(f.dir, f.sid, { now, idleMs: 1000 }).map((r) => r.runState);
  writeAt(path.join(f.wf, 'agent-a1.jsonl'), now - 5000);
  assert.deepEqual(look(), ['running', 'running'], 'one is still at work');
  writeAt(path.join(f.wf, 'agent-a2.jsonl'), now - 5000);
  assert.deepEqual(look(), ['stopped', 'stopped']);
  writeAt(path.join(f.wf, 'agent-a2.jsonl'), now);
  assert.deepEqual(look(), ['running', 'running'], 'and goes on when one writes again');
});

test('the whole name of an agent reaches the map, from its meta file and from the journal alone', (t) => {
  const name = 'write:leaver-file-write-fails-state-dropped'; // 43 letters, a real one (40 without a break are masked as a key)
  const f = fixture({ agents: { a1: { phase: 'Build', label: name, state: 'running' }, a2: { phase: 'Build', label: name + '-2', state: 'running' } } });
  fs.writeFileSync(path.join(f.wf, 'agent-a2.meta.json'), L({ agentType: 'workflow-subagent' }));
  const lab = createLabServer({ port: 0, projectsRoot: f.root });
  t.after(async () => { await lab.close(); fs.rmSync(f.root, { recursive: true, force: true }); });
  lab.backfill();
  const [run] = runsFor(lab.state.sessions[f.sid], Date.now());
  assert.deepEqual(run.phases[0].agents.map((a) => a.label).sort(), [name, name + '-2']);
});

test('the steps of a workflow script are read, never run', () => {
  const titles = [
    ['', []],
    ['export const metal = { phases: [{ title: "no" }] }', []],
    ["export const meta = { name: 'x', phases: [{ title: 'Build' }, { title: 'Read', detail: 'title: no, {[' }] }", ['Build', 'Read']],
    ['const meta = {\n  // phases: [{ title: "old" }],\n  "phases": [ /* ] } */ { model: `m`, "title": "It\'s, {2}: \\"A\\"" }, // {\n    { title: `งาน` },\n  ],\n}', ['It\'s, {2}: "A"', 'งาน']],
    ["const meta = { title: 'run', more: { phases: [{ title: 'deep' }] }, phases: [{ steps: [{ title: 'deeper' }], title: 'A' }] }\nconst x = { phases: [{ title: 'later' }] }", ['A']],
    ["const meta = { phases: [{ title: make('B') }, { title: 'C' }, { title: 'cut", ['B', 'C', 'cut']],
    ["const meta = { phases: [{ title: 'D' } /* open", ['D']],
    ["// const meta: see below\nexport const meta={phases:[{title:'E'}]}", ['E']],
    ['const meta', []],
    ['const meta =', []],
  ];
  for (const [src, want] of titles) assert.deepEqual(scriptPhases(src), want, src);
});

test('the steps still to come are told once, when the run is first seen, and wait on the board', (t) => {
  const f = fixture({ agents: { a1: { phase: 'Check', label: 'check', state: 'running' } } });
  const lab = createLabServer({ port: 0, projectsRoot: f.root });
  t.after(async () => { await lab.close(); fs.rmSync(f.root, { recursive: true, force: true }); });
  const script = path.join(f.sessionDir, 'workflows', 'scripts', `release-${f.run}.js`);
  fs.mkdirSync(path.dirname(script), { recursive: true });
  const steps = ['Build', 'Check', '', 'Build', 'Ship token=abc123def456', ...Array.from({ length: 30 }, (_, i) => 'S' + i)];
  fs.writeFileSync(script, `export const meta = { name: 'release', phases: ${JSON.stringify(steps.map((title) => ({ title })))} }\n`);
  lab.backfill();
  const s = lab.state.sessions[f.sid];
  assert.deepEqual([lab.sync(), lab.sync()], [24, 0]);
  assert.deepEqual(s.workflow.slice(0, 2).map((e) => [e.batch, e.label, e.phase, e.runState]), [[f.run, 'release', 'Build', 'running'], [f.run, undefined, 'Check', undefined]]);
  const [run] = runsFor(s);
  assert.deepEqual(run.phases.slice(0, 4).map((p) => [p.name, p.state]), [['Build', 'done'], ['Check', 'running'], [s.workflow[2].phase, 'coming'], ['S0', 'coming']]);
  assert.ok(!JSON.stringify(s).includes('abc123def456'));
  // over: nothing is to come, and a run that ended before the lab saw it tells no steps
  fs.writeFileSync(path.join(f.sessionDir, 'workflows', f.run + '.json'), L({ status: 'completed' }));
  assert.equal(lab.sync(), 2, 'the agent stops, the run is done');
  assert.deepEqual(runsFor(s)[0].phases.map((p) => [p.name, p.state]), [['Build', 'done'], ['Check', 'done']]);
  s.workflow = [];
  assert.equal(lab.sync(), 1);
  assert.deepEqual(s.workflow.map((e) => [e.label, e.phase, e.runState]), [['release', undefined, 'done']]);
});

test('a run is running until its file says how it ended, and gets the name of its script or of that file; sent once', (t) => {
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
  assert.deepEqual([lab.sync(), lab.sync()], [1, 0], 'no name known yet');
  fs.writeFileSync(script, '');
  assert.deepEqual([lab.sync(), lab.sync()], [1, 0]);
  assert.deepEqual(rows(), [[f.run, undefined, 'running'], [f.run, 'release-notes', undefined]]);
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

test('server restart: a run that goes on gets its finished agents back, once and as finished', (t) => {
  const f = fixture({ agents: {
    b1: { phase: 'Build', label: 'build', state: 'result' },
    b2: { phase: 'Build', label: 'docs', state: 'running' },
    v1: { phase: 'Verify', label: 'final-verify', state: 'running' },
  } });
  fs.appendFileSync(path.join(f.wf, 'journal.jsonl'), L({ type: 'result', agentId: 'b2', ok: false }) + '\n');
  const ended = Math.floor(Date.now() / 1000) * 1000 + 60000; // (a file cannot be younger than its first line)
  writeAt(path.join(f.wf, 'agent-b1.jsonl'), ended);
  const labs = [], start = (state) => {
    const lab = createLabServer({ port: 0, projectsRoot: f.root });
    labs.push(lab);
    if (state) lab.restore(state);
    lab.backfill(ended + 5000);
    return [lab, lab.state.sessions[f.sid]];
  };
  t.after(async () => { for (const lab of labs) await lab.close(); fs.rmSync(f.root, { recursive: true, force: true }); });
  const [lab, s] = start();
  assert.deepEqual(['b1', 'b2', 'v1'].map((k) => [s.agents[k].status, s.agents[k].label, s.agents[k].phase, s.agents[k].outcome]),
    [['done', 'build', 'Build', undefined], ['done', 'docs', 'Build', 'failed'], ['working', 'final-verify', 'Verify', undefined]]);
  assert.equal(s.agents.b1.endedAt, ended, 'it ended when its transcript did');
  const [run] = runsFor(s);
  assert.deepEqual([run.state, run.count, run.done, run.failed, run.working], ['running', 3, 1, 1, 1]);
  lab.sync(ended + 6000); // (the name and state of the run)
  assert.equal(lab.sync(ended + 7000), 0, 'nothing is told again');
  // one that comes and goes between two looks is not missed
  fs.writeFileSync(path.join(f.wf, 'agent-b3.meta.json'), L({ description: 'quick', workflowPhase: 'Build' }));
  fs.writeFileSync(path.join(f.wf, 'agent-b3.jsonl'), finished() + '\n');
  assert.equal(lab.sync(ended + 8000), 2);
  assert.deepEqual([s.agents.b3.status, runsFor(s)[0].count], ['done', 4]);
  // development restart: one that has left the roster since then stays in the timeline only
  s.retired = [{ ...s.agents.b1 }];
  delete s.agents.b1;
  assert.deepEqual(Object.keys(start(lab.handoff())[1].agents), ['main', 'b2', 'v1', 'b3']);
  // once the run is over nobody comes back
  const runFile = path.join(f.sessionDir, 'workflows', f.run + '.json');
  fs.mkdirSync(path.dirname(runFile));
  fs.writeFileSync(runFile, L({ status: 'completed' }));
  writeAt(runFile, ended + 4000);
  assert.deepEqual(Object.keys(start()[1].agents), ['main']);
});

test('server restart: an agent that has been at work for longer than the idle time stays', async (t) => {
  const f = fixture({ agents: { v1: { phase: 'Verify', label: 'final-verify', state: 'running' } } });
  const lab = createLabServer({ port: 0, projectsRoot: f.root });
  t.after(async () => { await lab.close(); fs.rmSync(f.root, { recursive: true, force: true }); });
  const min = 60000, now = Math.floor(Date.now() / 1000) * 1000 + 45 * min, sub = path.join(f.sessionDir, 'subagents');
  fs.writeFileSync(path.join(sub, 'agent-p1.jsonl'), working('p1') + '\n');
  for (const file of [path.join(f.dir, f.sid + '.jsonl'), path.join(f.wf, 'agent-v1.jsonl'), path.join(sub, 'agent-p1.jsonl')]) writeAt(file, now - min);
  lab.backfill(now);
  const { v1, p1 } = lab.state.sessions[f.sid].agents;
  assert.ok(now - v1.lastAt > 40 * min && now - p1.lastAt > 40 * min, 'all that is known of them is when they began');
  assert.deepEqual([lab.sweep(now + 1000), v1.status, p1.status], [0, 'working', 'working']);
  assert.deepEqual([lab.sweep(now + 21 * min), v1.status, v1.outcome, p1.status], [2, 'done', 'stopped', 'done'], 'until they write no more');
});

test('server restart (hooks only): backfill rebuilds head + running workflow agents from files', async () => {
  const f = fixture({ agents: { b1: { phase: 'Build', label: 'build', state: 'result' }, v1: { phase: 'Verify', label: 'final-verify', state: 'running' } } });
  const lab = createLabServer({ port: 0, lan: false, demo: false, tail: false, projectsRoot: f.root });
  lab.backfill();
  const s = lab.state.sessions[f.sid];
  assert.ok(s, 'session rebuilt');
  assert.equal(s.label, 'proj');
  assert.ok(s.agents.main);
  assert.deepEqual(Object.keys(s.agents).filter((k) => k !== 'main').map((k) => [k, s.agents[k].status]).sort(), [['b1', 'done'], ['v1', 'working']]);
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
