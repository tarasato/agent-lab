import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, applyEvent, snapshot, LINKS_MAX, sessionPriority } from '../lib/state.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';
import { countries, buildWorld, shelfPack, worldSignature, atWork, isSleeping, COUNTRY_COLORS, SEA, SLEEP_MS, RUNES, stickyFocus, FOCUS_QUIET_MS, buildTerrain, terrainAt, coastReach, valueNoise, SEA_CELL, ISLET_CELL, DC_CELL, COAST_MIN, COAST_MAX, CRYSTAL, dcLinks, dcSlot, dcBoard, DC_W, DC_H, radialPack, spansAt, pinBoards } from '../lib/world.mjs';
import { worldScript, WORLD_SIDS } from '../lib/demo.mjs';

const T0 = 1_700_000_000_000;
const ev = (o) => sanitizeEvent({ ts: T0, aid: 'main', ...o });

test('empty sessions never take a country or focus, even when metadata and exit share the same timestamp', () => {
  const st = createState();
  const send = (type, fields) => applyEvent(st, ev({ sid: 'empty', type, ...fields }));
  send('session', { cwd: 'ccmcp' });
  send('country', { key: 'temp', name: 'Temp' });
  send('repo', { home: true, repo: { key: 'temp', name: 'temp', kind: 'repo' } });
  send('statusline', { sl: { model: 'test' } });
  send('usage', { tokens: { ctx: 0 } });
  send('stop');
  assert.deepEqual(countries(st, T0), []);
  assert.equal(stickyFocus(st, null, T0), null);
  send('session_end');
  assert.equal(st.sessions.empty, undefined);
  send('session_end');
  assert.equal(st.sessions.empty, undefined);
  send('session');
  send('prompt');
  send('stop');
  assert.equal(countries(st, T0)[0].sleeping, false);
  send('session_end');
  assert.equal(countries(st, T0)[0].sleeping, true);
});

test('an empty launch cannot evict a country, and usage can restore a quiet session', () => {
  const st = createState();
  applyEvent(st, ev({ sid: 'old', type: 'usage', tokens: { ctx: 32 } }));
  applyEvent(st, ev({ sid: 'new', type: 'session', ts: T0 + 1 }));
  assert.equal(Object.values(st.sessions).sort(sessionPriority)[0].id, 'old');
  assert.deepEqual(countries(st, T0 + SLEEP_MS + 1).map(c => [c.sid, c.sleeping]), [['old', true]]);
});

function stateWith(n, { agents = 0 } = {}) {
  const st = createState();
  for (let i = 0; i < n; i++) {
    const sid = `s${String(i).padStart(2, '0')}`;
    applyEvent(st, ev({ ts: T0 + i * 1000, sid, type: 'prompt' }));
    applyEvent(st, ev({ ts: T0 + i * 1000, sid, type: 'country', name: `Land ${i}`, key: `k${i}` }));
    for (let a = 0; a < agents * (i % 3); a++) applyEvent(st, ev({ ts: T0 + i * 1000 + a, sid, aid: `ag${i}x${a}`, type: 'agent_start' }));
  }
  return st;
}

const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('world: packing has no overlaps, keeps the sea and aims at 16:9', () => {
  for (const [n, agents] of [[1, 0], [3, 0], [6, 0], [12, 0], [5, 14], [12, 30]]) {
    const st = stateWith(n, { agents });
    const w = buildWorld(countries(st, T0));
    assert.equal(w.countries.length, n);
    for (let i = 0; i < n; i++) {
      const a = w.countries[i];
      assert.ok(a.x >= SEA && a.y >= SEA && a.x + a.w <= w.w - SEA + 1e-9 && a.y + a.h <= w.h - SEA + 1e-9, `country ${i} inside the world`);
      for (let j = i + 1; j < n; j++) {
        const b = w.countries[j];
        // grow one by the sea: coasts are at least SEA apart
        assert.ok(!overlap({ x: a.x - SEA + 1, y: a.y - SEA + 1, w: a.w + 2 * SEA - 2, h: a.h + 2 * SEA - 2 }, b), `${n}: ${i} and ${j} too close`);
      }
      // harbour: middle of the south coast of its land
      const land = a.city.land;
      assert.deepEqual(a.harbour, { x: a.x + land.x + land.w / 2, y: a.y + land.y + land.h });
    }
    if (n >= 3) {
      const r = w.w / w.h;
      assert.ok(r > (16 / 9) / 1.6 && r < (16 / 9) * 1.6, `${n} countries: aspect ${r.toFixed(2)}`);
    }
  }
});

test('world: shelfPack picks the row width closest to the aspect', () => {
  const sizes = Array.from({ length: 9 }, () => ({ w: 400, h: 225 }));
  const p = shelfPack(sizes, { sea: 0 });
  assert.equal(p.w / p.h, 16 / 9); // 3 × 3 of 16:9 boxes is exactly 16:9
  assert.deepEqual(shelfPack([], {}).pos, []);
});

test('world: stable order by startedAt and stable, distinct-neighbour colours', () => {
  const st = stateWith(8);
  const c1 = countries(st, T0);
  assert.deepEqual(c1.map((c) => c.sid), Object.keys(st.sessions).sort());
  // later activity does not reorder
  applyEvent(st, ev({ ts: T0 + 99_000, sid: 's00', type: 'prompt' }));
  const c2 = countries(st, T0 + 99_000);
  assert.deepEqual(c2.map((c) => c.sid), c1.map((c) => c.sid));
  assert.deepEqual(c2.map((c) => c.color), c1.map((c) => c.color));
  for (let i = 0; i < c1.length; i++) {
    assert.ok(COUNTRY_COLORS.includes(c1[i].color));
    if (i > 0) assert.notEqual(c1[i].color, c1[i - 1].color);
    if (i > 1) assert.notEqual(c1[i].color, c1[i - 2].color);
    assert.ok(['h', 'v', 'd'].includes(c1[i].flag.pattern));
    assert.equal(c1[i].flag.bands.length, 3);
    assert.ok(RUNES.includes(c1[i].flag.rune));
  }
  assert.equal(COUNTRY_COLORS.length, 8);
  // same key → same colour and flag in another world
  const solo = createState();
  applyEvent(solo, ev({ sid: 'z', type: 'prompt' }));
  applyEvent(solo, ev({ sid: 'z', type: 'country', name: 'Land 0', key: 'k0' }));
  const z = countries(solo, T0)[0];
  assert.equal(z.color, c1[0].color);
  assert.deepEqual(z.flag, c1[0].flag);
  assert.equal(z.name, 'Land 0');
});

test('world: sleeping after 10 quiet minutes or when ended, never while an agent works', () => {
  const st = createState();
  applyEvent(st, ev({ sid: 'q', type: 'session' }));
  const s = st.sessions.q;
  assert.equal(isSleeping(s, T0 + SLEEP_MS), false);
  assert.equal(isSleeping(s, T0 + SLEEP_MS + 1), true);
  applyEvent(st, ev({ sid: 'q', aid: 'r1', type: 'agent_start' }));
  assert.equal(isSleeping(s, T0 + SLEEP_MS + 1), false, 'a working agent keeps it awake');
  applyEvent(st, ev({ sid: 'q', aid: 'r1', type: 'agent_stop' }));
  assert.equal(isSleeping(s, T0 + 1000), false);
  applyEvent(st, ev({ sid: 'q', type: 'session_end' }));
  assert.equal(isSleeping(s, T0 + 1000), true, 'ended');
  assert.equal(countries(st, T0 + 1000)[0].sleeping, true);
});

test('an agent is at work while its call is open, however long that takes, or until it was quiet for ten minutes', () => {
  const a = { status: 'working', toolAt: T0, result: { station: 'flask', ok: true, at: T0 - 50 }, lastAt: T0 };
  assert.equal(atWork(a, T0 + 6 * SLEEP_MS), true, 'its call takes an hour');
  a.result.at = T0 + 100;
  assert.equal(atWork(a, T0 + SLEEP_MS - 1), true, 'it thinks for a while');
  assert.equal(atWork(a, T0 + SLEEP_MS), false);
  assert.equal(atWork({ status: 'working', result: null, lastAt: T0 }, T0 + 1000), true, 'nothing called yet');
  for (const status of ['idle', 'waiting', 'done']) assert.equal(atWork({ ...a, status }, T0 + 1), false, status);
});

test('world: signature changes with the city layout or the repo list only', () => {
  const st = stateWith(2);
  const sig = worldSignature(countries(st, T0));
  applyEvent(st, ev({ ts: T0 + 5000, sid: 's00', type: 'prompt' }));
  assert.equal(worldSignature(countries(st, T0 + 9e6)), sig, 'activity / sleep do not rebuild');
  applyEvent(st, ev({ ts: T0 + 6000, sid: 's00', type: 'repo', repo: { key: 'r1', name: 'app', branch: 'main', kind: 'repo' } }));
  const sig2 = worldSignature(countries(st, T0));
  assert.notEqual(sig2, sig);
  for (let i = 0; i < 3; i++) applyEvent(st, ev({ ts: T0 + 7000 + i, sid: 's01', aid: `x${i}`, type: 'agent_start' }));
  assert.notEqual(worldSignature(countries(st, T0)), sig2);
  assert.equal(buildWorld(countries(st, T0)).signature, worldSignature(countries(st, T0)));
});

test('state: country + xmsg events are whitelisted, keep no paths, never wake a session', () => {
  assert.equal(sanitizeEvent({ type: 'country', sid: 's', name: 'x', key: '/home/me' }), null, 'key must be an id, not a path');
  const c = sanitizeEvent({ type: 'country', sid: 's', name: 'Long name '.repeat(6), key: 'p0123', cwd: '/home/me/app', message: 'hi' });
  assert.equal(c.name.length, 32);
  assert.equal(c.cwd, undefined);
  assert.equal(c.message, undefined);
  assert.equal(sanitizeEvent({ type: 'xmsg', sid: 's', k: 'k1', toSid: 't', kind: 'telepathy' }), null);
  assert.equal(sanitizeEvent({ type: 'xmsg', sid: 's', k: 'k1', toSid: '../x', kind: 'xsession' }), null);
  assert.equal(sanitizeEvent({ type: 'xmsg', sid: 's', k: 'x'.repeat(81), toSid: 't', kind: 'xsession' }), null);
  const x = sanitizeEvent({ type: 'xmsg', sid: 's', k: 'toolu_1', toSid: 't', toAid: 'bad aid!', kind: 'xsession', body: 'secret', summary: 'x', _xto: 'y' });
  assert.deepEqual(Object.keys(x).sort(), ['aid', 'k', 'kind', 'sid', 'toAid', 'toSid', 'ts', 'type']);
  assert.equal(x.toAid, 'main');

  const st = createState();
  applyEvent(st, ev({ sid: 'a', type: 'session' }));
  applyEvent(st, ev({ ts: T0 + 60_000, sid: 'a', type: 'country', name: 'Aurora', key: 'ka' }));
  applyEvent(st, ev({ ts: T0 + 60_000, sid: 'nobody', type: 'country', name: 'Ghost', key: 'kg' }));
  assert.deepEqual(st.sessions.a.country, { name: 'Aurora', key: 'ka' });
  assert.equal(st.sessions.nobody, undefined, 'a country event never creates a session');
  applyEvent(st, ev({ ts: T0 + 61_000, sid: 'b', type: 'xmsg', k: 'm1', toSid: 'a', kind: 'xsession' }));
  assert.equal(st.sessions.a.lastAt, T0, 'neither event wakes the session');
  assert.equal(st.sessions.b, undefined);
  assert.equal(st.links.length, 1);
  assert.deepEqual(st.links[0], { k: 'm1', from: { sid: 'b', aid: 'main' }, to: { sid: 'a', aid: 'main' }, kind: 'xsession', at: T0 + 61_000 });
  assert.deepEqual(snapshot(st).links, st.links);
});

test('state: links dedupe by k, cap at 40, prune after 2 minutes, same-session hand-back = talk report', () => {
  const st = createState();
  applyEvent(st, ev({ sid: 'a', type: 'session' }));
  applyEvent(st, ev({ sid: 'a', aid: 'r1', type: 'agent_start' }));
  for (let i = 0; i < 50; i++) applyEvent(st, ev({ ts: T0 + i, sid: 'a', type: 'xmsg', k: `k${i % 45}`, toSid: 'b', kind: 'xsession' }));
  assert.equal(st.links.length, LINKS_MAX);
  assert.equal(new Set(st.links.map((l) => l.k)).size, LINKS_MAX);
  // the receiver's inbound record of the same message is not a second messenger
  applyEvent(st, ev({ ts: T0 + 100, sid: 'a', type: 'xmsg', k: 'in:u1', toSid: 'b', kind: 'xsession' }));
  assert.ok(!st.links.some((l) => l.k === 'in:u1'));
  // 2 minutes later the old ones are gone
  applyEvent(st, ev({ ts: T0 + 3 * 60_000, sid: 'a', aid: 'r1', type: 'xmsg', k: 'hb', toSid: 'a', toAid: 'main', kind: 'handback' }));
  assert.deepEqual(st.links.map((l) => l.k), ['hb']);
  assert.deepEqual(st.sessions.a.talk, { from: 'r1', to: 'main', kind: 'report', at: T0 + 3 * 60_000 });
  // an in-session SendMessage also leaves a link (a walk inside the country)
  applyEvent(st, ev({ ts: T0 + 3 * 60_000 + 5, sid: 'a', type: 'tool_start', tool: 'SendMessage', toolUseId: 'tu9', talkTo: 'r1', talkKind: 'task' }));
  assert.deepEqual(st.links.at(-1), { k: 'tu9', from: { sid: 'a', aid: 'main' }, to: { sid: 'a', aid: 'r1' }, kind: 'send', at: T0 + 3 * 60_000 + 5 });
});

test('demo world: 3 countries, one asleep, messages across the sea', () => {
  const st = createState();
  const now = T0 + 30_000;
  const script = worldScript();
  assert.deepEqual(worldScript(), script, 'deterministic');
  for (const [sec, sid, aid, type, extra] of script) {
    const { old, ...rest } = extra;
    const e = sanitizeEvent({ ts: (old ? T0 - 15 * 60_000 : T0) + sec * 1000, sid, aid, type, ...rest });
    assert.ok(e, `${type} passes sanitizeEvent`);
    applyEvent(st, e);
  }
  const cs = countries(st, now);
  assert.equal(cs.length, 3);
  assert.deepEqual(cs.map((c) => c.name).sort(), ['Aurora', 'Brimstone', 'Cinder']);
  assert.deepEqual(cs.filter((c) => c.sleeping).map((c) => c.sid), [WORLD_SIDS.c]);
  const jobs = (sid) => st.sessions[sid].background.map((j) => [j.label, j.kind, j.state, j.n ?? j.pct]);
  assert.deepEqual(jobs(WORLD_SIDS.a), [['App dev server', 'shell', 'running', undefined], ['End to end tests', 'shell', 'done', 23], ['Production build', 'shell', 'failed', 62]]);
  assert.deepEqual(jobs(WORLD_SIDS.b), [['Watch the deploy', 'watch', 'running', undefined], ['Contract tests', 'shell', 'done', 80]]);
  assert.deepEqual(jobs(WORLD_SIDS.c), [['Docs preview server', 'shell', 'running', undefined]], 'a job runs on while its country sleeps');
  const cross = st.links.filter((l) => l.from.sid !== l.to.sid);
  assert.ok(cross.length >= 3);
  assert.ok(cross.some((l) => l.to.sid === WORLD_SIDS.c), 'a message reaches the sleeping country');
  assert.ok(cross.some((l) => l.kind === 'handback'));
  assert.ok(st.links.some((l) => l.from.sid === l.to.sid), 'and one stays inside a country');
  const w = buildWorld(cs);
  assert.equal(w.countries.length, 3);
});

test('parseArgs: --demo=world', async () => {
  const { parseArgs } = await import('../server.mjs');
  assert.equal(parseArgs(['--demo=world']).demo, 'world');
  assert.equal(parseArgs(['--demo', 'world']).demo, 'world');
});

test('world signature: touching a repo again does not reorder the districts or rebuild the world', async () => {
  const { createState, applyEvent } = await import('../lib/state.mjs');
  const { countries, worldSignature } = await import('../lib/world.mjs');
  const st = createState();
  const ap = (e) => applyEvent(st, { sid: 's1', ...e });
  ap({ type: 'prompt', ts: 1, aid: 'main' });
  ap({ type: 'repo', ts: 2, aid: 'main', home: true, repo: { key: 'home00000000', name: 'app', branch: 'main', kind: 'repo' } });
  ap({ type: 'repo', ts: 3, aid: 'a1', repo: { key: 'rA0000000000', name: 'rA', branch: 'b', kind: 'submodule' } });
  ap({ type: 'repo', ts: 4, aid: 'a2', repo: { key: 'rB0000000000', name: 'rB', branch: 'b', kind: 'submodule' } });
  const sig = worldSignature(countries(st, 5));
  assert.deepEqual(countries(st, 5)[0].repos.map((r) => r.name), ['app', 'rA', 'rB']);
  ap({ type: 'repo', ts: 6, aid: 'a1', repo: { key: 'rA0000000000', name: 'rA', branch: 'b', kind: 'submodule' } });
  ap({ type: 'repo', ts: 7, aid: 'a2', repo: { key: 'rB0000000000', name: 'rB', branch: 'b', kind: 'submodule' } });
  ap({ type: 'repo', ts: 8, aid: 'a1', repo: { key: 'rA0000000000', name: 'rA', branch: 'b', kind: 'submodule' } });
  assert.equal(worldSignature(countries(st, 9)), sig);
  // the status rows still show the most recent first
  const { sessionRepos } = await import('../lib/state.mjs');
  assert.deepEqual(sessionRepos(st.sessions.s1, 4).list.map((r) => r.name), ['app', 'rA', 'rB']);
  ap({ type: 'repo', ts: 10, aid: 'a2', repo: { key: 'rB0000000000', name: 'rB', branch: 'b', kind: 'submodule' } });
  assert.deepEqual(sessionRepos(st.sessions.s1, 4).list.map((r) => r.name), ['app', 'rB', 'rA']);
  assert.equal(worldSignature(countries(st, 11)), sig);
});

test('stickyFocus: two busy sessions do not take turns; a quiet or ended one hands over', () => {
  const st = createState();
  applyEvent(st, ev({ ts: T0, sid: 'a', type: 'prompt' }));
  applyEvent(st, ev({ ts: T0 + 10, sid: 'b', type: 'prompt' }));
  let f = stickyFocus(st, null, T0 + 20);
  assert.equal(f, 'b', 'nothing picked yet: the newest');
  // a and b alternate events: the pick stays on b (the old latestSession swapped every event)
  for (let i = 1; i <= 20; i++) {
    const sid = i % 2 ? 'a' : 'b';
    applyEvent(st, ev({ ts: T0 + 20 + i * 500, sid, type: 'tool_start', tool: 'Read' }));
    f = stickyFocus(st, f, T0 + 20 + i * 500);
    assert.equal(f, 'b', `event ${i}`);
  }
  // b goes quiet, a keeps going: a takes over after FOCUS_QUIET_MS
  const bLast = st.sessions.b.lastAt;
  applyEvent(st, ev({ ts: bLast + FOCUS_QUIET_MS + 1000, sid: 'a', type: 'tool_start', tool: 'Read' }));
  assert.equal(stickyFocus(st, 'b', bLast + FOCUS_QUIET_MS - 1), 'b');
  assert.equal(stickyFocus(st, 'b', bLast + FOCUS_QUIET_MS + 1000), 'a');
  // gone: the newest
  assert.equal(stickyFocus(st, 'zz', T0), stickyFocus(st, null, T0));
  assert.equal(stickyFocus(createState(), 'a', T0), null);
});

test('terrain: every city stands on its own land, coasts are organic and deterministic, sea around', () => {
  for (const [n, agents] of [[1, 0], [3, 0], [6, 2], [12, 0]]) {
    const w = buildWorld(countries(stateWith(n, { agents }), T0));
    const t = buildTerrain(w);
    assert.equal(t.owner.length, t.cols * t.rows);
    assert.ok(t.cols * t.cell >= w.w && t.rows * t.cell >= w.h);
    assert.deepEqual(buildTerrain(w).owner, t.owner, 'deterministic');
    w.countries.forEach((c, k) => {
      const L = c.city.land;
      // the whole city (corners + centre) is this country's land
      for (const [fx, fy] of [[0.01, 0.01], [0.99, 0.01], [0.5, 0.5], [0.01, 0.99], [0.99, 0.99]]) {
        assert.equal(terrainAt(t, c.x + L.x + fx * L.w, c.y + L.y + fy * L.h), k, `${n}: country ${k} at ${fx},${fy}`);
      }
      // the coast is not a rectangle: how far the land reaches west of the city varies along it
      const reach = [];
      for (let y = c.y + L.y; y < c.y + L.y + L.h; y += 16) {
        let x = c.x + L.x; while (terrainAt(t, x - 1, y) === k) x -= t.cell;
        reach.push(c.x + L.x - x);
      }
      assert.ok(Math.max(...reach) - Math.min(...reach) >= 2 * t.cell, `${n}: country ${k} has a wavy west coast`);
      assert.ok(Math.min(...reach) >= COAST_MIN - t.cell && Math.max(...reach) <= COAST_MAX + t.cell);
    });
    // the world's edge is open sea
    for (let i = 0; i < t.cols; i++) assert.notEqual(t.owner[i] >= 0, true, 'top row is sea');
    assert.ok(t.owner.some((o) => o === SEA_CELL));
    assert.ok([...t.owner].every((o) => o === SEA_CELL || o === ISLET_CELL || o === DC_CELL || (o >= 0 && o < n)));
  }
  // same key → same coastline wherever it is; another key → another one
  assert.equal(coastReach(7, 100, 200), coastReach(7, 100, 200));
  let differ = 0;
  for (let i = 0; i < 20; i++) if (Math.abs(coastReach(7, i * 37, 50) - coastReach(8, i * 37, 50)) > 1) differ++;
  assert.ok(differ > 5);
  for (let i = 0; i < 200; i++) { const v = valueNoise(3, i * 0.37, i * 0.21); assert.ok(v >= 0 && v <= 1); }
});

test('terrain: a big world uses coarser cells (bounded work)', () => {
  const w = buildWorld(countries(stateWith(24, { agents: 30 }), T0));
  const t = buildTerrain(w);
  assert.ok(t.cols * t.rows <= 260000 * 1.05, `${t.cols}x${t.rows}`);
});

test('datacenter: one shared island, packed with the countries (1..12), never overlapping, on the map and the minimap terrain', () => {
  assert.equal(buildWorld([]).dc, null, 'an empty world has no Datacenter');
  for (let n = 1; n <= 12; n++) {
    const w = buildWorld(countries(stateWith(n, { agents: 2 }), T0));
    const dc = w.dc;
    assert.ok(dc && dc.w === DC_W && dc.h === DC_H, `${n}: a Datacenter`);
    assert.ok(dc.x >= SEA && dc.y >= SEA && dc.x + dc.w <= w.w - SEA + 1 && dc.y + dc.h <= w.h - SEA + 1, `${n}: inside the world with sea around`);
    for (const c of w.countries) {
      const apart = dc.x + dc.w + SEA <= c.x + 1 || c.x + c.w + SEA <= dc.x + 1 || dc.y + dc.h + SEA <= c.y + 1 || c.y + c.h + SEA <= dc.y + 1;
      assert.ok(apart, `${n}: the Datacenter keeps the sea from ${c.sid}`);
    }
    // deterministic
    assert.deepEqual(buildWorld(countries(stateWith(n, { agents: 2 }), T0)).dc, dc);
    // its land is on the terrain, inside its lot, and nobody else's land is in its lot
    const t = buildTerrain(w);
    let mine = 0;
    for (let j = 0; j < t.rows; j++) for (let i = 0; i < t.cols; i++) {
      const o = t.owner[j * t.cols + i], x = (i + 0.5) * t.cell, y = (j + 0.5) * t.cell;
      const inLot = x >= dc.x && x <= dc.x + dc.w && y >= dc.y && y <= dc.y + dc.h;
      if (o === DC_CELL) { mine++; assert.ok(inLot, `${n}: DC land stays in its lot`); }
      else if (inLot) assert.ok(o === SEA_CELL, `${n}: only sea around the DC island`);
    }
    assert.ok(mine > 50, `${n}: the island has land (${mine} cells)`);
    // the mainboard lies on the island's land, one port per country
    const board = dcBoard(w);
    assert.equal(board.L.headers.length, n, `${n}: a header per country`);
    assert.ok(board.x >= dc.land.x && board.y >= dc.land.y && board.x + board.w <= dc.land.x + dc.land.w + 1e-6 && board.y + board.h <= dc.land.y + dc.land.h + 1e-6, `${n}: the board stays on the land`);
    // one ley-line per country, from the crystal on its uplink mast to its own port
    const links = dcLinks(w);
    assert.equal(links.length, n);
    links.forEach((l, i) => {
      const c = w.bySid[l.sid];
      assert.equal(w.countries[i].sid, l.sid, 'world order');
      const up = c.city.landmarks.find((m) => m.id === 'uplink');
      assert.deepEqual([l.ley, l.from], [true, { x: c.x + up.base.x + CRYSTAL.x, y: c.y + up.base.y + CRYSTAL.y }]);
      const p = board.L.ports[i];
      assert.equal(l.header, i);
      assert.equal(l.to.x, board.x + p.x * board.s);
      assert.equal(l.to.y, board.y + p.y * board.s);
      assert.deepEqual(l.pts.at(-1), l.to);
      assert.deepEqual(l.pts[0], l.from);
    });
    assert.equal(new Set(links.map((l) => `${Math.round(l.to.x)},${Math.round(l.to.y)}`)).size, n, `${n}: every country has its own header`);
  }
  assert.equal(dcSlot(1), 1); assert.equal(dcSlot(12), 6);
  // near the middle of the map: closer to the centre than the average country
  const w6 = buildWorld(countries(stateWith(6, { agents: 2 }), T0));
  const dist = (x, y) => Math.hypot(x - w6.w / 2, y - w6.h / 2);
  const avg = w6.countries.reduce((a, c) => a + dist(c.x + c.w / 2, c.y + c.h / 2), 0) / 6;
  assert.ok(dist(w6.dc.core.x, w6.dc.core.y) < avg, "the Datacenter sits among the countries");
});

test('datacenter at the centre: the island is the exact middle of the world, countries around it (1..12)', () => {
  for (let n = 1; n <= 12; n++) {
    const w = buildWorld(countries(stateWith(n, { agents: 2 }), T0));
    const dc = w.dc;
    assert.equal(dc.core.x, w.w / 2, `${n}: centred across`);
    assert.equal(dc.core.y, w.h / 2, `${n}: centred down`);
    const boxes = [dc, ...w.countries];
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i];
      assert.ok(a.x >= SEA && a.y >= SEA && a.x + a.w <= w.w - SEA && a.y + a.h <= w.h - SEA, `${n}: ${a.sid || 'dc'} inside with sea around`);
      for (let j = i + 1; j < boxes.length; j++) {
        const b = boxes[j];
        assert.ok(a.x + a.w + SEA <= b.x || b.x + b.w + SEA <= a.x || a.y + a.h + SEA <= b.y || b.y + b.h + SEA <= a.y, `${n}: sea between ${a.sid || 'dc'} and ${b.sid}`);
      }
    }
    // around it: countries west and east of the hub from 2 on, north and south too from 6 on
    const cx = (c) => c.x + c.w / 2 - w.w / 2, cy = (c) => c.y + c.h / 2 - w.h / 2;
    if (n >= 2) assert.ok(w.countries.some((c) => cx(c) < 0) && w.countries.some((c) => cx(c) > 0), `${n}: west and east`);
    if (n >= 6) assert.ok(w.countries.some((c) => cy(c) < 0) && w.countries.some((c) => cy(c) > 0), `${n}: north and south`);
    assert.ok(w.w / w.h > 0.6 && w.w / w.h < 4.5, `${n}: a sane map shape (${w.w}x${w.h})`);
    assert.deepEqual(buildWorld(countries(stateWith(n, { agents: 2 }), T0)).countries.map((c) => [c.x, c.y]), w.countries.map((c) => [c.x, c.y]), `${n}: deterministic`);
  }
  const r = radialPack({ w: 100, h: 60 }, [{ w: 40, h: 40 }, { w: 40, h: 40 }], { sea: 10, aspect: 16 / 9 });
  assert.equal(r.hub.x + 50, r.w / 2); assert.equal(r.hub.y + 30, r.h / 2);
});

test('spansAt: where lines run between two heights', () => {
  const slope = [{ x: 0, y: 100 }, { x: 100, y: 0 }], level = [{ x: 10, y: 50 }, { x: 90, y: 50 }];
  assert.deepEqual(spansAt([slope], 40, 60), [[40, 60]]);
  assert.deepEqual(spansAt([slope.toReversed()], 40, 60), [[40, 60]]);
  assert.deepEqual(spansAt([level, [{ x: 5, y: 0 }, { x: 5, y: 100 }]], 40, 60), [[10, 90], [5, 5]]);
  assert.deepEqual(spansAt([level], 60, 80), []);
});

test('pinBoards: a board stands on the west end of its coast, else as near to it as the fibres and the picture allow', () => {
  const fibre = (x, y0 = 0, y1 = 400) => [{ x, y: y0 }, { x, y: y1 }];
  const site = (extra) => ({ x: 100, w: 400, y: 200, sizes: [{ w: 150, h: 60 }], ...extra });
  /** The west end of the board, `f` times as wide as in the overview. */
  const west = (s, fibres = [], f = 1, w = s.sizes[0].w) => s.x + pinBoards([s], fibres, { x: 0, w: 1000 }, 5)[0] * (s.w - w * f);
  assert.equal(west(site()), 100);
  assert.equal(west(site(), [fibre(400), fibre(160, 210), fibre(160, 0, 130)]), 100, 'fibres beside, below and above it');
  assert.equal(west(site(), [fibre(160)]), 165, 'just east of a fibre');
  for (const f of [0.7, 0.4, 0.1]) {
    const x = west(site(), [fibre(160)], f);
    assert.ok(x > 160, `closer up (${f}) it is still clear of it`);
    assert.ok(x + 150 * f <= 500, 'and on its coast');
  }
  assert.equal(west(site(), [fibre(160), fibre(300), fibre(440)]), 100, 'no place that is free: the west end');
  assert.equal(west(site({ sizes: [{ w: 380, h: 60 }, { w: 90, h: 30 }] }), [fibre(300)], 1, 90), 100, 'a full board has no room: the place of its banner');
  // wider than its land, at the edge of the map: all of it stays in the overview
  const small = site({ x: 900, w: 80 });
  assert.ok(Math.abs(west(small) - 850) < 1e-9);
  assert.equal(west(site({ x: 300, w: 80 })), 300);
});

test('a closed session leaves the map when another one works in its folder; open ones all stay', () => {
  const one = (id, key, lastAt, more) => [id, { id, label: 'app', startedAt: T0 + lastAt, lastAt: T0 + lastAt, ended: false, hasActivity: true, agents: {}, country: { name: 'app', key }, ...more }];
  const map = (...list) => countries({ sessions: Object.fromEntries(list) }, T0 + 50).map((c) => c.sid);
  const [a, b, other] = [one('a', 'k', 1, { ended: true }), one('b', 'k', 2, { ended: true }), one('x', 'z', 0, { ended: true })];
  assert.deepEqual(map(other, a, b), ['x', 'b'], 'all closed: the last one sleeps');
  assert.deepEqual(map(other, a, b, one('new', 'k', 3)), ['x', 'new']);
  assert.deepEqual(map(one('open', 'k', 0), b), ['open'], 'an open one that was quiet for longer goes first');
  assert.deepEqual(map(one('c', 'k', 1), one('d', 'k', 2)), ['c', 'd'], 'two open ones');
  assert.deepEqual(map(b, one('empty', 'k', 3, { hasActivity: false })), ['b'], 'one that did nothing yet takes no place');
  assert.equal(stickyFocus({ sessions: Object.fromEntries([b, one('new', 'k', 1)]) }, 'b', T0 + 50), 'new', 'the panel shows no session that is not on the map');
});

test('a closed session goes after ten minutes, a favourite never, and a hidden one is on no map', () => {
  const one = (id, key, more) => [id, { id, label: 'app', startedAt: T0, lastAt: T0, ended: true, hasActivity: true, agents: {}, country: { name: 'app', key }, ...more }];
  const st = { sessions: Object.fromEntries([one('a', 'k'), one('b', 'z'), one('open', 'o', { ended: false })]) };
  const map = (now, choice) => countries(st, now, choice).map((c) => c.sid);
  assert.deepEqual(map(T0 + SLEEP_MS), ['a', 'b', 'open']);
  assert.deepEqual(map(T0 + SLEEP_MS + 1), ['open']);
  assert.deepEqual(map(T0 + 1e9, { kept: new Set(['z']) }), ['b', 'open']);
  assert.deepEqual(map(T0, { hidden: new Set(['a', 'open']) }), ['b']);
  assert.equal(stickyFocus(st, 'open', T0 + 1, undefined, { hidden: new Set(['open']) }), 'a', 'the panel follows');
});

test('an island put somewhere by hand lies there; one without room lies next to it, the others around', () => {
  const list = (n) => Array.from({ length: n }, (_, i) => ({ sid: 's' + i, quarters: [], repos: [] }));
  const build = () => ({ w: 400, h: 300 }), rel = (w) => w.countries.map((c) => [c.x - w.dc.core.x, c.y - w.dc.core.y]);
  const apart = (w) => { const all = [w.dc, ...w.countries]; all.forEach((a, i) => all.slice(i + 1).forEach((b) => assert.ok(a.x >= b.x + b.w + SEA || b.x >= a.x + a.w + SEA || a.y >= b.y + b.h + SEA || b.y >= a.y + a.h + SEA))); };
  const far = { x: 2000, y: -1500 }, w = buildWorld(list(5), { build, place: (c) => (c.sid === 's3' ? far : undefined) });
  assert.deepEqual(rel(w)[3], [2000, -1500]); apart(w);
  assert.deepEqual([w.dc.core.x * 2, w.dc.core.y * 2], [w.w, w.h], 'the Datacenter stays in the middle');
  const two = buildWorld(list(2), { build, place: () => far });
  apart(two); assert.deepEqual(rel(two)[0], [2000, -1500]);
  assert.ok(Math.hypot(rel(two)[1][0] - 2000, rel(two)[1][1] + 1500) <= 400 + SEA);
  apart(buildWorld(list(3), { build, place: () => ({ x: 0, y: 0 }) })); // on the Datacenter
});

test('the line to an island that an agent opened: from coast to coast, around the others, on the map', async () => {
  const { tether } = await import('../lib/world.mjs');
  const map = { w: 3000, h: 2000 }, from = { x: 100, y: 800, w: 500, h: 300 }, to = { x: 2300, y: 800, w: 500, h: 300 }, dc = { x: 1200, y: 750, w: 500, h: 400 };
  const inside = (r, p) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
  const line = tether(from, to, [dc], map);
  assert.ok(inside(from, line[0]) && inside(to, line.at(-1)) && !line.slice(1, -1).some((p) => inside(from, p) || inside(to, p)), 'coast to coast');
  assert.ok(!line.some((p) => inside(dc, p)), 'not over the Datacenter');
  assert.ok(tether(from, to, [dc, { x: 700, y: 0, w: 1500, h: 700 }], map).every((p) => p.y > 700 && p.y < 2000), 'the other way round when that is free');
  assert.ok(tether(from, { ...to, x: 620 }, [], map).length >= 2, 'neighbours');
  assert.ok(tether(from, from, [], map).length >= 2);
});

test('the cable between two computer nodes: up from one chip and down to the other, around the islands, side by side with its siblings', async () => {
  const { cableRoute } = await import('../lib/world.mjs');
  const map = { w: 5000, h: 4000 }, from = { x: 600, y: 1500, w: 940, h: 400 }, to = { x: 3400, y: 1500, w: 940, h: 400 }, dc = { x: 2100, y: 1400, w: 640, h: 500 };
  const end = (land, n = 0) => ({ land, plug: { x: land.x + 500 + n * 40, y: land.y + 100 } });
  const inside = (r, p) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
  const crosses = (line, r) => line.some((p) => inside(r, p));
  const a = cableRoute(end(from), end(to), [dc], map), b = cableRoute(end(from, 1), end(to), [dc], map, 1), top = (l) => Math.min(...l.map((p) => p.y));
  for (const line of [a, b]) {
    assert.ok(!crosses(line, dc), 'not through the Datacenter');
    assert.ok(line[1].x === line[0].x && line[1].y < from.y && line.at(-2).x === line.at(-1).x && line.at(-2).y < to.y, 'out and in over the top edge');
  }
  assert.ok(Math.abs(top(a) - top(b)) > 15, 'two cables lie side by side');
  const up = { ...from, y: 900 }, c = cableRoute(end(from), end(up), [dc], map);
  assert.ok(top(c) < up.y && !c.slice(1, -1).some((p) => p.y > up.y && inside(up, p)), 'around a neighbour, to the top of its chip');
  assert.ok(Math.max(...c.map((p) => p.x)) > up.x + up.w, 'by the east, where no board is');
});
