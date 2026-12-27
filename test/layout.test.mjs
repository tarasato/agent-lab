import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TIERS, MAX_TIER, SHRINK_AFTER_MS, buildLayout, capacity, tierFor, nextTier, laneOf, buildNav, route,
  queueSpot, freeSpot, releaseFromQueue, cameraAt, labelPolicy, assignSlot, placeLabel, plaqueText, benchBox, sofaBox,
} from '../lib/layout.mjs';

// ---- the classic room (copied from public/app.js before the lab could grow)
const LEGACY_SLOTS = [
  { x: 52, y: 152 }, { x: 116, y: 152 }, { x: 268, y: 152 }, { x: 332, y: 152 },
  { x: 52, y: 200 }, { x: 116, y: 200 }, { x: 268, y: 200 }, { x: 332, y: 200 },
];
const LEGACY_SEATS = [{ x: 192, y: 198 }, { x: 178, y: 198 }, { x: 206, y: 198 }];
const CORRIDORS = [26, 150, 236, 360];
const legacyLaneOf = (y) => (y < 170 ? 100 : 176);
function legacyPathBetween(fx0, fy0, x, y) {
  const lf = legacyLaneOf(fy0), lt = legacyLaneOf(y);
  if (lf === lt) {
    if (Math.abs(fx0 - x) < 4 || (fy0 <= 120 && y <= 120)) return [{ x, y }];
    return [{ x: fx0, y: lf }, { x, y: lf }, { x, y }];
  }
  const mid = (fx0 + x) / 2;
  const cx = CORRIDORS.reduce((b, c) => (Math.abs(c - mid) < Math.abs(b - mid) ? c : b), CORRIDORS[0]);
  return [{ x: fx0, y: lf }, { x: cx, y: lf }, { x: cx, y: lt }, { x, y: lt }, { x, y }];
}
const STATION_POS = [[78, 90], [108, 90], [138, 90], [252, 90], [282, 90], [312, 90], [338, 106], [356, 128], [192, 112], [298, 92]];

function points(L) {
  const pts = [];
  for (const s of L.slots) pts.push({ x: s.x + 5, y: s.y });
  for (const [x, y] of STATION_POS) pts.push({ x, y });
  for (const s of L.seats) pts.push({ x: s.x, y: s.y });
  pts.push({ x: 26, y: 84 }, { x: 152, y: 112 }, { x: 150, y: 112 }, { x: 139, y: 112 }, { x: 126, y: 112 }, { x: 139, y: 122 });
  return pts;
}

test('T0 is the classic room: same benches (same order), seats and corridors', () => {
  const L = buildLayout(0);
  assert.deepEqual(L.slots.map(({ x, y }) => ({ x, y })), LEGACY_SLOTS);
  assert.deepEqual(L.seats.map(({ x, y }) => ({ x, y })), LEGACY_SEATS);
  assert.deepEqual(L.corridors, CORRIDORS);
  assert.deepEqual(L.lanes, [100, 176]);
  assert.deepEqual([L.w, L.h, L.blocked.length], [384, 216, 0]);
});

test('every tier: prefix of the next, capacities, everything inside the world, nothing overlaps', () => {
  assert.deepEqual(TIERS.map((_, t) => capacity(t)), [8, 18, 40, 60]);
  for (let t = 0; t <= MAX_TIER; t++) {
    const L = buildLayout(t);
    assert.ok(Math.abs(L.w / L.h - 16 / 9) < 1e-9, '16:9');
    assert.deepEqual(L.seats.length, 3 * (t + 1));
    if (t < MAX_TIER) assert.deepEqual(buildLayout(t + 1).slots.slice(0, L.slots.length), L.slots, `T${t} is a prefix of T${t + 1}`);
    L.slots.forEach((s, i) => assert.equal(s.idx, i));
    const boxes = [...L.slots.map(benchBox), ...L.sofas.map(sofaBox)];
    for (const b of boxes) assert.ok(b.x0 >= 0 && b.x1 <= L.w && b.y0 >= 0 && b.y1 <= L.h, `inside T${t}: ${JSON.stringify(b)}`);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      assert.ok(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0, `overlap T${t} ${JSON.stringify(a)} ${JSON.stringify(b)}`);
    }
    for (const b of boxes) for (const c of L.corridors) {
      if (c + 3 <= b.x0 || c - 3 >= b.x1) continue;
      const top = L.lanes[0], bottom = L.lanes[L.lanes.length - 1];
      assert.ok(b.y1 <= top || b.y0 >= bottom, `corridor ${c} hits ${JSON.stringify(b)} in T${t}`);
    }
    for (const b of boxes) for (const lane of L.lanes) assert.ok(lane <= b.y0 || lane >= b.y1, `lane ${lane} crosses ${JSON.stringify(b)} in T${t}`);
  }
});

test('route() on T0 equals the classic pathBetween for every pair of places', () => {
  const L = buildLayout(0);
  const nav = buildNav(L);
  const pts = points(L);
  let n = 0;
  for (const a of pts) for (const b of pts) { assert.deepEqual(route(nav, a, b), legacyPathBetween(a.x, a.y, b.x, b.y), `${JSON.stringify(a)} -> ${JSON.stringify(b)}`); n++; }
  // fractional positions (actors mid-walk) behave the same
  for (const a of [{ x: 57.3, y: 152 }, { x: 140.71, y: 176 }, { x: 25.9, y: 100.2 }]) for (const b of pts) { assert.deepEqual(route(nav, a, b), legacyPathBetween(a.x, a.y, b.x, b.y)); n++; }
  assert.ok(n > 800, String(n));
  for (const y of [84, 90, 106, 112, 128, 152, 198, 200]) assert.equal(laneOf(y, L.lanes), legacyLaneOf(y));
});

test('T1-T3 routes avoid benches, sofas and the rocket pad / bin, and end on target', () => {
  for (let t = 1; t <= MAX_TIER; t++) {
    const L = buildLayout(t);
    const nav = buildNav(L);
    const boxes = [...L.slots.map(benchBox), ...L.sofas.map(sofaBox)];
    const inside = (p, b) => p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1;
    const pts = points(L);
    for (const a of pts) for (const b of pts) {
      const path = route(nav, a, b);
      const last = path[path.length - 1];
      assert.deepEqual(last, { x: b.x, y: b.y });
      const own = boxes.filter((bx) => inside(a, bx) || inside(b, bx));
      let p = a;
      for (const q of path) {
        const d = Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y));
        for (let s = 0; s <= d; s++) {
          const pt = { x: p.x + ((q.x - p.x) * s) / Math.max(1, d), y: p.y + ((q.y - p.y) * s) / Math.max(1, d) };
          for (const bx of boxes) if (inside(pt, bx) && !own.includes(bx)) assert.fail(`T${t} ${JSON.stringify(a)}->${JSON.stringify(b)} crosses ${JSON.stringify(bx)} at ${JSON.stringify(pt)}`);
        }
        if (p.y === q.y) for (const bl of L.blocked) if (p.y === bl.lane) assert.ok(Math.max(p.x, q.x) <= bl.x0 || Math.min(p.x, q.x) >= bl.x1, `T${t} walks through the rocket pad / bin: ${JSON.stringify(a)}->${JSON.stringify(b)}`);
        p = q;
      }
    }
  }
});

test('tierFor / nextTier: grow at once, shrink after 30 s only when the far benches are empty', () => {
  assert.deepEqual([0, 8, 9, 18, 19, 40, 41, 60, 99].map(tierFor), [0, 0, 1, 1, 2, 2, 3, 3, 3]);
  assert.equal(nextTier(0, 9, 7, null, 0).tier, 1);
  assert.equal(nextTier(0, 30, 7, null, 0).tier, 2, 'jumps straight to the needed tier');
  assert.equal(nextTier(3, 500, 59, null, 0).tier, MAX_TIER, 'never above MAX_TIER');
  assert.equal(nextTier(0, 3, 2, null, 0).tier, 0, 'never below T0');
  let r = nextTier(2, 5, 3, null, 1000);
  assert.deepEqual([r.tier, r.lowSinceMs], [2, [1000, 1000, null, null]]);
  r = nextTier(2, 5, 3, r.lowSinceMs, 1000 + SHRINK_AFTER_MS - 1);
  assert.equal(r.tier, 2);
  r = nextTier(2, 5, 3, r.lowSinceMs, 1000 + SHRINK_AFTER_MS);
  assert.equal(r.tier, 1, 'one tier at a time');
  r = nextTier(1, 5, 3, r.lowSinceMs, 1000 + SHRINK_AFTER_MS + 900);
  assert.equal(r.tier, 0, 'the next tier down follows once the crew has fit it for 30 s too');
  // the T0 streak only starts when the far benches are empty
  let q = nextTier(2, 5, 12, null, 0);
  assert.deepEqual(q.lowSinceMs, [null, 0, null, null]);
  q = nextTier(2, 5, 3, q.lowSinceMs, 20000);
  assert.deepEqual(q.lowSinceMs, [20000, 0, null, null]);
  q = nextTier(1, 5, 3, q.lowSinceMs, 31000);
  assert.equal(q.tier, 1, 'T0 has only fit for 11 s');
  assert.equal(nextTier(2, 5, 25, [0, 0, null, null], 99999).tier, 2, 'a used far bench blocks the shrink');
  assert.equal(nextTier(1, 12, 3, [0, null, null, null], 99999).tier, 1, 'demand above the lower capacity blocks it');
});

test('queueSpot: distinct spots, never left of minX', () => {
  const seen = new Set();
  for (let n = 0; n <= 30; n++) {
    const p = queueSpot({ x: 152, y: 112 }, n);
    assert.ok(p.x >= 24);
    seen.add(`${p.x},${p.y}`);
  }
  assert.equal(seen.size, 31);
  assert.deepEqual([queueSpot({ x: 152, y: 112 }, 0), queueSpot({ x: 152, y: 112 }, 1)], [{ x: 152, y: 112 }, { x: 139, y: 112 }]);
});

test('freeSpot: a visitor takes the first free place, not the count of people meeting', () => {
  assert.equal(freeSpot([]), 0);
  assert.equal(freeSpot([0, 1, 2]), 3);
  // A (0) finished, B (1) and C (2) still there: the next visitor gets 0, not 2 (C's spot)
  assert.equal(freeSpot([1, 2]), 0);
  assert.equal(freeSpot(new Set([0, 2])), 1);
});

test('releaseFromQueue: one per gap, first in first out', () => {
  let q = ['a', 'b', 'c'], last = -1e9; const out = [];
  for (let t = 0; t <= 1000; t += 50) {
    const r = releaseFromQueue(q, last, t, 350);
    assert.ok(r.release.length <= 1);
    out.push(...r.release); q = r.rest; last = r.lastReleaseMs;
  }
  assert.deepEqual(out, ['a', 'b', 'c']);
  assert.deepEqual(releaseFromQueue(['x'], 0, 100, 350).release, []);
});

test('cameraAt eases between widths', () => {
  assert.equal(cameraAt(384, 512, 0, 0, 900), 384);
  assert.equal(cameraAt(384, 512, 0, 450, 900), 448);
  assert.equal(cameraAt(384, 512, 0, 2000, 900), 512);
});

test('labelPolicy: classic look for a small team, degrades as the crowd grows / camera zooms out', () => {
  for (const k of [2.5, 3, 4, 6]) for (let n = 0; n <= 8; n++) {
    const p = labelPolicy({ n, k, dpr: 1 });
    assert.deepEqual([p.tag, p.type, p.bubbles], ['full', true, 'all'], `k=${k} n=${n}`);
  }
  const rank = { full: 0, short: 1, none: 2 };
  const score = (p) => rank[p.tag] * 4 + (p.type ? 0 : 2) + (p.bubbles === 'all' ? 0 : 1);
  for (const dpr of [1, 2, 3]) {
    let prev = -1;
    for (let n = 0; n <= 60; n++) { const s = score(labelPolicy({ n, k: 2.5, dpr })); assert.ok(s >= prev); prev = s; }
    prev = -1;
    for (let k = 8; k >= 0.5; k -= 0.25) { const s = score(labelPolicy({ n: 4, k, dpr })); assert.ok(s >= prev, `k=${k}`); prev = s; }
  }
  assert.equal(labelPolicy({ n: 30, k: 2.4, dpr: 1 }).bubbles, 'important');
  assert.equal(labelPolicy({ n: 4, k: 0.8, dpr: 2 }).tag, 'none');
});

test('assignSlot: lowest free without groups; groups share a bay and spill; full → -1', () => {
  const L0 = buildLayout(0);
  assert.equal(assignSlot(L0, new Set([0, 1, 3])), 2);
  const L = buildLayout(1); // bays A, B, C with 6 benches each
  const used = new Map(), bays = new Map();
  const add = (g) => { const i = assignSlot(L, used, g, bays); used.set(i, g); if (!bays.has(g)) bays.set(g, L.slots[i].bay); return i; };
  const impl = Array.from({ length: 8 }, () => add('wf/Implement'));
  assert.deepEqual(impl.slice(0, 6).map((i) => L.slots[i].bay), [0, 0, 0, 0, 0, 0], 'one bay for the group');
  assert.deepEqual(impl.slice(6).map((i) => L.slots[i].bay), [1, 1], 'then spills into the next bay');
  const rev = Array.from({ length: 3 }, () => add('wf/Review'));
  assert.ok(rev.every((i) => L.slots[i].bay === 2), 'a new group takes a bay nobody else uses');
  while (assignSlot(L, used, null) >= 0) used.set(assignSlot(L, used, null), null);
  assert.equal(assignSlot(L, used, 'wf/Fix', bays), -1);
  assert.equal(assignSlot(L, used, null), -1);
});

test('assignSlot: a burst that becomes a group late joins the bay of its first members', () => {
  const L0 = buildLayout(0);
  // a1 and a2 came in before the burst had 3 members (no group): slots 0, 1 in bay A
  assert.equal(L0.slots[assignSlot(L0, new Map([[0, null], [1, null]]), 'c:a1')].bay, 1, 'without adopting: the 3rd member is sent away');
  // the app re-tags a1/a2 with the group key and pins the group to a1's bay
  const i = assignSlot(L0, new Map([[0, 'c:a1'], [1, 'c:a1']]), 'c:a1', new Map([['c:a1', L0.slots[0].bay]]));
  assert.equal(L0.slots[i].bay, 0);
  assert.equal(i, 4);
});

test('placeLabel: free spot as is, a crowded one moves up a line or is skipped; kept ones always show', () => {
  const placed = [];
  const tag = (x) => ({ x, y: 100, w: 40, h: 12 });
  assert.equal(placeLabel(placed, tag(0), { lifts: 2, step: 13 }), 0);
  assert.equal(placeLabel(placed, tag(100), { lifts: 2, step: 13 }), 0, 'far apart: untouched (the classic room)');
  assert.equal(placeLabel(placed, tag(20), { lifts: 2, step: 13 }), -13, 'neighbour on the same sofa: one line up');
  assert.equal(placeLabel(placed, tag(10), { lifts: 2, step: 13 }), -26);
  assert.equal(placeLabel(placed, tag(5), { lifts: 2, step: 13 }), null, 'no room left: skipped');
  assert.equal(placeLabel(placed, tag(5), { lifts: 0, keep: true }), 0, 'warnings are drawn anyway');
  assert.equal(placed.length, 5);
  // a meeting queue 13 world px apart at 1.6 px per world px: no two drawn tags overlap
  const out = [];
  for (let n = 0; n < 6; n++) {
    const r = { x: 300 - n * 13 * 1.6 - 22, y: 200, w: 44, h: 12 };
    const dy = placeLabel(out, r, { lifts: 2, step: 13 });
    if (dy !== null) assert.ok(dy <= 0);
  }
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const a = out[i], b = out[j];
    assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), 'drawn labels never overlap');
  }
});

test('plaqueText: the done/total count survives a narrow plaque', () => {
  const m = (s) => s.length * 10; // 10 px a character
  assert.equal(plaqueText('IMPLEMENT', '3/12', m, 1000), 'IMPLEMENT · 3/12');
  assert.equal(plaqueText('IMPLEMENT', '3/12', m, 110), 'IMPLE… 3/12');
  assert.ok(m(plaqueText('IMPLEMENT', '3/12', m, 110)) <= 110);
  assert.equal(plaqueText('IMPLEMENT', '0/12', m, 60), '0/12', 'no room for a label: just the count');
  assert.equal(plaqueText('FIX', '0/6', m, 90), 'FIX · 0/6');
});
