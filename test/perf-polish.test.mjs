// Perf + polish: world build time for 12 swarm sessions, the static-layer size cap, touch slop at
// the overview scale, and the UI strings (every T.* the page uses exists; privacy rules spelled out).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, applyEvent } from '../lib/state.mjs';
import { sanitizeEvent } from '../lib/mapping.mjs';
import { swarmScript } from '../lib/demo.mjs';
import { countries, buildWorld } from '../lib/world.mjs';
import { staticSize, STATIC_MAX, hitTest } from '../lib/city.mjs';
import { buildCityLegend, CITY_EXTRA } from '../lib/legend.mjs';
import { I18N } from '../public/i18n.js';

const T0 = 1_700_000_000_000;

/** 12 sessions, each replaying the swarm demo up to `upTo` s (the peak is ~30 researchers). */
function swarmWorld(upTo = 40) {
  const st = createState();
  const script = swarmScript();
  for (let i = 0; i < 12; i++) {
    const sid = `swarm-${String(i).padStart(2, '0')}`;
    applyEvent(st, sanitizeEvent({ ts: T0 + i, sid, aid: 'main', type: 'country', name: `Swarm ${i}`, key: `k${i}` }));
    for (const [sec, aid, type, extra] of script) {
      if (sec > upTo) break;
      const ev = sanitizeEvent({ ts: T0 + i + Math.round(sec * 1000), sid, aid, type, ...extra });
      if (ev) applyEvent(st, ev);
    }
  }
  return st;
}

test('perf: the swarm demo × 12 sessions builds the world in under 50 ms', () => {
  const st = swarmWorld(40);
  const now = T0 + 40_000;
  assert.equal(Object.keys(st.sessions).length, 12);
  const busy = Object.values(st.sessions).map((s) => Object.values(s.agents).filter((a) => a.kind !== 'head' && a.status !== 'done').length);
  assert.ok(Math.min(...busy) >= 20, `every session is swarming (${busy.join(',')})`);
  buildWorld(countries(st, now)); // warm up (JIT)
  const times = [];
  let w = null;
  for (let r = 0; r < 5; r++) {
    const t = performance.now();
    w = buildWorld(countries(st, now));
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const median = times[2];
  assert.equal(w.countries.length, 12);
  assert.ok(w.countries.every((c) => c.city.quarters.length >= 1), 'every country has its workflow quarter');
  assert.ok(median < 50, `world build median ${median.toFixed(2)} ms (runs: ${times.map((x) => x.toFixed(1)).join(', ')})`);
  // every country's static layer fits the cap without scaling at this size
  for (const c of w.countries) { const sz = staticSize(c.w, c.h); assert.ok(sz.w <= STATIC_MAX && sz.h <= STATIC_MAX); }
});

test('perf: staticSize caps a side at 2048 px, keeps the aspect, never scales up', () => {
  assert.equal(STATIC_MAX, 2048);
  assert.deepEqual(staticSize(960, 952), { w: 960, h: 952, s: 1 });
  const big = staticSize(4096, 1024);
  assert.equal(big.w, 2048); assert.equal(big.h, 512); assert.equal(big.s, 0.5);
  const tall = staticSize(1500, 3000);
  assert.equal(tall.h, 2048); assert.equal(tall.w, 1024);
  const odd = staticSize(2049, 2049);
  assert.ok(odd.w <= 2048 && odd.h <= 2048 && odd.s < 1);
  assert.deepEqual(staticSize(0, 0), { w: 1, h: 1, s: 1 });
  assert.equal(staticSize(3000, 100, 1000).w, 1000, 'custom cap');
});

test('touch slop: at the overview of 12 countries an agent stays tappable within ~22 CSS px', () => {
  const w = buildWorld(countries(swarmWorld(40), T0 + 40_000));
  // a phone canvas 390 CSS px wide (dpr 1) showing the whole world
  const viewW = 390;
  const k = viewW / w.w; // screen px per world px
  assert.ok(k < 0.1, `far out (scale ${k.toFixed(3)})`);
  const box = { kind: 'agent', id: 'a', x: 1000, y: 600, w: 14, h: 30 };
  const building = { kind: 'building', id: 'b', x: 0, y: 0, w: w.w, h: w.h }; // the world behind it
  const touchPx = 22 / k; // what city.js passes: TOUCH_PX (× dpr) / scale
  const at = (dxCss) => hitTest([building, box], box.x + box.w + dxCss / k, box.y + box.h / 2, { touchPx });
  assert.equal(at(5).kind, 'agent', '5 px off the sprite: still the agent');
  assert.equal(at(15).kind, 'agent', '15 px off: still the agent');
  assert.equal(at(40).kind, 'building', '40 px off: the building behind');
  assert.equal(hitTest([building, box], box.x + box.w + 15 / k, box.y + box.h / 2, { slop: 2 }).kind, 'building', 'a mouse gets no slop');
  // zoomed in, the box is bigger than a fingertip: no extra slop
  assert.equal(hitTest([box], box.x + box.w + 3, box.y, { touchPx: 22 / 4 }), null);
});

// ------------------------------------------------------------------- i18n

/** Every static `T.a.b.c` path the page reads (public/*.js). */
function usedKeys() {
  const out = new Set();
  for (const f of ['app.js', 'city.js', 'thoughts.js', 'job-detail.js', 'btop.js', 'city-art.js', 'art.js', 'sounds.js']) {
    let src = '';
    try { src = readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'); } catch { continue; }
    for (const m of src.matchAll(/\bT\.([a-zA-Z_]+(?:\.[a-zA-Z_]+)*)/g)) out.add(m[1]);
  }
  return [...out];
}
const lookup = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

test('i18n: every T.* key the page uses exists (no leftover or missing strings)', () => {
  const keys = usedKeys();
  assert.ok(keys.length > 50, `found ${keys.length} keys`);
  const missing = keys.filter((k) => lookup(I18N.en, k) === undefined);
  assert.deepEqual(missing, []);
});

test('i18n: the guide has a string for every legend entry, the new world entries and the privacy rules', () => {
  for (const e of buildCityLegend()) {
    const v = I18N.en.city.legend[e.id];
    assert.ok(Array.isArray(v) && v[0] && v[1], `legend ${e.id}`);
  }
  for (const id of CITY_EXTRA) assert.ok(I18N.en.city.legend[id], `extra ${id}`);
  for (const id of ['country', 'repo', 'messenger', 'sleep', 'thoughts', 'flagpole']) assert.ok(I18N.en.city.legend[id], id);
  const L = I18N.en.city.legend;
  assert.match(L.repo[1], /folder name, branch and a hashed key/);
  assert.match(L.messenger[1], /session ids \/ names/);
  assert.match(L.messenger[1], /at most 12/);
  assert.match(L.thoughts[1], /this machine only/);
  const p = I18N.en.city.privacy;
  assert.ok(p.title && p.items.length >= 4);
  const all = p.items.join(' ');
  assert.match(all, /thought log is local-only/i);
  assert.match(all, /secrets are masked/);
  assert.match(all, /No message text/);
  assert.match(all, /live stream, the event log, cards and tooltips/);
  assert.match(all, /folder name, the branch and a hashed key/);
  assert.match(all, /session ids \/ names only/);
  assert.match(I18N.en.city.note, /country .* per coding session with activity/);
  // the thought-log panel strings
  for (const k of ['button', 'title', 'tab', 'local', 'encrypted', 'pick', 'loading', 'empty', 'end', 'missing', 'error']) assert.ok(I18N.en.thoughts[k], `thoughts.${k}`);
});

test('i18n: no theme strings are left (one blended world)', () => {
  const flat = JSON.stringify(I18N.en);
  assert.doesNotMatch(flat, /theme/i);
  assert.doesNotMatch(flat, /Lab legend|Lab controls|The room mirrors|Lab Head|Lab opened|Lab closed|joined the lab/);
  for (const k of ['session', 'auto', 'connected', 'disconnected', 'mode', 'rebuilding', 'controls']) assert.equal(I18N.en[k], undefined, `${k} (removed with the header / session picker)`);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(readme, /## City theme|\?theme=|Theme\*\* button|the \*\*T\*\* key/);
  assert.match(readme, /thought log is the only place message text appears, and it is local-only/i);
});
