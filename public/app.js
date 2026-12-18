import { createState, applyEvent, latestSession, displayNames } from '/lib/state.mjs';
import { buildLegend, buildCityLegend } from '/lib/legend.mjs';
import { statusLines, agentCounts, phaseRows } from '/lib/statusline.mjs';
import { TIERS, DOOR, ENTRY, ROW0_Y, buildLayout, buildNav, route, capacity, nextTier, queueSpot, freeSpot, releaseFromQueue, cameraAt, assignSlot, labelPolicy, placeLabel, plaqueText } from '/lib/layout.mjs';
import { groupAgents, PHASE_COLORS } from '/lib/groups.mjs';
import { assetAction, reloadAllowed, encodeUiState, decodeUiState, keepStale } from '/lib/live.mjs';
import { ambience } from '/lib/ambience.mjs';
import { longPress, sheetSnap, phoneLayout, LONG_PRESS_MS, TAP_SLOP, PHONE_MAX_W } from '/lib/touch.mjs';
import { I18N } from './i18n.js';
import { createHistory, pushSample, drawBtop } from './btop.js';
import * as A from './art.js';
import * as CA from './city-art.js';
import { createCity } from './city.js';
import { buildCity } from '/lib/city.mjs';

const { PAL } = A;

// ------------------------------------------------------------ layout
const STATION_POS = {
  microscope: { x: 78, y: 90, face: 'back' },
  computer: { x: 108, y: 90, face: 'back' },
  flask: { x: 138, y: 90, face: 'back' },
  centrifuge: { x: 252, y: 90, face: 'back' },
  antenna: { x: 282, y: 90, face: 'back' },
  tube: { x: 312, y: 90, face: 'back' },
  rocket: { x: 338, y: 106, face: 'front' },
  recycle: { x: 356, y: 128, face: 'front' },
  console: { x: 192, y: 112, face: 'front' },
  summon: { x: 192, y: 112, face: 'front' },
  talk: { x: 192, y: 112, face: 'front' },
};
const COUNTER_PROPS = { microscope: 78, computer: 108, flask: 138, centrifuge: 252, antenna: 282, tube: 312 };
const ROCKET_PAD = { x: 352, y: 102 };
const BIN = { x: 372, y: 128 };
// Benches, sofas, walking lanes and corridors come from lib/layout.mjs and grow with the crew:
// T0 is the classic 384×216 room with 8 benches; bigger tiers add bays east and rows south.
const DOOR_GAP_MS = 350;   // at most one arrival through the door per gap
const MEET_MAX = 3;        // visitors meeting the head at once (the rest get a batch briefing)
const ZOOM_MS = 900;       // camera zoom when the lab grows / shrinks
const REVEAL_MS = 1200;    // dark overlay fading off a new wing
const MIN_DWELL = 1100;
const IDLE_AFTER = 75 * 1000;
const TALK_MS = 4500;
const MAIL_MS = 7000;               // a new owner message: drop, walk over, read
const MAIL_SPOT = { x: 298, y: 92 };  // beside the tube
const FRESH_MS = 20 * 1000;

// ------------------------------------------------------------ state
const T = I18N.en;
let state = createState();
let modes = [];
let clockOffset = 0;
let focusChoice = 'auto';
let connected = false;
const actors = new Map();
// growing world
let tier = 0;
let L = buildLayout(0);
let nav = buildNav(L);
let lower = null;            // layout we are shrinking to (zooming in first), or null
let lowSince = null;         // hysteresis timer for shrinking
const cam = { from: L.w, to: L.w, t0: 0 };
let camW = L.w;
let revealAt = -1e9, revealFromTier = 0;
const landed = new Set();    // new benches that already dropped in
let doorQueue = [];          // researcher keys waiting outside the door (start order)
let lastRelease = -1e9;
const groupBays = new Map(); // group key → bay index
const lab = { queued: 0 };
const fx = new A.Particles();
// btop: machine samples (CPU / memory / GPU / net / disk / processes) streamed by the server
const sysHist = createHistory();
let btopOn = false;
const SYS_STALE_MS = 5000;
const now = () => Date.now() + clockOffset;
const namesFor = (sid) => displayNames(state.sessions[sid], T.researcher);

// ------------------------------------------------------------ canvas
const view = document.getElementById('lab');
const vctx = view.getContext('2d');
const buf = document.createElement('canvas');
buf.width = L.w; buf.height = L.h;
const bctx = buf.getContext('2d');
A.setCtx(bctx);
A.setWorld({ w: L.w, h: L.h, tier: 0 });

// City theme (a second renderer on the same canvas; the side panel, guide and data are shared)
let theme = (() => {
  const q = new URLSearchParams(location.search).get('theme');
  if (q === 'city' || q === 'lab') return q;
  try { return localStorage.getItem('agentlab.theme') === 'city' ? 'city' : 'lab'; } catch { return 'lab'; }
})();
const city = createCity({
  view, T, labCtx: bctx, now, looks: (k) => looks(k), idleAfter: IDLE_AFTER,
  getSession: () => { const id = focusId(); return id ? state.sessions[id] : null; },
  getNames: () => namesFor(focusId()),
  effectiveStation: (ag) => effectiveStation(ag),
  showTip: (text, x, y) => showTip(text, x, y), // long-press on the city canvas (touch)
});

function applyLayout(t) {
  tier = t; L = buildLayout(t); nav = buildNav(L); lower = null;
  A.setWorld({ w: L.w, h: L.h, tier: t });
  buf.width = L.w; buf.height = L.h;
}
function zoomTo(w, nowP) { cam.from = camW; cam.to = w; cam.t0 = nowP; }
/** Grow: rebuild the bigger world first, then zoom out while the new wing lights up. */
function grow(t, nowP) {
  const from = tier;
  applyLayout(t);
  zoomTo(L.w, nowP);
  revealAt = nowP; revealFromTier = from; landed.clear();
}
/** Tier hysteresis. Shrinking zooms in first and rebuilds the smaller world afterwards. */
function updateTier(nowP, demand, maxUsed) {
  if (lower) {
    if (demand > lower.slots.length || maxUsed >= lower.slots.length) { lower = null; zoomTo(L.w, nowP); return; }
    if (nowP - cam.t0 >= ZOOM_MS) { applyLayout(lower.tier); cam.from = cam.to = L.w; }
    return;
  }
  const r = nextTier(tier, demand, maxUsed, lowSince, nowP);
  lowSince = r.lowSinceMs;
  if (r.tier > tier) grow(r.tier, nowP);
  else if (r.tier < tier) { lower = buildLayout(r.tier); zoomTo(lower.w, nowP); }
}

let scale = 1;
const phoneMQ = window.matchMedia(`(max-width: ${PHONE_MAX_W}px)`);
function setCanvasSize(cssW, cssH) {
  const dpr = window.devicePixelRatio || 1;
  view.style.width = cssW + 'px';
  view.style.height = cssH + 'px';
  view.width = Math.round(cssW * dpr);
  view.height = Math.round(cssH * dpr);
  scale = view.width / camW;
}
function resize() {
  const stage = view.parentElement.parentElement;
  const main = document.getElementById('main');
  if (phoneMQ.matches) {
    // phone: the panel is a bottom sheet; the lab (or the btop view / the city) takes the space above it
    const handle = document.getElementById('sheet-handle');
    const lay = phoneLayout({ w: main.clientWidth, h: main.clientHeight, peek: (handle && handle.offsetHeight) || 52, open: !main.classList.contains('log-hidden'), btop: btopOn, fill: theme === 'city' });
    main.style.setProperty('--stage-h', lay.stageH + 'px');
    main.style.setProperty('--sheet-h', lay.sheetH + 'px');
    setCanvasSize(Math.max(120, lay.canvasW - 2), Math.max(68, lay.canvasH - 2));
    return;
  }
  main.style.removeProperty('--stage-h'); main.style.removeProperty('--sheet-h');
  const cs = getComputedStyle(stage);
  const availW = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
  const availH = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 2;
  // 16:9 at every tier, so the box on screen keeps its size; the camera zooms inside it
  const cssW = Math.max(120, Math.floor(Math.min(availW, (availH * 16) / 9)));
  setCanvasSize(cssW, Math.round((cssW * 9) / 16));
}
window.addEventListener('resize', resize);
if (phoneMQ.addEventListener) phoneMQ.addEventListener('change', resize);
// watch <main>, not the stage: on a phone the stage height is ours to set
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => resize()).observe(document.getElementById('main'));

// ------------------------------------------------------------ data
// Server restarts: each server process has its own `boot` id. When a restarted server comes back
// empty (it could not rebuild the lab) we keep showing the last lab, dimmed, under "rebuilding"
// until the new server has seen a session (or STALE_MAX_MS passes) — never a blank lab.
const STALE_MAX_MS = 60 * 1000;
let boot = null;
let pending = null;          // fresh server state collected while the stale lab is still shown
let staleSince = 0;
let assets = null;           // dev mode: { css, js } versions of the browser files
const sessionCount = (st) => Object.keys((st && st.sessions) || {}).length;
function adopt(next) {
  // keep the walking crew when the same agents are still there (dev restart with state handed over)
  const keep = [...actors.keys()].every((k) => { const i = k.indexOf('/'); const ses = next.sessions[k.slice(0, i)]; return ses && ses.agents[k.slice(i + 1)]; })
    && doorQueue.every((k) => { const i = k.indexOf('/'); const ses = next.sessions[k.slice(0, i)]; return ses && ses.agents[k.slice(i + 1)]; });
  state = next; state.lastFeed = null;
  pending = null;
  if (!keep) { actors.clear(); doorQueue = []; }
  renderPanel(true);
}
function connect() {
  const es = new EventSource('/stream');
  es.addEventListener('snapshot', (e) => {
    const d = JSON.parse(e.data);
    // state = the lab on screen (the stale one while rebuilding), so a reconnect keeps it too
    const stale = keepStale({ prevBoot: boot, nextBoot: d.boot, prevSessions: sessionCount(state), nextSessions: sessionCount(d.state), stale: !!pending });
    boot = d.boot || null;
    modes = d.modes || [];
    clockOffset = d.serverNow - Date.now();
    connected = true;
    if (d.dev && d.assets) onAssets(d.assets);
    if (stale) { if (!pending) staleSince = Date.now(); pending = d.state; renderPanel(true); } // 60 s counts from the first restart
    else adopt(d.state);
  });
  es.addEventListener('sys', (e) => { try { pushSample(sysHist, JSON.parse(e.data)); } catch { /* ignore a bad sample */ } });
  es.addEventListener('ev', (e) => {
    const target = pending || state;
    for (const ev of JSON.parse(e.data)) {
      applyEvent(target, ev);
      if (ev.type === 'agent_start' && !pending) burstAtDoor();
    }
    const ids = Object.values(target.sessions).sort((a, b) => b.lastAt - a.lastAt).slice(12).map((s) => s.id);
    for (const id of ids) delete target.sessions[id];
    if (pending && sessionCount(pending)) { adopt(pending); return; }
    schedulePanel(); // hooks arrive one POST at a time: coalesce the crew / log rebuild
  });
  es.addEventListener('assets', (e) => onAssets(JSON.parse(e.data)));
  es.onerror = () => { connected = false; renderPanel(true); };
  es.onopen = () => { connected = true; };
}
setInterval(() => { if (pending && Date.now() - staleSince > STALE_MAX_MS) adopt(pending); }, 1000);

// ------------------------------------------------------------ dev mode: live reload (npm run dev)
const UI_KEY = 'agentlab.dev.ui';
const RELOAD_KEY = 'agentlab.dev.reloadAt';
let assetTimer = null;
function onAssets(next) {
  const prev = assets;
  assets = next;
  const act = assetAction(prev, next);
  if (act === 'none') return;
  clearTimeout(assetTimer); // a burst of saves → one action
  assetTimer = setTimeout(() => (act === 'css' ? swapStyles(next.css) : devReload()), 120);
}
function swapStyles(v) {
  for (const l of document.querySelectorAll('link[rel="stylesheet"]')) {
    const u = new URL(l.href, location.href); u.searchParams.set('v', v); l.href = u.pathname + u.search;
  }
  setTimeout(resize, 50);
}
function devReload() {
  let last = 0;
  try { last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0; } catch { /* ignore */ }
  const t = Date.now();
  if (!reloadAllowed(last, t)) { clearTimeout(assetTimer); assetTimer = setTimeout(devReload, 2000 - (t - last)); return; }
  try {
    sessionStorage.setItem(RELOAD_KEY, String(t));
    sessionStorage.setItem(UI_KEY, encodeUiState({
      focus: focusChoice, guide: !$('guide').hidden, closedGroups: [...closedGroups], expandedAgents: [...expandedAgents],
      showAllDone: [...showAllDone], expanded: [...expanded], allExpanded, scroll: document.querySelector('aside').scrollTop,
      city: theme === 'city' ? city.view : null,
    }, t));
  } catch { /* private mode: reload anyway */ }
  location.reload();
}
function restoreUi() {
  let ui = null;
  try { ui = decodeUiState(sessionStorage.getItem(UI_KEY), Date.now()); sessionStorage.removeItem(UI_KEY); } catch { /* ignore */ }
  if (!ui) return;
  focusChoice = ui.focus;
  ui.closedGroups.forEach((k) => closedGroups.add(k));
  ui.expandedAgents.forEach((k) => expandedAgents.add(k));
  ui.showAllDone.forEach((k) => showAllDone.add(k));
  ui.expanded.forEach((n) => expanded.add(n));
  allExpanded = ui.allExpanded;
  if (ui.guide) $('guide').hidden = false;
  if (ui.city && theme === 'city') city.view = ui.city;
  if (ui.scroll) { const aside = document.querySelector('aside'); let n = 0; const go = () => { aside.scrollTop = ui.scroll; if (aside.scrollTop < ui.scroll && ++n < 20) setTimeout(go, 100); }; setTimeout(go, 100); }
}

function focusId() {
  if (focusChoice !== 'auto' && state.sessions[focusChoice]) return focusChoice;
  return latestSession(state);
}

function effectiveStation(agent) {
  if (agent.status === 'idle') return 'coffee';
  if (agent.status === 'waiting') return 'waiting';
  if (agent.status === 'working' && now() - agent.lastAt > IDLE_AFTER && agent.station !== 'waiting') return 'coffee';
  return agent.station === 'robotarm' ? 'tube' : agent.station || 'console';
}

function looks(key) {
  const h = A.hash(key);
  return {
    coat: A.COATS[h % A.COATS.length], skin: A.SKINS[(h >> 3) % A.SKINS.length], hair: A.HAIRS[(h >> 6) % A.HAIRS.length], phase: (h % 100) / 10,
    hairStyle: A.HAIR_STYLES[(h >> 9) % A.HAIR_STYLES.length], goggles: (h >> 12) % 3 === 0 ? 'up' : null,
  };
}

function burstAtDoor() { for (let i = 0; i < 14; i++) fx.spawn('confetti', DOOR.x, DOOR.y - 10); }

// ------------------------------------------------------------ routing
// Walking lanes between the bench rows joined by corridors that avoid the furniture
// (lib/layout.mjs; on the classic room this is exactly the old two-lane routing).
const pathBetween = (x0, y0, x1, y1) => route(nav, { x: x0, y: y0 }, { x: x1, y: y1 });
function routeTo(act, x, y, extra = []) {
  act.tx = x; act.ty = y;
  act.path = [...pathBetween(act.x, act.y, x, y), ...extra];
}
const exitPath = (a) => [...pathBetween(a.x, a.y, ENTRY.x, ENTRY.y).slice(0, -1), { ...ENTRY }, { x: DOOR.x, y: DOOR.y }];
const meetingCount = () => { let n = 0; for (const o of actors.values()) if (o.pendingMeet) n++; return n; };
/** Meeting spot next to the head; visitors take the first free place in the line (and wrap) instead of overlapping. */
function queuedMeetPoint(head, act) {
  const taken = [];
  for (const o of actors.values()) if (o !== act && o.pendingMeet && o.meetSpot !== undefined) taken.push(o.meetSpot);
  act.meetSpot = freeSpot(taken); act.pendingMeet = true;
  return queueSpot(meetPoint(head), act.meetSpot);
}
function meetPoint(head) {
  if (!head) return { x: 150, y: 112 };
  if (Math.abs(head.x - 192) < 40 && Math.abs(head.y - 112) < 12) return { x: 152, y: 112 };
  return { x: Math.max(30, head.x - 14), y: head.y + 1 };
}

// ------------------------------------------------------------ actors
function syncActors() {
  const sid = focusId();
  const s = sid && state.sessions[sid];
  const seen = new Set();
  const nowP = performance.now();
  if (!s) { for (const a of actors.values()) if (!a.head && a.mode !== 'leave') leave(a, null); doorQueue = []; lab.queued = 0; return; }
  // labelled groups (workflow phases / same-type bursts) sit together in one bay
  const groupOf = new Map();
  for (const g of groupAgents(s)) if (g.label) for (const id of g.members) groupOf.set(id, g.key);
  // a spawn burst only becomes a group when its 3rd member starts: the members already inside
  // join it, and the group keeps the bay of its first member (so the rest sit with them)
  for (const a of actors.values()) {
    if (a.head || a.group || a.mode === 'gone' || !a.key.startsWith(sid + '/')) continue;
    const g = groupOf.get(a.aid); if (!g) continue;
    a.group = g;
    if (!groupBays.has(g) && a.slot !== undefined && L.slots[a.slot]) groupBays.set(g, L.slots[a.slot].bay);
  }
  const usedSlots = new Map();
  for (const a of actors.values()) if (a.slot !== undefined && a.mode !== 'gone') usedSlots.set(a.slot, a.group || null);
  const usedSeats = new Set([...actors.values()].filter((a) => a.seat !== undefined && a.mode !== 'gone').map((a) => a.seat));
  let head = [...actors.values()].find((a) => a.head && a.key.startsWith(sid + '/'));
  const t = now();
  const talk = s.talk && t - s.talk.at < TALK_MS ? s.talk : null;
  const mail = s.mail && t - s.mail.at < MAIL_MS ? s.mail : null;
  const list = Object.values(s.agents).sort((a, b) => a.startedAt - b.startedAt);

  // door queue: unfinished researchers without an actor, in start order
  const waiting = new Set();
  for (const ag of list) if (ag.kind !== 'head' && ag.status !== 'done' && !actors.has(`${sid}/${ag.id}`)) waiting.add(`${sid}/${ag.id}`);
  doorQueue = doorQueue.filter((k) => waiting.has(k));
  for (const k of waiting) if (!doorQueue.includes(k)) doorQueue.push(k);

  // world size: researchers in the lab (not leaving) + the queue; far benches / seats block shrinking
  let demand = doorQueue.length, maxUsed = -1;
  const lowerT = lower ? lower.tier : tier - 1;
  const lw = lowerT >= 0 ? TIERS[lowerT] : null;
  const outside = (a) => a.x > lw.w - 4 || a.y > lw.h - 4 || a.path.some((p) => p.x > lw.w - 4 || p.y > lw.h - 4);
  for (const a of actors.values()) {
    if (a.mode === 'gone') continue;
    // the head too: it may stand in a far wing (talking there, then stuck 'waiting' on a prompt)
    if (a.head) { if (lw && outside(a)) maxUsed = Infinity; continue; }
    if (a.mode !== 'leave') demand++;
    if (a.slot !== undefined) maxUsed = Math.max(maxUsed, a.slot);
    if (lw && (outside(a) || (a.seat !== undefined && a.seat >= 3 * (lowerT + 1)))) maxUsed = Infinity;
  }
  updateTier(nowP, demand, maxUsed);
  const SL = lower || L; // while zooming in to shrink, hand out only benches of the smaller room

  // at most one arrival per DOOR_GAP_MS
  const rel = releaseFromQueue(doorQueue, lastRelease, nowP, DOOR_GAP_MS);
  for (const key of rel.release) {
    const ag = s.agents[key.slice(sid.length + 1)];
    const group = groupOf.get(ag.id) || null;
    const slot = assignSlot(SL, usedSlots, group, groupBays);
    if (slot < 0) break; // every bench taken: stays outside ("+N queued")
    doorQueue = rel.rest; lastRelease = rel.lastReleaseMs;
    usedSlots.set(slot, group);
    if (group && !groupBays.has(group)) groupBays.set(group, SL.slots[slot].bay);
    const sp = SL.slots[slot];
    const act = { key, aid: ag.id, head: false, x: DOOR.x, y: DOOR.y, path: [], mode: 'enter', slot, group, home: { x: sp.x + 5, y: sp.y }, ...looks(key), alpha: 0 };
    actors.set(key, act);
    act.agent = ag;
    act.shown = effectiveStation(ag); act.shownAt = t;
    const fresh = t - ag.startedAt < FRESH_MS && head;
    if (fresh && meetingCount() < MEET_MAX) {
      // hand-over: walk to the lab head, receive the clipboard, then go to the bench
      const m = queuedMeetPoint(head, act);
      act.path = [{ x: DOOR.x, y: DOOR.y }, { ...ENTRY }, ...pathBetween(ENTRY.x, ENTRY.y, m.x, m.y), { x: m.x, y: m.y, wait: 1.6, talk: 'task', then: 'home' }];
    } else {
      // busy head (or an old agent): clipboard already in hand, straight to the bench
      if (fresh) head.briefUntil = tSec + 1.6;
      act.clip = true;
      act.path = [{ x: DOOR.x, y: DOOR.y }, ...pathBetween(ENTRY.x, ENTRY.y, act.home.x, act.home.y)];
    }
  }
  lab.queued = doorQueue.length;
  for (const g of [...groupBays.keys()]) if (![...usedSlots.values()].includes(g)) groupBays.delete(g);

  for (const ag of list) {
    const key = `${sid}/${ag.id}`;
    seen.add(key);
    let act = actors.get(key);
    if (ag.kind === 'head') {
      if (!act) {
        act = { key, head: true, x: 192, y: 112, path: [], mode: 'work', ...looks('head'), coat: PAL.coat, hair: '#d8d8e0', skin: A.SKINS[1] };
        actors.set(key, act); act.shown = effectiveStation(ag); act.shownAt = t; head = act;
      }
      act.agent = ag;
      updateShown(act);
      continue;
    }
    if (ag.status === 'done') {
      if (act && act.mode !== 'leave' && act.mode !== 'gone') leave(act, head, ag.endedAt && t - ag.endedAt < 15000);
      if (act) act.agent = ag;
      continue;
    }
    if (!act) continue; // still outside the door
    act.agent = ag;
    updateShown(act);
    // coffee corner: sit on a sofa while idle, go back to the bench when work resumes
    if (act.mode === 'work' && !act.meeting && !act.path.length) {
      if (act.shown === 'coffee' && act.seat === undefined) {
        const seat = SL.seats.findIndex((p, i) => i > 0 && !usedSeats.has(i));
        if (seat >= 0) { act.seat = seat; usedSeats.add(seat); routeTo(act, SL.seats[seat].x, SL.seats[seat].y); }
      } else if (act.shown !== 'coffee' && act.seat !== undefined) {
        usedSeats.delete(act.seat); act.seat = undefined; routeTo(act, act.home.x, act.home.y);
      }
    }
  }

  // lab head: meetings and talks first, then its own station
  if (head && head.agent) {
    const meeting = [...actors.values()].some((a) => a.meeting);
    const partner = talk ? actors.get(`${sid}/${talk.from === 'main' ? talk.to : talk.from}`) : null;
    let target = null;
    if (meeting) target = null; // stand still while someone is talking to us
    else if (mail && head.shown !== 'waiting') target = { ...MAIL_SPOT, face: 'front', mail: true };
    else if (partner && partner.mode === 'work' && !partner.path.length) target = { x: Math.min(L.w - 12, partner.x + 13), y: partner.y, face: 'front', talkWith: partner.key };
    else if (head.shown === 'coffee') target = { ...L.seats[0], face: 'front', sit: true };
    else if (head.shown !== 'waiting') target = STATION_POS[head.shown] || STATION_POS.console;
    head.talkWith = target && target.talkWith ? target.talkWith : null;
    head.reading = !!(target && target.mail) && !head.path.length && Math.hypot(head.x - MAIL_SPOT.x, head.y - MAIL_SPOT.y) < 2;
    if (head.reading) head.openedMail = mail.at;
    if (target && (head.tx !== target.x || head.ty !== target.y)) routeTo(head, target.x, target.y);
    head.sitting = !!(target && target.sit) && !head.path.length;
    if (!head.path.length && target) head.face = target.face;
    if (head.path.length) head.face = 'front';
  }

  for (const a of actors.values()) if (!seen.has(a.key) && a.mode !== 'leave' && a.mode !== 'gone') { if (a.head) actors.delete(a.key); else leave(a, null); }
}

function updateShown(act) {
  const want = effectiveStation(act.agent);
  if (want !== act.shown && now() - act.shownAt >= MIN_DWELL) { act.shown = want; act.shownAt = now(); }
}

function leave(act, head, report) {
  act.mode = 'leave';
  act.seat = undefined;
  const exit = exitPath(act);
  if (act.meeting) {
    // done during the hand-over: finish it, then out of the door (not back to the bench)
    act.meeting.then = null;
    act.path = exit;
    return;
  }
  act.pendingMeet = false; act.meetSpot = undefined; // was still on the way to the head
  if (report && head && meetingCount() < MEET_MAX) {
    // walk over to the lab head and hand in the report before leaving
    const m = queuedMeetPoint(head, act);
    act.path = [...pathBetween(act.x, act.y, m.x, m.y), { x: m.x, y: m.y, wait: 1.8, talk: 'report', then: 'door' }];
  } else act.path = exit;
}

function stepActors(dt) {
  const tNow = performance.now() / 1000;
  for (const a of actors.values()) {
    if (a.meeting) {
      if (tNow < a.meeting.until) { a.walking = false; continue; }
      const m = a.meeting; a.meeting = null; a.pendingMeet = false; a.meetSpot = undefined;
      if (m.talk === 'task') a.clip = true;
      if (m.then === 'home') { a.path = pathBetween(a.x, a.y, a.home.x, a.home.y); }
      if (m.then === 'door') a.path = exitPath(a);
    }
    const speed = a.head ? 70 : 55;
    if (a.path.length) {
      const p = a.path[0];
      const dx = p.x - a.x, dy = p.y - a.y, d = Math.hypot(dx, dy);
      const st = speed * dt;
      if (d <= st) {
        a.x = p.x; a.y = p.y; a.path.shift();
        if (p.wait) a.meeting = { until: tNow + p.wait, talk: p.talk, then: p.then, start: tNow };
      } else { a.x += (dx / d) * st; a.y += (dy / d) * st; }
      a.walking = !a.meeting; a.phase += dt * 12;
    } else {
      a.walking = false;
      if (a.mode === 'enter') a.mode = 'work';
      if (a.mode === 'leave') { a.mode = 'gone'; for (let i = 0; i < 6; i++) fx.spawn('steam', DOOR.x, DOOR.y - 10, {}); }
    }
    if (a.mode === 'enter') a.alpha = Math.min(1, (a.alpha || 0) + dt * 2);
    if (a.mode === 'leave' && !a.meeting && a.path.length <= 1 && Math.hypot(a.x - DOOR.x, a.y - DOOR.y) < 30) a.alpha = Math.max(0, (a.alpha ?? 1) - dt * 1.5);
  }
  for (const [k, a] of actors) if (a.mode === 'gone') actors.delete(k);
}

// ------------------------------------------------------------ render
let last = performance.now();
let tSec = 0;
// labelled groups of the focused session and the group that owns each bay (refreshed per frame)
let frameGroups = [];
let bayOwner = new Map(); // bay index → group
function refreshGroups() {
  const s = state.sessions[focusId()];
  frameGroups = s ? groupAgents(s).filter((g) => g.label) : [];
  bayOwner = new Map();
  if (!frameGroups.length) return;
  const byKey = new Map(frameGroups.map((g) => [g.key, g]));
  const counts = new Map(); // bay → Map(group key → n)
  for (const a of actors.values()) {
    if (a.head || a.mode === 'gone' || a.slot === undefined || !a.group || !byKey.has(a.group)) continue;
    const sl = L.slots[a.slot]; if (!sl) continue;
    if (!counts.has(sl.bay)) counts.set(sl.bay, new Map());
    const m = counts.get(sl.bay); m.set(a.group, (m.get(a.group) || 0) + 1);
  }
  for (const [bay, m] of counts) {
    let best = null; for (const [k, n] of m) if (!best || n > best[1]) best = [k, n];
    bayOwner.set(bay, byKey.get(best[0]));
  }
}

function frame(ts) {
  const dt = Math.min(0.05, (ts - last) / 1000);
  last = ts; tSec += dt;
  if (theme === 'city') {
    // btop covers either theme; the city keeps walking underneath (no hidden city render)
    if (btopOn) { city.step(dt); refreshGroups(); drawBtopView(); } else city.frame(dt);
  } else {
    syncActors();
    refreshGroups();
    stepActors(dt);
    fx.step(dt);
    draw(dt);
  }
  requestAnimationFrame(frame);
}

const easeOut = (p) => 1 - Math.pow(1 - Math.max(0, Math.min(1, p)), 3);

function draw() {
  const t = tSec;
  const nowMs = now();
  const nowP = performance.now();
  camW = cameraAt(cam.from, cam.to, cam.t0, nowP, ZOOM_MS);
  scale = view.width / camW;
  // btop covers the whole screen: no hidden lab render underneath
  if (btopOn) { drawBtopView(); return; }
  const reveal = nowP - revealAt;
  const oldW = TIERS[revealFromTier].w, oldH = TIERS[revealFromTier].h;
  const revealing = reveal < REVEAL_MS + 1500 && tier > revealFromTier;
  const newLamps = A.worldLamps(L.w).filter((x) => x >= oldW);
  const lampOn = revealing ? (lx) => {
    const j = newLamps.indexOf(lx); if (j < 0) return 1;
    const age = reveal - 300 - 120 * j;
    return age < 0 ? 0 : age < 200 ? (Math.floor(age / 45) % 2 ? 1 : 0.15) : 1;
  } : null;
  const head = [...actors.values()].find((a) => a.head);
  const researchers = [...actors.values()].filter((a) => !a.head);
  const doorOpen = [...actors.values()].some((a) => Math.hypot(a.x - DOOR.x, a.y - DOOR.y) < 22) ? 1 : 0;
  const bars = [...actors.values()].map((a) => ({ level: a.agent && a.agent.status === 'working' ? 1 : 0.2, color: a.head ? PAL.cyan : a.coat }));
  // the room mirrors the focused session's status line (lib/ambience.mjs)
  const sesE = state.sessions[focusId()];
  const env = sesE ? ambience(sesE, nowMs, { idleAfterMs: IDLE_AFTER, groups: frameGroups }) : null;
  A.drawRoom(t, { doorOpen, bars, activity: bars.some((b) => b.level === 1) ? 1 : 0, lampOn, phaseBoard: tier >= 1 && frameGroups.length > 0, env });

  // counters + shared stations
  A.drawCounter(32, 152, t); A.drawCounter(238, 330, t);
  const headSt = head && !head.walking ? head.shown : null;
  const headRes = head && head.agent ? head.agent.result : null;
  A.propCoffeeMachine(44, A.COUNTER_Y + 2, t, headSt === 'coffee', fx);
  const ses = state.sessions[focusId()];
  const mail = ses && ses.mail && nowMs - ses.mail.at < MAIL_MS ? { age: nowMs - ses.mail.at, source: ses.mail.source, opened: head && head.openedMail === ses.mail.at } : null;
  for (const [st, x] of Object.entries(COUNTER_PROPS)) A.PROPS[st](x, A.COUNTER_Y + 2, t, headSt === st, headRes, nowMs, fx, 56, st === 'tube' ? mail : null);

  // depth-sorted things
  const items = [];
  items.push({ y: ROCKET_PAD.y, draw: () => A.propRocket(ROCKET_PAD.x, ROCKET_PAD.y, t, headSt === 'rocket', headRes, nowMs, fx) });
  items.push({ y: BIN.y, draw: () => A.propRecycleBin(BIN.x, BIN.y, t, headSt === 'recycle', fx) });
  items.push({ y: A.RACK.y, draw: () => A.propServerRack(A.RACK.x, A.RACK.y, t, rackInfo()) });
  items.push({ y: 113, draw: () => A.drawDesk(192, 118, t, !head || head.walking || head.reading ? false : (headSt === 'console' || headSt === 'summon' || headSt === 'waiting'), fx) });
  // status corner under the sign: coolant tank (context) · reactor (effort) · power cabinet (limits, cost)
  const EP = A.ENV_POS;
  items.push({ y: EP.reactor.y, draw: () => {
    A.propCoolantTank(EP.tank.x, EP.tank.y, t, env && env.ctx, fx);
    A.propReactor(EP.reactor.x, EP.reactor.y, t, env && env.reactor, fx);
    A.propCabinet(EP.cabinet.x, EP.cabinet.y, t, env && env.limits, env && env.cost);
  } });
  // compaction: cleaning robots sweep the walking lanes
  if (env && env.cleaning.crew) for (let i = 0; i < env.cleaning.crew; i++) {
    const p = cleanerPos(i, t);
    items.push({ y: p.y, draw: () => A.drawCleaner(p.x, p.y, t, p.dir, fx) });
  }
  for (const so of L.sofas) {
    items.push({ y: so.y - 0.5, draw: () => A.drawLoungeBack(so.x, so.y, t) });
    items.push({ y: so.y + 0.5, draw: () => A.drawLoungeFront(so.x, so.y, t, fx) });
  }
  const oldCap = capacity(revealFromTier);
  L.slots.forEach((s, i) => {
    const occ = researchers.find((a) => a.slot === i && a.mode === 'work' && a.seat === undefined && !a.path.length);
    let dy = 0, alpha = 1;
    if (revealing && i >= oldCap) {
      // new benches drop in one after another
      const p = (reveal - 250 - 50 * (i - oldCap)) / 350;
      dy = -6 * (1 - easeOut(p)); alpha = Math.max(0, Math.min(1, p * 2));
      if (p >= 1 && !landed.has(i)) {
        landed.add(i);
        for (let k = 0; k < 2; k++) fx.spawn('steam', s.x - 8 + k * 16, s.y + 8, {});
        if (i % 3 === 0) for (let k = 0; k < 3; k++) fx.spawn('confetti', s.x, s.y - 4);
      }
    }
    items.push({ y: s.y + 0.5, draw: () => {
      if (alpha <= 0) return;
      const owner = bayOwner.get(s.bay);
      bctx.globalAlpha = alpha; A.drawBench(s.x, s.y + dy, i % 2, i, owner ? owner.color : null); bctx.globalAlpha = 1;
      if (occ) drawBenchProp(occ, s, t, nowMs);
    } });
  });
  for (const a of actors.values()) items.push({ y: a.y, draw: () => drawActor(a, t) });
  items.sort((p, q) => p.y - q.y);
  for (const it of items) it.draw();
  if (headSt === 'summon') A.propPortal(DOOR.x, DOOR.y - 14, t);
  fx.draw();
  if (env) A.drawHaze(t, env.haze, env.lampDim);
  if (revealing && reveal < REVEAL_MS) {
    // the new wing starts dark and fades in
    bctx.fillStyle = `rgba(5,7,13,${(0.85 * (1 - reveal / REVEAL_MS)).toFixed(3)})`;
    bctx.fillRect(oldW, 0, L.w - oldW, L.h);
    bctx.fillRect(0, oldH, oldW, L.h - oldH);
  }

  // to screen: the camera shows the top-left camW × camW·9/16 of the world
  vctx.imageSmoothingEnabled = false;
  vctx.clearRect(0, 0, view.width, view.height);
  vctx.drawImage(buf, 0, 0, camW, (camW * 9) / 16, 0, 0, view.width, view.height);
  drawOverlay(t, nowMs);
}

// The monitor only changes with a new sample (about once a second): redraw it then, on a
// resize / focus change, and once a second for names and phases; the canvas keeps the picture.
let btopKey = '', btopAt = -1e9;
function drawBtopView() {
  const dpr = window.devicePixelRatio || 1;
  const key = `${sysHist.at}|${view.width}x${view.height}|${dpr}|${focusId()}|${frameGroups.length}`;
  const nowP = performance.now();
  if (key === btopKey && nowP - btopAt < 1000) return;
  btopKey = key; btopAt = nowP;
  vctx.clearRect(0, 0, view.width, view.height);
  drawBtop(vctx, { x: 0, y: 0, w: view.width, h: view.height }, sysHist, { dpr, linkOf, groups: frameGroups });
}

// ------------------------------------------------------------ btop links
const sysFresh = () => sysHist.last && Date.now() - sysHist.at < SYS_STALE_MS;
/** Who started a process: { name, color, group } for the focused session, a grey tag for other sessions. */
function linkOf(link) {
  if (!link) return null;
  const sid = focusId();
  if (link.sid !== sid) return { name: 'other session', color: '#8892b5', group: null };
  const ses = state.sessions[sid]; if (!ses) return null;
  if (link.aid === 'main') return { name: T.head, color: PAL.cyan, group: null };
  const ag = ses.agents[link.aid]; if (!ag) return null;
  const act = actors.get(`${sid}/${link.aid}`);
  const g = frameGroups.find((x) => x.members.includes(link.aid)) || null;
  return { name: namesFor(sid)[link.aid] || ag.label || T.researcher, color: act ? act.coat : looks(`${sid}/${link.aid}`).coat, group: g ? { label: g.label, color: g.color } : null };
}
/** Linked processes of the focused session per agent: aid → { cpu, name, test }. */
function agentProcs() {
  const out = new Map();
  if (!sysFresh()) return out;
  const sid = focusId();
  for (const p of sysHist.last.procs || []) {
    if (!p.link || p.link.sid !== sid || p.role === 'claude') continue; // Claude Code itself: btop view only
    let e = out.get(p.link.aid);
    if (!e) { e = { cpu: 0, name: p.name, top: -1, test: false }; out.set(p.link.aid, e); }
    e.cpu += p.cpu; e.test = e.test || p.test;
    if (p.cpu > e.top) { e.top = p.cpu; e.name = p.name; }
  }
  return out;
}
function rackInfo() {
  const on = !!sysFresh();
  const units = [];
  for (const [aid, e] of agentProcs()) {
    const who = linkOf({ sid: focusId(), aid });
    if (who) units.push({ color: who.group ? who.group.color : who.color, level: Math.min(1, e.cpu / 100) });
  }
  const d = sysHist.last;
  const io = on && d.disk ? Math.min(0.9, (d.disk.read + d.disk.write) / (50 * 1024 * 1024)) : 0;
  return { on, cpu: on ? d.cpu.total : 0, hist: sysHist.cpu, units, io };
}
function setBtop(on) {
  btopOn = on; btopKey = '';
  city.setActive(theme === 'city' && !on); // the city toolbar / card / gestures step aside for btop
  $('btop-btn').classList.toggle('on', on);
  $('btop-btn').setAttribute('aria-pressed', on ? 'true' : 'false');
  if (phoneMQ.matches) resize(); // portrait phone: btop takes the full height above the sheet
  try { localStorage.setItem('agentlab.btop', on ? '1' : '0'); } catch { /* private mode */ }
}

/** Cleaning robot i: ping-pongs along a walking lane (lane 100 stays clear of the rocket pad). */
function cleanerPos(i, t) {
  const lane = L.lanes[i % L.lanes.length];
  const x0 = 40, x1 = lane === L.lanes[0] ? 328 : L.w - 40;
  const span = x1 - x0, d = (t * 18 + i * 137) % (2 * span);
  return d < span ? { x: x0 + d, y: lane + 2, dir: 1 } : { x: x1 - (d - span), y: lane + 2, dir: -1 };
}

function drawBenchProp(a, s, t, nowMs) {
  const ag = a.agent; if (!ag) return;
  const res = ag.result;
  let st = a.shown;
  if (res && nowMs - res.at < 2600 && (res.station === 'rocket' || res.station === 'centrifuge')) st = res.station;
  const fn = A.PROPS[st];
  const px = s.x - 11, py = s.y - 6;
  if (fn) fn(px, py, t, a.mode === 'work' && st === a.shown, res, nowMs, fx);
  else if (st === 'console' || st === 'waiting' || st === 'talk') A.propComputer(px, py, t, false);
  if (st === 'recycle') A.propRecycleBin(px, py, t, true, fx);
}

function isSitting(a) {
  if (a.walking || a.path.length || a.meeting) return false;
  if (a.head) return !!a.sitting;
  return a.seat !== undefined && a.shown === 'coffee';
}

function poseFor(a) {
  if (a.meeting) return a.meeting.talk === 'task' && !a.clip ? 'stand' : 'point';
  if (a.walking) return 'walk';
  if (isSitting(a)) return 'sit';
  if (a.head && a.reading) return 'read';
  if (a.head && ([...actors.values()].some((o) => o.meeting) || a.talkWith)) return 'point';
  const st = a.shown;
  if (st === 'waiting') return 'raise';
  if (st === 'coffee') return 'sip';
  if (st === 'recycle') return 'sweep';
  if (st === 'rocket' || st === 'summon' || st === 'talk') return 'point';
  if (st === 'console') return 'work';
  return 'work';
}

function drawActor(a, t) {
  const pose = poseFor(a);
  const face = a.walking || a.meeting || pose === 'sit' ? 'front' : a.head ? (a.face || 'front') : 'front';
  A.drawPerson(a.x, a.y, { t, pose: face === 'back' && pose === 'sip' ? 'work' : pose, facing: face, coat: a.coat, skin: a.skin, hair: a.hair, head: a.head, hairStyle: a.head ? 'silver' : a.hairStyle, goggles: a.head ? (pose === 'sit' || pose === 'sip' || pose === 'read' ? 'up' : 'eyes') : a.goggles, clipboard: !a.head && a.clip, alpha: a.alpha ?? 1, phase: a.phase });
  if (pose === 'sit' && Math.random() < 0.03) fx.spawn('steam', a.x + 2, a.y - 23, {});
}

/** Speech text for an actor (talking takes precedence over activity). */
function speech(a, t, nowMs, talkNow) {
  const ag = a.agent;
  const turn = Math.floor(t * 1.4) % 2; // alternate speakers
  if (a.meeting) {
    if (a.meeting.talk === 'task') return turn ? T.talk.taskAck : '';
    return turn ? '' : T.talk.report;
  }
  if (a.head && a.reading) return T.mail.read;
  if (a.head) {
    const m = [...actors.values()].find((o) => o.meeting);
    if (!m && a.briefUntil > t && !a.walking) return T.talk.task; // batch briefing: more arrivals than meeting spots
    if (m) return m.meeting.talk === 'task' ? (turn ? '' : T.talk.task) : (turn ? T.talk.reportAck : '');
    if (talkNow && a.talkWith) return turn ? '' : T.talk[talkNow.kind === 'report' ? 'reportAck' : 'task'];
  } else if (talkNow) {
    return turn ? (talkNow.kind === 'report' ? T.talk.report : T.talk.taskAck) : '';
  }
  if (a.walking || a.mode === 'leave') return '';
  const st = a.shown;
  if (st === 'waiting') return '! ' + (ag.summary || T.station.waiting);
  if (st === 'talk') return T.talk.chat;
  if (st === 'console') return ag.summary && ag.tool ? `${T.station.console} ${ag.summary}` : '. . .'.slice(0, 1 + (Math.floor(t * 3) % 3) * 2);
  if (st === 'coffee') return '';
  if (ag.result && nowMs - ag.result.at < 2500 && ag.result.ok === false) return `${T.ev.fail}: ${ag.result.station === 'centrifuge' ? T.station.centrifuge : ag.summary || ''}`;
  if (T.station[st]) return `${T.station[st]}${ag.summary ? ' · ' + ag.summary : ''}`;
  return '';
}

// overlay text (crisp, display resolution)
function drawOverlay(t, nowMs) {
  const c = vctx;
  const k = scale;
  const dpr = window.devicePixelRatio || 1;
  const fs = Math.max(Math.round(10 * dpr), Math.round(k * 3.7));
  c.textBaseline = 'middle';
  c.textAlign = 'center';
  const font = (px, w = 600) => `${w} ${px}px "Leelawadee UI", "Noto Sans Thai", Tahoma, "Segoe UI", sans-serif`;

  // neon sign
  c.font = font(Math.round(k * 6), 800);
  c.shadowColor = PAL.magenta; c.shadowBlur = k * 4;
  c.fillStyle = '#ffd6f6';
  c.fillText('AGENT LAB', 192 * k, 54 * k);
  c.shadowBlur = 0;

  // wall monitor: the status line
  const sesM = state.sessions[focusId()];
  if (sesM) {
    const M = A.MONITOR.text;
    const { lines: slLines, exact } = statusLines(sesM, sesM.agents.main, nowMs);
    const n = agentCounts(sesM, nowMs, IDLE_AFTER);
    const G = '#7dff9a', D = '#3f8f57';
    const agentRow = [[T.monitor.agents + ' ', G], [String(n.working), '#ffe066'], [' ' + T.monitor.working, G], [' · ', D], [String(n.idle), '#7ff0e0'], [' ' + T.monitor.idle, G], [' · ', D], [String(n.total), '#ffffff'], [' ' + T.monitor.total, G]];
    if (lab.queued) agentRow.push([' · ', D], [`${lab.queued} ${T.groups.queued}`, PAL.amber]);
    const lines = [...slLines.slice(0, 5), agentRow]; // the lab monitor has room for the 5 status rows only
    const lh = M.h / lines.length;
    const mfs = Math.max(Math.round(8 * (window.devicePixelRatio || 1)), Math.floor(lh * k * 0.78));
    c.save();
    c.beginPath(); c.rect(M.x * k, M.y * k, M.w * k, M.h * k); c.clip();
    c.font = `600 ${mfs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
    c.textAlign = 'left';
    c.shadowBlur = k * 1.2;
    lines.forEach((segs, i) => {
      let x = M.x * k;
      const y = (M.y + lh * (i + 0.5)) * k;
      const full = segs.map(([t]) => t).join('');
      const scaleW = Math.min(1, (M.w * k) / Math.max(1, c.measureText(full).width));
      const lf = Math.max(6, Math.floor(mfs * scaleW));
      c.font = `600 ${lf}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
      for (const [text, color] of segs) {
        c.fillStyle = color; c.shadowColor = color;
        if (/^[▓░]+$/.test(text)) {
          // draw the context bar as blocks (glyph heights vary between fonts)
          const cw = c.measureText('0').width;
          for (let j = 0; j < text.length; j++) {
            c.globalAlpha = text[j] === '▓' ? 1 : 0.35;
            c.fillRect(x + j * cw + cw * 0.08, y - lf * 0.32, cw * 0.84, lf * 0.62);
          }
          c.globalAlpha = 1;
          x += cw * text.length;
        } else { c.fillText(text, x, y); x += c.measureText(text).width; }
      }
      c.font = `600 ${mfs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
    });
    c.shadowBlur = 0;
    if (!exact) { c.fillStyle = 'rgba(125,255,154,0.35)'; c.font = `600 ${Math.round(mfs * 0.7)}px Consolas, monospace`; c.textAlign = 'right'; c.fillText('≈ lab', (M.x + M.w) * k, (M.y + 3) * k); }
    c.restore();
    c.textAlign = 'center';
  }

  // ding when an owner message lands in the tube
  const fs0 = state.sessions[focusId()];
  if (fs0 && fs0.mail) {
    const age = nowMs - fs0.mail.at;
    if (age > 850 && age < 2200) {
      c.font = font(Math.max(Math.round(10 * (window.devicePixelRatio || 1)), Math.round(k * 4)), 800);
      c.fillStyle = '#9ff6ff'; c.shadowColor = PAL.cyan; c.shadowBlur = k * 2;
      c.fillText(T.mail.ding, 326 * k, (58 - (age - 850) / 200) * k);
      c.shadowBlur = 0;
    }
  }

  if (lab.queued) {
    // "+N queued" on a dark pill above the exit sign (top of the door frame at y 15), never on the sign
    const qfs = Math.max(Math.round(9 * dpr), Math.round(k * 3));
    c.font = font(qfs, 700);
    const qt = `+${lab.queued} ${T.more}`;
    const qw = c.measureText(qt).width + qfs * 0.8, qh = qfs * 1.3;
    const qx = Math.max(2, 4 * k), qy = Math.max(2, 15 * k - qh - k);
    roundRect(c, qx, qy, qw, qh, qfs * 0.3, 'rgba(8,11,24,0.88)', PAL.amber);
    c.fillStyle = PAL.amber; c.textAlign = 'left'; c.fillText(qt, qx + qfs * 0.4, qy + qh / 2); c.textAlign = 'center';
  }

  const sesG = state.sessions[focusId()];
  if (sesG && frameGroups.length) {
    // phase board on the east wall: one row per phase with done / total
    if (tier >= 1) {
      const PB = A.PHASE_BOARD.text;
      const rows = phaseRows(frameGroups, sesG, 4);
      const more = frameGroups.length - rows.length;
      const lines = rows.map((r) => {
        const filled = Math.round((r.done / Math.max(1, r.total)) * 5);
        return [[r.label.slice(0, 10).padEnd(10) + ' ', r.color], ['▓'.repeat(filled), r.color], ['░'.repeat(5 - filled), r.color], [` ${r.done}/${r.total}`, '#e8ecff']];
      });
      if (more > 0) lines.push([[`+${more} ${T.groups.more}`, '#8892b5']]);
      monoLines(c, PB, lines, Math.max(3, lines.length), k);
    }
    // plaques on the front of each bay: PHASE · done/total
    const pfs = Math.max(Math.round(9 * dpr), Math.round(k * 3));
    for (const [bay, g] of bayOwner) {
      const b = L.bays[bay]; if (!b) continue;
      const done = g.members.filter((id) => sesG.agents[id] && sesG.agents[id].status === 'done').length;
      const total = g.members.filter((id) => sesG.agents[id]).length;
      c.font = font(pfs, 800);
      const maxW = (b.x1 - b.x0 + 40) * k - pfs;
      const txt = plaqueText(g.label.toUpperCase(), `${done}/${total}`, (x) => c.measureText(x).width, maxW);
      const w = c.measureText(txt).width + pfs;
      const cx = ((b.x0 + b.x1) / 2) * k, cy = (ROW0_Y + 1) * k;
      roundRect(c, cx - w / 2, cy - pfs * 0.65, w, pfs * 1.3, pfs * 0.3, 'rgba(8,11,24,0.88)', g.color);
      c.fillStyle = g.color; c.fillText(txt, cx, cy);
    }
  }

  const sid = focusId();
  state.focus = sid;
  if (!sid) {
    c.font = font(Math.round(k * 4.5));
    c.fillStyle = '#c7cfe8';
    c.fillText(T.empty, (L.w / 2) * k, Math.round(L.h * 0.65) * k);
    return;
  }
  const s = state.sessions[sid];
  const talkNow = s.talk && nowMs - s.talk.at < TALK_MS ? s.talk : null;
  const talkPartner = talkNow ? (talkNow.from === 'main' ? talkNow.to : talkNow.from) : null;

  const names = namesFor(sid);
  // fewer / shorter labels when the lab is crowded or zoomed out (the classic room: everything)
  let crowd = 0; for (const a of actors.values()) if (!a.head && a.mode !== 'gone') crowd++;
  const pol = labelPolicy({ n: crowd, k, dpr });
  // name tags and bubbles never pile up: placed in priority order (head, warnings, meetings /
  // talks, then front to back); a crowded one moves up a line or is skipped. Warnings always show.
  const entries = [];
  for (const a of actors.values()) {
    const ag = a.agent; if (!ag) continue;
    const failed = !!(ag.result && nowMs - ag.result.at < 2500 && ag.result.ok === false);
    const urgent = a.head || failed || (a.shown === 'waiting' && !a.meeting);
    const partnerTalk = talkNow && !a.head && ag.id === talkPartner ? talkNow : null;
    const prio = a.head ? 4 : urgent ? 3 : a.meeting || partnerTalk ? 2 : a.walking || a.mode === 'enter' || a.mode === 'leave' ? 0 : 1;
    entries.push({ a, ag, failed, urgent, partnerTalk, prio });
  }
  entries.sort((p, q) => q.prio - p.prio || (p.a.meeting && q.a.meeting ? p.a.meeting.start - q.a.meeting.start : 0) || q.a.y - p.a.y || p.a.x - q.a.x);
  const placed = [];
  const lift = fs * 1.3;
  for (const { a, ag, failed, urgent, partnerTalk } of entries) {
    const sit = isSitting(a) ? 4 : 0;
    const x = a.x * k; let topY = (a.y - 29 - sit) * k;
    c.globalAlpha = a.alpha ?? 1;
    // name tag (not while still fading in at the door)
    const fading = a.mode === 'enter' && (a.alpha ?? 1) < 1;
    if ((pol.tag !== 'none' || urgent) && (!fading || urgent)) {
      const name = a.head ? T.head : (names[ag.id] || ag.label || T.researcher);
      c.font = font(fs, 700);
      const nm = clip(c, name, pol.tag === 'full' || a.head ? Math.max(k * 46, fs * 7) : Math.max(fs * 3, pol.clipPx - fs * 0.8));
      const nw = c.measureText(nm).width + fs * 0.8;
      const dy = placeLabel(placed, { x: x - nw / 2, y: topY - fs * 0.6, w: nw, h: fs * 1.2 }, { lifts: 2, step: lift, keep: urgent });
      if (dy !== null) {
        topY += dy;
        roundRect(c, x - nw / 2, topY - fs * 0.6, nw, fs * 1.2, fs * 0.3, a.head ? 'rgba(62,240,255,0.18)' : hexToRgba(a.coat, 0.22), a.head ? PAL.cyan : a.coat);
        c.fillStyle = '#ffffff'; c.fillText(nm, x, topY);
      }
    }
    if (pol.type && !a.head && ag.agentType && !a.walking && a.seat === undefined && !a.meeting) {
      c.font = font(Math.round(fs * 0.78), 500);
      c.fillStyle = 'rgba(199,207,232,0.8)';
      c.fillText(clip(c, ag.agentType, Math.max(k * 40, fs * 7)), x, (a.y + 15) * k);
    }
    // speech bubble
    const text = speech(a, t, nowMs, a.head ? talkNow : partnerTalk);
    const important = urgent || a.meeting || partnerTalk || (a.head && a.talkWith);
    if (text && (pol.bubbles === 'all' || important)) {
      c.font = font(fs, 600);
      const tx = clip(c, text, Math.max(k * 70, fs * 10));
      const tw = c.measureText(tx).width + fs;
      let by = topY - fs * 1.75;
      const dy = placeLabel(placed, { x: x - tw / 2, y: by - fs * 0.7, w: tw, h: fs * 1.75 }, { lifts: urgent ? 1 : 0, step: lift, keep: urgent });
      if (dy !== null) {
        by += dy;
        const warn = a.shown === 'waiting' && !a.meeting || failed;
        const talking = a.meeting || (a.head && (a.talkWith || [...actors.values()].some((o) => o.meeting))) || partnerTalk;
        const fill = warn ? 'rgba(255,194,71,0.95)' : talking ? 'rgba(201,255,236,0.95)' : 'rgba(240,244,255,0.93)';
        roundRect(c, x - tw / 2, by - fs * 0.7, tw, fs * 1.4, fs * 0.45, fill, null);
        c.beginPath(); c.moveTo(x - fs * 0.3, by + fs * 0.69); c.lineTo(x + fs * 0.3, by + fs * 0.69); c.lineTo(x, by + fs * 1.05); c.fill();
        c.fillStyle = warn ? '#2a1600' : '#141a30'; c.fillText(tx, x, by);
      }
    }
    c.globalAlpha = 1;
  }
  // processes the crew started (btop link): a small chip under the agent, e.g. "⚗ node 98%"
  const procs = agentProcs();
  if (procs.size && !btopOn) {
    const cfs = Math.max(Math.round(9 * dpr), Math.round(k * 2.8));
    c.font = `700 ${cfs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
    for (const [aid, e] of procs) {
      const a = actors.get(`${sid}/${aid}`); if (!a || a.mode === 'gone') continue;
      const who = linkOf({ sid, aid });
      const col = who && who.group ? who.group.color : a.head ? PAL.cyan : a.coat;
      const txt = `${e.test ? '⚗ ' : '▶ '}${e.name} ${e.cpu.toFixed(0)}%`;
      const w = c.measureText(txt).width + cfs * 0.8, hh = cfs * 1.3;
      const x = a.x * k - w / 2, y = (a.y + 4) * k;
      const pulse = 0.55 + 0.45 * Math.abs(Math.sin(t * (2 + Math.min(1, e.cpu / 100) * 6)));
      roundRect(c, x, y, w, hh, cfs * 0.3, 'rgba(4,6,12,0.85)', col);
      c.fillStyle = col; c.globalAlpha = pulse; c.fillRect(x + cfs * 0.25, y + hh - Math.max(1, k * 0.5), (w - cfs * 0.5) * Math.min(1, e.cpu / 100), Math.max(1, k * 0.5)); c.globalAlpha = 1;
      c.fillStyle = '#ffffff'; c.fillText(txt, a.x * k, y + hh / 2);
    }
  }
}

/** Monospace rows of [text, colour] segments inside a wall screen (blocks drawn as bars). */
function monoLines(c, box, lines, slots, k) {
  const lh = box.h / slots;
  const mfs = Math.max(Math.round(8 * (window.devicePixelRatio || 1)), Math.floor(lh * k * 0.78));
  const mono = (px) => `600 ${px}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
  c.save();
  c.beginPath(); c.rect(box.x * k, box.y * k, box.w * k, box.h * k); c.clip();
  c.textAlign = 'left'; c.shadowBlur = k * 1.2;
  lines.forEach((segs, i) => {
    c.font = mono(mfs);
    const full = segs.map(([tx]) => tx).join('');
    const lf = Math.max(6, Math.floor(mfs * Math.min(1, (box.w * k) / Math.max(1, c.measureText(full).width))));
    c.font = mono(lf);
    let x = box.x * k;
    const y = (box.y + lh * (i + 0.5)) * k;
    for (const [text, color] of segs) {
      c.fillStyle = color; c.shadowColor = color;
      if (/^[▓░]+$/.test(text)) {
        const cw = c.measureText('0').width;
        for (let j = 0; j < text.length; j++) { c.globalAlpha = text[j] === '▓' ? 1 : 0.3; c.fillRect(x + j * cw + cw * 0.08, y - lf * 0.32, cw * 0.84, lf * 0.62); }
        c.globalAlpha = 1; x += cw * text.length;
      } else { c.fillText(text, x, y); x += c.measureText(text).width; }
    }
  });
  c.restore();
  c.textAlign = 'center';
}

function clip(c, s, max) {
  if (c.measureText(s).width <= max) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (c.measureText(s.slice(0, m) + '…').width <= max) lo = m; else hi = m - 1; }
  return s.slice(0, lo) + '…';
}
function roundRect(c, x, y, w, h, rad, fill, stroke) {
  c.beginPath();
  c.moveTo(x + rad, y); c.arcTo(x + w, y, x + w, y + h, rad); c.arcTo(x + w, y + h, x, y + h, rad); c.arcTo(x, y + h, x, y, rad); c.arcTo(x, y, x + w, y, rad);
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = Math.max(1, scale * 0.4); c.stroke(); }
}
function hexToRgba(hex, a) { return A.hexA(hex, a); }

// ------------------------------------------------------------ guide (legend)
const ICON_W = 40, ICON_H = 32;
function drawIcon(id, cnv) {
  const g = cnv.getContext('2d');
  g.imageSmoothingEnabled = false;
  const small = document.createElement('canvas');
  small.width = ICON_W; small.height = ICON_H;
  const sc = small.getContext('2d');
  sc.fillStyle = '#121a2e'; sc.fillRect(0, 0, ICON_W, ICON_H);
  A.setCtx(sc);
  const t = 1.3, x = 20, y = 28;
  const okRes = (station) => ({ station, ok: true, at: 0 });
  const person = (px, py, pose, extra = {}) => A.drawPerson(px, py, { t, pose, coat: extra.coat || A.COATS[0], skin: A.SKINS[1], hair: A.HAIRS[1], head: !!extra.head, clipboard: !!extra.clip });
  try {
    switch (id) {
      case 'centrifuge': A.propCentrifuge(x, y, t, false, okRes('centrifuge'), 500, null); break;
      case 'rocket': A.propRocket(x, y, t, true, { station: 'rocket', ok: true, at: 0 }, 350, null); break;
      case 'summon': A.propPortal(9, 16, t); person(28, 30, 'point', { head: true, coat: PAL.coat }); break;
      case 'talk': person(12, 30, 'point', { head: true, coat: PAL.coat }); person(28, 30, 'stand', { clip: true }); break;
      case 'console': A.drawDesk(x, y + 3, t, true, null); break;
      case 'tube': A.propTube(x - 7, y, t, true, null, 0, null, 18); A.propTube(x + 9, y, t, false, null, 0, null, 18, { age: 1000, source: 'telegram', opened: false }); break;
      case 'coffee': A.drawLoungeBack(x, y, t); person(x, y, 'sit'); break;
      case 'waiting': person(x, y + 1, 'raise'); break;
      case 'recycle': A.propRecycleBin(x + 8, y, t, true, null); person(x - 6, y + 1, 'sweep'); break;
      case 'walk': A.setCtx(sc); sc.fillStyle = '#05070d'; sc.fillRect(2, 6, 12, 24); person(26, 30, 'walk'); break;
      case 'tag': person(x, y + 1, 'stand', { coat: A.COATS[2] }); break;
      case 'rack': A.propServerRack(12, 46, t, { on: true, cpu: 60, hist: [20, 35, 30, 55, 70, 60, 80, 65, 50, 75, 90, 60], units: [{ color: PAL.amber, level: 0.9 }, { color: PAL.lime, level: 0.4 }], io: 0.3 }); break;
      case 'monitor': sc.fillStyle = '#5a6488'; sc.fillRect(3, 5, 34, 22); sc.fillStyle = '#03140c'; sc.fillRect(5, 7, 30, 18); sc.fillStyle = '#7dff9a'; [16, 22, 12, 26, 18].forEach((w, i) => sc.fillRect(7, 9 + i * 3, w, 1)); sc.fillStyle = '#ffe066'; sc.fillRect(7, 24, 2, 1); break;
      // the environment (lib/ambience.mjs)
      case 'env-ctx': A.propCoolantTank(12, 30, t, { level: 0.3, tone: 'ok' }, null); A.propCoolantTank(28, 30, t, { level: 0.9, tone: 'crit' }, null); sc.fillStyle = 'rgba(170,184,210,0.14)'; sc.fillRect(0, 22, 40, 10); break;
      case 'env-limits': A.propCabinet(20, 30, t, { five: { level: 0.85, tone: 'crit' }, seven: { level: 0.3, tone: 'ok' }, alarm: 'crit' }, null); break;
      case 'env-cost': A.drawCoinJar(13, 29, { coins: 3 }); A.drawCoinJar(28, 29, { coins: 12 }); break;
      case 'env-reactor': A.propReactor(11, 30, t, { level: 0.2 }, null); A.propReactor(29, 30, t, { level: 1 }, null); break;
      case 'env-sky': A.drawWindow(t, 0, 6, { night: 0 }); A.drawWindow(t, 20, 6, { night: 1 }); break;
      case 'env-clean': A.drawCleaner(12, 26, t, 1, null); A.drawCleaner(30, 20, t + 0.5, -1, null); break;
      case 'env-hum': {
        sc.fillStyle = '#3b4566'; sc.fillRect(0, 14, 40, 3); sc.fillStyle = '#56628c'; sc.fillRect(0, 14, 40, 1);
        PHASE_COLORS.slice(0, 3).forEach((c, i) => { sc.fillStyle = c; sc.fillRect(3 + i * 13, 15, 5, 1); sc.fillRect(4 + i * 13, 14, 3, 1); sc.fillRect(4 + i * 13, 16, 3, 1); });
        break;
      }
      default: if (A.PROPS[id]) A.PROPS[id](x, y, t, true, null, 0, null);
    }
  } finally { A.setCtx(bctx); }
  g.clearRect(0, 0, cnv.width, cnv.height);
  g.drawImage(small, 0, 0, cnv.width, cnv.height);
}

// City guide icons: the district drawn small (from the same art as the city)
const ICON_CITY = buildCity([]);
function drawCityIcon(id, cnv) {
  const g = cnv.getContext('2d');
  g.imageSmoothingEnabled = false;
  const small = document.createElement('canvas');
  small.width = 120; small.height = 96;
  const sc = small.getContext('2d');
  sc.fillStyle = '#121a2e'; sc.fillRect(0, 0, 120, 96);
  CA.setCtx(sc); A.setCtx(sc);
  const t = 1.3;
  const fakeFx = { spawn() {} };
  try {
    const b = ICON_CITY.byId[id];
    if (b) {
      const ox = b.x + b.w / 2 - 60, oy = b.y + b.h - 92;
      sc.translate(-ox, -oy);
      CA.drawDistrict(b);
      CA.drawBuildingFx(b, t, { n: 1, res: id === 'colosseum' ? { ok: true, at: 0 } : null, now: 600, mail: id === 'gate' ? { age: 400, source: 'telegram', opened: false } : null, summon: true, recycle: true }, fakeFx);
      if (id === 'skyport') CA.drawAirship(b, t, null, 0, fakeFx);
      const p = { x: b.door.x, y: b.door.y + 10 };
      A.drawPerson(p.x, p.y, { t, pose: id === 'tavern' ? 'sip' : 'work', facing: id === 'tavern' ? 'front' : 'back', coat: A.COATS[0], skin: A.SKINS[1], hair: A.HAIRS[1] });
    } else if (id === 'quarter') {
      sc.fillStyle = '#1b1f38'; sc.fillRect(0, 30, 120, 66);
      [0, 1, 2, 3].forEach((i) => { const h = { x: 8 + i * 27, y: 34, color: ['#3ef0ff', '#ff4fd8', '#7dff6a', '#ffc247'][i] }; CA.drawHouse(h); CA.drawHouseFx(h, t, i === 3 ? 'done' : 'work'); });
      A.drawPerson(46, 90, { t, pose: 'work', facing: 'back', coat: A.COATS[1], skin: A.SKINS[0], hair: A.HAIRS[0] });
    } else if (id === 'portal') {
      A.drawPerson(60, 80, { t, pose: 'stand', coat: A.COATS[2], skin: A.SKINS[2], hair: A.HAIRS[3], clipboard: true, alpha: 0.7 });
      CA.drawPortalFlash(60, 80, 0.3);
    } else if (id === 'beacon') {
      A.drawPerson(60, 84, { t, pose: 'raise', coat: A.COATS[3], skin: A.SKINS[1], hair: A.HAIRS[2] }); CA.drawBeacon(60, 84, t);
    } else if (id === 'hud') {
      sc.fillStyle = 'rgba(3,12,10,0.9)'; sc.fillRect(10, 18, 100, 60); sc.fillStyle = '#7dff9a'; [70, 54, 80, 40, 62].forEach((w, i) => sc.fillRect(16, 26 + i * 10, w, 3)); sc.fillStyle = '#ffe066'; sc.fillRect(16, 66, 6, 3);
    }
  } finally { sc.setTransform(1, 0, 0, 1, 0, 0); A.setCtx(bctx); }
  g.clearRect(0, 0, cnv.width, cnv.height);
  g.drawImage(small, 0, 0, cnv.width, cnv.height);
}

function renderGuide() {
  const box = $('guide-list');
  const isCity = theme === 'city';
  $('guide-title').textContent = isCity ? T.city.title : T.guide.title;
  $('guide-close').textContent = T.guide.close;
  $('guide-note').textContent = isCity ? `${T.city.note} · ${T.city.hint}` : T.guide.note;
  $('theme-l').textContent = T.theme.label;
  for (const b of document.querySelectorAll('#theme-pick button')) { b.textContent = T.theme[b.dataset.theme]; b.classList.toggle('on', b.dataset.theme === theme); }
  $('theme-pick').title = T.theme.hint;
  box.innerHTML = '';
  let envHead = false;
  for (const e of isCity ? buildCityLegend() : buildLegend()) {
    const [name, meaning] = (isCity ? T.city.legend[e.id] : T.legend[e.id]) || [e.id, ''];
    if (e.env && !envHead) {
      envHead = true;
      const h = document.createElement('li'); h.className = 'section'; h.textContent = T.guide.env; box.appendChild(h);
    }
    const li = document.createElement('li');
    const cnv = document.createElement('canvas');
    cnv.width = ICON_W * 2; cnv.height = ICON_H * 2; cnv.className = 'icon';
    if (isCity) { cnv.width = 120; cnv.height = 96; drawCityIcon(e.id, cnv); } else drawIcon(e.id, cnv);
    const body = document.createElement('div');
    const tools = e.tools.length ? `<div class="tools"><span>${esc(e.env ? T.guide.source : T.guide.tools)}:</span> ${e.tools.map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
    const trig = e.triggers.length ? `<div class="tools"><span>${esc(e.env ? T.guide.levels : T.guide.triggers)}:</span> ${e.triggers.map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
    body.innerHTML = `<b>${esc(name)}</b><p>${esc(meaning)}</p>${tools}${trig}`;
    li.append(cnv, body);
    box.appendChild(li);
  }
}

// ------------------------------------------------------------ panel
const $ = (id) => document.getElementById(id);
let lastPanel = 0;
let panelTimer = null;
const PANEL_MS = 250;
/** Rebuild the side panel at most every PANEL_MS, always including the latest event. */
function schedulePanel() {
  if (panelTimer) return;
  panelTimer = setTimeout(() => { panelTimer = null; renderPanel(true); }, Math.max(0, PANEL_MS - (Date.now() - lastPanel)));
}
function renderPanel(force) {
  const t = Date.now();
  if (!force && t - lastPanel < PANEL_MS) return;
  lastPanel = t;
  $('title').textContent = T.title;
  $('subtitle').textContent = T.subtitle;
  $('guide-btn').textContent = T.guide.button;
  $('theme-btn').textContent = `${T.theme.label}: ${T.theme[theme]}`;
  $('agents-h').textContent = T.agents;
  $('feed-h').textContent = T.feed;
  $('session-l').textContent = T.session;
  $('conn').textContent = !connected ? T.disconnected : pending ? T.rebuilding : T.connected;
  $('conn').className = 'pill ' + (!connected ? 'bad' : pending ? 'warn' : 'ok');
  const banner = !connected ? T.reconnecting : pending ? T.rebuildingLong : '';
  $('conn-banner').textContent = banner; $('conn-banner').hidden = !banner;
  $('main').classList.toggle('stale', !connected || !!pending);
  $('mode').textContent = modes.map((m) => T.modes[m] || m).join(' + ');

  // sessions
  const sel = $('session');
  const sessions = Object.values(state.sessions).sort((a, b) => b.lastAt - a.lastAt);
  const opts = [['auto', T.auto], ...sessions.map((s) => [s.id, `${s.label || s.id.slice(0, 8)} · ${fmtClock(s.lastAt)}`])];
  const sig = JSON.stringify(opts) + focusChoice;
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = '';
    for (const [v, l] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = l; if (v === focusChoice) o.selected = true; sel.appendChild(o); }
    sel.dataset.sig = sig;
  }

  const sid = focusId();
  const s = sid && state.sessions[sid];
  const names = namesFor(sid);
  const list = $('agents');
  list.innerHTML = '';
  if (s) {
    const ags = Object.values(s.agents).sort((a, b) => (a.kind === 'head' ? -1 : b.kind === 'head' ? 1 : (a.status === 'done') - (b.status === 'done') || b.startedAt - a.startedAt));
    const compact = ags.filter((a) => a.kind !== 'head' && a.status !== 'done').length > 12;
    const row = (ag) => {
      const li = document.createElement('li');
      const st = effectiveStation(ag);
      const statusKey = ag.status === 'working' && st === 'coffee' ? 'idle' : ag.status;
      li.className = 'agent ' + statusKey + (ag.kind === 'head' ? ' head' : '') + (compact && ag.kind !== 'head' ? ' compact' : '') + (expandedAgents.has(ag.id) ? ' expanded' : '');
      li.dataset.aid = ag.id;
      const color = ag.kind === 'head' ? PAL.cyan : looks(`${sid}/${ag.id}`).coat;
      const elapsed = (ag.endedAt || now()) - ag.startedAt;
      const tools = Object.entries(ag.tools).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `<span class="chip">${esc(shortTool(k))} ${v}</span>`).join('');
      const tok = ag.tokens && (ag.tokens.ctx || ag.tokens.out) ? `<span class="tok">${T.ctx} ${fmtTok(ag.tokens.ctx)} · ${T.out} ${fmtTok(ag.tokens.out)}</span>` : '';
      li.innerHTML = `<div class="row"><i class="dot" style="background:${color}"></i><b>${esc(ag.kind === 'head' ? T.head : names[ag.id] || ag.label || T.researcher)}</b>${ag.kind !== 'head' && ag.agentType ? `<span class="type">${esc(ag.agentType)}</span>` : ''}<span class="time" data-start="${ag.startedAt}" data-end="${ag.endedAt || ''}">${fmtDur(elapsed)}</span></div>
        <div class="row sub"><span class="st">${esc(T.status[statusKey] || statusKey)}</span>${ag.status !== 'done' && st !== 'coffee' ? `<span class="act">${esc((T.station[st] || st) + (ag.summary ? ' · ' + ag.summary : ''))}</span>` : ''}</div>
        <div class="row chips">${tools}${tok}</div>`;
      return li;
    };
    // done agents beyond the 10 newest fold into one "N done" line (click to show them)
    const fill = (ul, members, key) => {
      let done = 0; const hidden = [];
      for (const ag of members) {
        if (ag.status === 'done' && ++done > 10 && !showAllDone.has(key)) { hidden.push(ag); continue; }
        ul.appendChild(row(ag));
      }
      if (hidden.length) { const li = document.createElement('li'); li.className = 'more'; li.dataset.key = key; li.textContent = `+${hidden.length} ${T.groups.done}`; ul.appendChild(li); }
    };
    const head = ags.find((a) => a.kind === 'head');
    if (head) list.appendChild(row(head));
    const groups = groupAgents(s).filter((g) => g.label);
    const inGroup = new Set();
    for (const g of groups) {
      const members = ags.filter((a) => g.members.includes(a.id));
      if (!members.length) continue;
      members.forEach((a) => inGroup.add(a.id));
      const c = { working: 0, waiting: 0, done: 0 };
      for (const a of members) c[a.status === 'done' ? 'done' : a.status === 'waiting' ? 'waiting' : 'working']++;
      const wrap = document.createElement('li'); wrap.className = 'group-wrap';
      const det = document.createElement('details'); det.className = 'group'; det.open = !closedGroups.has(g.key);
      det.addEventListener('toggle', () => { if (det.open) closedGroups.delete(g.key); else closedGroups.add(g.key); });
      const parts = [`${c.working} ${T.groups.working}`]; if (c.waiting) parts.push(`${c.waiting} ${T.groups.waiting}`); parts.push(`${c.done} ${T.groups.done}`);
      det.innerHTML = `<summary><i class="dot" style="background:${g.color}"></i><b>${esc(g.label)}</b><span>${esc(parts.join(' · '))}</span></summary>`;
      const ul = document.createElement('ul');
      fill(ul, members, g.key);
      det.appendChild(ul); wrap.appendChild(det); list.appendChild(wrap);
    }
    fill(list, ags.filter((a) => a.kind !== 'head' && !inGroup.has(a.id)), '');
  }

  const feed = $('feed');
  feed.innerHTML = '';
  const items = state.feed.filter((f) => !sid || f.sid === sid).slice(-60).reverse();
  if (!items.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = T.empty; feed.appendChild(li); }
  for (const f of items) {
    const li = document.createElement('li');
    const who = f.aid === 'main' ? T.head : (f.sid === sid && names[f.aid]) || f.label || T.researcher;
    let what;
    if (f.type === 'tool_start' && f.station === 'talk') what = T.talk[f.aid === 'main' ? 'task' : 'report'];
    else if (f.type === 'tool_start') what = `${T.station[f.station] || f.station}${f.summary ? ' · ' + f.summary : ''}`;
    else if (f.type === 'tool_end') { what = `${T.ev.fail} · ${f.summary || f.tool}`; li.className = 'bad'; }
    else if (f.type === 'wait') { what = `${T.ev.wait}${f.summary ? ' · ' + f.summary : ''}`; li.className = 'warn'; }
    else what = T.ev[f.type] || f.type;
    const open = allExpanded || expanded.has(f.n);
    li.classList.add('entry'); if (open) li.classList.add('open');
    li.dataset.n = f.n;
    li.title = open ? '' : T.log.more;
    li.setAttribute('aria-expanded', open ? 'true' : 'false');
    li.innerHTML = `<span class="txt"><time>${fmtClock(f.ts)}</time> <b>${esc(who)}</b> ${esc(what)}</span>${open ? `<button class="less" type="button" aria-label="collapse">${T.log.less}</button>` : ''}`;
    feed.appendChild(li);
  }
  $('expand-all').textContent = allExpanded ? T.log.collapseAll : T.log.expandAll;
  const live = s ? Object.values(s.agents).filter((a) => a.status !== 'done').length : 0;
  $('tab-crew').textContent = `${T.agents}${live ? ' · ' + live : ''}`;
  $('tab-log').textContent = T.feed;
  $('log-toggle').textContent = T.log.hide;
  $('log-show').textContent = T.log.show;
  if (!$('guide').hidden) renderGuide();
}

const closedGroups = new Set();   // collapsed phase groups (kept across re-renders)
const expandedAgents = new Set(); // compact rows opened by a click
const showAllDone = new Set();    // lists whose older done agents are shown

// ------------------------------------------------------------ theme: Lab (default) / City
function setTheme(t, remember = true) {
  theme = t === 'city' ? 'city' : 'lab';
  if (remember) { try { localStorage.setItem('agentlab.theme', theme); } catch { /* private mode */ } }
  document.body.classList.toggle('theme-city', theme === 'city');
  actors.clear(); doorQueue = []; // the lab crew walks back in when we return
  if (theme === 'city') city.reset();
  city.setActive(theme === 'city' && !btopOn);
  resize(); // phone: the city fills the stage above the sheet, the lab keeps 16:9
  renderPanel(true);
}

// ------------------------------------------------------------ event log: hide / expand
const expanded = new Set();
let allExpanded = false;
function setLogHidden(hidden) {
  $('main').classList.toggle('log-hidden', hidden);
  $('log-show').hidden = !hidden;
  $('sheet-toggle').textContent = hidden ? T.sheet.open : T.sheet.close;
  $('sheet-toggle').setAttribute('aria-expanded', hidden ? 'false' : 'true');
  $('sheet-toggle').setAttribute('aria-label', hidden ? T.sheet.openLabel : T.sheet.closeLabel);
  $('sheet-toggle').title = (hidden ? T.sheet.openLabel : T.sheet.closeLabel) + ' (L)';
  try { localStorage.setItem('agentlab.logHidden', hidden ? '1' : '0'); } catch { /* private mode */ }
  resize();
}
/** Phone sheet tab: 'crew' (agents) or 'log' (event log). Desktop shows both. */
function setSheetTab(tab) {
  const log = tab === 'log';
  $('main').classList.toggle('tab-log', log);
  $('tab-crew').classList.toggle('on', !log); $('tab-crew').setAttribute('aria-pressed', log ? 'false' : 'true');
  $('tab-log').classList.toggle('on', log); $('tab-log').setAttribute('aria-pressed', log ? 'true' : 'false');
  try { localStorage.setItem('agentlab.sheetTab', log ? 'log' : 'crew'); } catch { /* private mode */ }
}

function shortTool(k) { return k.startsWith('mcp__') ? 'MCP' : k; }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]); }
function fmtTok(n) { if (!n) return '0'; return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n); }
function fmtDur(ms) { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; }
function fmtClock(ts) { const d = new Date(ts); return d.toTimeString().slice(0, 8); }

setInterval(() => {
  for (const el of document.querySelectorAll('.time[data-start]')) {
    const st = Number(el.dataset.start); const en = el.dataset.end ? Number(el.dataset.end) : now();
    el.textContent = fmtDur(en - st);
  }
}, 1000);
setInterval(() => renderPanel(true), 5000);

$('session').addEventListener('change', (e) => { focusChoice = e.target.value; actors.clear(); city.reset(); renderPanel(true); });
$('feed').addEventListener('click', (e) => {
  const li = e.target.closest('li.entry'); if (!li) return;
  const n = Number(li.dataset.n);
  if (allExpanded) { allExpanded = false; for (const x of state.feed) expanded.add(x.n); }
  if (expanded.has(n)) expanded.delete(n); else expanded.add(n);
  renderPanel(true);
});
$('agents').addEventListener('click', (e) => {
  const more = e.target.closest('li.more');
  if (more) { showAllDone.add(more.dataset.key); renderPanel(true); return; }
  const li = e.target.closest('li.agent'); if (!li) return;
  if (theme === 'city') city.focusAgent(li.dataset.aid);
  if (expandedAgents.has(li.dataset.aid)) expandedAgents.delete(li.dataset.aid); else expandedAgents.add(li.dataset.aid);
  li.classList.toggle('expanded');
});
$('expand-all').addEventListener('click', () => { allExpanded = !allExpanded; expanded.clear(); renderPanel(true); });
$('log-toggle').addEventListener('click', () => setLogHidden(true));
$('log-show').addEventListener('click', () => setLogHidden(false));
window.addEventListener('keydown', (e) => {
  if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName)) setLogHidden(!$('main').classList.contains('log-hidden'));
});
$('btop-btn').addEventListener('click', () => setBtop(!btopOn));
window.addEventListener('keydown', (e) => {
  if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName)) setBtop(!btopOn);
});
$('guide-btn').addEventListener('click', () => { const g = $('guide'); g.hidden = !g.hidden; if (!g.hidden) renderGuide(); });
$('guide-close').addEventListener('click', () => { $('guide').hidden = true; });
$('guide').addEventListener('click', (e) => { if (e.target.id === 'guide') $('guide').hidden = true; });
window.addEventListener('keydown', (e) => {
  if (theme === 'city' && $('guide').hidden && city.onKey(e)) { e.preventDefault(); return; }
  if (e.key === 'Escape') { $('guide').hidden = true; hideTip(); }
  if ((e.key === 't' || e.key === 'T') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName)) setTheme(theme === 'city' ? 'lab' : 'city');
});
$('theme-btn').addEventListener('click', () => setTheme(theme === 'city' ? 'lab' : 'city'));
$('theme-pick').addEventListener('click', (e) => { const b = e.target.closest('button[data-theme]'); if (b) setTheme(b.dataset.theme); });

// ------------------------------------------------------------ touch: bottom sheet + long-press tooltips
// Sheet handle: tap = open / close, drag or flick up / down, tabs pick the section (and open it).
$('tab-crew').addEventListener('click', () => { setSheetTab('crew'); setLogHidden(false); });
$('tab-log').addEventListener('click', () => { setSheetTab('log'); setLogHidden(false); });
$('sheet-toggle').addEventListener('click', () => setLogHidden(!$('main').classList.contains('log-hidden')));
{
  const handle = $('sheet-handle');
  let drag = null;
  handle.addEventListener('pointerdown', (e) => { // drag anywhere on the handle, tabs included
    if (!phoneMQ.matches) return;
    drag = { id: e.pointerId, captured: false, onButton: !!e.target.closest('button'), y: e.clientY, t: performance.now(), lastY: e.clientY, lastT: performance.now(), vy: 0, h: $('sheet').offsetHeight };
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    // capture only once it is a real drag, so a plain tap still clicks the tab / toggle under it
    if (!drag.captured && Math.abs(e.clientY - drag.y) > TAP_SLOP) { drag.captured = true; try { handle.setPointerCapture(drag.id); } catch { /* ignore */ } }
    const t = performance.now();
    if (t > drag.lastT) drag.vy = (e.clientY - drag.lastY) / (t - drag.lastT);
    drag.lastY = e.clientY; drag.lastT = t;
  });
  const end = (e) => {
    if (!drag) return;
    const open = !$('main').classList.contains('log-hidden');
    const dy = e.clientY - drag.y, { onButton } = drag;
    const next = sheetSnap({ open, dy, vy: drag.vy, h: drag.h });
    drag = null;
    if (onButton && Math.abs(dy) <= TAP_SLOP) return; // a tap on a tab / the toggle: its click handles it
    if (onButton) swallowClick = true;                 // a drag that began on a tab is not a tap on it
    if (next !== open) setLogHidden(!next);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', () => { drag = null; });
}

// Long-press (touch) shows what a mouse would see on hover: the element's title, or the full text
// of a truncated name / activity / log line. A tap elsewhere (or Escape) hides it.
let swallowClick = false, tipTimer = null, press = null;
function hideTip() { $('tip').hidden = true; clearTimeout(tipTimer); tipTimer = null; }
function tipText(el) {
  const titled = el.closest('[title], [data-tip]');
  const trunc = el.closest('.row b, .act, #feed li .txt, .type, .chip, select');
  if (trunc && trunc.scrollWidth > trunc.clientWidth + 1) return trunc.tagName === 'SELECT' ? trunc.selectedOptions[0]?.textContent || '' : trunc.textContent;
  if (titled) return titled.getAttribute('data-tip') || titled.getAttribute('title') || '';
  return '';
}
function showTip(text, x, y) {
  const tip = $('tip');
  tip.textContent = text; tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x - r.width / 2)) + 'px';
  tip.style.top = (y - r.height - 18 > 8 ? y - r.height - 18 : y + 22) + 'px';
  clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 4000);
}
document.addEventListener('pointerdown', (e) => {
  if (!$('tip').hidden) hideTip();
  swallowClick = false;
  if (e.pointerType !== 'touch' || !e.isPrimary) return;
  const text = tipText(e.target);
  if (!text) return;
  const start = { x: e.clientX, y: e.clientY, t: performance.now() };
  press = { start, timer: setTimeout(() => { if (press && press.start === start) { showTip(text, start.x, start.y); swallowClick = true; press = null; } }, LONG_PRESS_MS) };
}, { passive: true });
document.addEventListener('pointermove', (e) => {
  if (press && longPress(press.start, { x: e.clientX, y: e.clientY, t: performance.now() }, { slop: TAP_SLOP }) === 'cancel') { clearTimeout(press.timer); press = null; }
}, { passive: true });
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { if (press) { clearTimeout(press.timer); press = null; } }, { passive: true });
// the finger lifting after a long-press is not a tap: swallow that one click (capture phase)
document.addEventListener('click', (e) => { if (swallowClick) { e.preventDefault(); e.stopPropagation(); swallowClick = false; } }, true);
// a long-press must not open the browser's context menu or select text on top of our tooltip
document.addEventListener('contextmenu', (e) => { if (e.pointerType === 'touch' || swallowClick || press) e.preventDefault(); });

{
  let hidden = false, tab = 'crew';
  try { hidden = localStorage.getItem('agentlab.logHidden') === '1'; tab = localStorage.getItem('agentlab.sheetTab') === 'log' ? 'log' : 'crew'; } catch { /* private mode */ }
  setSheetTab(tab); setLogHidden(hidden);
}
setTheme(theme, false);
restoreUi();
try { if (localStorage.getItem('agentlab.btop') === '1') setBtop(true); } catch { /* ignore */ }
resize();
connect();
requestAnimationFrame(frame);
window.__agentLab = { get state() { return state; }, actors, get theme() { return theme; }, setTheme, get city() { return city.debug; }, get tier() { return tier; }, get camW() { return camW; }, get queued() { return lab.queued; }, get layout() { return L; }, get sys() { return sysHist.last; }, get btop() { return btopOn; } };
