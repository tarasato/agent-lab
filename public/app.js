import { createState, applyEvent, latestSession, displayNames } from '/lib/state.mjs';
import { buildLegend } from '/lib/legend.mjs';
import { statusLines, agentCounts } from '/lib/statusline.mjs';
import { I18N } from './i18n.js';
import * as A from './art.js';

const { W, H, PAL } = A;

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
const SLOTS = [
  { x: 52, y: 152 }, { x: 116, y: 152 }, { x: 268, y: 152 }, { x: 332, y: 152 },
  { x: 52, y: 200 }, { x: 116, y: 200 }, { x: 268, y: 200 }, { x: 332, y: 200 },
];
const LOUNGE = { x: 192, y: 198 };
const SEATS = [{ x: 192, y: 198 }, { x: 178, y: 198 }, { x: 206, y: 198 }]; // seat 0 = the head's
const DOOR = { x: 17, y: 68 };
const CORRIDORS = [26, 150, 236, 360];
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
const fx = new A.Particles();
const now = () => Date.now() + clockOffset;
const namesFor = (sid) => displayNames(state.sessions[sid], T.researcher);

// ------------------------------------------------------------ canvas
const view = document.getElementById('lab');
const vctx = view.getContext('2d');
const buf = document.createElement('canvas');
buf.width = W; buf.height = H;
const bctx = buf.getContext('2d');
A.setCtx(bctx);

let scale = 1;
function resize() {
  const stage = view.parentElement.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const cs = getComputedStyle(stage);
  const availW = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
  const availH = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 2;
  const cssW = Math.max(120, Math.floor(Math.min(availW, (availH * W) / H)));
  const cssH = Math.round((cssW * H) / W);
  view.style.width = cssW + 'px';
  view.style.height = cssH + 'px';
  view.width = Math.round(cssW * dpr);
  view.height = Math.round(cssH * dpr);
  scale = view.width / W;
}
window.addEventListener('resize', resize);
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => resize()).observe(view.parentElement.parentElement);

// ------------------------------------------------------------ data
function connect() {
  const es = new EventSource('/stream');
  es.addEventListener('snapshot', (e) => {
    const d = JSON.parse(e.data);
    state = d.state; state.lastFeed = null;
    modes = d.modes || [];
    clockOffset = d.serverNow - Date.now();
    actors.clear();
    connected = true;
    renderPanel(true);
  });
  es.addEventListener('ev', (e) => {
    for (const ev of JSON.parse(e.data)) {
      applyEvent(state, ev);
      if (ev.type === 'agent_start') burstAtDoor();
    }
    const ids = Object.values(state.sessions).sort((a, b) => b.lastAt - a.lastAt).slice(12).map((s) => s.id);
    for (const id of ids) delete state.sessions[id];
    renderPanel(true);
  });
  es.onerror = () => { connected = false; renderPanel(true); };
  es.onopen = () => { connected = true; };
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
// Two walking lanes (y=100 above the first row of benches, y=176 between the rows)
// joined by vertical corridors that avoid the furniture.
const laneOf = (y) => (y < 170 ? 100 : 176);
function pathBetween(fx0, fy0, x, y) {
  const lf = laneOf(fy0), lt = laneOf(y);
  if (lf === lt) {
    if (Math.abs(fx0 - x) < 4 || (fy0 <= 120 && y <= 120)) return [{ x, y }];
    return [{ x: fx0, y: lf }, { x, y: lf }, { x, y }];
  }
  const mid = (fx0 + x) / 2;
  const cx = CORRIDORS.reduce((b, c) => (Math.abs(c - mid) < Math.abs(b - mid) ? c : b), CORRIDORS[0]);
  return [{ x: fx0, y: lf }, { x: cx, y: lf }, { x: cx, y: lt }, { x, y: lt }, { x, y }];
}
function routeTo(act, x, y, extra = []) {
  act.tx = x; act.ty = y;
  act.path = [...pathBetween(act.x, act.y, x, y), ...extra];
}
/** Meeting spot next to the head; several visitors line up instead of overlapping. */
function queuedMeetPoint(head) {
  const m = meetPoint(head);
  const n = [...actors.values()].filter((o) => o.pendingMeet).length;
  return { x: Math.max(24, m.x - n * 13), y: m.y };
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
  if (!s) { for (const a of actors.values()) if (!a.head && a.mode !== 'leave') leave(a, null); return; }
  const usedSlots = new Set([...actors.values()].filter((a) => a.slot !== undefined && a.mode !== 'gone').map((a) => a.slot));
  const usedSeats = new Set([...actors.values()].filter((a) => a.seat !== undefined && a.mode !== 'gone').map((a) => a.seat));
  let head = [...actors.values()].find((a) => a.head && a.key.startsWith(sid + '/'));
  let overflow = 0;
  const t = now();
  const talk = s.talk && t - s.talk.at < TALK_MS ? s.talk : null;
  const mail = s.mail && t - s.mail.at < MAIL_MS ? s.mail : null;
  const list = Object.values(s.agents).sort((a, b) => a.startedAt - b.startedAt);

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
    if (!act) {
      let slot = -1;
      for (let i = 0; i < SLOTS.length; i++) if (!usedSlots.has(i)) { slot = i; break; }
      if (slot < 0) { overflow++; continue; }
      usedSlots.add(slot);
      const sp = SLOTS[slot];
      act = { key, aid: ag.id, head: false, x: DOOR.x, y: DOOR.y, path: [], mode: 'enter', slot, home: { x: sp.x + 5, y: sp.y }, ...looks(key), alpha: 0 };
      actors.set(key, act);
      act.agent = ag;
      act.shown = effectiveStation(ag); act.shownAt = t;
      const fresh = t - ag.startedAt < FRESH_MS && head;
      act.x = 26; act.y = 84;
      if (fresh) {
        // hand-over: walk to the lab head, receive the clipboard, then go to the bench
        const m = queuedMeetPoint(head); act.pendingMeet = true;
        act.path = [{ x: DOOR.x, y: DOOR.y }, { x: 26, y: 84 }, ...pathBetween(26, 84, m.x, m.y), { x: m.x, y: m.y, wait: 1.6, talk: 'task', then: 'home' }];
        act.x = DOOR.x; act.y = DOOR.y;
      } else {
        act.clip = true;
        act.path = [{ x: DOOR.x, y: DOOR.y }, ...pathBetween(26, 84, act.home.x, act.home.y)];
        act.x = DOOR.x; act.y = DOOR.y;
      }
    }
    act.agent = ag;
    updateShown(act);
    // coffee corner: sit on the sofa while idle, go back to the bench when work resumes
    if (act.mode === 'work' && !act.meeting && !act.path.length) {
      if (act.shown === 'coffee' && act.seat === undefined) {
        const seat = [1, 2].find((i) => !usedSeats.has(i));
        if (seat !== undefined) { act.seat = seat; usedSeats.add(seat); routeTo(act, SEATS[seat].x, SEATS[seat].y); }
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
    else if (partner && partner.mode === 'work' && !partner.path.length) target = { x: Math.min(372, partner.x + 13), y: partner.y, face: 'front', talkWith: partner.key };
    else if (head.shown === 'coffee') target = { ...SEATS[0], face: 'front', sit: true };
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
  state.overflow = overflow;
}

function updateShown(act) {
  const want = effectiveStation(act.agent);
  if (want !== act.shown && now() - act.shownAt >= MIN_DWELL) { act.shown = want; act.shownAt = now(); }
}

function leave(act, head, report) {
  act.mode = 'leave';
  act.seat = undefined;
  const exit = [...pathBetween(act.x, act.y, 26, 84).slice(0, -1), { x: 26, y: 84 }, { x: DOOR.x, y: DOOR.y }];
  if (report && head) {
    // walk over to the lab head and hand in the report before leaving
    const m = queuedMeetPoint(head); act.pendingMeet = true;
    act.path = [...pathBetween(act.x, act.y, m.x, m.y), { x: m.x, y: m.y, wait: 1.8, talk: 'report', then: 'door' }];
  } else act.path = exit;
}

function stepActors(dt) {
  const tNow = performance.now() / 1000;
  for (const a of actors.values()) {
    if (a.meeting) {
      if (tNow < a.meeting.until) { a.walking = false; continue; }
      const m = a.meeting; a.meeting = null; a.pendingMeet = false;
      if (m.talk === 'task') a.clip = true;
      if (m.then === 'home') { a.path = pathBetween(a.x, a.y, a.home.x, a.home.y); }
      if (m.then === 'door') a.path = [...pathBetween(a.x, a.y, 26, 84).slice(0, -1), { x: 26, y: 84 }, { x: DOOR.x, y: DOOR.y }];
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
function frame(ts) {
  const dt = Math.min(0.05, (ts - last) / 1000);
  last = ts; tSec += dt;
  syncActors();
  stepActors(dt);
  fx.step(dt);
  draw(dt);
  requestAnimationFrame(frame);
}

function draw() {
  const t = tSec;
  const nowMs = now();
  const head = [...actors.values()].find((a) => a.head);
  const researchers = [...actors.values()].filter((a) => !a.head);
  const doorOpen = [...actors.values()].some((a) => Math.hypot(a.x - DOOR.x, a.y - DOOR.y) < 22) ? 1 : 0;
  const bars = [...actors.values()].map((a) => ({ level: a.agent && a.agent.status === 'working' ? 1 : 0.2, color: a.head ? PAL.cyan : a.coat }));
  A.drawRoom(t, { doorOpen, bars, activity: bars.some((b) => b.level === 1) ? 1 : 0 });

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
  items.push({ y: 113, draw: () => A.drawDesk(192, 118, t, !head || head.walking || head.reading ? false : (headSt === 'console' || headSt === 'summon' || headSt === 'waiting'), fx) });
  items.push({ y: LOUNGE.y - 0.5, draw: () => A.drawLoungeBack(LOUNGE.x, LOUNGE.y, t) });
  items.push({ y: LOUNGE.y + 0.5, draw: () => A.drawLoungeFront(LOUNGE.x, LOUNGE.y, t, fx) });
  SLOTS.forEach((s, i) => {
    const occ = researchers.find((a) => a.slot === i && a.mode === 'work' && a.seat === undefined && !a.path.length);
    items.push({ y: s.y + 0.5, draw: () => { A.drawBench(s.x, s.y, i % 2, i); if (occ) drawBenchProp(occ, s, t, nowMs); } });
  });
  for (const a of actors.values()) items.push({ y: a.y, draw: () => drawActor(a, t) });
  items.sort((p, q) => p.y - q.y);
  for (const it of items) it.draw();
  if (headSt === 'summon') A.propPortal(DOOR.x, DOOR.y - 14, t);
  fx.draw();

  // to screen
  vctx.imageSmoothingEnabled = false;
  vctx.clearRect(0, 0, view.width, view.height);
  vctx.drawImage(buf, 0, 0, W * scale, H * scale);
  drawOverlay(t, nowMs);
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
    const lines = [...slLines, [[T.monitor.agents + ' ', G], [String(n.working), '#ffe066'], [' ' + T.monitor.working, G], [' · ', D], [String(n.idle), '#7ff0e0'], [' ' + T.monitor.idle, G], [' · ', D], [String(n.total), '#ffffff'], [' ' + T.monitor.total, G]]];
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

  if (state.overflow) { c.font = font(fs); c.fillStyle = PAL.amber; c.fillText(`+${state.overflow} ${T.more}`, DOOR.x * k, 18 * k); }

  const sid = focusId();
  state.focus = sid;
  if (!sid) {
    c.font = font(Math.round(k * 4.5));
    c.fillStyle = '#c7cfe8';
    c.fillText(T.empty, 192 * k, 140 * k);
    return;
  }
  const s = state.sessions[sid];
  const talkNow = s.talk && nowMs - s.talk.at < TALK_MS ? s.talk : null;
  const talkPartner = talkNow ? (talkNow.from === 'main' ? talkNow.to : talkNow.from) : null;

  const names = namesFor(sid);
  for (const a of actors.values()) {
    const ag = a.agent; if (!ag) continue;
    const sit = isSitting(a) ? 4 : 0;
    const x = a.x * k; const topY = (a.y - 29 - sit) * k;
    // name tag
    const name = a.head ? T.head : (names[ag.id] || ag.label || T.researcher);
    c.font = font(fs, 700);
    const nm = clip(c, name, Math.max(k * 46, fs * 7));
    const nw = c.measureText(nm).width + fs * 0.8;
    c.globalAlpha = a.alpha ?? 1;
    roundRect(c, x - nw / 2, topY - fs * 0.6, nw, fs * 1.2, fs * 0.3, a.head ? 'rgba(62,240,255,0.18)' : hexToRgba(a.coat, 0.22), a.head ? PAL.cyan : a.coat);
    c.fillStyle = '#ffffff'; c.fillText(nm, x, topY);
    if (!a.head && ag.agentType && !a.walking && a.seat === undefined && !a.meeting) {
      c.font = font(Math.round(fs * 0.78), 500);
      c.fillStyle = 'rgba(199,207,232,0.8)';
      c.fillText(clip(c, ag.agentType, Math.max(k * 40, fs * 7)), x, (a.y + 15) * k);
    }
    // speech bubble
    const partnerTalk = talkNow && !a.head && ag.id === talkPartner ? talkNow : null;
    const text = speech(a, t, nowMs, a.head ? talkNow : partnerTalk);
    if (text) {
      c.font = font(fs, 600);
      const tx = clip(c, text, Math.max(k * 70, fs * 10));
      const tw = c.measureText(tx).width + fs;
      const by = topY - fs * 1.75;
      const warn = a.shown === 'waiting' && !a.meeting || (ag.result && nowMs - ag.result.at < 2500 && ag.result.ok === false);
      const talking = a.meeting || (a.head && (a.talkWith || [...actors.values()].some((o) => o.meeting))) || partnerTalk;
      const fill = warn ? 'rgba(255,194,71,0.95)' : talking ? 'rgba(201,255,236,0.95)' : 'rgba(240,244,255,0.93)';
      roundRect(c, x - tw / 2, by - fs * 0.7, tw, fs * 1.4, fs * 0.45, fill, null);
      c.beginPath(); c.moveTo(x - fs * 0.3, by + fs * 0.69); c.lineTo(x + fs * 0.3, by + fs * 0.69); c.lineTo(x, by + fs * 1.05); c.fill();
      c.fillStyle = warn ? '#2a1600' : '#141a30'; c.fillText(tx, x, by);
    }
    c.globalAlpha = 1;
  }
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
      case 'monitor': sc.fillStyle = '#5a6488'; sc.fillRect(3, 5, 34, 22); sc.fillStyle = '#03140c'; sc.fillRect(5, 7, 30, 18); sc.fillStyle = '#7dff9a'; [16, 22, 12, 26, 18].forEach((w, i) => sc.fillRect(7, 9 + i * 3, w, 1)); sc.fillStyle = '#ffe066'; sc.fillRect(7, 24, 2, 1); break;
      default: if (A.PROPS[id]) A.PROPS[id](x, y, t, true, null, 0, null);
    }
  } finally { A.setCtx(bctx); }
  g.clearRect(0, 0, cnv.width, cnv.height);
  g.drawImage(small, 0, 0, cnv.width, cnv.height);
}

function renderGuide() {
  const box = $('guide-list');
  $('guide-title').textContent = T.guide.title;
  $('guide-close').textContent = T.guide.close;
  $('guide-note').textContent = T.guide.note;
  box.innerHTML = '';
  for (const e of buildLegend()) {
    const [name, meaning] = T.legend[e.id] || [e.id, ''];
    const li = document.createElement('li');
    const cnv = document.createElement('canvas');
    cnv.width = ICON_W * 2; cnv.height = ICON_H * 2; cnv.className = 'icon';
    drawIcon(e.id, cnv);
    const body = document.createElement('div');
    const tools = e.tools.length ? `<div class="tools"><span>${esc(T.guide.tools)}:</span> ${e.tools.map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
    const trig = e.triggers.length ? `<div class="tools"><span>${esc(T.guide.triggers)}:</span> ${e.triggers.map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
    body.innerHTML = `<b>${esc(name)}</b><p>${esc(meaning)}</p>${tools}${trig}`;
    li.append(cnv, body);
    box.appendChild(li);
  }
}

// ------------------------------------------------------------ panel
const $ = (id) => document.getElementById(id);
let lastPanel = 0;
function renderPanel(force) {
  const t = Date.now();
  if (!force && t - lastPanel < 250) return;
  lastPanel = t;
  $('title').textContent = T.title;
  $('subtitle').textContent = T.subtitle;
  $('guide-btn').textContent = T.guide.button;
  $('agents-h').textContent = T.agents;
  $('feed-h').textContent = T.feed;
  $('session-l').textContent = T.session;
  $('conn').textContent = connected ? T.connected : T.disconnected;
  $('conn').className = 'pill ' + (connected ? 'ok' : 'bad');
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
    for (const ag of ags.slice(0, 24)) {
      const li = document.createElement('li');
      const st = effectiveStation(ag);
      const statusKey = ag.status === 'working' && st === 'coffee' ? 'idle' : ag.status;
      li.className = 'agent ' + statusKey + (ag.kind === 'head' ? ' head' : '');
      const color = ag.kind === 'head' ? PAL.cyan : looks(`${sid}/${ag.id}`).coat;
      const elapsed = (ag.endedAt || now()) - ag.startedAt;
      const tools = Object.entries(ag.tools).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `<span class="chip">${esc(shortTool(k))} ${v}</span>`).join('');
      const tok = ag.tokens && (ag.tokens.ctx || ag.tokens.out) ? `<span class="tok">${T.ctx} ${fmtTok(ag.tokens.ctx)} · ${T.out} ${fmtTok(ag.tokens.out)}</span>` : '';
      li.innerHTML = `<div class="row"><i class="dot" style="background:${color}"></i><b>${esc(ag.kind === 'head' ? T.head : names[ag.id] || ag.label || T.researcher)}</b>${ag.kind !== 'head' && ag.agentType ? `<span class="type">${esc(ag.agentType)}</span>` : ''}<span class="time" data-start="${ag.startedAt}" data-end="${ag.endedAt || ''}">${fmtDur(elapsed)}</span></div>
        <div class="row sub"><span class="st">${esc(T.status[statusKey] || statusKey)}</span>${ag.status !== 'done' && st !== 'coffee' ? `<span class="act">${esc((T.station[st] || st) + (ag.summary ? ' · ' + ag.summary : ''))}</span>` : ''}</div>
        <div class="row chips">${tools}${tok}</div>`;
      list.appendChild(li);
    }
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
    li.innerHTML = `<span class="txt"><time>${fmtClock(f.ts)}</time> <b>${esc(who)}</b> ${esc(what)}</span>${open ? `<button class="less" type="button" aria-label="collapse">${T.log.less}</button>` : ''}`;
    feed.appendChild(li);
  }
  $('expand-all').textContent = allExpanded ? T.log.collapseAll : T.log.expandAll;
  $('log-toggle').textContent = T.log.hide;
  $('log-show').textContent = T.log.show;
  if (!$('guide').hidden) renderGuide();
}

// ------------------------------------------------------------ event log: hide / expand
const expanded = new Set();
let allExpanded = false;
function setLogHidden(hidden) {
  $('main').classList.toggle('log-hidden', hidden);
  $('log-show').hidden = !hidden;
  try { localStorage.setItem('agentlab.logHidden', hidden ? '1' : '0'); } catch { /* private mode */ }
  resize();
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

$('session').addEventListener('change', (e) => { focusChoice = e.target.value; actors.clear(); renderPanel(true); });
$('feed').addEventListener('click', (e) => {
  const li = e.target.closest('li.entry'); if (!li) return;
  const n = Number(li.dataset.n);
  if (allExpanded) { allExpanded = false; for (const x of state.feed) expanded.add(x.n); }
  if (expanded.has(n)) expanded.delete(n); else expanded.add(n);
  renderPanel(true);
});
$('expand-all').addEventListener('click', () => { allExpanded = !allExpanded; expanded.clear(); renderPanel(true); });
$('log-toggle').addEventListener('click', () => setLogHidden(true));
$('log-show').addEventListener('click', () => setLogHidden(false));
window.addEventListener('keydown', (e) => {
  if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName)) setLogHidden(!$('main').classList.contains('log-hidden'));
});
$('guide-btn').addEventListener('click', () => { const g = $('guide'); g.hidden = !g.hidden; if (!g.hidden) renderGuide(); });
$('guide-close').addEventListener('click', () => { $('guide').hidden = true; });
$('guide').addEventListener('click', (e) => { if (e.target.id === 'guide') $('guide').hidden = true; });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('guide').hidden = true; });

try { if (localStorage.getItem('agentlab.logHidden') === '1') setLogHidden(true); } catch { /* ignore */ }
resize();
connect();
requestAnimationFrame(frame);
window.__agentLab = { get state() { return state; }, actors };
