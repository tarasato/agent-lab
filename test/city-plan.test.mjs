// The seeded city plan (lib/city.mjs buildCity with a seed): deterministic per country, varied
// between countries, districts placed by the planning heuristic, organic roads agents walk on, the
// river with its bridges, amenities, and every door / spot / house walkable and reachable for any seed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCity, cityQuarters, spotAt, findPath, pathClear, walkable, planRows, citySeed, roadPoint, CELL, BLOCK_H, AMENITIES } from '../lib/city.mjs';
import { countryStatus, crewStatus } from '../lib/statusline.mjs';

const ses = (list) => {
  const agents = { main: { id: 'main', kind: 'head', startedAt: 0, status: 'working' } };
  for (const a of list) agents[a.id] = { kind: 'researcher', agentType: '', phase: '', batch: '', status: 'working', ...a };
  return { agents };
};
const cellOf = (p) => ({ i: Math.floor(p.x / CELL), j: Math.floor(p.y / CELL) });
const free = (city, p) => { const c = cellOf(p); return walkable(city.grid, c.i, c.j); };
const costAt = (city, p) => { const c = cellOf(p); return city.grid.cost[c.j * city.grid.cols + c.i]; };
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const repos = (n) => [{ key: 'home', name: 'app', branch: 'main', home: true }, ...Array.from({ length: n }, (_, i) => ({ key: 'r' + i, name: 'lib' + i, branch: 'b' + i }))];
const layout = (c) => JSON.stringify([...c.buildings.map((b) => [b.id, b.x, b.y]), ...c.amenities.map((a) => [a.id, a.x, a.y])]);

test('city plan: the same seed gives the same city, other seeds give other cities', () => {
  const a = buildCity([], { seed: 'country-a' }), a2 = buildCity([], { seed: 'country-a' });
  assert.equal(layout(a), layout(a2));
  assert.deepEqual(a.roads.map((r) => r.pts.length), a2.roads.map((r) => r.pts.length));
  assert.deepEqual(a.river.pts, a2.river.pts);
  const seen = new Set();
  for (let i = 0; i < 12; i++) seen.add(layout(buildCity([], { seed: 'k' + i })));
  assert.ok(seen.size >= 11, `12 seeds → ${seen.size} different plans`);
  assert.equal(citySeed('x'), citySeed('x'));
  assert.notEqual(citySeed('x'), citySeed('y'));
});

test('city plan: districts follow the planning heuristic (citadel at the heart, skyport on the north edge, tavern by the market)', () => {
  let skyNorth = 0, tavernByMarket = 0;
  for (let i = 0; i < 40; i++) {
    const [north, mid, south] = planRows(citySeed('h' + i)).map((r) => r.map((x) => x.id));
    const core = mid.filter((x) => x !== 'garden');
    assert.equal(core[1], 'citadel', 'the citadel sits between the gate and the guild hall');
    assert.deepEqual([core[0], core[2]].sort(), ['gate', 'guild']);
    assert.ok(north.includes('temple') && south.includes('market'));
    assert.equal(north.length + south.length, 10);
    if (north.includes('skyport') && (north[0] === 'skyport' || north.at(-1) === 'skyport')) skyNorth++;
    const t = south.indexOf('tavern'), m = south.indexOf('market');
    if (t >= 0 && Math.abs(t - m) === 1) tavernByMarket++;
  }
  assert.ok(skyNorth >= 30, `skyport at the north edge in ${skyNorth}/40`);
  assert.ok(tavernByMarket >= 30, `tavern next to the market in ${tavernByMarket}/40`);
});

test('city plan: lots are not all in a grid (rows do not line up, lots have their own outlines)', () => {
  const c = buildCity([], { seed: 'grid?' });
  const xs = new Set(c.buildings.map((b) => b.x)), ys = new Set(c.buildings.map((b) => b.y));
  assert.ok(xs.size >= 9, 'left edges do not line up in columns');
  assert.ok(ys.size >= 2, 'lots move up / down in their rows');
  const shapes = new Set(c.lots.map((l) => l.pts.length));
  assert.ok(shapes.size >= 3, `lot outlines vary (${[...shapes]})`);
  assert.ok(c.lots.find((l) => l.id === 'citadel').pts.length >= 16, 'the citadel stands on an oval');
});

test('for any seed: nothing overlaps, every door / spot / house is walkable, dry and reachable', () => {
  const quarters = cityQuarters(ses(Array.from({ length: 40 }, (_, i) => ({ id: 'w' + i, startedAt: i, phase: ['Build', 'Review', 'Fix'][i % 3], batch: 'wf' }))));
  for (let k = 0; k < 24; k++) {
    const seed = 'seed-' + k;
    const city = buildCity(k % 2 ? quarters : [], { seed, repos: repos(k % 7) });
    const lots = [...city.buildings, ...city.repoBlocks, ...city.amenities];
    for (const a of lots) for (const b of lots) if (a !== b) assert.ok(!overlap(a, b), `${seed}: ${a.id} overlaps ${b.id}`);
    const start = city.byId.citadel.door;
    const ends = [...city.buildings.map((b) => b.door), ...city.repoBlocks.map((b) => b.door), ...city.amenities.map((a) => a.door), city.portal, ...Object.values(city.houses).slice(0, 6).map((h) => h.door)];
    for (const b of [...city.buildings, ...city.repoBlocks]) for (let i = 0; i < 40; i++) ends.push(spotAt(b, i));
    for (const p of ends) {
      assert.ok(free(city, p), `${seed}: ${JSON.stringify(p)} walkable`);
      const path = findPath(city.grid, start, p);
      if (!path.length) continue; // already there
      assert.deepEqual(path[path.length - 1], p);
      assert.ok(pathClear(city.grid, start, path), `${seed}: walk to ${JSON.stringify(p)} stays on walkable ground`);
    }
  }
});

test('roads: a ring road plus avenues to every door; agents walk on them', () => {
  const city = buildCity([], { seed: 'roads', repos: repos(3) });
  assert.ok(city.roads.some((r) => r.kind === 'ring'), 'a ring road');
  const avenues = city.roads.filter((r) => r.kind === 'avenue');
  assert.ok(avenues.length >= city.buildings.length - 1, 'an avenue reaches (or branches to) each door');
  // curved, not a grid: many directions along the roads
  const dirs = new Set();
  for (const r of city.roads) for (let i = 1; i < r.pts.length; i++) dirs.add(Math.round((Math.atan2(r.pts[i].y - r.pts[i - 1].y, r.pts[i].x - r.pts[i - 1].x) * 8) / Math.PI));
  assert.ok(dirs.size >= 12, `roads run in ${dirs.size} directions`);
  // agents keep to the roads: most of a walk across town is on cost-1 cells
  const a = city.byId.library.door, b = city.byId.tavern.door;
  const path = findPath(city.grid, a, b);
  let on = 0, all = 0, prev = a;
  for (const p of path) {
    const n = Math.max(1, Math.ceil(Math.hypot(p.x - prev.x, p.y - prev.y) / 2));
    for (let i = 0; i < n; i++) { const q = { x: prev.x + ((p.x - prev.x) * i) / n, y: prev.y + ((p.y - prev.y) * i) / n }; all++; if (costAt(city, q) === 1) on++; }
    prev = p;
  }
  assert.ok(on / all > 0.6, `on the road ${(100 * on / all).toFixed(0)} % of the walk`);
  const r0 = city.roads[0], p0 = roadPoint(r0, 0), p1 = roadPoint(r0, r0.len);
  assert.ok(Math.hypot(p0.x - p1.x, p0.y - p1.y) < 1e-6, 'roadPoint wraps around');
});

test('river: water is not walkable except on bridges and the plaza; it reaches the west and south edges', () => {
  const city = buildCity([], { seed: 'river' });
  const rv = city.river;
  assert.ok(rv && rv.pts.length > 20);
  assert.equal(rv.mouthW.x, 0, 'enters through the west wall');
  assert.equal(rv.mouthS.y, city.h, 'leaves through the south wall');
  assert.ok(city.bridges.length >= 1, 'at least one bridge');
  let water = 0, crossings = 0;
  for (const p of rv.pts) {
    if (p.x < city.land.x + 4 || p.y < city.land.y || p.y > city.plaza.y - 2) continue;
    if (free(city, p)) crossings++; else water++;
  }
  assert.ok(water > crossings * 3, `mostly water (${water} water, ${crossings} bridge points)`);
  for (const br of city.bridges) assert.ok(free(city, br), `bridge at ${br.x.toFixed(0)},${br.y.toFixed(0)} is walkable`);
  assert.ok(free(city, { x: rv.mouthS.x, y: city.plaza.y + 8 }), 'the plaza bridges the river');
});

test('amenities: market, temple, garden on the rows; the power plant on the plaza; farms and a landing pad outside the town', () => {
  const city = buildCity([], { seed: 'amen' });
  assert.deepEqual(city.amenities.map((a) => a.id).sort(), ['garden', 'market', 'power', 'temple']);
  for (const a of city.amenities) {
    assert.equal(a.w, AMENITIES[a.id].w);
    if (a.id !== 'power') assert.equal(a.h, BLOCK_H);
    assert.ok(free(city, a.door), `${a.id} door walkable`);
  }
  const pw = city.amenities.find((a) => a.id === 'power');
  assert.ok(pw.y + pw.h <= city.plaza.y + city.plaza.h && pw.y + pw.h >= city.plaza.y);
  for (const m of city.landmarks) assert.ok(!overlap(pw, m), `power plant clear of ${m.id}`);
  assert.ok(city.fields.length >= 6);
  for (const f of [...city.fields, city.pad]) assert.ok(!overlap(f, city.land), 'outside the town');
});

test('countryStatus: a country banner shows that session\'s own ctx, cost, branch and agents', () => {
  const now = 1_000_000;
  const s = {
    id: 's', startedAt: 0, lastAt: now, homeRepo: 'h', repos: { h: { name: 'app', branch: 'feat/x', at: 1 } }, status: {},
    sl: { at: now - 1000, ctxPct: 42.4, cost: 1.234 },
    agents: { main: { id: 'main', kind: 'head', status: 'working', lastAt: now, startedAt: 0 }, a: { id: 'a', status: 'waiting', lastAt: now, startedAt: 1 }, b: { id: 'b', status: 'idle', lastAt: now, startedAt: 2 }, c: { id: 'c', status: 'done', lastAt: now, startedAt: 3 } },
  };
  const st = countryStatus(s, now);
  assert.deepEqual(st, { ctx: 42, ctxEst: false, cost: 1.234, costEst: false, branch: 'feat/x', working: 1, idle: 1, waiting: 1, total: 3, ultra: false, perm: null });
  assert.deepEqual(crewStatus(s, now), { main: 'working', subs: { working: 0, idle: 1, waiting: 1, total: 2 } }, 'the main agent and its sub-agents apart, without the finished');
  const main = (status) => crewStatus({ agents: { main: { ...s.agents.main, status } } }, now);
  assert.deepEqual(['idle', 'waiting', 'done'].map((x) => main(x).main), ['idle', 'waiting', 'done']);
  assert.deepEqual([main('idle').subs.total, crewStatus(null, now).main], [0, null]);
  const ultra = countryStatus({ ...s, sl: { ...s.sl, ultra: true, perm: 'auto' } }, now);
  assert.deepEqual([ultra.ultra, ultra.perm], [true, 'auto'], 'ultracode + permission mode reach the banner');
  assert.equal(countryStatus({ ...s, sl: { ...s.sl, perm: 'default' } }, now).perm, 'default', 'every mode is shown, default too (dimmed)');
  assert.equal(countryStatus({ ...s, sl: { ...s.sl, perm: undefined }, status: { ...s.status, perm: 'bypassPermissions' } }, now).perm, 'bypassPermissions', 'from hooks / transcript when the status line has none');
  const stale = countryStatus({ ...s, sl: { ...s.sl, at: now - 10 * 60 * 1000 } }, now);
  assert.equal(stale.costEst, true, 'an old status line value is marked ≈');
  assert.equal(countryStatus(null, now).total, 0);
  assert.equal(countryStatus(null, now).ultra, false);
});

test('cityFootprint: the town is paved only around its lots and roads, with an organic edge (no rectangle)', async () => {
  const { buildCity: bc, cityFootprint, cityQuarters: cq } = await import('../lib/city.mjs');
  const quarters = cq({ agents: Object.fromEntries(Array.from({ length: 14 }, (_, i) => ['w' + i, { id: 'w' + i, kind: 'researcher', startedAt: i, status: 'working', phase: 'Build', batch: 'wf' }])) });
  const city = bc(quarters, { seed: 'organic' });
  const fp = cityFootprint(city);
  assert.deepEqual(cityFootprint(city).mask, fp.mask, 'deterministic');
  const at = (x, y) => fp.mask[Math.floor(y / fp.cell) * fp.cols + Math.floor(x / fp.cell)];
  // every district and the plaza stand on paving
  for (const b of city.buildings) assert.ok(at(b.x + b.w / 2, b.y + b.h / 2), `${b.id} is paved`);
  assert.ok(at(city.harbour.x, city.plaza.y + city.plaza.h / 2), 'the plaza is paved');
  // the corners of the land are open meadow, and the edge wanders (rows start at different x)
  const L = city.land;
  for (const [x, y] of [[L.x + 2, L.y + 2], [L.x + L.w - 3, L.y + 2], [L.x + 2, L.y + L.h - 3], [L.x + L.w - 3, L.y + L.h - 3]]) assert.notEqual(at(x, y), 1, `land corner ${x},${y} is not solid paving (rounded)`);
  for (const [x, y] of [[2, 2], [city.w - 3, 2], [2, city.h - 3], [city.w - 3, city.h - 3]]) assert.equal(at(x, y), 0, `the city's corner ${x},${y} is open land`);
  const starts = new Set();
  for (let j = 0; j < fp.rows; j++) { for (let i = 0; i < fp.cols; i++) if (fp.mask[j * fp.cols + i]) { starts.add(i); break; } }
  assert.ok(starts.size >= 6, `an organic west edge (${starts.size} distinct row starts)`);
  assert.ok([...fp.mask].some((v) => v === 2), 'a ragged edge band');
});

test('golem yard: clear of houses, roads, river and plaza for any seed, and the town above it does not move', () => {
  for (let i = 0; i < 100; i++) {
    const plain = buildCity([], { repos: repos(i % 6), seed: 'yard' + i }), city = buildCity([], { repos: repos(i % 6), seed: 'yard' + i, yard: true }), { yard } = city;
    assert.equal(plain.yard, null);
    assert.deepEqual(city.buildings.map((b) => [b.id, b.x, b.y]), plain.buildings.map((b) => [b.id, b.x, b.y]));
    assert.ok(city.land.h > plain.land.h);
    for (const b of [...city.buildings, ...city.repoBlocks, city.plaza]) assert.ok(!overlap(yard, b), b.id);
    // its corners are round
    const inside = (p) => { const x = Math.min(p.x - yard.x, yard.x + yard.w - p.x), y = Math.min(p.y - yard.y, yard.y + yard.h - p.y); return x > 0 && y > 0 && (x > 24 || y > 24 || Math.hypot(24 - x, 24 - y) < 24); };
    for (const r of city.roads) for (const p of r.pts) assert.ok(!inside(p), 'a road through the yard, seed ' + i);
    for (const p of city.river.pts) assert.ok(!overlap(yard, { x: p.x - 5, y: p.y - 5, w: 10, h: 10 }), 'the river through the yard, seed ' + i);
    assert.ok(findPath(city.grid, spotAt(city, 'citadel', 0), city.portal), 'people still get around it');
  }
});
