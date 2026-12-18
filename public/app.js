import { createState, applyEvent, latestSession, displayNames } from '/lib/state.mjs';
import { I18N } from './i18n.js';
import * as A from './art.js';

const { W, H, PAL } = A;

// ------------------------------------------------------------ layout
const STATION_POS = {
  coffee: { x: 44, y: 90, face: 'back' },
  microscope: { x: 78, y: 90, face: 'back' },
  computer: { x: 108, y: 90, face: 'back' },
  flask: { x: 138, y: 90, face: 'back' },
  centrifuge: { x: 252, y: 90, face: 'back' },
  antenna: { x: 282, y: 90, face: 'back' },
  robotarm: { x: 312, y: 90, face: 'back' },
  rocket: { x: 338, y: 106, face: 'front' },
  recycle: { x: 356, y: 128, face: 'front' },
  console: { x: 192, y: 112, face: 'front' },
  summon: { x: 192, y: 112, face: 'front' },
};
const COUNTER_PROPS = { microscope: 78, computer: 108, flask: 138, centrifuge: 252, antenna: 282, robotarm: 312 };
const ROCKET_PAD = { x: 352, y: 102 };
const BIN = { x: 372, y: 128 };
const SLOTS = [
  { x: 52, y: 152 }, { x: 116, y: 152 }, { x: 268, y: 152 }, { x: 332, y: 152 },
  { x: 52, y: 200 }, { x: 116, y: 200 }, { x: 192, y: 200 }, { x: 268, y: 200 }, { x: 332, y: 200 },
];
const DOOR = { x: 17, y: 68 };
const MIN_DWELL = 1100;
const IDLE_AFTER = 75 * 1000;

// ------------------------------------------------------------ state
let lang = localStorage.getItem('agentlab.lang') || 'th';
let T = I18N[lang];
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
  const wrap = view.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const cssW = wrap.clientWidth;
  const cssH = Math.round((cssW * H) / W);
  view.style.width = cssW + 'px';
  view.style.height = cssH + 'px';
  view.width = Math.round(cssW * dpr);
  view.height = Math.round(cssH * dpr);
  scale = view.width / W;
}
window.addEventListener('resize', resize);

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
  return agent.station || 'console';
}

function looks(key) {
  const h = A.hash(key);
  return {
    coat: A.COATS[h % A.COATS.length], skin: A.SKINS[(h >> 3) % A.SKINS.length], hair: A.HAIRS[(h >> 6) % A.HAIRS.length], phase: (h % 100) / 10,
  };
}

function burstAtDoor() { for (let i = 0; i < 14; i++) fx.spawn('confetti', DOOR.x, DOOR.y - 10); }

// ------------------------------------------------------------ actors
function syncActors() {
  const sid = focusId();
  const s = sid && state.sessions[sid];
  const seen = new Set();
  if (!s) { for (const a of actors.values()) if (!a.head && a.mode !== 'leave') leave(a); return; }
  const used = new Set([...actors.values()].filter((a) => a.slot !== undefined && a.mode !== 'gone').map((a) => a.slot));
  let overflow = 0;
  const list = Object.values(s.agents).sort((a, b) => a.startedAt - b.startedAt);
  for (const ag of list) {
    const key = `${sid}/${ag.id}`;
    seen.add(key);
    let act = actors.get(key);
    if (ag.kind === 'head') {
      if (!act) { act = { key, head: true, x: 192, y: 112, path: [], mode: 'work', ...looks('head'), coat: PAL.coat, hair: '#d8d8e0', skin: A.SKINS[1] }; actors.set(key, act); act.shown = effectiveStation(ag); act.shownAt = now(); }
      act.agent = ag;
      updateShown(act);
      const target = act.shown === 'waiting' ? null : STATION_POS[act.shown === 'coffee' ? 'coffee' : act.shown] || STATION_POS.console;
      if (target && (act.tx !== target.x || act.ty !== target.y)) routeTo(act, target.x, target.y);
      act.face = act.path.length ? 'front' : (target ? target.face : act.face);
      continue;
    }
    if (ag.status === 'done') { if (act && act.mode !== 'leave' && act.mode !== 'gone') leave(act); if (act) act.agent = ag; continue; }
    if (!act) {
      let slot = -1;
      for (let i = 0; i < SLOTS.length; i++) if (!used.has(i)) { slot = i; break; }
      if (slot < 0) { overflow++; continue; }
      used.add(slot);
      act = { key, head: false, x: DOOR.x, y: DOOR.y, path: [], mode: 'enter', slot, ...looks(key), alpha: 0 };
      actors.set(key, act);
      act.shown = effectiveStation(ag); act.shownAt = now();
      const sp = SLOTS[slot];
      const lane = sp.y < 170 ? 100 : 176;
      act.path = [{ x: 26, y: 84 }, { x: 26, y: lane }, { x: sp.x + 5, y: lane }, { x: sp.x + 5, y: sp.y }];
    }
    act.agent = ag;
    updateShown(act);
  }
  for (const a of actors.values()) if (!seen.has(a.key) && a.mode !== 'leave' && a.mode !== 'gone') { if (a.head) actors.delete(a.key); else leave(a); }
  state.overflow = overflow;
}

function updateShown(act) {
  const want = effectiveStation(act.agent);
  if (want !== act.shown && now() - act.shownAt >= MIN_DWELL) { act.shown = want; act.shownAt = now(); }
}

function routeTo(act, x, y) {
  act.tx = x; act.ty = y;
  const mid = 100;
  if (Math.abs(act.y - y) > 14 && (act.y > 96 || y > 96) && Math.abs(act.x - x) > 30) act.path = [{ x: act.x, y: mid }, { x, y: mid }, { x, y }];
  else act.path = [{ x, y }];
}

function leave(act) {
  act.mode = 'leave';
  const sp = act.slot !== undefined ? SLOTS[act.slot] : { x: act.x, y: act.y };
  const lane = sp.y < 170 ? 100 : 176;
  act.path = [{ x: act.x, y: lane }, { x: 26, y: lane }, { x: 26, y: 84 }, { x: DOOR.x, y: DOOR.y }];
}

function stepActors(dt) {
  for (const a of actors.values()) {
    const speed = a.head ? 70 : 55;
    if (a.path.length) {
      const p = a.path[0];
      const dx = p.x - a.x, dy = p.y - a.y, d = Math.hypot(dx, dy);
      const st = speed * dt;
      if (d <= st) { a.x = p.x; a.y = p.y; a.path.shift(); } else { a.x += (dx / d) * st; a.y += (dy / d) * st; }
      a.walking = true; a.phase += dt * 12;
    } else {
      a.walking = false;
      if (a.mode === 'enter') a.mode = 'work';
      if (a.mode === 'leave') { a.mode = 'gone'; for (let i = 0; i < 6; i++) fx.spawn('steam', DOOR.x, DOOR.y - 10, {}); }
    }
    if (a.mode === 'enter') a.alpha = Math.min(1, (a.alpha || 0) + dt * 2);
    if (a.mode === 'leave' && a.path.length <= 1) a.alpha = Math.max(0, (a.alpha ?? 1) - dt * 1.5);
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
  A.drawCounter(32, 152); A.drawCounter(238, 330);
  const headSt = head && !head.walking ? head.shown : null;
  const headRes = head && head.agent ? head.agent.result : null;
  A.propCoffeeMachine(44, A.COUNTER_Y + 2, t, headSt === 'coffee', fx);
  for (const [st, x] of Object.entries(COUNTER_PROPS)) A.PROPS[st](x, A.COUNTER_Y + 2, t, headSt === st, headRes, nowMs, fx);

  // depth-sorted things
  const items = [];
  items.push({ y: ROCKET_PAD.y, draw: () => A.propRocket(ROCKET_PAD.x, ROCKET_PAD.y, t, headSt === 'rocket', headRes, nowMs, fx) });
  items.push({ y: BIN.y, draw: () => A.propRecycleBin(BIN.x, BIN.y, t, headSt === 'recycle', fx) });
  items.push({ y: 113, draw: () => A.drawDesk(192, 118, t, headSt === 'console' || headSt === 'summon') });
  SLOTS.forEach((s, i) => {
    const occ = researchers.find((a) => a.slot === i && a.mode === 'work');
    items.push({ y: s.y + 0.5, draw: () => { A.drawBench(s.x, s.y, i % 2); if (occ) drawBenchProp(occ, s, t, nowMs); } });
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
  else if (st === 'console' || st === 'waiting') A.propComputer(px, py, t, false);
  if (st === 'recycle') A.propRecycleBin(px, py, t, true, fx);
}

function poseFor(a) {
  if (a.walking) return 'walk';
  const st = a.shown;
  if (st === 'waiting') return 'raise';
  if (st === 'coffee') return a.head ? (a.face === 'back' ? 'work' : 'sip') : 'sip';
  if (st === 'recycle') return 'sweep';
  if (st === 'rocket' || st === 'summon') return 'point';
  if (st === 'console') return a.head ? 'stand' : 'work';
  return 'work';
}

function drawActor(a, t) {
  const pose = poseFor(a);
  const face = a.walking ? 'front' : a.head ? (a.face || 'front') : 'front';
  A.drawPerson(a.x, a.y, { t, pose: face === 'back' && pose === 'sip' ? 'work' : pose, facing: face, coat: a.coat, skin: a.skin, hair: a.hair, head: a.head, alpha: a.alpha ?? 1, phase: a.phase });
  if (!a.walking && a.shown === 'coffee' && Math.random() < 0.03) fx.spawn('steam', a.x + 2, a.y - 19, {});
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

  if (state.overflow) { c.font = font(fs); c.fillStyle = PAL.amber; c.fillText(`+${state.overflow} ${T.more}`, DOOR.x * k, 18 * k); }

  const sid = focusId();
  if (!sid) {
    c.font = font(Math.round(k * 4.5));
    c.fillStyle = '#c7cfe8';
    c.fillText(T.empty, 192 * k, 140 * k);
    return;
  }

  const names = namesFor(sid);
  for (const a of actors.values()) {
    const ag = a.agent; if (!ag) continue;
    const x = a.x * k; const topY = (a.y - 25) * k;
    // name tag
    const name = a.head ? T.head : (names[ag.id] || ag.label || T.researcher);
    c.font = font(fs, 700);
    const nm = clip(c, name, Math.max(k * 46, fs * 7));
    const nw = c.measureText(nm).width + fs * 0.8;
    c.globalAlpha = a.alpha ?? 1;
    roundRect(c, x - nw / 2, topY - fs * 0.6, nw, fs * 1.2, fs * 0.3, a.head ? 'rgba(62,240,255,0.18)' : hexToRgba(a.coat, 0.22), a.head ? PAL.cyan : a.coat);
    c.fillStyle = '#ffffff'; c.fillText(nm, x, topY);
    if (!a.head && ag.agentType && !a.walking) {
      c.font = font(Math.round(fs * 0.78), 500);
      c.fillStyle = 'rgba(199,207,232,0.8)';
      c.fillText(clip(c, ag.agentType, Math.max(k * 40, fs * 7)), x, (a.y + 15) * k);
    }
    // speech bubble
    if (!a.walking || a.mode === 'work') {
      let text = '';
      const st = a.shown;
      if (a.mode === 'leave') text = '';
      else if (st === 'waiting') text = '! ' + (ag.summary || T.station.waiting);
      else if (st === 'console') text = ag.summary && ag.tool ? `${T.station.console} ${ag.summary}` : '. . .'.slice(0, 1 + (Math.floor(t * 3) % 3) * 2);
      else if (st === 'coffee') text = '';
      else if (T.station[st]) text = `${T.station[st]}${ag.summary ? ' · ' + ag.summary : ''}`;
      if (ag.result && nowMs - ag.result.at < 2500 && ag.result.ok === false) text = `${T.ev.fail}: ${ag.result.station === 'centrifuge' ? T.station.centrifuge : ag.summary || ''}`;
      if (text) {
        c.font = font(fs, 600);
        const tx = clip(c, text, Math.max(k * 70, fs * 10));
        const tw = c.measureText(tx).width + fs;
        const by = topY - fs * 1.75;
        const warn = st === 'waiting' || (ag.result && nowMs - ag.result.at < 2500 && ag.result.ok === false);
        roundRect(c, x - tw / 2, by - fs * 0.7, tw, fs * 1.4, fs * 0.45, warn ? 'rgba(255,194,71,0.95)' : 'rgba(240,244,255,0.93)', null);
        c.beginPath(); c.moveTo(x - fs * 0.3, by + fs * 0.69); c.lineTo(x + fs * 0.3, by + fs * 0.69); c.lineTo(x, by + fs * 1.05); c.fill();
        c.fillStyle = warn ? '#2a1600' : '#141a30'; c.fillText(tx, x, by);
      }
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

// ------------------------------------------------------------ panel
const $ = (id) => document.getElementById(id);
let lastPanel = 0;
function renderPanel(force) {
  const t = Date.now();
  if (!force && t - lastPanel < 250) return;
  lastPanel = t;
  document.documentElement.lang = lang;
  $('title').textContent = T.title;
  $('subtitle').textContent = T.subtitle;
  $('lang').textContent = T.lang;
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
    if (f.type === 'tool_start') what = `${T.station[f.station] || f.station}${f.summary ? ' · ' + f.summary : ''}`;
    else if (f.type === 'tool_end') { what = `${T.ev.fail} · ${f.summary || f.tool}`; li.className = 'bad'; }
    else if (f.type === 'wait') { what = `${T.ev.wait}${f.summary ? ' · ' + f.summary : ''}`; li.className = 'warn'; }
    else what = T.ev[f.type] || f.type;
    li.innerHTML = `<time>${fmtClock(f.ts)}</time> <b>${esc(who)}</b> ${esc(what)}`;
    feed.appendChild(li);
  }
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

$('lang').addEventListener('click', () => { lang = lang === 'th' ? 'en' : 'th'; T = I18N[lang]; localStorage.setItem('agentlab.lang', lang); renderPanel(true); });
$('session').addEventListener('change', (e) => { focusChoice = e.target.value; actors.clear(); renderPanel(true); });

resize();
connect();
requestAnimationFrame(frame);
window.__agentLab = { get state() { return state; }, actors };
