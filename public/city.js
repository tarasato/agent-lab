// City theme: the same session as the lab, drawn as a floating sci-fi / magic city.
// The head (Archmage) and the sub-agents walk between districts that stand for their activity;
// every workflow run gets its own quarter with one street per phase. Pan / zoom / pinch, click an
// agent or building for an info card, follow-camera, minimap. Only data the lab already shows.
import { statusLines, agentCounts, phaseRows } from '/lib/statusline.mjs';
import { labelPolicy, placeLabel, plaqueText } from '/lib/layout.mjs';
import { groupAgents } from '/lib/groups.mjs';
import { buildCityLegend } from '/lib/legend.mjs';
import { LONG_PRESS_MS } from '/lib/touch.mjs';
import * as C from '/lib/city.mjs';
import * as A from './art.js';
import * as CA from './city-art.js';

const MIN_DWELL = 1100;
const TALK_MS = 4500;
const MAIL_MS = 7000;
const FRESH_MS = 20 * 1000;
const SPAWN_GAP_MS = 160;   // summoned one after another, not all in the same frame
const FLASH_MS = 700;
const SPEED = { head: 105, sub: 85 };
const MIN_W = 120;          // closest zoom (world px across the view)
const FOLLOW_W = 300;

export function createCity(env) {
  const { view, T, getSession, getNames, looks, effectiveStation, now, idleAfter } = env;
  const showTip = env.showTip || (() => {}); // long-press (touch) = what a mouse sees on hover
  const vctx = view.getContext('2d');
  const buf = document.createElement('canvas');
  const bctx = buf.getContext('2d');
  const fx = new A.Particles();
  const wrap = view.parentElement;

  let active = false;
  let sid = null;
  let city = C.buildCity([]);
  let geoSig = '', memSig = '';
  let staticLayer = null, mini = null;
  let qOf = new Map();          // aid → { q, s } (quarter + street of its house)
  const actors = new Map();
  const spots = new Map();      // district id → Map(spot index → actor key)
  let spawnQueue = [];
  let lastSpawn = -1e9;
  let cam = null;
  let mode = 'auto';            // 'auto' | 'manual' | 'follow'
  let followKey = null;
  let selected = null;          // { kind, id }
  let hovered = null;
  let tSec = 0;
  let hintUntil = 0;
  let results = {};             // station → newest fresh result { ok, at }
  let frameInfo = { n: {}, mail: null, summon: false, recycle: false };
  let hudBox = null;            // where the herald board was drawn (click = fold / unfold)
  let hudSmall = (() => { try { return localStorage.getItem('agentlab.cityHud') === 'small'; } catch { return false; } })();

  // ---------------------------------------------------------- DOM: toolbar + info card
  const bar = document.createElement('div');
  bar.className = 'city-bar'; bar.hidden = true;
  bar.innerHTML = '<button type="button" data-act="out" title="Zoom out (-)">−</button><button type="button" data-act="in" title="Zoom in (+)">+</button><button type="button" data-act="overview" title="Overview (0)"></button>';
  const card = document.createElement('div');
  card.className = 'city-card'; card.hidden = true;
  wrap.append(bar, card);
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.act === 'overview') overview();
    else zoomBy(b.dataset.act === 'in' ? 1.4 : 1 / 1.4);
  });
  card.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    cardHeld = false; // the click has landed: the card may change now
    if (b.dataset.act === 'close') select(null);
    if (b.dataset.act === 'follow') toggleFollow();
  });

  // ---------------------------------------------------------- session → actors
  function reset() {
    actors.clear(); spots.clear(); spawnQueue = []; selected = null; followKey = null;
    memSig = ''; geoSig = ''; // another session (or the same one again): its own houses, rebuilt on the next sync
    if (mode === 'follow') mode = 'auto';
    card.hidden = true;
  }

  function relayout(s) {
    const qs = C.cityQuarters(s);
    const g = C.citySignature(qs);
    const m = C.cityMembers(qs); // member ids, not counts: houses belong to agent ids
    if (m === memSig && g === geoSig) return;
    memSig = m;
    city = C.buildCity(qs);
    if (g !== geoSig) { geoSig = g; staticLayer = null; mini = null; }
    // The core districts (and their spots, the portal) never move; only the quarters do. Who walks
    // home to a house that moved is re-routed by sync() (the destination moved); here only walks
    // that now cut through a new house are re-routed, not the whole crowd.
    for (const a of actors.values()) if (a.path.length && !C.pathClear(city.grid, a, a.path)) a.path = walkTo(a, a.path[a.path.length - 1]);
    qOf = new Map();
    for (const q of city.quarters) for (const st of q.streets) for (const h of st.houses) qOf.set(h.aid, { q, s: st });
  }

  function updateShown(act) {
    const want = effectiveStation(act.agent);
    if (want !== act.shown && now() - act.shownAt >= MIN_DWELL) { act.shown = want; act.shownAt = now(); }
  }

  function newActor(key, ag, head, p) {
    const lk = head ? { ...looks('head'), coat: A.PAL.coat, hair: '#d8d8e0', skin: A.SKINS[1] } : looks(key);
    const lane = head ? 0 : ((A.hash(key) % 5) - 2) * 2; // own side of the road: a crowd does not walk in single file
    return { key, aid: ag.id, head, lane, x: p.x, y: p.y, path: [], agent: ag, shown: effectiveStation(ag), shownAt: now(), mode: 'live', alpha: 1, ...lk, phase: lk.phase, destKey: null, dest: null, spot: null };
  }

  function releaseSpot(a) {
    if (!a.spot) return;
    const m = spots.get(a.spot.d); if (m && m.get(a.spot.i) === a.key) m.delete(a.spot.i);
    a.spot = null;
  }
  function claimSpot(a, d) {
    if (a.spot && a.spot.d === d) return a.spot.i;
    releaseSpot(a);
    if (!spots.has(d)) spots.set(d, new Map());
    const m = spots.get(d);
    let i = 0; while (m.has(i)) i++;
    m.set(i, a.key); a.spot = { d, i };
    return i;
  }
  const spotCols = (b) => Math.max(1, Math.floor((b.w - 12) / C.SPOT_DX));
  const heraldSpot = () => { const g = city.byId.gate; return { x: g.body.x + g.body.w - 14, y: g.y + g.h - C.YARD + 10 }; };
  const wellSpot = () => { const w = CA.citadelWell(city.byId.citadel); return { x: w.x + 16, y: w.y + 4 }; };

  function destFor(a, s, head, mail, talk) {
    const st = a.shown;
    if (a.head) {
      if (mail && st !== 'waiting') return { key: 'mail', ...heraldSpot(), face: 'back', mail: true };
      const partner = talk ? actors.get(`${s.id}/${talk.from === 'main' ? talk.to : talk.from}`) : null;
      if (partner && partner.mode === 'live' && !partner.path.length) {
        a.talkWith = partner.key;
        return { key: 'talk:' + partner.key, x: partner.x + 13, y: partner.y, face: 'front', talk: true };
      }
      a.talkWith = null;
      if (st === 'recycle') { releaseSpot(a); return { key: 'well', ...wellSpot(), face: 'back' }; }
    }
    const d = C.districtFor(st, { head: a.head });
    if (d === null) return a.dest || null; // waiting: finish the walk, then stay
    if (d === 'home') {
      releaseSpot(a);
      const h = city.houses[a.aid];
      if (!h) return { key: 'guild', ...city.portal, face: 'front' };
      return { key: 'home', x: h.door.x, y: h.door.y, face: 'back', home: true };
    }
    const b = city.byId[d];
    if (a.head && d === 'citadel') { releaseSpot(a); return { key: 'citadel', x: b.door.x, y: b.door.y + 8, face: 'back' }; }
    const i = claimSpot(a, d);
    const p = C.spotAt(b, i);
    return { key: d + ':' + i, x: p.x, y: p.y, face: d === 'tavern' ? 'front' : 'back', sit: d === 'tavern' && i < spotCols(b), district: d };
  }

  function sync(nowMs, nowP) {
    const s = getSession();
    const id = s ? s.id : null;
    if (id !== sid) { reset(); sid = id; }
    if (!s) { relayout(null); return; }
    relayout(s);
    const talk = s.talk && nowMs - s.talk.at < TALK_MS ? s.talk : null;
    const mail = s.mail && nowMs - s.mail.at < MAIL_MS ? s.mail : null;
    const list = Object.values(s.agents).sort((a, b) => a.startedAt - b.startedAt);
    const seen = new Set();
    let head = null;
    for (const ag of list) {
      const key = `${s.id}/${ag.id}`;
      seen.add(key);
      let act = actors.get(key);
      if (ag.kind === 'head') {
        if (!act) { act = newActor(key, ag, true, { x: city.byId.citadel.door.x, y: city.byId.citadel.door.y + 8 }); actors.set(key, act); }
        act.agent = ag; updateShown(act); head = act;
        continue;
      }
      if (ag.status === 'done') {
        if (act && act.mode !== 'leave' && act.mode !== 'gone') leave(act, ag.endedAt && nowMs - ag.endedAt < 15000);
        if (act) act.agent = ag;
        continue;
      }
      if (!act) { if (!spawnQueue.includes(key)) spawnQueue.push(key); continue; }
      act.agent = ag; updateShown(act);
    }
    // arrivals: fresh ones are summoned through the guild portal one by one; old ones are just home
    spawnQueue = spawnQueue.filter((k) => s.agents[k.slice(s.id.length + 1)] && !actors.has(k));
    while (spawnQueue.length) {
      const key = spawnQueue[0];
      const ag = s.agents[key.slice(s.id.length + 1)];
      const fresh = nowMs - ag.startedAt < FRESH_MS;
      if (fresh && nowP - lastSpawn < SPAWN_GAP_MS) break;
      spawnQueue.shift();
      const h = city.houses[ag.id];
      const p = fresh || !h ? city.portal : h.door;
      const act = newActor(key, ag, false, p);
      if (fresh) { act.flashAt = nowP; act.scroll = true; lastSpawn = nowP; for (let i = 0; i < 10; i++) fx.spawn('confetti', p.x, p.y - 12); }
      actors.set(key, act);
    }
    for (const [k, a] of actors) if (!seen.has(k)) { releaseSpot(a); actors.delete(k); }
    // destinations
    const nowS = performance.now();
    for (const a of actors.values()) {
      if (a.mode !== 'live') continue;
      const d = destFor(a, s, head, mail, talk);
      if (!d) continue;
      const moved = a.dest && d.key === a.destKey && Math.hypot(d.x - a.dest.x, d.y - a.dest.y) > 12;
      if (d.key !== a.destKey || moved) {
        a.path = walkTo(a, d); a.destKey = d.key; a.routedAt = nowS;
      }
      a.dest = d;
    }
    if (head) {
      head.reading = !!(head.dest && head.dest.mail) && !head.path.length;
      if (head.reading && mail) head.openedMail = mail.at;
    }
    // what the districts show
    const n = {};
    for (const a of actors.values()) if (a.mode === 'live' && !a.path.length && a.dest && a.dest.district) n[a.dest.district] = (n[a.dest.district] || 0) + 1;
    if (head && !head.path.length && head.destKey === 'citadel') n.citadel = (n.citadel || 0) + 1;
    results = {};
    for (const a of actors.values()) {
      const r = a.agent && a.agent.result;
      if (r && nowMs - r.at < 3000 && (!results[r.station] || results[r.station].at < r.at)) results[r.station] = r;
    }
    frameInfo = {
      n,
      mail: mail ? { age: nowMs - mail.at, source: mail.source, opened: head && head.openedMail === mail.at } : null,
      summon: !!(head && head.shown === 'summon') || [...actors.values()].some((a) => a.flashAt && nowP - a.flashAt < 1500),
      recycle: !!(head && head.shown === 'recycle'),
    };
  }

  /** A* path with the agent's lane offset on the waypoints where it stays clear of buildings (the last point is exact). */
  const walkTo = (a, to) => C.laneWaypoints(city.grid, a, C.findPath(city.grid, a, to), a.lane);

  function leave(act, walk) {
    releaseSpot(act);
    act.mode = 'leave'; act.destKey = 'leave'; act.dest = { key: 'leave', ...city.portal, face: 'front' };
    if (walk) act.path = walkTo(act, city.portal);
    else { act.path = []; act.x = city.portal.x; act.y = city.portal.y; }
  }

  function step(dt, nowP) {
    for (const a of actors.values()) {
      if (a.mode === 'gone') { if (nowP - a.flashAt > FLASH_MS) { actors.delete(a.key); if (followKey === a.key) { followKey = null; mode = 'auto'; } } continue; }
      const speed = a.head ? SPEED.head : SPEED.sub;
      if (a.path.length) {
        const p = a.path[0];
        const dx = p.x - a.x, dy = p.y - a.y, d = Math.hypot(dx, dy), st = speed * dt;
        if (d <= st) { a.x = p.x; a.y = p.y; a.path.shift(); } else { a.x += (dx / d) * st; a.y += (dy / d) * st; }
        a.walking = true; a.phase += dt * 12;
      } else {
        a.walking = false;
        if (a.mode === 'leave') { a.mode = 'gone'; a.flashAt = nowP; for (let i = 0; i < 8; i++) fx.spawn('steam', a.x, a.y - 10, {}); }
      }
      if (a.scroll && !a.walking && a.mode === 'live' && nowP - (a.flashAt || 0) > 1500) a.scroll = false; // scroll handed over: on the job
    }
  }

  // ---------------------------------------------------------- camera
  const dpr = () => window.devicePixelRatio || 1;
  // the view's own shape: 16:9 on the desktop, whatever the phone stage leaves above the sheet
  const aspect = () => (view.width > 0 && view.height > 0 ? view.width / view.height : C.ASPECT);
  let topFrac = 0; // uiTop(), measured once per frame
  const maxW = () => Math.max(city.w, (city.h * aspect()) / (1 - topFrac)) * 1.05;
  /** Fraction of the view height under the herald board / toolbar (kept clear of the action). */
  function uiTop() {
    if (!active || !view.height) return 0;
    let bottom = hudBox ? hudBox.y + hudBox.h : 0;
    if (!bar.hidden) {
      const vr = view.getBoundingClientRect(), br = bar.getBoundingClientRect();
      if (vr.height) bottom = Math.max(bottom, (br.bottom - vr.top) * (view.height / vr.height));
    }
    return bottom ? Math.min(0.45, (bottom + 4 * dpr()) / view.height) : 0;
  }
  const clamp = (c) => C.camClamp(c, city, { aspect: aspect(), minW: MIN_W, maxW: maxW(), top: topFrac });

  function autoTarget() {
    const pts = [];
    for (const a of actors.values()) {
      if (a.mode === 'gone') continue;
      pts.push({ x: a.x, y: a.y - 14 });
      if (a.dest) pts.push({ x: a.dest.x, y: a.dest.y - 14 });
    }
    const nActors = pts.length;
    // a small team: frame the action (closer, the citadel stays in the picture);
    // a crowd: the whole core plus every quarter with someone still at work
    const L = city.land;
    let crowd = 0; for (const a of actors.values()) if (!a.head && a.mode !== 'gone') crowd++;
    if (crowd > 8) {
      pts.push({ x: L.x - 8, y: L.y - 8 }, { x: L.x + C.CORE_W + 8, y: L.y + C.CORE_H + 8 });
      const s = getSession();
      for (const q of city.quarters) {
        const live = q.streets.some((st) => st.houses.some((h) => s && s.agents[h.aid] && s.agents[h.aid].status !== 'done'));
        if (live) pts.push({ x: q.x, y: q.y }, { x: q.x + q.w + 8, y: q.y + q.h });
      }
    } else {
      const c = city.byId.citadel;
      pts.push({ x: c.x + c.w / 2, y: c.y }, { x: c.x + c.w / 2, y: c.y + c.h });
    }
    const bb = C.boundsOf(pts, crowd > 8 ? 24 : 56);
    const fit = C.camFit(bb, { aspect: aspect(), pad: 0, minW: Math.min(crowd > 8 ? 380 : 440, maxW()), maxW: maxW(), top: topFrac });
    const asp = aspect();
    if (asp >= 1 || !nActors) return clamp(fit);
    // portrait (phone above the sheet): the wide city would fill only a strip of the tall view.
    // Meet half-way between showing it all (contain) and filling the height (cover), centred on
    // the crowd; drag / pinch / Overview reach the rest.
    const cover = Math.max(MIN_W, (bb.h * asp) / (1 - topFrac));
    const w = Math.min(fit.w, Math.max(MIN_W, Math.sqrt(fit.w * Math.min(fit.w, cover))));
    let cx = 0; for (let i = 0; i < nActors; i++) cx += pts[i].x;
    const c = C.camCenter({ x: cx / nActors, y: bb.y + bb.h / 2 }, w, asp);
    c.y -= (w / asp) * topFrac / 2; // the strip under the herald board stays clear, as in camFit
    return clamp(c);
  }

  function updateCam(dt) {
    if (!cam) cam = autoTarget();
    if (mode === 'follow') {
      const a = actors.get(followKey);
      if (!a) mode = 'auto';
      else cam = clamp(C.camLerp(cam, C.camCenter({ x: a.x, y: a.y - 14 }, Math.min(cam.w, Math.max(MIN_W, cam.w)), aspect()), dt, 6));
    }
    if (mode === 'auto') cam = clamp(C.camLerp(cam, autoTarget(), dt, 1.6));
    else cam = clamp(cam);
  }

  function overview() {
    mode = 'auto'; followKey = null;
    cam = clamp(C.camFit({ x: 0, y: 0, w: city.w, h: city.h }, { aspect: aspect(), pad: 0, maxW: maxW(), top: topFrac }));
    renderCard();
  }
  function zoomBy(f, fx0 = 0.5, fy0 = 0.5) {
    if (!cam) return;
    if (mode === 'follow') { fx0 = 0.5; fy0 = 0.5; } else mode = 'manual';
    cam = clamp(C.camZoomAt(cam, f, fx0, fy0, aspect()));
  }
  function toggleFollow() {
    if (!selected || selected.kind !== 'agent') return;
    if (mode === 'follow' && followKey === selected.id) { mode = 'manual'; followKey = null; }
    else { mode = 'follow'; followKey = selected.id; if (cam && cam.w > FOLLOW_W) cam = clamp(C.camZoomAt(cam, cam.w / FOLLOW_W, 0.5, 0.5, aspect())); }
    renderCard();
  }

  // ---------------------------------------------------------- input
  const pointers = new Map();
  let drag = null, pinch = null;
  let touchUI = matchMedia('(pointer: coarse)').matches;
  const local = (e) => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) * (view.width / r.width), y: (e.clientY - r.top) * (view.height / r.height) }; };

  function entities() {
    const out = [];
    for (const b of city.buildings) out.push({ kind: 'building', id: b.id, x: b.x, y: b.y, w: b.w, h: b.h });
    for (const q of city.quarters) {
      out.push({ kind: 'quarter', id: q.key, x: q.x, y: q.y, w: q.w, h: C.QUARTER_HEAD });
      for (const st of q.streets) for (const h of st.houses) out.push({ kind: 'house', id: h.aid, x: h.x, y: h.y, w: h.w, h: h.h });
    }
    for (const a of actors.values()) if (a.mode !== 'gone') out.push({ kind: 'agent', id: a.key, ...C.personBox(a.x, a.y) });
    return out;
  }
  function pick(p, touch) {
    if (!cam) return null;
    const w = C.screenToWorld(cam, p.x, p.y, view.width);
    const k = view.width / cam.w;
    const e = C.hitTest(entities(), w.x, w.y, { slop: touch ? (10 * dpr()) / k : 2 });
    if (e && e.kind === 'house') { // a house stands for its resident
      const s = getSession(); const key = s ? `${s.id}/${e.id}` : null;
      if (key && actors.has(key)) return { kind: 'agent', id: key };
      return { kind: 'house', id: e.id };
    }
    return e ? { kind: e.kind, id: e.id } : null;
  }
  function select(e) {
    selected = e;
    if (!e && mode === 'follow') mode = 'manual';
    renderCard();
  }
  function miniHit(p) {
    const m = miniRect(); if (!m) return null;
    if (p.x < m.x || p.y < m.y || p.x > m.x + m.w || p.y > m.y + m.h) return null;
    return { x: ((p.x - m.x) / m.w) * city.w, y: ((p.y - m.y) / m.h) * city.h };
  }

  view.addEventListener('pointerdown', (e) => {
    if (!active) return;
    try { view.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
    const p = local(e);
    pointers.set(e.pointerId, p);
    touchUI = e.pointerType !== 'mouse';
    if (pointers.size === 1) {
      drag = { start: p, cam0: cam && { ...cam }, moved: false, touch: e.pointerType !== 'mouse', long: false, timer: null };
      // touch has no hover: holding still on an agent / building shows its tooltip (and no tap follows)
      if (drag.touch) {
        const d = drag, cx = e.clientX, cy = e.clientY;
        d.timer = setTimeout(() => {
          if (drag !== d || d.moved || pointers.size !== 1 || !active) return;
          const hit = pick(d.start, true);
          const text = tipFor(hit);
          if (!text) return;
          d.long = true; hovered = hit;
          showTip(text, cx, cy);
        }, LONG_PRESS_MS);
      }
    }
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { a0: a, b0: b, cam0: { ...cam } }; endDrag(); }
    hintUntil = 0;
  });
  view.addEventListener('pointermove', (e) => {
    if (!active) return;
    const p = local(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      if (mode !== 'follow') mode = 'manual';
      const next = C.camPinch(pinch.cam0, pinch.a0, pinch.b0, a, b, view.width);
      cam = clamp(mode === 'follow' ? { ...cam, w: next.w } : next);
      return;
    }
    if (drag && pointers.size === 1 && drag.cam0) {
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) > 5 * dpr()) { clearTimeout(drag.timer); drag.moved = true; mode = 'manual'; followKey = null; view.style.cursor = 'grabbing'; renderCard(); }
      if (drag.moved) { const k = view.width / drag.cam0.w; cam = clamp({ x: drag.cam0.x - dx / k, y: drag.cam0.y - dy / k, w: drag.cam0.w }); }
      return;
    }
    if (e.pointerType === 'mouse') {
      const onHud = hudBox && p.x >= hudBox.x && p.y >= hudBox.y && p.x <= hudBox.x + hudBox.w && p.y <= hudBox.y + hudBox.h;
      const h = miniHit(p) || onHud ? null : pick(p, false);
      hovered = h;
      view.style.cursor = miniHit(p) ? 'crosshair' : h || onHud ? 'pointer' : 'grab';
    }
  });
  const up = (e) => {
    if (!active) return;
    const p = local(e);
    const wasPinch = !!pinch;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (drag && drag.long && pointers.size === 0) hovered = null; // the long-press was not a tap
    else if (drag && !drag.moved && !wasPinch && e.type === 'pointerup') {
      const m = miniHit(p);
      if (hudBox && p.x >= hudBox.x && p.y >= hudBox.y && p.x <= hudBox.x + hudBox.w && p.y <= hudBox.y + hudBox.h) {
        hudSmall = !hudSmall;
        try { localStorage.setItem('agentlab.cityHud', hudSmall ? 'small' : 'full'); } catch { /* private mode */ }
      } else if (m) { mode = 'manual'; followKey = null; cam = clamp(C.camCenter(m, cam.w, aspect())); renderCard(); }
      else select(pick(p, drag.touch));
    }
    if (pointers.size === 0) { endDrag(); view.style.cursor = 'grab'; }
  };
  function endDrag() { if (drag) clearTimeout(drag.timer); drag = null; }
  /** Tooltip text for a picked entity: the same facts the hover highlight / info card show. */
  function tipFor(hit) {
    if (!hit) return '';
    const s = getSession(), names = getNames();
    if (hit.kind === 'agent' || hit.kind === 'house') {
      const aid = hit.kind === 'agent' ? (actors.get(hit.id) || {}).aid : hit.id;
      const ag = s && aid && s.agents[aid]; if (!ag) return '';
      const name = ag.kind === 'head' ? T.city.head : names[ag.id] || ag.label || T.researcher;
      const st = effectiveStation(ag);
      const statusKey = ag.status === 'working' && st === 'coffee' ? 'idle' : ag.status;
      const doing = ag.status !== 'done' && st !== 'coffee' ? ` · ${(T.station[st] || st)}${ag.summary ? ' · ' + ag.summary : ''}` : '';
      return `${name} — ${T.status[statusKey] || statusKey}${doing}`;
    }
    if (hit.kind === 'building') { const [name, meaning] = T.city.legend[hit.id] || [hit.id, '']; return meaning ? `${name} — ${meaning}` : name; }
    if (hit.kind === 'quarter') { const q = city.quarters.find((x) => x.key === hit.id); return q ? q.label : ''; }
    return '';
  }
  view.addEventListener('pointerup', up);
  view.addEventListener('pointercancel', up);
  view.addEventListener('pointerleave', () => { if (active) hovered = null; });
  view.addEventListener('wheel', (e) => {
    if (!active || !cam) return;
    e.preventDefault();
    const p = local(e);
    const f = Math.exp(-Math.max(-300, Math.min(300, e.deltaY * (e.deltaMode === 1 ? 33 : 1))) * 0.0016);
    zoomBy(f, p.x / view.width, p.y / view.height);
    hintUntil = 0;
  }, { passive: false });
  view.addEventListener('dblclick', (e) => { if (!active) return; const p = local(e); zoomBy(1.8, p.x / view.width, p.y / view.height); });

  function onKey(e) {
    if (!active || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName)) return false;
    if (e.key === 'f' || e.key === 'F') { toggleFollow(); return true; }
    if (e.key === '0' || e.key === 'Home') { overview(); return true; }
    if (e.key === '+' || e.key === '=') { zoomBy(1.4); return true; }
    if (e.key === '-' || e.key === '_') { zoomBy(1 / 1.4); return true; }
    if (e.key === 'Escape' && selected) { select(null); return true; }
    return false;
  }

  // ---------------------------------------------------------- render
  function poseOf(a) {
    if (a.walking) return 'walk';
    if (a.mode !== 'live') return 'stand';
    const st = a.shown;
    if (a.head && a.reading) return 'read';
    if (st === 'waiting') return 'raise';
    if (st === 'coffee') return a.dest && a.dest.sit ? 'sit' : 'sip';
    if (st === 'recycle') return 'sweep';
    if (st === 'summon' || st === 'talk' || (a.head && a.talkWith)) return 'point';
    return 'work';
  }

  function groupColorOf(a) { const q = qOf.get(a.aid); return q && q.q.kind !== 'commons' ? q.s.color : null; }

  function houseMode(h, s, nowMs) {
    const ag = s && s.agents[h.aid];
    if (!ag || ag.status === 'done') return 'done';
    if (ag.status === 'waiting') return 'waiting';
    return effectiveStation(ag) === 'coffee' ? 'idle' : 'work';
  }

  function draw(nowMs, nowP) {
    const t = tSec;
    const s = getSession();
    const W = view.width, H = view.height;
    const k = W / cam.w;
    const ch = cam.w / aspect();
    if (!staticLayer) staticLayer = CA.buildCityStatic(city);
    // low-res buffer = the visible part of the world at 1 world px per buffer px
    const ix = Math.floor(cam.x), iy = Math.floor(cam.y);
    const bw = Math.ceil(cam.w) + 2, bh = Math.ceil(ch) + 2;
    const BW = Math.ceil(bw / 64) * 64, BH = Math.ceil(bh / 64) * 64;
    if (buf.width !== BW || buf.height !== BH) { buf.width = BW; buf.height = BH; }
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.fillStyle = CA.CPAL.void; bctx.fillRect(0, 0, BW, BH);
    bctx.imageSmoothingEnabled = false;
    bctx.drawImage(staticLayer, -ix, -iy);
    bctx.setTransform(1, 0, 0, 1, -ix, -iy);
    CA.setCtx(bctx); A.setCtx(bctx);
    const vis = (r, m = 24) => C.inView(cam, r, m, aspect());

    CA.drawRoadPulses(city, t);
    for (const b of city.buildings) if (vis(b, 60)) CA.drawBuildingFx(b, t, { n: frameInfo.n[b.id] || 0, res: results[b.id === 'colosseum' ? 'centrifuge' : b.id === 'teleport' ? 'tube' : ''] || null, now: nowMs, mail: b.id === 'gate' ? frameInfo.mail : null, summon: frameInfo.summon, recycle: frameInfo.recycle }, fx);
    if (frameInfo.mail && !frameInfo.mail.opened) { const g = city.byId.gate.body; A.sourceIcon(g.x + g.w - 26, g.y + g.h - 24, frameInfo.mail.source); }
    // houses
    for (const q of city.quarters) {
      if (!vis(q)) continue;
      for (const st of q.streets) {
        CA.r(q.x + 2, st.y + 2, 2, 12, st.color); CA.r(q.x + 4, st.y + 2, 6, 5, st.color); // street banner
        for (const h of st.houses) if (vis(h)) { CA.drawHouse(h); CA.drawHouseFx(h, t, houseMode(h, s, nowMs)); }
      }
    }
    // people (depth-sorted), with their street colour under their feet
    const people = [...actors.values()].filter((a) => a.mode !== 'gone' && vis({ x: a.x - 10, y: a.y - 40, w: 20, h: 44 })).sort((p, q) => p.y - q.y);
    const hl = (a) => (selected && selected.kind === 'agent' && selected.id === a.key) || (hovered && hovered.kind === 'agent' && hovered.id === a.key);
    for (const a of people) {
      const pose = poseOf(a);
      const gc = groupColorOf(a);
      if (gc) CA.drawFootRing(a.x, a.y, gc);
      if (hl(a)) CA.drawSelectRing(a.x, a.y, t, a.head ? CA.CPAL.cyan : '#ffffff');
      if (!a.walking && a.dest && a.dest.home && a.mode === 'live' && pose === 'work') CA.drawHoloDesk(a.x, a.y - 1, t);
      let alpha = 1;
      if (a.flashAt && nowP - a.flashAt < FLASH_MS) alpha = a.mode === 'gone' ? 0 : Math.min(1, (nowP - a.flashAt) / FLASH_MS);
      const face = a.walking || pose === 'sit' || pose === 'read' ? 'front' : (a.dest && a.dest.face) || 'front';
      A.drawPerson(a.x, a.y, {
        t, pose: face === 'back' && pose === 'sip' ? 'work' : pose, facing: face, coat: a.coat, skin: a.skin, hair: a.hair, head: a.head,
        hairStyle: a.head ? 'silver' : a.hairStyle, goggles: a.head ? (pose === 'sit' || pose === 'sip' || pose === 'read' ? 'up' : 'eyes') : a.goggles,
        clipboard: !a.head && a.scroll, alpha, phase: a.phase,
      });
      if (pose === 'sip' || pose === 'sit') CA.drawMug(a.x, a.y - (pose === 'sit' ? 4 : 0));
    }
    const sky = city.byId.skyport;
    if (vis(sky, 80)) CA.drawAirship(sky, t, results.rocket || null, nowMs, fx);
    fx.step(Math.min(0.05, lastDt));
    fx.draw();
    for (const a of actors.values()) {
      if (a.flashAt && nowP - a.flashAt < FLASH_MS * 1.4) CA.drawPortalFlash(a.x, a.y, (nowP - a.flashAt) / (FLASH_MS * 1.4));
      if (a.mode !== 'live' || !vis({ x: a.x - 12, y: a.y - 48, w: 24, h: 50 })) continue;
      if (a.shown === 'waiting') CA.drawBeacon(a.x, a.y, t);
      // the glyph says what someone is up to when the place does not: walking there, or at home
      else if (a.shown !== 'coffee' && !(a.head && a.reading) && (a.walking || !(a.dest && a.dest.district) || hl(a))) CA.drawGlyph(a.shown, a.x + 10, a.y - 25, a.walking ? 0.75 : 1);
    }
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    A.setCtx(env.labCtx); // give art.js back to the lab

    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vctx.imageSmoothingEnabled = false;
    vctx.fillStyle = CA.CPAL.void; vctx.fillRect(0, 0, W, H);
    vctx.drawImage(buf, 0, 0, bw, bh, -(cam.x - ix) * k, -(cam.y - iy) * k, bw * k, bh * k);
    overlay(t, nowMs, s, k);
  }

  // ---------------------------------------------------------- overlay (crisp text, display px)
  const font = (px, w = 600) => `${w} ${px}px "Leelawadee UI", "Noto Sans Thai", Tahoma, "Segoe UI", sans-serif`;
  const mono = (px) => `600 ${px}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
  function rr(c, x, y, w, h, rad, fill, stroke, lw = 1) {
    c.beginPath(); c.moveTo(x + rad, y); c.arcTo(x + w, y, x + w, y + h, rad); c.arcTo(x + w, y + h, x, y + h, rad); c.arcTo(x, y + h, x, y, rad); c.arcTo(x, y, x + w, y, rad); c.closePath();
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = lw; c.stroke(); }
  }
  function clip(c, s, max) {
    if (c.measureText(s).width <= max) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (c.measureText(s.slice(0, m) + '…').width <= max) lo = m; else hi = m - 1; }
    return s.slice(0, lo) + '…';
  }
  const S = (wx, wy, k) => ({ x: (wx - cam.x) * k, y: (wy - cam.y) * k });

  function overlay(t, nowMs, s, k) {
    const c = vctx, D = dpr();
    const fs = Math.max(Math.round(10 * D), Math.round(k * 3.7));
    c.textBaseline = 'middle'; c.textAlign = 'center';
    // hovered / selected building outline
    for (const e of [hovered, selected]) {
      if (!e || e.kind !== 'building') continue;
      const b = city.byId[e.id]; const p = S(b.x, b.y, k);
      c.shadowColor = CA.CPAL.cyan; c.shadowBlur = 8 * D;
      rr(c, p.x, p.y, b.w * k, b.h * k, 6 * D, null, e === selected ? '#ffffff' : 'rgba(62,240,255,0.9)', 1.5 * D);
      c.shadowBlur = 0;
    }
    // district signs: when zoomed in enough, or hovered / selected
    const bigSigns = BLOCKpx(k) > 150 * D;
    const sfs = Math.max(Math.round(10 * D), Math.round(k * 3.4));
    for (const b of city.buildings) {
      const hot = (hovered && hovered.kind === 'building' && hovered.id === b.id) || (selected && selected.kind === 'building' && selected.id === b.id);
      if (!bigSigns && !hot) continue;
      if (!C.inView(cam, b, 0, aspect())) continue;
      const name = (T.city.legend[b.id] || [b.id])[0];
      c.font = font(sfs, 800);
      const w = c.measureText(name).width + sfs;
      const p = S(b.x + b.w / 2, b.y + 4, k);
      rr(c, p.x - w / 2, p.y - sfs * 0.65, w, sfs * 1.3, sfs * 0.3, 'rgba(8,11,24,0.82)', hot ? '#ffffff' : 'rgba(155,123,255,0.8)', D);
      c.fillStyle = '#e8ecff'; c.fillText(name, p.x, p.y);
    }
    // quarter signs + street plaques (PHASE · done/total). The quarter sign goes first: it says
    // which run the streets belong to. A street plaque that would cover it moves onto the sign's
    // row, right of the sign (zoomed out the two rows are closer than a label is tall).
    const pfs = Math.max(Math.round(9 * D), Math.round(k * 3));
    const plaques = [], signs = new Map();
    c.textAlign = 'left';
    c.font = font(pfs, 800);
    for (const q of city.quarters) {
      if (!C.inView(cam, q, 0, aspect())) continue;
      const qt = q.label.toUpperCase() + (q.kind === 'workflow' ? ` · ${q.streets.length} ${T.city.streets}` : '');
      const qp = S(q.x + 6, q.y + C.QUARTER_HEAD / 2, k);
      const qw = c.measureText(qt).width + pfs;
      const sign = { x: qp.x, y: qp.y - pfs * 0.65, w: qw, h: pfs * 1.3 };
      if (placeLabel(plaques, sign) === null) continue;
      signs.set(q, sign);
      rr(c, sign.x, sign.y, qw, sign.h, pfs * 0.3, 'rgba(8,11,24,0.85)', 'rgba(155,123,255,0.9)', D);
      c.fillStyle = '#e0d6ff'; c.fillText(qt, qp.x + pfs / 2, qp.y);
    }
    for (const q of city.quarters) {
      if (!C.inView(cam, q, 0, aspect())) continue;
      let first = true;
      for (const st of q.streets) {
        if (!st.label) continue;
        const done = st.houses.filter((h) => !s || !s.agents[h.aid] || s.agents[h.aid].status === 'done').length;
        const txt = plaqueText(st.label.toUpperCase(), `${done}/${st.houses.length}`, (x) => c.measureText(x).width, Math.max(60 * D, 110 * k));
        const w = c.measureText(txt).width + pfs;
        let p = S(q.x + 12, st.y + 4, k);
        let box = { x: p.x, y: p.y - pfs * 0.65, w, h: pfs * 1.3 };
        if (placeLabel(plaques, box) === null) {
          // the first street: right of the quarter sign when that is on screen, else just under it
          const sg = first && signs.get(q);
          if (!sg) continue;
          p = { x: sg.x + sg.w + 4 * D, y: sg.y + sg.h / 2 };
          if (p.x + w > view.width) p = { x: S(q.x + 12, 0, k).x, y: sg.y + sg.h + 2 * D + pfs * 0.65 };
          box = { x: p.x, y: p.y - pfs * 0.65, w, h: pfs * 1.3 };
          if (placeLabel(plaques, box) === null) continue;
        }
        first = false;
        rr(c, box.x, box.y, w, box.h, pfs * 0.3, 'rgba(8,11,24,0.88)', st.color, D);
        c.fillStyle = st.color; c.fillText(txt, p.x + pfs / 2, p.y);
      }
    }
    c.textAlign = 'center';
    // Ding! at the gate
    if (frameInfo.mail && frameInfo.mail.age > 850 && frameInfo.mail.age < 2200) {
      const g = city.byId.gate.body; const p = S(g.x + g.w - 14, g.y - 4 - (frameInfo.mail.age - 850) / 200, k);
      c.font = font(Math.max(Math.round(11 * D), Math.round(k * 4)), 800);
      c.fillStyle = '#9ff6ff'; c.shadowColor = CA.CPAL.cyan; c.shadowBlur = 6 * D; c.fillText(T.mail.ding, p.x, p.y); c.shadowBlur = 0;
    }
    if (s) agentLabels(c, t, nowMs, s, k, fs, D);
    hud(c, s, nowMs, D);
    minimap(c, D);
    if (nowMs < hintUntil) {
      c.font = font(Math.round(11 * D), 600); c.textAlign = 'left';
      const mr = miniRect();
      const tx = clip(c, touchUI ? T.city.hintTouch : T.city.hint, (mr ? mr.x : view.width) - 30 * D);
      const w = c.measureText(tx).width + 14 * D;
      rr(c, 8 * D, view.height - 30 * D, w, 22 * D, 6 * D, 'rgba(8,11,24,0.8)', 'rgba(62,240,255,0.5)', D);
      c.fillStyle = '#c7cfe8'; c.fillText(tx, 15 * D, view.height - 19 * D); c.textAlign = 'center';
    }
    if (!s) { c.font = font(Math.round(13 * D)); c.fillStyle = '#c7cfe8'; c.fillText(T.empty, view.width / 2, view.height * 0.6); }
  }
  const BLOCKpx = (k) => C.BLOCK_W * k;

  function agentLabels(c, t, nowMs, s, k, fs, D) {
    const names = getNames();
    const talk = s.talk && nowMs - s.talk.at < TALK_MS ? s.talk : null;
    const partnerId = talk ? (talk.from === 'main' ? talk.to : talk.from) : null;
    const vis = [...actors.values()].filter((a) => a.mode !== 'gone' && C.inView(cam, { x: a.x - 10, y: a.y - 40, w: 20, h: 44 }, 0, aspect()));
    const crowd = vis.filter((a) => !a.head).length;
    // a small team always gets full name tags; a crowd gets shorter ones (or none when zoomed out)
    const pol = labelPolicy({ n: crowd, k, dpr: D, pitchPx: crowd <= 8 ? Math.max(C.SPOT_DX * k * 3, 90 * D) : C.SPOT_DX * k * 1.6 });
    const entries = vis.map((a) => {
      const ag = a.agent;
      const failed = !!(ag.result && nowMs - ag.result.at < 2500 && ag.result.ok === false);
      const hot = (selected && selected.kind === 'agent' && selected.id === a.key) || (hovered && hovered.kind === 'agent' && hovered.id === a.key);
      const urgent = a.head || failed || (a.shown === 'waiting' && a.mode === 'live') || hot;
      const partner = talk && !a.head && ag.id === partnerId;
      return { a, ag, failed, urgent, hot, partner, prio: hot ? 5 : a.head ? 4 : urgent ? 3 : partner ? 2 : a.walking ? 0 : 1 };
    }).sort((p, q) => q.prio - p.prio || q.a.y - p.a.y);
    const placed = [];
    for (const { a, ag, failed, urgent, hot, partner } of entries) {
      const sit = !a.walking && a.dest && a.dest.sit && a.shown === 'coffee' ? 4 : 0;
      const p = S(a.x, a.y - 31 - sit, k);
      let topY = p.y;
      if (pol.tag !== 'none' || urgent) {
        const name = a.head ? T.city.head : names[ag.id] || ag.label || T.researcher;
        c.font = font(fs, 700);
        const nm = clip(c, name, pol.tag === 'full' || urgent ? Math.max(k * 46, fs * 7) : Math.max(fs * 3, pol.clipPx - fs * 0.8));
        const nw = c.measureText(nm).width + fs * 0.8;
        const dy = placeLabel(placed, { x: p.x - nw / 2, y: topY - fs * 0.6, w: nw, h: fs * 1.2 }, { lifts: 2, step: fs * 1.3, keep: urgent });
        if (dy !== null) {
          topY += dy;
          const col = a.head ? CA.CPAL.cyan : groupColorOf(a) || a.coat;
          rr(c, p.x - nw / 2, topY - fs * 0.6, nw, fs * 1.2, fs * 0.3, a.head ? 'rgba(62,240,255,0.2)' : A.hexA(a.coat, 0.25), hot ? '#ffffff' : col, Math.max(1, k * 0.4));
          c.fillStyle = '#ffffff'; c.fillText(nm, p.x, topY);
        }
      }
      // bubbles: only what matters (the glyph shows the activity); everything when hovered / selected or a tiny team
      const text = speech(a, t, nowMs, talk, partner, failed);
      const important = urgent || partner || (a.head && (a.talkWith || a.reading));
      if (text && (important || (crowd <= 4 && pol.bubbles === 'all'))) {
        c.font = font(fs, 600);
        const tx = clip(c, text, Math.max(k * 70, fs * 10));
        const tw = c.measureText(tx).width + fs;
        let by = topY - fs * 1.75;
        const dy = placeLabel(placed, { x: p.x - tw / 2, y: by - fs * 0.7, w: tw, h: fs * 1.75 }, { lifts: urgent ? 1 : 0, step: fs * 1.3, keep: urgent && !hot });
        if (dy !== null) {
          by += dy;
          const warn = (a.shown === 'waiting' && a.mode === 'live') || failed;
          const fill = warn ? 'rgba(255,194,71,0.95)' : partner || a.talkWith ? 'rgba(201,255,236,0.95)' : 'rgba(240,244,255,0.93)';
          rr(c, p.x - tw / 2, by - fs * 0.7, tw, fs * 1.4, fs * 0.45, fill, null);
          c.beginPath(); c.moveTo(p.x - fs * 0.3, by + fs * 0.69); c.lineTo(p.x + fs * 0.3, by + fs * 0.69); c.lineTo(p.x, by + fs * 1.05); c.fill();
          c.fillStyle = warn ? '#2a1600' : '#141a30'; c.fillText(tx, p.x, by);
        }
      }
    }
  }

  function speech(a, t, nowMs, talk, partner, failed) {
    const ag = a.agent;
    const turn = Math.floor(t * 1.4) % 2;
    if (a.mode === 'leave') return T.talk.report;
    if (a.head && a.reading) return T.mail.read;
    if (a.head && a.talkWith && talk) return turn ? '' : T.talk[talk.kind === 'report' ? 'reportAck' : 'task'];
    if (partner) return turn ? (talk.kind === 'report' ? T.talk.report : T.talk.taskAck) : '';
    if (a.scroll && a.walking) return T.talk.taskAck;
    if (a.walking) return '';
    const st = a.shown;
    if (st === 'waiting') return '! ' + (ag.summary || T.station.waiting);
    if (failed) return `${T.ev.fail}: ${ag.result.station === 'centrifuge' ? T.station.centrifuge : ag.summary || ''}`;
    if (st === 'coffee') return '';
    if (T.station[st]) return `${T.station[st]}${ag.summary ? ' · ' + ag.summary : ''}`;
    return '';
  }

  // Herald board: the status line, agent count and workflow phases (top left)
  function hud(c, s, nowMs, D) {
    if (!s) return;
    const { lines: sl } = statusLines(s, s.agents.main, nowMs);
    const n = agentCounts(s, nowMs, idleAfter);
    const G = '#7dff9a', Dm = '#3f8f57';
    const agentRow = [[T.monitor.agents + ' ', G], [String(n.working), '#ffe066'], [' ' + T.monitor.working, G], [' · ', Dm], [String(n.idle), '#7ff0e0'], [' ' + T.monitor.idle, G], [' · ', Dm], [String(n.total), '#ffffff'], [' ' + T.monitor.total, G]];
    const narrow = view.width / D < 700, tiny = view.width / D < 480;
    const lines = narrow || hudSmall ? [agentRow] : [...sl, agentRow];
    const groups = tiny ? [] : groupAgents(s).filter((g) => g.label); // phones: the street plaques carry the phases
    for (const r of phaseRows(groups, s, narrow ? 2 : 4)) {
      const filled = Math.round((r.done / Math.max(1, r.total)) * 5);
      lines.push([[r.label.slice(0, 10).padEnd(10) + ' ', r.color], ['▓'.repeat(filled), r.color], ['░'.repeat(5 - filled), r.color], [` ${r.done}/${r.total}`, '#e8ecff']]);
    }
    // shrink the font until the widest row fits (like the lab's wall monitor)
    const maxW = Math.min(view.width * (narrow ? 0.62 : 0.36), 400 * D);
    let lf = Math.round((tiny ? 8.5 : narrow ? 9.5 : 10) * D);
    c.font = mono(lf);
    const natural = Math.max(...lines.map((segs) => c.measureText(segs.map(([x]) => x).join('')).width));
    if (natural + lf > maxW) { lf = Math.max(Math.round(7 * D), Math.floor((lf * (maxW - lf)) / natural)); c.font = mono(lf); }
    const lh = lf * 1.35;
    const w = Math.min(maxW, Math.max(...lines.map((segs) => c.measureText(segs.map(([x]) => x).join('')).width)) + lf);
    const h = lines.length * lh + lf * 0.5;
    hudBox = { x: 8 * D, y: 8 * D, w, h };
    rr(c, 8 * D, 8 * D, w, h, 6 * D, 'rgba(3,12,10,0.78)', 'rgba(125,255,154,0.35)', D);
    c.save(); c.beginPath(); c.rect(8 * D, 8 * D, w, h); c.clip();
    c.textAlign = 'left';
    lines.forEach((segs, i) => {
      let x = 8 * D + lf / 2; const y = 8 * D + lf * 0.25 + lh * (i + 0.5);
      for (const [text, color] of segs) {
        c.fillStyle = color;
        if (/^[▓░]+$/.test(text)) {
          const cw = c.measureText('0').width;
          for (let j = 0; j < text.length; j++) { c.globalAlpha = text[j] === '▓' ? 1 : 0.35; c.fillRect(x + j * cw + cw * 0.08, y - lf * 0.32, cw * 0.84, lf * 0.62); }
          c.globalAlpha = 1; x += cw * text.length;
        } else { c.fillText(text, x, y); x += c.measureText(text).width; }
      }
    });
    c.restore(); c.textAlign = 'center';
  }

  function miniRect() {
    const D = dpr();
    if (view.width / D < 300) return null;
    let w = Math.min(120 * D, view.width * 0.16);
    let h = (w * city.h) / city.w;
    const maxH = view.height * 0.3;
    if (h > maxH) { h = maxH; w = (h * city.w) / city.h; }
    return { x: view.width - w - 8 * D, y: view.height - h - 8 * D, w, h };
  }
  function minimap(c, D) {
    const m = miniRect(); if (!m) return;
    if (!mini || mini.w !== Math.round(m.w) || mini.h !== Math.round(m.h)) {
      const cv = document.createElement('canvas'); cv.width = Math.round(m.w); cv.height = Math.round(m.h);
      const g = cv.getContext('2d'); g.imageSmoothingEnabled = true; g.drawImage(staticLayer, 0, 0, cv.width, cv.height);
      mini = { cv, w: cv.width, h: cv.height };
    }
    c.globalAlpha = 0.9; c.drawImage(mini.cv, m.x, m.y, m.w, m.h); c.globalAlpha = 1;
    c.strokeStyle = 'rgba(155,123,255,0.8)'; c.lineWidth = D; c.strokeRect(m.x, m.y, m.w, m.h);
    const sx = m.w / city.w;
    for (const a of actors.values()) {
      if (a.mode === 'gone') continue;
      c.fillStyle = a.head ? CA.CPAL.cyan : a.shown === 'waiting' ? CA.CPAL.amber : groupColorOf(a) || '#ffffff';
      const r = (a.head ? 3 : 2) * D;
      c.fillRect(m.x + a.x * sx - r / 2, m.y + a.y * sx - r / 2, r, r);
    }
    c.strokeStyle = '#ffffff'; c.lineWidth = D;
    c.strokeRect(m.x + Math.max(0, cam.x) * sx, m.y + Math.max(0, cam.y) * sx, Math.min(city.w, cam.w) * sx, Math.min(city.h, cam.w / aspect()) * sx);
  }

  // ---------------------------------------------------------- info card (DOM)
  const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const fmtDur = (ms) => { const s0 = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s0 / 3600), m = Math.floor((s0 % 3600) / 60), x = s0 % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
  const fmtTok = (n) => (!n ? '0' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
  // The card is rebuilt only when its content changes; the running time is written into its
  // text node, and nothing is rebuilt while a finger / button is down on the card (a rebuild
  // between press and release would swallow the click on Follow / Close).
  let cardSig = '', cardHeld = false;
  card.addEventListener('pointerdown', () => { cardHeld = true; });
  // released: not re-rendered here (the click that follows must still find the same button)
  const unhold = () => { if (cardHeld) setTimeout(() => { cardHeld = false; }, 60); };
  window.addEventListener('pointerup', unhold, true);
  window.addEventListener('pointercancel', unhold, true);
  function renderCard() {
    bar.querySelector('[data-act="overview"]').textContent = T.city.overview;
    if (!active || !selected) { card.hidden = true; cardSig = ''; return; }
    if (cardHeld) return;
    const s = getSession();
    let html = '', time = null;
    if (selected.kind === 'agent' || selected.kind === 'house') {
      const aid = selected.kind === 'agent' ? (actors.get(selected.id) || {}).aid : selected.id;
      const ag = s && aid && s.agents[aid];
      if (!ag) { selected = null; card.hidden = true; return; }
      const names = getNames();
      const isHead = ag.kind === 'head';
      const st = effectiveStation(ag);
      const statusKey = ag.status === 'working' && st === 'coffee' ? 'idle' : ag.status;
      const q = qOf.get(ag.id);
      const tools = Object.entries(ag.tools || {}).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([x, v]) => `<span class="chip">${esc(x.startsWith('mcp__') ? 'MCP' : x)} ${v}</span>`).join(' ');
      const tok = ag.tokens && (ag.tokens.ctx || ag.tokens.out) ? `<span class="tok">${T.ctx} ${fmtTok(ag.tokens.ctx)} · ${T.out} ${fmtTok(ag.tokens.out)}</span>` : '';
      const where = q ? `<div class="sub">${esc(T.city.quarter)}: ${esc(q.q.label)}${q.s.label ? ` · ${esc(T.city.phase)}: <i class="dot" style="background:${q.s.color}"></i> ${esc(q.s.label)}` : ''}</div>` : '';
      const following = mode === 'follow' && followKey === selected.id;
      time = fmtDur((ag.endedAt || now()) - ag.startedAt);
      html = `<div class="row"><b>${esc(isHead ? `${T.city.head} · ${T.head}` : names[ag.id] || ag.label || T.researcher)}</b>${!isHead && ag.agentType ? `<span class="type">${esc(ag.agentType)}</span>` : ''}<span class="time"></span></div>
        ${where}
        <div class="sub"><span class="st">${esc(T.status[statusKey] || statusKey)}</span>${ag.status !== 'done' && st !== 'coffee' ? ` · ${esc((T.station[st] || st) + (ag.summary ? ' · ' + ag.summary : ''))}` : ''}</div>
        ${tools || tok ? `<div class="chips">${tools} ${tok}</div>` : ''}
        <div class="btns">${selected.kind === 'agent' ? `<button type="button" data-act="follow">${esc(following ? T.city.unfollow : T.city.follow)}</button>` : ''}<button type="button" data-act="close">${esc(T.city.close)}</button></div>`;
    } else if (selected.kind === 'building') {
      const b = city.byId[selected.id];
      const [name, meaning] = T.city.legend[b.id] || [b.id, ''];
      const names = getNames();
      const here = [...actors.values()].filter((a) => a.mode === 'live' && !a.path.length && ((a.dest && a.dest.district === b.id) || (b.id === 'citadel' && a.head && (a.destKey === 'citadel' || a.destKey === 'well')) || (b.id === 'gate' && a.head && a.reading)));
      const who = here.slice(0, 8).map((a) => `<span class="chip">${esc(a.head ? T.city.head : names[a.aid] || a.agent.label || T.researcher)}</span>`).join(' ');
      const leg = buildCityLegend().find((e) => e.id === b.id);
      const tools = leg && leg.tools.length ? `<div class="tools">${esc(T.guide.tools)}: ${leg.tools.slice(0, 8).map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
      html = `<div class="row"><b>${esc(name)}</b></div><div class="sub">${esc(meaning)}</div>
        <div class="sub">${here.length ? `${esc(T.city.here)} (${here.length}): ${who}${here.length > 8 ? ` +${here.length - 8}` : ''}` : esc(T.city.nobody)}</div>${tools}
        <div class="btns"><button type="button" data-act="close">${esc(T.city.close)}</button></div>`;
    } else if (selected.kind === 'quarter') {
      const q = city.quarters.find((x) => x.key === selected.id);
      if (!q) { selected = null; card.hidden = true; return; }
      const rows = q.streets.map((st) => {
        const done = st.houses.filter((h) => !s || !s.agents[h.aid] || s.agents[h.aid].status === 'done').length;
        return `<div class="sub"><i class="dot" style="background:${st.color}"></i> ${esc(st.label || q.label)} · ${done}/${st.houses.length} ${esc(T.groups.done)}</div>`;
      }).join('');
      html = `<div class="row"><b>${esc(q.label)}</b></div>${rows}<div class="btns"><button type="button" data-act="close">${esc(T.city.close)}</button></div>`;
    }
    if (html !== cardSig) { card.innerHTML = html; cardSig = html; }
    if (time !== null) { const el = card.querySelector('.time'); if (el && el.textContent !== time) el.textContent = time; }
    card.hidden = false;
  }
  setInterval(() => { if (active && selected) renderCard(); }, 500);

  // ---------------------------------------------------------- public
  let lastDt = 0.016;
  return {
    frame(dt) {
      lastDt = dt; tSec += dt;
      const nowMs = now(), nowP = performance.now();
      sync(nowMs, nowP);
      step(dt, nowP);
      topFrac = uiTop();
      updateCam(dt);
      draw(nowMs, nowP);
    },
    /** Keep the crowd moving without drawing (the btop view covers the canvas). */
    step(dt) {
      lastDt = dt; tSec += dt;
      sync(now(), performance.now());
      step(dt, performance.now());
    },
    setActive(on) {
      active = on;
      bar.hidden = !on; view.style.touchAction = on ? 'none' : '';
      view.style.cursor = on ? 'grab' : '';
      if (on) { hintUntil = now() + 9000; renderCard(); } else { card.hidden = true; pointers.clear(); endDrag(); pinch = null; hovered = null; }
    },
    reset() { reset(); cam = null; mode = 'auto'; },
    onKey,
    /** Select (and follow) an agent from the side panel. */
    focusAgent(aid) {
      const s = getSession(); if (!s) return;
      const key = `${s.id}/${aid}`;
      if (!actors.has(key)) { selected = { kind: 'house', id: aid }; renderCard(); return; }
      selected = { kind: 'agent', id: key }; mode = 'follow'; followKey = key;
      if (cam && cam.w > FOLLOW_W) cam = clamp(C.camZoomAt(cam, cam.w / FOLLOW_W, 0.5, 0.5, aspect()));
      renderCard();
    },
    /** Camera kept across a dev live reload (lib/live.mjs encodeUiState). */
    get view() { return cam ? { x: cam.x, y: cam.y, w: cam.w, mode: mode === 'manual' ? 'manual' : 'auto' } : null; },
    set view(v) { if (!v) return; cam = { x: v.x, y: v.y, w: v.w }; mode = v.mode === 'manual' ? 'manual' : 'auto'; },
    get debug() { return { city, actors, cam, mode, selected, followKey, hudBox }; },
  };
}
