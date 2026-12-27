import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DISTRICTS, DISTRICT_IDS, districtFor, cityQuarters, citySignature, cityMembers, buildCity, spotAt, findPath, pathLength, lineClear, walkable, laneWaypoints, pathClear,
  camFit, camClamp, camZoomAt, camPinch, camLerp, camCenter, screenToWorld, worldToScreen, inView, hitTest, touchSlop, personBox, boundsOf,
  HOUSES_PER_ROW, CELL, ASPECT, REPO_BLOCKS_MAX,
} from '../lib/city.mjs';
import { STATIONS } from '../lib/mapping.mjs';
import { buildCityLegend } from '../lib/legend.mjs';
import { I18N } from '../public/i18n.js';

const ses = (list) => {
  const agents = { main: { id: 'main', kind: 'head', startedAt: 0, status: 'working' } };
  for (const a of list) agents[a.id] = { kind: 'researcher', agentType: '', phase: '', batch: '', status: 'working', ...a };
  return { agents };
};
const cellFree = (city, p) => walkable(city.grid, Math.floor(p.x / CELL), Math.floor(p.y / CELL));
const inside = (r, p) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;

test('every lab station has a place in the city (district, home, or stay put)', () => {
  for (const st of STATIONS) {
    const h = districtFor(st, { head: true }), s = districtFor(st, { head: false });
    for (const d of [h, s]) assert.ok(d === null || d === 'home' || DISTRICT_IDS.includes(d), `${st} → ${d}`);
  }
  assert.equal(districtFor('microscope'), 'library');
  assert.equal(districtFor('computer'), 'forge');
  assert.equal(districtFor('flask'), 'alchemy');
  assert.equal(districtFor('centrifuge'), 'colosseum');
  assert.equal(districtFor('rocket'), 'skyport');
  assert.equal(districtFor('antenna'), 'observatory');
  assert.equal(districtFor('tube'), 'teleport');
  assert.equal(districtFor('summon', { head: true }), 'guild');
  assert.equal(districtFor('coffee'), 'tavern');
  assert.equal(districtFor('console', { head: true }), 'citadel');
  assert.equal(districtFor('console'), 'home', 'a sub-agent thinks at home');
  assert.equal(districtFor('waiting', { head: true }), null, 'waiting: stay put with a beacon');
  assert.equal(districtFor('talk', { head: true }), null, 'the head walks to its talk partner');
});

test('cityQuarters: a workflow run is one quarter, its phases are streets; bursts get a squad; the rest live in the commons', () => {
  const s = ses([
    { id: 'p1', startedAt: 10 }, // plain spawn
    { id: 'i1', startedAt: 100, phase: 'Implement', batch: 'wf_a', label: 'impl:A1' },
    { id: 'i2', startedAt: 120, phase: 'Implement', batch: 'wf_a', label: 'impl:A2' },
    { id: 'r1', startedAt: 9000, phase: 'Review', batch: 'wf_a' },
    { id: 'x1', startedAt: 20000, agentType: 'Explore' }, { id: 'x2', startedAt: 20100, agentType: 'Explore' }, { id: 'x3', startedAt: 20200, agentType: 'Explore' },
    { id: 'j1', startedAt: 30000, phase: 'Implement', batch: 'wf_b' },
  ]);
  const q = cityQuarters(s);
  assert.deepEqual(q.map((x) => [x.kind, x.label]), [['commons', 'Commons'], ['workflow', 'Workflow 1'], ['squad', 'Explore squad'], ['workflow', 'Workflow 2']]);
  assert.deepEqual(q[1].streets.map((st) => [st.label, st.members]), [['Implement', ['i1', 'i2']], ['Review', ['r1']]]);
  assert.deepEqual(q[0].streets[0].members, ['p1']);
  assert.equal(q[1].streets[0].color, q[3].streets[0].color, 'same phase, same colour in every run');
  assert.deepEqual(cityQuarters(ses([])), []);
  assert.deepEqual(cityQuarters(null), []);
});

test('citySignature only changes when a street needs another row of houses', () => {
  const mk = (n) => [{ key: 'wf:a', streets: [{ key: 'a/Build', members: Array.from({ length: n }, (_, i) => 'a' + i) }] }];
  assert.equal(citySignature(mk(1)), citySignature(mk(HOUSES_PER_ROW)));
  assert.notEqual(citySignature(mk(HOUSES_PER_ROW)), citySignature(mk(HOUSES_PER_ROW + 1)));
});

test('the city is rebuilt when the member ids change, even when every street keeps its size', () => {
  // the renderer keeps the last city while (citySignature, cityMembers) stay the same
  let city = null, key = null;
  const relayout = (s) => { const qs = cityQuarters(s); const k = citySignature(qs) + '#' + cityMembers(qs); if (k !== key) { key = k; city = buildCity(qs); } };
  const housed = (s) => Object.values(s.agents).filter((a) => a.kind !== 'head' && a.status !== 'done').every((a) => city.houses[a.id]);
  // (1) prune drops an old agent in the same event that adds a plain spawn: the commons stays at 2
  const before = ses([{ id: 'a1', startedAt: 1 }, { id: 'a2', startedAt: 2 }]);
  const after = ses([{ id: 'a2', startedAt: 2 }, { id: 'a3', startedAt: 3 }]);
  assert.equal(citySignature(cityQuarters(before)), citySignature(cityQuarters(after)), 'same shape');
  assert.notEqual(cityMembers(cityQuarters(before)), cityMembers(cityQuarters(after)));
  relayout(before); assert.ok(housed(before));
  relayout(after); assert.ok(housed(after), 'the new agent has a house');
  assert.equal(city.houses.a1, undefined, 'the pruned agent has none');
  // (2) switching to another session of the same shape
  const other = ses([{ id: 'b1', startedAt: 1 }, { id: 'b2', startedAt: 2 }]);
  relayout(other); assert.ok(housed(other));
  // a workflow street of the same size but other agents
  const wf = (ids) => ses(ids.map((id, i) => ({ id, startedAt: i, phase: 'Build', batch: 'wf' })));
  relayout(wf(['w1', 'w2'])); relayout(wf(['w1', 'w3'])); assert.ok(housed(wf(['w1', 'w3'])));
  assert.equal(cityMembers(cityQuarters(wf(['w1', 'w2']))), cityMembers(cityQuarters(wf(['w1', 'w2']))), 'stable for the same members');
});

test('buildCity: districts never overlap, doors / spots / houses are on walkable ground and reachable', () => {
  const quarters = cityQuarters(ses(Array.from({ length: 64 }, (_, i) => ({ id: 'w' + i, startedAt: i, phase: ['Build', 'Review', 'Fix', 'Verify'][i % 4], batch: 'wf' }))));
  const city = buildCity(quarters);
  assert.equal(city.buildings.length, DISTRICTS.length);
  for (const a of city.buildings) for (const b of city.buildings) {
    if (a === b) continue;
    const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    assert.ok(!overlap, `${a.id} overlaps ${b.id}`);
  }
  assert.equal(Object.keys(city.houses).length, 64, 'one house per sub-agent');
  const start = city.byId.citadel.door;
  for (const b of city.buildings) {
    assert.ok(cellFree(city, b.door), `${b.id} door`);
    for (let i = 0; i < 70; i++) {
      const p = spotAt(b, i);
      assert.ok(cellFree(city, p), `${b.id} spot ${i}`);
      assert.ok(!inside(b.body, p), `${b.id} spot ${i} inside the building`);
    }
  }
  for (const h of Object.values(city.houses)) {
    assert.ok(cellFree(city, h.door), `house door ${h.aid}`);
    const path = findPath(city.grid, start, h.door);
    assert.deepEqual(path[path.length - 1], h.door);
    for (const p of path) assert.ok(cellFree(city, p), 'waypoint on walkable ground');
  }
  // quarters sit east of the core (landscape); a long workflow grows the city south, with parks on the spare land
  const empty = buildCity([]);
  assert.ok(city.w > empty.w);
  const big = buildCity(cityQuarters(ses(Array.from({ length: 160 }, (_, i) => ({ id: 'b' + i, startedAt: i, phase: ['Build', 'Review', 'Fix', 'Verify'][i % 4], batch: 'wf' })))));
  assert.ok(big.w > empty.w && big.h > empty.h, 'a long workflow grows the city south');
  for (const q of city.quarters) for (const b of city.buildings) assert.ok(q.x >= b.x + b.w, 'quarters are east of every district');
  assert.ok(city.parks.length >= 1);
  const small = buildCity(cityQuarters(ses([{ id: 'a', startedAt: 1 }])));
  assert.equal(small.h, empty.h, 'a small team keeps the city landscape');
  assert.ok(small.w / small.h > 1.7);
});

test('findPath: walks around buildings (every leg stays on walkable cells) and is not much longer than needed', () => {
  const city = buildCity([]);
  const g = city.grid;
  const a = city.byId.library.door, b = city.byId.tavern.door;
  const path = findPath(g, a, b);
  assert.ok(path.length >= 2);
  let prev = a;
  for (const p of path) {
    const c0 = { i: Math.floor(prev.x / CELL), j: Math.floor(prev.y / CELL) }, c1 = { i: Math.floor(p.x / CELL), j: Math.floor(p.y / CELL) };
    assert.ok(lineClear(g, c0, c1), `leg ${JSON.stringify(prev)} → ${JSON.stringify(p)} crosses a building`);
    prev = p;
  }
  const manhattan = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  assert.ok(pathLength(a, path) <= manhattan + 4 * CELL, 'close to the shortest walk');
  assert.deepEqual(findPath(g, a, a), []);
  assert.deepEqual(findPath(g, a, { x: a.x + 3, y: a.y }), [{ x: a.x + 3, y: a.y }], 'same cell: straight there');
});

test('findPath reuses its search buffers and gives the same walks as a fresh search', () => {
  const quarters = cityQuarters(ses(Array.from({ length: 40 }, (_, i) => ({ id: 'w' + i, startedAt: i, phase: ['Build', 'Review'][i % 2], batch: 'wf' }))));
  const city = buildCity(quarters);
  const ends = [...city.buildings.map((b) => b.door), ...Object.values(city.houses).map((h) => h.door)];
  const first = findPath(city.grid, ends[0], ends[1]);
  const bufs = city.grid.astar;
  assert.ok(bufs, 'buffers kept on the grid');
  for (let n = 0; n < 200; n++) {
    const a = ends[(n * 7) % ends.length], b = ends[(n * 13 + 5) % ends.length];
    const fresh = buildCity(quarters).grid; // never searched before
    assert.deepEqual(findPath(city.grid, a, b), findPath(fresh, a, b));
  }
  assert.equal(city.grid.astar, bufs, 'no new buffers per search');
  assert.deepEqual(findPath(city.grid, ends[0], ends[1]), first);
  // a path is still found after the generation counter wraps
  city.grid.astar.gen = 0xfffffffe;
  assert.deepEqual(findPath(city.grid, ends[0], ends[1]), first);
  assert.deepEqual(findPath(city.grid, ends[0], ends[1]), first);
});

test('lane offsets never put a waypoint on a building or house, and every leg stays walkable', () => {
  const quarters = cityQuarters(ses(Array.from({ length: 30 }, (_, i) => ({ id: 'w' + i, startedAt: i, phase: ['Build', 'Review', 'Fix'][i % 3], batch: 'wf' }))));
  for (const city of [buildCity([]), buildCity(quarters)]) {
    const g = city.grid;
    const ends = [...city.buildings.map((b) => b.door), ...Object.values(city.houses).slice(0, 12).map((h) => h.door), city.portal];
    let shifted = 0;
    for (const a of ends) for (const b of ends) {
      if (a === b) continue;
      const path = findPath(g, a, b);
      for (const lane of [-4, -2, 2, 4]) {
        const l = laneWaypoints(g, a, path, lane);
        assert.equal(l.length, path.length);
        assert.deepEqual(l[l.length - 1], path[path.length - 1], 'the destination is exact');
        for (const p of l) assert.ok(cellFree(city, p), 'waypoint on walkable ground');
        assert.ok(pathClear(g, a, l), 'no leg cuts a corner');
        shifted += l.filter((p, i) => p !== path[i]).length;
      }
    }
    assert.ok(shifted > 0, 'agents still keep their own side of the road');
  }
  const p = [{ x: 1, y: 1 }];
  assert.deepEqual(laneWaypoints(buildCity([]).grid, { x: 0, y: 0 }, p, 4), p);
});

test('camera: fit, clamp, zoom around the cursor, pinch, lerp and screen ↔ world', () => {
  const world = { w: 632, h: 900 };
  const fit = camFit({ x: 100, y: 100, w: 200, h: 50 }, { pad: 0 });
  assert.equal(fit.w, 200); assert.equal(fit.x, 100); assert.ok(Math.abs(fit.y + fit.w / ASPECT / 2 - 125) < 1e-9);
  assert.equal(camFit({ x: 0, y: 0, w: 10, h: 10 }, { minW: 160 }).w, 160);
  const c = camClamp({ x: -500, y: 2000, w: 300 }, world);
  assert.equal(c.x, 0); assert.ok(Math.abs(c.y - (world.h - 300 / ASPECT)) < 1e-9);
  const big = camClamp({ x: 0, y: 0, w: 5000 }, world, { maxW: 2000 });
  assert.equal(big.w, 2000); assert.equal(big.x, (world.w - 2000) / 2);
  // zooming keeps the point under the cursor fixed
  const cam = { x: 50, y: 40, w: 400 };
  const before = screenToWorld(cam, 300, 120, 800);
  const z = camZoomAt(cam, 2, 300 / 800, 120 / (800 / ASPECT));
  const after = screenToWorld(z, 300, 120, 800);
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9);
  assert.equal(z.w, 200);
  const s = worldToScreen(cam, before.x, before.y, 800);
  assert.ok(Math.abs(s.x - 300) < 1e-9 && Math.abs(s.y - 120) < 1e-9);
  // pinch: fingers spread to twice the distance → twice the zoom; the world under the midpoint stays put
  const p = camPinch(cam, { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 50, y: 100 }, { x: 250, y: 100 }, 800);
  assert.equal(p.w, 200);
  const m0 = screenToWorld(cam, 150, 100, 800), m1 = screenToWorld(p, 150, 100, 800);
  assert.ok(Math.abs(m0.x - m1.x) < 1e-9 && Math.abs(m0.y - m1.y) < 1e-9);
  const l = camLerp({ x: 0, y: 0, w: 100 }, { x: 100, y: 100, w: 200 }, 10);
  assert.ok(l.x > 99 && l.w > 199);
  assert.deepEqual(camLerp(cam, { x: 0, y: 0, w: 1 }, 0), cam);
  const cc = camCenter({ x: 300, y: 200 }, 160);
  assert.equal(cc.x + cc.w / 2, 300);
  assert.ok(inView(cam, { x: 440, y: 50, w: 20, h: 20 }) && !inView(cam, { x: 500, y: 50, w: 20, h: 20 }));
  assert.ok(inView(cam, { x: 500, y: 50, w: 20, h: 20 }, 60), 'margin');
});

test('camera keeps the action out from under the herald board / toolbar at the top of the view', () => {
  const rect = { x: 40, y: 50, w: 300, h: 120 };
  for (const top of [0, 0.2, 0.4]) {
    const f = camFit(rect, { pad: 0, top });
    const h = f.w / ASPECT;
    assert.ok(rect.y >= f.y + top * h - 1e-9, `top=${top}: the rect starts below the UI band`);
    assert.ok(rect.y + rect.h <= f.y + h + 1e-9, `top=${top}: and ends inside the view`);
    assert.ok(Math.abs((rect.y + rect.h / 2) - (f.y + top * h + (h * (1 - top)) / 2)) < 1e-9, 'centred in the free part');
  }
  assert.deepEqual(camFit(rect, { pad: 0 }), camFit(rect, { pad: 0, top: 0 }));
  // the top row of the city (y = 0) can be brought below the UI band; without one it stays clamped at 0
  const world = { w: 900, h: 700 };
  const w = 400, h = w / ASPECT;
  assert.equal(camClamp({ x: 0, y: -500, w }, world).y, 0);
  assert.ok(Math.abs(camClamp({ x: 0, y: -500, w }, world, { top: 0.25 }).y + 0.25 * h) < 1e-9);
  assert.ok(Math.abs(camClamp({ x: 0, y: 5000, w }, world, { top: 0.25 }).y - (world.h - h)) < 1e-9, 'the bottom edge is unchanged');
  // a world smaller than the view: centred in the free part below the band
  const big = camClamp({ x: 0, y: 0, w: 2000 }, world, { top: 0.3 });
  const bh = 2000 / ASPECT;
  assert.ok(Math.abs(world.h / 2 - (big.y + 0.3 * bh + (bh * 0.7) / 2)) < 1e-9);
});

test('hitTest: agents win over the building behind them; the one in front wins; slop helps fingers', () => {
  const ents = [
    { kind: 'building', id: 'library', x: 0, y: 0, w: 40, h: 60 },
    { kind: 'house', id: 'h1', x: 120, y: 0, w: 20, h: 30 },
    { kind: 'agent', id: 'a', ...personBox(50, 40) },
    { kind: 'agent', id: 'b', ...personBox(52, 46) },
    { kind: 'agent', id: 'c', ...personBox(20, 50) },
  ];
  assert.equal(hitTest(ents, 20, 40).id, 'c', 'agent standing in front of a building');
  assert.equal(hitTest(ents, 50, 30).id, 'b', 'front agent');
  assert.equal(hitTest(ents, 10, 10).id, 'library');
  assert.equal(hitTest(ents, 125, 10).id, 'h1');
  assert.equal(hitTest(ents, 300, 300), null);
  assert.equal(hitTest(ents, 61, 35), null);
  assert.equal(hitTest(ents, 61, 35, { slop: 4 }).kind, 'agent');
  // touch: slop per axis = max(0, touchPx − half the box), nearest box wins within a rank
  assert.deepEqual(touchSlop({ w: 14, h: 30 }, 22), { sx: 15, sy: 7 });
  assert.deepEqual(touchSlop({ w: 200, h: 200 }, 22), { sx: 0, sy: 0 }, 'big boxes get none');
  assert.deepEqual(touchSlop({ w: 14, h: 30 }, 0), { sx: 0, sy: 0 });
  assert.equal(hitTest(ents, 70, 35, { touchPx: 22 }).id, 'b', 'zoomed out: a finger next to an agent still gets it');
  assert.equal(hitTest(ents, 70, 35, { touchPx: 5 }), null, 'zoomed in: no slop needed, none given');
  const two = [{ kind: 'agent', id: 'L', ...personBox(0, 40) }, { kind: 'agent', id: 'R', ...personBox(40, 40) }];
  assert.equal(hitTest(two, 12, 30, { touchPx: 30 }).id, 'L', 'the nearer of two slopped agents');
  assert.equal(hitTest(two, 28, 30, { touchPx: 30 }).id, 'R');
  const node = [{ kind: 'island', id: 'i', x: -500, y: -500, w: 1000, h: 1000 }, { kind: 'block', id: 'talk', x: 0, y: 0, w: 100, h: 40 }, { kind: 'agent', id: 'chip', x: 110, y: 0, w: 50, h: 40 }];
  assert.deepEqual([50, 104, 106, 300].map((x) => hitTest(node, x, 20, { touchPx: 60 }).id), ['talk', 'talk', 'chip', 'i'], 'a finger between a block and a chip gets the nearer one');
  assert.equal(hitTest([{ kind: 'control', id: 'uplink', x: 0, y: 0, w: 18, h: 46 }, { kind: 'building', id: 'b', x: -50, y: -50, w: 200, h: 200 }], 5, 5).kind, 'control', 'controls win over buildings');
  assert.deepEqual(boundsOf([{ x: 1, y: 2 }, { x: 5, y: -1 }], 1), { x: 0, y: -2, w: 6, h: 5 });
  assert.equal(boundsOf([]), null);
});

test('city guide: generated from the mapping tables, every district explained', () => {
  const legend = buildCityLegend();
  const ids = legend.map((e) => e.id);
  for (const d of DISTRICT_IDS) assert.ok(ids.includes(d), `district ${d} missing from the city guide`);
  const lib = legend.find((e) => e.id === 'library');
  assert.ok(lib.tools.includes('Read') && lib.tools.includes('Grep'));
  assert.ok(legend.find((e) => e.id === 'skyport').triggers.includes('git push'));
  assert.ok(legend.find((e) => e.id === 'colosseum').triggers.includes('npm test'));
  assert.deepEqual(legend.find((e) => e.id === 'teleport').tools, ['mcp__*']);
  assert.ok(legend.find((e) => e.id === 'gate').tools.includes('UserPromptSubmit'));
  assert.ok(legend.find((e) => e.id === 'guild').tools.includes('Agent') && legend.find((e) => e.id === 'guild').tools.includes('SubagentStart'));
  for (const lang of Object.keys(I18N)) for (const e of legend) {
    const [name, meaning] = (I18N[lang].city && I18N[lang].city.legend[e.id]) || [];
    assert.ok(name && meaning, `${lang} city text missing for ${e.id}`);
  }
});

test('buildCity with repos: one labelled district per non-home repo (max 6) south of the core, reachable; landmarks on the plaza', () => {
  const repos = [
    { key: 'home', name: 'app', branch: 'main', home: true },
    ...Array.from({ length: 8 }, (_, i) => ({ key: 'r' + i, name: 'lib' + i, branch: i % 2 ? 'feat/x' + i : '' })),
  ];
  const quarters = cityQuarters(ses(Array.from({ length: 30 }, (_, i) => ({ id: 'w' + i, startedAt: i, phase: ['Build', 'Fix'][i % 2], batch: 'wf' }))));
  const plain = buildCity(quarters);
  const city = buildCity(quarters, { repos });
  assert.equal(plain.repoBlocks.length, 0);
  assert.equal(city.repoBlocks.length, REPO_BLOCKS_MAX, 'at most 6, the home repo is the core');
  assert.ok(!city.repoBlocks.some((b) => b.repo === 'home'));
  assert.equal(city.repoBlocks[0].label, 'lib0');
  assert.equal(city.repoBlocks[1].label, 'lib1 · feat/x1');
  assert.deepEqual(city.repoById.r1, city.repoBlocks[1]);
  assert.equal(city.byId['repo:r1'], city.repoBlocks[1]);
  assert.ok(city.h > plain.h, 'the repo rows grow the country south');
  const coreBottom = Math.max(...city.buildings.map((b) => b.y + b.h));
  const start = city.byId.citadel.door;
  for (const b of city.repoBlocks) {
    assert.ok(b.y >= coreBottom, `${b.id} is south of the core`);
    assert.ok(b.x + b.w <= city.quarters[0].x, `${b.id} stays west of the quarters`);
    for (const o of [...city.buildings, ...city.repoBlocks]) if (o !== b) assert.ok(!(b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h), `${b.id} overlaps ${o.id}`);
    for (let i = 0; i < 20; i++) {
      const p = spotAt(b, i);
      assert.ok(cellFree(city, p) && !inside(b.body, p), `${b.id} spot ${i}`);
      const path = findPath(city.grid, start, p);
      assert.deepEqual(path[path.length - 1], p);
      assert.ok(pathClear(city.grid, start, path), `${b.id} spot ${i} reachable`);
    }
  }
  // landmarks: on the plaza at the south coast, the flag pole at the harbour
  assert.deepEqual(city.landmarks.map((m) => m.id), ['uplink', 'board', 'obelisk', 'flag']);
  for (const m of city.landmarks) assert.ok(m.base.y <= city.plaza.y + city.plaza.h && m.base.y >= city.plaza.y, m.id);
  assert.equal(city.landmarks.find((m) => m.id === 'flag').base.x, city.harbour.x);
  assert.ok(cellFree(city, { x: city.harbour.x, y: city.plaza.y + 4 }), 'the plaza is walkable');
});
