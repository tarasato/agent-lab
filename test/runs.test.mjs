import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { applyEvent, createState, snapshot } from '../lib/state.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';
import { countries } from '../lib/world.mjs';
import { jobsFor, runsFor, share, shipments, splitRuns, timeline, RUN_KEEP_MS } from '../lib/runs.mjs';
import { swarmScript } from '../lib/demo.mjs';
import { I18N } from '../public/i18n.js';

const lib = new URL('../lib/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export function resolve(s, c, next) { return next(s.startsWith('/lib/') ? ${JSON.stringify(lib)} + s.slice(5) : s, c); }`));
const { populate, newBoard } = await import('../public/node.js');
const { drawExpansions } = await import('../public/node-art.js');
const { agentCount, colors, detailHTML, jobCounts, jobHTML, jobLine, jobNote, lasted, lastOutput, progress, runPlaque } = await import('../public/runs.js');

function fixture() {
  const state = createState();
  const add = (ts, aid, type, data = {}) => applyEvent(state, sanitizeEvent({ ts, sid: 's', aid, type, ...data }));
  add(1, 'main', 'prompt');
  return { s: state.sessions.s, state, add };
}

test('run projection is ordered, pure, deduplicated, and distinguishes tool errors from failed jobs', () => {
  const { add, s, state } = fixture();
  add(2, 'parent', 'tool_start', { station: 'summon', toolUseId: 'call', spawnLabel: 'audit' });
  add(4, 'a', 'agent_start', { batch: 'w', phase: 'Scan', parentToolUseId: 'call' });
  add(9, 'b', 'agent_start', { batch: 'w' });
  add(10, 'b', 'agent_stop', { ok: false });
  add(11, 'b', 'agent_start', { batch: 'w' });
  add(12, 'a', 'tool_end', { station: 'flask', ok: false });
  add(13, 'a', 'agent_stop');
  add(14, 'c', 'agent_start', { batch: 'x', phase: 'Scan' });
  add(15, 'c', 'wait');
  const before = snapshot(state);
  const [r, x] = runsFor(s);
  assert.deepEqual(r.phases.map(p => p.name), ['Scan', '']);
  assert.equal(r.phases[0].agents[0].parent, 'parent');
  assert.equal(r.phases[1].agents[0].start, 11);
  assert.equal(x.waiting, 1);
  assert.equal(r.total, null);
  assert.equal(progress(r, I18N.en.runs), 'done 1 · working 1');
  assert.equal(r.count, 2);
  assert.deepEqual(snapshot(state), before);
  add(16, 'b', 'agent_stop', { ok: false });
  add(17, 'main', 'session_end');
  const [failed, stopped] = runsFor(snapshot(state).sessions.s);
  assert.deepEqual([failed.state, failed.failed, failed.end, stopped.state], ['failed', 1, 16, 'stopped']);
});

test('only declared phases come next, escaped detail has one common time scale and one button per job', () => {
  const { add, s } = fixture();
  for (const phase of ['Plan', 'Ship']) add(1000, 'main', 'workflow', { batch: 'w', phase, label: 'Release' });
  add(1000, 'a', 'agent_start', { batch: 'w', phase: 'Plan', label: '<img onerror=1>' + 'x'.repeat(50) });
  add(3000, 'b', 'agent_start', { batch: 'w', phase: 'Plan' });
  add(6000, 'b', 'agent_stop', { ok: false });
  const [r] = runsFor(s);
  assert.equal(r.name, 'Release');
  assert.deepEqual(r.phases.map(p => p.state), ['running', 'coming']);
  assert.deepEqual(timeline(r, 11000)[0].map(b => [b.left, b.width]), [[0, 1], [0.2, 0.3]]);
  const html = detailHTML(r, 11000, I18N.en.runs);
  assert.equal(html.match(/data-agent=/g).length, 2);
  assert.equal(html.match(/class="run-track"/g).length, 2);
  assert.match(html, /Longest/);
  assert.match(html, /failed 1/);
  assert.match(html, /queued/);
  assert.ok(!html.includes('<img') && !html.includes('x'.repeat(41)));
  assert.ok(!detailHTML(r, 11000, I18N.th.runs).includes('Longest'));
});

test('steps keep the order of the script: over before the lab looked, at work, queued; between two steps the run goes on', () => {
  const { add, s } = fixture();
  const steps = () => runsFor(s)[0].phases.map(p => p.name + ' ' + p.state);
  add(5, 'c', 'agent_start', { batch: 'w', phase: 'Check' });
  for (const phase of ['Build', 'Check', 'Fix', 'Ship']) add(10, 'main', 'workflow', { batch: 'w', phase, runState: 'running' });
  assert.deepEqual(steps(), ['Build done', 'Check running', 'Fix coming', 'Ship coming']);
  add(20, 'x', 'agent_start', { batch: 'w', phase: 'Extra' }); // not in the script
  add(30, 'c', 'agent_stop');
  add(31, 'x', 'agent_stop');
  assert.deepEqual(steps(), ['Build done', 'Check done', 'Extra done', 'Fix coming', 'Ship coming']);
  assert.equal(runsFor(s)[0].state, 'running');
  add(40, 's', 'agent_start', { batch: 'w', phase: 'Ship' });
  add(50, 's', 'agent_stop', { ok: false });
  add(60, 'main', 'workflow', { batch: 'w', runState: 'failed' });
  assert.deepEqual(steps(), ['Build done', 'Check done', 'Fix done', 'Extra done', 'Ship failed']);
  // stopped after the first step: what was still to come is not shown any more
  for (const phase of ['One', 'Two']) add(70, 'main', 'workflow', { batch: 'v', phase, runState: 'running' });
  add(71, 'o', 'agent_start', { batch: 'v', phase: 'One' });
  add(72, 'main', 'workflow', { batch: 'v', runState: 'stopped' });
  assert.deepEqual(runsFor(s)[1].phases.map(p => p.name), ['One']);
  // the second step was quicker to start: the numbers still are those of the script
  for (const phase of ['Trial', 'Read']) add(80, 'main', 'workflow', { batch: 'u', phase, runState: 'running' });
  add(81, 'r', 'agent_start', { batch: 'u', phase: 'Read' });
  add(82, 't', 'agent_start', { batch: 'u', phase: 'Trial' });
  assert.deepEqual(runsFor(s)[2].phases.map(p => p.name), ['Trial', 'Read']);
});

test('run and phase plaques omit zero failures and finished work, even in an open run', () => {
  const { add, s } = fixture();
  add(100, 'a', 'agent_start', { batch: 'w', phase: 'Plan' });
  add(200, 'a', 'agent_stop');
  add(300, 'b', 'agent_start', { batch: 'w', phase: 'Review' });
  const [open] = runsFor(s), t = I18N.en.runs;
  assert.equal(runPlaque(open, 'Workflow 1', 1100, t), 'WORKFLOW 1 · running · 0:01');
  assert.equal(progress(open.phases[0], t), 'done 1');
  assert.equal(progress(open.phases[1], t), 'done 0 · working 1');
  add(2100, 'b', 'agent_stop', { ok: false });
  const [closed] = runsFor(s);
  assert.equal(runPlaque(closed, 'Workflow 1', 3000, t), 'WORKFLOW 1 · failed · 0:02 · failed 1');
  assert.equal(progress(closed.phases[1], t), 'done 0/1 · failed 1');
  assert.doesNotMatch(detailHTML(closed, 3000, t), /working 0|failed 0/);
});

test('localized agent counts on both board rows and in run details', () => {
  const { add, s } = fixture();
  add(100, 'a', 'agent_start', { batch: 'w', phase: 'Plan' });
  add(200, 'a', 'agent_stop');
  const board = newBoard();
  populate(board, s, 300);
  for (const [lang, one, many] of [['en', '1 agent', '2 agents'], ['th', '1 เอเจนต์', '2 เอเจนต์']]) {
    const t = I18N[lang].runs;
    assert.equal(agentCount(1, t), one);
    assert.equal(agentCount(2, t), many);
    const labels = [];
    const g = new Proxy({}, { get: (_, key) => s => { if (key === 'fillText') labels.push(s); } });
    drawExpansions(g, board, t, 300, true, false);
    assert.equal(labels.filter(s => s.includes(one + ' ·') || s.includes(one + '   ·')).length, 2);
    const html = detailHTML(board.expansions[0].run, 300, t);
    assert.ok(html.includes(one + ' ·'));
    assert.doesNotMatch(html, /working 0|failed 0|1 agents/);
  }
});

test('ten minutes from run end, last ten per session survive roster pruning and reload', () => {
  const { add, state, s } = fixture();
  for (let i = 1; i <= 13; i++) {
    add(i * 100, 'a' + i, 'agent_start', { batch: 'w' + i });
    add(i * 100 + 1, 'a' + i, 'agent_stop');
  }
  const now = RUN_KEEP_MS + 1301;
  assert.equal(splitRuns(runsFor(s), now - 1).visible.length, 1);
  add(now + 1, 'new', 'agent_start');
  assert.ok(!s.agents.a13);
  const { visible, recent } = splitRuns(runsFor(snapshot(state).sessions.s), now);
  assert.equal(visible.length, 0);
  assert.deepEqual(recent.map(r => r.id), Array.from({ length: 10 }, (_, i) => 'w' + (13 - i)));
  assert.ok(countries(state, now)[0].quarters.every(q => q.kind !== 'workflow'));
});

test('an announced phase needs no invented agents, shares the normal redaction path and is session-local', () => {
  const { add, state, s } = fixture();
  add(100, 'main', 'workflow', { batch: 'w', label: 'token=abcdefghijklmnop', phase: 'Design', runState: 'running' });
  const [plan] = runsFor(s);
  assert.equal(plan.phases[0].state, 'coming');
  assert.equal(plan.total, null);
  assert.ok(!JSON.stringify(plan).includes('abcdefghijklmnop'));
  assert.doesNotThrow(() => detailHTML(plan, 101, I18N.en.runs));
  for (let i = 0; i < 17; i++) {
    add(200 + i, 'a' + i, 'agent_start', { batch: 'w', phase: 'Design' });
    if (i < 12) add(300 + i, 'a' + i, 'agent_stop');
  }
  applyEvent(state, { sid: 'other', ts: 333, aid: 'a0', type: 'agent_start', batch: 'w', phase: 'Test' });
  assert.equal(progress(runsFor(s)[0], I18N.en.runs), 'done 12 · working 5');
  assert.equal(runsFor(state.sessions.other)[0].count, 1);
  add(400, 'main', 'workflow', { batch: 'w', runState: 'stopped' });
  assert.equal(runsFor(s)[0].state, 'stopped');
});

test('swarm has two simultaneous runs, one finished, four phases and 50 individual release chips', () => {
  const { add, s } = fixture();
  for (const [sec, aid, type, data] of swarmScript()) if (sec <= 61) add(1000 + sec * 1000, aid, type, data);
  const runs = runsFor(s);
  assert.deepEqual(runs.map(r => r.state), ['running', 'done', 'running']);
  assert.deepEqual([runs[0].count, runs[0].phases.length, runs[0].failed], [50, 4, 1]);
  const board = newBoard();
  populate(board, s, 62000);
  assert.equal(board.chips.size, 1);
  assert.equal(board.jobs.size, 52);
  const draw = (time, still) => {
    const calls = [], ctx = new Proxy({}, { get: (_, k) => (...args) => { if (k !== 'measureText') calls.push([k, ...args]); } });
    drawExpansions(ctx, board, I18N.en.runs, time, still, false);
    return calls;
  };
  assert.deepEqual(draw(62010, true), draw(62080, true));
  assert.notDeepEqual(draw(62010, false), draw(62080, false));
});

test('independent expansion boards and 64 chips per run fit the parcel, including wide and uneven pipelines', () => {
  const { add, s } = fixture();
  for (const n of [1, 7]) for (let i = 0; i < 64; i++) {
    const aid = n + '-' + i;
    add(10 + i, aid, 'agent_start', { batch: 'w' + n, phase: 'P' + (i % n) });
    if (i % 2) add(100 + i, aid, 'agent_stop');
  }
  const b = newBoard();
  populate(b, s, 200);
  assert.equal(b.jobs.size, 128);
  const boxes = [];
  let y = b.baseHeight;
  for (const e of b.expansions) {
    assert.ok(e.box.y > y);
    y = e.box.y + e.box.h;
    assert.ok(y < b.height && e.box.x + e.box.w < b.width);
    for (const p of e.blocks) for (const r of [p.box, ...p.chips.map(c => c.box)]) {
      assert.ok(r.x >= e.box.x && r.x + r.w <= e.box.x + e.box.w && r.y + r.h <= y);
      assert.ok(boxes.every(o => r.x >= o.x + o.w || o.x >= r.x + r.w || r.y >= o.y + o.h || o.y >= r.y + r.h));
      boxes.push(r);
    }
  }
});

test('background jobs: what runs comes first, with its own numbers or its last output, never an estimate', () => {
  const now = 10_000_000, t = I18N.en, job = (id, more) => ({ id, aid: 'main', kind: 'shell', label: id, station: 'flask', at: now - 65_000, endedAt: null, state: 'running', ...more });
  const over = (id, state, ago, more) => job(id, { state, endedAt: now - ago, ...more });
  const s = { background: [over('old', 'done', RUN_KEEP_MS), over('a', 'done', 9000), job('late', { at: now - 5 }), over('b', 'failed', 100), job('early')] };
  assert.deepEqual(jobsFor(s, now).map(j => j.id), ['early', 'late', 'b', 'a']);
  assert.deepEqual([jobsFor(null, now), jobsFor({}, now)], [[], []]);
  const all = {
    count: job('j', { n: 6, of: 24, said: now }), percent: job('j', { pct: 45.5 }), quiet: job('j', { said: now - 12_400 }), older: job('j', { said: now - 3 * 60_000 }),
    oldest: job('j', { said: now - 7_300_000 }), mute: job('j'), watch: job('j', { kind: 'watch', said: now }), done: over('j', 'done', 1, { n: 6, of: 24 }), failed: over('j', 'failed', 1, { pct: 62 }), stopped: over('j', 'stopped', 1),
  };
  const each = f => Object.fromEntries(Object.entries(all).map(([k, j]) => [k, f(j)]));
  assert.deepEqual(each(share), { count: 0.25, percent: 0.455, quiet: null, older: null, oldest: null, mute: null, watch: null, done: 1, failed: 0.62, stopped: null });
  assert.deepEqual(each(j => jobNote(j, now, t)), { count: '6/24', percent: '45%', quiet: 'last output 12s ago', older: 'last output 3m ago', oldest: 'last output 2h ago',
    mute: 'no output yet', watch: 'last output 0s ago', done: 'done', failed: 'failed · 62%', stopped: 'stopped' });
  assert.deepEqual([all.count, all.watch, all.failed].map(j => jobLine(j, now, t)), ['running · 6/24', 'watching · last output 0s ago', 'failed · 62%']);
  assert.deepEqual([lasted(all.count, now), lasted(job('j', { at: now - 4_512_000 }), now), lasted(over('j', 'done', 5000), now + 60_000)], ['1:05', '1:15:12', '1:00']);
  assert.deepEqual([s.background, [all.done], []].map(jobs => jobCounts(jobs, t)), ['2 running · 2 done · 1 failed', 'nothing running · 1 done', 'nothing running']);
  // in a list: a bar, lights when there is nothing to tell, nothing at all when it is over
  assert.match(jobHTML(all.count, now, t)[1], /width:25\.0%/);
  assert.equal(jobHTML(all.quiet, now, t)[1].match(/<i /g).length, 16);
  assert.deepEqual(jobHTML(all.stopped, now, t), ['stopped', '']);
});

test('background jobs: what one without numbers wrote last stands between its words', () => {
  const now = 10_000_000, t = I18N.en, job = (more) => ({ id: 'j', aid: 'main', kind: 'shell', label: 'App', station: 'flask', at: now - 65_000, endedAt: null, state: 'running', ...more });
  const line = 'ready <b>on</b> :3000', shows = (more) => { const o = lastOutput(job(more), now, t); return o && [o.before, o.line, o.after]; };
  assert.deepEqual(shows({ last: line, said: now - 4000 }), ['last output', line, '4s ago']);
  assert.deepEqual(shows({ last: line }), ['last output', line, ''], 'nobody knows since when');
  assert.deepEqual(shows({ last: line, state: 'failed', endedAt: now, said: now - 4000 }), ['failed', line, '']);
  assert.deepEqual([shows({ said: now }), shows({ last: line, n: 1, of: 9 }), shows({ last: line, pct: 0 })], [null, null, null], 'its own numbers say more');
  assert.equal(jobLine(job({ last: line, said: now - 4000 }), now, t), `running · last output [${line}] 4s ago`);
  assert.equal(jobLine(job({ last: line, state: 'done', endedAt: now }), now, t), `done [${line}]`);
  const [state, html] = jobHTML(job({ last: line, said: now - 4000, kind: 'watch' }), now, t);
  assert.equal(state, 'watching');
  assert.ok(!html.includes('<b>') && html.includes('&#60;b&#62;on'), 'text of a program is never markup');
  assert.match(html, /last output<\/span><code [\s\S]*<\/code><span class="ago">4s ago</);
  assert.ok(html.includes(colors.running));
});

test('what is shipped: a push that runs, its end, a job in the background instead of the call that started it, and no call that was lost', () => {
  const { add, s } = fixture(), look = (now) => shipments(s, now).map(({ at, end, ok }) => [at, end, ok]);
  add(1000, 'main', 'tool_start', { tool: 'Bash', station: 'flask' });
  assert.deepEqual(look(1100), [], 'any other command');
  add(2000, 'main', 'tool_start', { tool: 'Bash', station: 'rocket' });
  assert.deepEqual(look(5000), [[2000, null, null]]);
  assert.deepEqual(look(2000 + 16 * 60_000), [], 'its session was killed');
  add(6000, 'main', 'tool_end', { station: 'rocket', ok: true });
  const [first] = shipments(s, 6100);
  assert.deepEqual(look(6100), [[2000, 6000, true]]);
  add(7000, 'main', 'tool_start', { tool: 'Bash', station: 'rocket' });
  assert.deepEqual(look(7100), [[6000, 6000, true], [7000, null, null]], 'the next one runs, the end of the last one is still known');
  assert.equal(shipments(s, 7100)[0].id, first.id, 'by the same name');
  add(8000, 'main', 'tool_end', { station: 'rocket', ok: false });
  assert.deepEqual(look(8100), [[7000, 8000, false]]);
  assert.notEqual(shipments(s, 8100)[0].id, first.id);
  // a deploy in the background: its call is over at once and has no result
  add(20_000, 'a', 'agent_start');
  add(20_100, 'a', 'tool_start', { tool: 'Bash', station: 'rocket' });
  add(20_150, 'a', 'tool_end', { station: 'rocket' });
  const mine = (now) => look(now).filter(([at]) => at > 20_000);
  assert.deepEqual(mine(20_200), [[20_100, null, null]], 'its job is not known yet: it runs');
  add(20_100, 'a', 'background', { station: 'rocket', runState: 'running', bg: { id: 'j' } });
  assert.deepEqual(mine(20_300), [[20_100, null, null]], 'once');
  assert.deepEqual(mine(20_100 + 60 * 60_000), [[20_100, null, null]], 'as long as it takes');
  add(21_000, 'a', 'tool_start', { tool: 'Bash', station: 'rocket' });
  add(22_000, 'a', 'tool_end', { station: 'rocket', ok: true });
  assert.deepEqual(mine(22_100), [[20_100, null, null], [21_000, 22_000, true]], 'a push of its own meanwhile');
  add(90_000, 'a', 'background', { station: 'rocket', runState: 'stopped', bg: { id: 'j' } });
  assert.deepEqual(mine(90_100)[0], [20_100, 90_000, null], 'neither done nor failed');
});
