import test from 'node:test';
import assert from 'node:assert/strict';
import { ambience, ambienceLegend, coinsFor, nightFor, toneOf, EFFORT_LEVELS, COIN_MAX, HAZE_MAX, DIM_MAX, CREW_MAX, CLEAN_WINDOW_MS } from '../lib/ambience.mjs';
import { groupAgents } from '../lib/groups.mjs';
import { buildLegend } from '../lib/legend.mjs';
import { I18N } from '../public/i18n.js';
import { createState, applyEvent } from '../lib/state.mjs';

const NOW = 10_000_000;
const ses = ({ sl = null, agents = [], head = {}, startedAt = NOW - 60_000 } = {}) => {
  const all = { main: { id: 'main', kind: 'head', status: 'working', station: 'console', since: NOW - 1000, startedAt, lastAt: NOW - 1000, tokens: { ctx: 0 }, ...head } };
  for (const a of agents) all[a.id] = { kind: 'researcher', agentType: '', phase: '', batch: '', status: 'working', station: 'computer', since: NOW - 1000, startedAt: NOW - 5000, lastAt: NOW - 1000, ...a };
  return { id: 's', startedAt, agents: all, status: { model: '' }, sl: sl && { at: NOW - 1000, ...sl } };
};

test('no status line: standby gauges, jar and reactor; context + duration estimated', () => {
  const e = ambience(ses({ head: { tokens: { ctx: 150_000 } }, startedAt: NOW - 30 * 60_000 }), NOW);
  assert.equal(e.exact, false);
  assert.deepEqual([e.ctx.pct, e.ctx.tone, e.ctx.est], [75, 'warn', true]);
  assert.deepEqual(e.limits, { five: null, seven: null, alarm: 'none' });
  assert.deepEqual(e.cost, { usd: null, coins: 0, fill: 0 });
  assert.deepEqual(e.reactor, { effort: null, level: null, fast: false, ultra: false, perm: null });
  assert.equal(e.sky.phase, 'day'); assert.equal(e.sky.est, true);
  // nothing known at all
  const z = ambience(ses(), NOW);
  assert.equal(z.ctx.pct, null); assert.equal(z.haze, 0); assert.equal(z.lampDim, 0);
  assert.equal(ambience(null, NOW).hum.pulses, 0);
});

test('stale status line (> 2 min, e.g. a pause): last values stay, marked not exact', () => {
  const s = ses({ sl: { ctxPct: 90, effort: 'max', cost: 9, five: { pct: 91 }, seven: { pct: 30 } } });
  s.sl.at = NOW - 10 * 60_000;
  const e = ambience(s, NOW);
  assert.equal(e.exact, false); assert.equal(e.stale, true);
  assert.equal(e.reactor.level, 1); assert.equal(e.cost.usd, 9); assert.equal(e.limits.alarm, 'crit');
  assert.deepEqual([e.ctx.pct, e.ctx.est], [90, true], 'no head usage → last status line value, estimated');
  // the head's own usage is newer evidence than a stale status line
  const h = ses({ sl: { ctxPct: 90 }, head: { tokens: { ctx: 40_000 } } });
  h.sl.at = NOW - 10 * 60_000;
  assert.equal(ambience(h, NOW).ctx.pct, 20);
  // a fresh one is exact and not stale
  const f = ambience(ses({ sl: { cost: 1 } }), NOW);
  assert.deepEqual([f.exact, f.stale], [true, false]);
});

test('a limit window whose reset time has passed is dropped, even from a stale status line', () => {
  const s = ses({ sl: { five: { pct: 95, resets: (NOW - 1000) / 1000 }, seven: { pct: 55, resets: (NOW + 3600_000) / 1000 } } });
  s.sl.at = NOW - 6 * 3600_000;
  const e = ambience(s, NOW);
  assert.equal(e.limits.five, null); assert.equal(e.limits.alarm, 'warn');
});

test('stale status line on a long session: the sky stays night (lab only saw the transcript tail)', () => {
  // 4 h session; the lab started late and has seen only the last 15 min
  const s = ses({ sl: { durationMs: 4 * 3600_000 }, startedAt: NOW - 15 * 60_000 });
  assert.equal(ambience(s, NOW).sky.phase, 'night');
  s.sl.at = NOW - 5 * 60_000;                           // the head has waited 5 min since
  const sky = ambience(s, NOW).sky;
  assert.equal(sky.phase, 'night'); assert.equal(sky.est, true);
  assert.ok(Math.abs(sky.hours - (4 + 5 / 60)) < 0.01, 'last duration + time since it was posted');
});

test('context %: tank tone, haze and lamp dimming ramp up only near the top', () => {
  const at = (p) => ambience(ses({ sl: { ctxPct: p } }), NOW);
  assert.deepEqual([at(10).ctx.tone, at(50).ctx.tone, at(79).ctx.tone, at(80).ctx.tone], ['ok', 'warn', 'warn', 'crit']);
  assert.equal(at(55).haze, 0); assert.equal(at(65).lampDim, 0);
  assert.ok(at(80).haze > 0 && at(80).haze < HAZE_MAX);
  assert.equal(at(100).haze, HAZE_MAX); assert.equal(at(100).lampDim, DIM_MAX);
  assert.equal(at(140).ctx.pct, 100, 'clamped');
  assert.ok(at(90).haze > at(80).haze);
});

test('5h / 7d limits: worst tone drives the beacon', () => {
  const e = (five, seven) => ambience(ses({ sl: { five: five === null ? undefined : { pct: five }, seven: seven === null ? undefined : { pct: seven } } }), NOW).limits;
  assert.equal(e(10, 20).alarm, 'none');
  assert.equal(e(10, 60).alarm, 'warn');
  assert.equal(e(85, 60).alarm, 'crit');
  assert.equal(e(null, 95).alarm, 'crit');
  assert.equal(e(null, null).alarm, 'none');
  assert.deepEqual(e(62, null).five, { pct: 62, level: 0.62, tone: 'warn' });
  assert.equal(e(62, null).seven, null);
});

test('cost → coins: two per doubling, capped', () => {
  assert.deepEqual([0, 1, 3, 7, 63, 1000].map(coinsFor), [0, 2, 4, 6, 12, COIN_MAX]);
  assert.equal(coinsFor(0.01), 1, 'any cost shows at least one coin');
  assert.equal(coinsFor(NaN), 0); assert.equal(coinsFor(-5), 0);
  const e = ambience(ses({ sl: { cost: 7 } }), NOW);
  assert.deepEqual(e.cost, { usd: 7, coins: 6, fill: 0.5 });
});

test('effort → reactor level (case-insensitive); unknown effort stays standby; fast flag', () => {
  for (const [k, v] of Object.entries(EFFORT_LEVELS)) assert.equal(ambience(ses({ sl: { effort: k } }), NOW).reactor.level, v);
  assert.equal(ambience(ses({ sl: { effort: 'MAX', fast: true } }), NOW).reactor.level, 1);
  assert.equal(ambience(ses({ sl: { effort: 'MAX', fast: true } }), NOW).reactor.fast, true);
  assert.equal(ambience(ses({ sl: { effort: 'turbo' } }), NOW).reactor.level, null);
  const lv = Object.values(EFFORT_LEVELS);
  assert.deepEqual(lv, [...lv].sort((a, b) => a - b), 'levels rise from low to max');
});

test('duration → sky: day, dusk, night', () => {
  assert.deepEqual([0, 0.5, 1, 2, 3, 10].map(nightFor), [0, 0, 0, 0.5, 1, 1]);
  const sky = (h) => ambience(ses({ sl: { durationMs: h * 3600_000 } }), NOW).sky;
  assert.deepEqual([sky(0.2).phase, sky(2).phase, sky(4).phase], ['day', 'dusk', 'night']);
  assert.equal(sky(4).est, false);
});

test('compaction → cleaning crew: head or any (workflow) sub-agent, recent, capped', () => {
  const rec = { station: 'recycle', since: NOW - 5000 };
  assert.equal(ambience(ses(), NOW).cleaning.active, false);
  assert.deepEqual(ambience(ses({ head: rec }), NOW).cleaning, { active: true, crew: 1, compacting: 1 });
  const many = ses({ head: rec, agents: ['a', 'b', 'c', 'd'].map((id) => ({ id, phase: 'Fix', batch: 'wf', ...rec })) });
  assert.equal(ambience(many, NOW).cleaning.crew, CREW_MAX);
  assert.equal(ambience(many, NOW).cleaning.compacting, 5);
  // finished agents and old compactions do not count
  const old = ses({ head: { station: 'recycle', since: NOW - CLEAN_WINDOW_MS - 1 }, agents: [{ id: 'x', status: 'done', station: 'recycle' }] });
  assert.equal(ambience(old, NOW).cleaning.active, false);
  // through the real reducer: a PreCompact event
  const st = createState();
  applyEvent(st, { sid: 'r', aid: 'main', type: 'compact', ts: NOW - 1000 });
  assert.equal(ambience(st.sessions.r, NOW).cleaning.crew, 1);
});

test('busy crew → pipe hum; workflow phases colour the pulses', () => {
  const quiet = ambience(ses({ head: { status: 'idle' } }), NOW).hum;
  assert.deepEqual([quiet.level, quiet.pulses, quiet.working], [0, 0, 0]);
  const solo = ambience(ses(), NOW).hum;
  assert.equal(solo.working, 1); assert.ok(solo.pulses >= 1); assert.deepEqual(solo.colors, ['#3ef0ff']);
  const wf = ses({ agents: [
    { id: 'b1', phase: 'Build', batch: 'wf_1', startedAt: 1 }, { id: 'b2', phase: 'Build', batch: 'wf_1', startedAt: 2 },
    { id: 'r1', phase: 'Review', batch: 'wf_1', startedAt: 3 },
    { id: 'f1', phase: 'Fix', batch: 'wf_1', startedAt: 4, status: 'done' },
  ] });
  const h = ambience(wf, NOW).hum;
  const groups = groupAgents(wf);
  assert.deepEqual(h.phases, ['Build', 'Review'], 'only phases with unfinished members');
  assert.deepEqual(h.colors, groups.filter((g) => g.label !== 'Fix').map((g) => g.color));
  assert.equal(h.working, 4);
  assert.deepEqual(ambience(wf, NOW, { groups }).hum, h, 'precomputed groups give the same result');
  // 1–8 working agents span the range; more saturate
  const n = (k) => ambience(ses({ agents: Array.from({ length: k }, (_, i) => ({ id: 'a' + i })) }), NOW).hum;
  assert.ok(n(1).level < n(3).level && n(3).level < n(7).level);
  assert.equal(n(7).level, 1); assert.equal(n(30).level, 1);
  assert.ok(n(7).speed > n(1).speed);
  // a long thought still hums, an agent that sent nothing for ten minutes does not
  assert.equal(ambience(ses({ head: { lastAt: NOW - 590_000 } }), NOW).hum.working, 1);
  assert.equal(ambience(ses({ head: { lastAt: NOW - 610_000 } }), NOW).hum.working, 0);
});

test('guide: every ambience effect has an entry with text, source and levels', () => {
  const legend = buildLegend();
  const env = legend.filter((e) => e.env);
  assert.deepEqual(env.map((e) => e.id), ambienceLegend().map((e) => e.id));
  assert.deepEqual(env.map((e) => e.id), ['env-ctx', 'env-limits', 'env-cost', 'env-reactor', 'env-ultra', 'env-sky', 'env-clean', 'env-hum']);
  for (const e of env) {
    assert.ok(e.tools.length && e.triggers.length, e.id);
    const [name, meaning] = I18N.en.city.legend[e.id]; // the guide shows the city wording
    assert.ok(name && meaning, e.id);
    const th = I18N.th.city.legend[e.id];
    assert.ok(th && th[0] && th[1], `th ${e.id}`);
  }
  assert.ok(I18N.en.city.env && I18N.en.guide.source && I18N.en.guide.levels);
  assert.deepEqual(env.find((e) => e.id === 'env-reactor').triggers, Object.keys(EFFORT_LEVELS));
});

test('toneOf matches the wall monitor thresholds', () => {
  assert.deepEqual([toneOf(0), toneOf(49.9), toneOf(50), toneOf(80), toneOf(undefined)], ['ok', 'ok', 'warn', 'crit', null]);
});
