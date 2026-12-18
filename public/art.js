// Original pixel art for Agent Lab, drawn with plain rectangles on a low-res canvas.
// Everything here is procedural: no external sprites or assets.

export const W = 384;
export const H = 216;
export const FLOOR_Y = 64;

export const PAL = {
  wall: '#121829', wallPanel: '#161e33', wallLine: '#0c1120', trim: '#232d4d',
  floorA: '#19203a', floorB: '#1c2442', floorLine: '#141a30',
  counter: '#2b3557', counterTop: '#3a4670', counterEdge: '#1a2140',
  metal: '#8b95b9', metalD: '#555f85', metalL: '#c7cfe8', dark: '#0b0f1c',
  cyan: '#3ef0ff', magenta: '#ff4fd8', lime: '#7dff6a', amber: '#ffc247', red: '#ff5468', violet: '#9b7bff',
  coat: '#eef2ff', coatS: '#b9c2e0', pants: '#2a3050', shoe: '#141826',
  wood: '#7a4d2b', woodD: '#5a361d', paper: '#f4f1e6',
};

export const SKINS = ['#f2c9a3', '#dca67d', '#b57b52', '#8b5a3a'];
export const HAIRS = ['#2a1f1a', '#5a3a22', '#c9a26b', '#1d2433', '#8f3b2e', '#d8d8e0', '#3b2a5a'];
export const COATS = ['#7fd6ff', '#ff9bd9', '#a4f59a', '#ffd479', '#b7a3ff', '#ff9f80', '#7ff0d0', '#f0f07f'];

let ctx = null;
export function setCtx(c) { ctx = c; }
export function r(x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); }
function px(x, y, c) { r(x, y, 1, 1, c); }
function glow(x, y, rad, color, a = 0.25) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
  g.addColorStop(0, hexA(color, a)); g.addColorStop(1, hexA(color, 0));
  ctx.fillStyle = g; ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
}
export function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function hash(str) {
  let h = 2166136261;
  for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// ---------------------------------------------------------------- room

export function drawRoom(t, info) {
  // wall
  r(0, 0, W, FLOOR_Y, PAL.wall);
  for (let x = 0; x < W; x += 32) { r(x, 0, 1, FLOOR_Y, PAL.wallLine); r(x + 1, 0, 30, FLOOR_Y, PAL.wallPanel); r(x + 2, 2, 28, FLOOR_Y - 6, PAL.wall); }
  r(0, FLOOR_Y - 4, W, 4, PAL.trim);
  // neon strip
  const flick = 0.85 + 0.15 * Math.sin(t * 7) * (Math.sin(t * 0.7) > 0.95 ? 1 : 0.1);
  ctx.globalAlpha = flick; r(0, 3, W, 1, PAL.cyan); ctx.globalAlpha = 1;
  glow(W / 2, 3, 120, PAL.cyan, 0.08);
  // floor
  for (let y = FLOOR_Y; y < H; y += 12) for (let x = 0; x < W; x += 12) {
    r(x, y, 12, 12, ((x + y) / 12) % 2 ? PAL.floorA : PAL.floorB);
  }
  for (let y = FLOOR_Y; y < H; y += 12) r(0, y, W, 1, PAL.floorLine);
  // floor glow pools
  glow(192, 120, 70, PAL.cyan, 0.07);
  glow(348, 96, 40, PAL.magenta, 0.06);

  drawDoor(t, info.doorOpen || 0);
  drawShelves(t, 40, 14); drawShelves(t, 258, 14);
  drawMonitor(t, info);
  drawWindow(t, 100, 10);
  drawPoster(320, 14);
}

function drawDoor(t, open) {
  const x = 6, y = 24;
  r(x - 2, y - 2, 26, FLOOR_Y - y + 2, PAL.trim);
  r(x, y, 22, FLOOR_Y - y, '#05070d');
  const o = Math.round(open * 10);
  r(x, y, 11 - o, FLOOR_Y - y, '#2c3a63'); r(x + 11 + o, y, 11 - o, FLOOR_Y - y, '#2c3a63');
  r(x + 10 - o, y + 16, 1, 6, PAL.metal); r(x + 11 + o, y + 16, 1, 6, PAL.metal);
  // exit sign
  r(x + 4, y - 8, 14, 5, '#0b3a1f'); r(x + 5, y - 7, 12, 3, PAL.lime);
  glow(x + 11, y - 6, 14, PAL.lime, 0.12);
}

function drawShelves(t, x, y) {
  for (let row = 0; row < 2; row++) {
    const sy = y + row * 18;
    r(x, sy + 12, 56, 2, PAL.metalD); r(x, sy + 14, 56, 1, PAL.dark);
    for (let i = 0; i < 6; i++) {
      const c = [PAL.cyan, PAL.magenta, PAL.lime, PAL.amber, PAL.violet, PAL.red][(i + row * 2) % 6];
      const jx = x + 3 + i * 9, h = 6 + ((i * 7 + row * 3) % 5);
      r(jx, sy + 12 - h, 6, h, '#1f2a44'); r(jx + 1, sy + 12 - h + 2, 4, h - 2, hexA(c, 0.75));
      r(jx + 1, sy + 12 - h - 1, 4, 1, PAL.metalL);
      if ((Math.floor(t * 2 + i + row) % 9) === 0) px(jx + 2, sy + 12 - h + 3, '#ffffff');
    }
  }
}

function drawWindow(t, x, y) {
  // small round porthole with stars
  r(x, y, 20, 20, PAL.trim); r(x + 2, y + 2, 16, 16, '#070b1a');
  for (let i = 0; i < 6; i++) { const sx = x + 3 + ((i * 37 + Math.floor(t * 2)) % 14); const sy = y + 3 + ((i * 53) % 14); px(sx, sy, i % 2 ? '#9fb3ff' : '#ffffff'); }
  r(x + 9, y + 2, 2, 16, PAL.trim); r(x + 2, y + 9, 16, 2, PAL.trim);
}

// Big wall monitor: CRT-style screen. The status-line text is drawn crisp by the app on top
// of MONITOR.text; this draws the glass, scanlines, a heartbeat strip and per-agent bars.
export const MONITOR = { x: 138, y: 5, w: 108, h: 44, text: { x: 141, y: 7, w: 102, h: 33 } };
function drawMonitor(t, info) {
  const { x, y, w, h } = MONITOR;
  r(x - 2, y - 2, w + 4, h + 4, PAL.metalD); r(x - 1, y - 1, w + 2, h + 2, '#1a2236');
  r(x, y, w, h, '#03140c');
  for (let yy = y; yy < y + h; yy += 2) r(x, yy, w, 1, 'rgba(0,0,0,0.25)'); // scanlines
  glow(x + w / 2, y + h / 2, 70, PAL.lime, 0.06);
  // heartbeat strip at the bottom
  const base = y + h - 5;
  r(x, base - 5, w, 1, '#0b3a20');
  const act = info.activity || 0;
  for (let i = 0; i < w - 40; i++) {
    const p = (i + t * 30) % 40;
    const amp = act > 0 ? (p > 18 && p < 22 ? (p - 20) * -1.5 : 0) : 0;
    px(x + 2 + i, Math.round(base + amp), i > w - 50 ? '#d8ffe0' : PAL.lime);
  }
  const bars = info.bars || [];
  for (let i = 0; i < Math.min(bars.length, 9); i++) {
    const bh = Math.max(1, Math.round(bars[i].level * 4 * (0.7 + 0.3 * Math.sin(t * 6 + i))));
    r(x + w - 36 + i * 4, y + h - 1 - bh, 3, bh, bars[i].color);
  }
}

// ---------------------------------------------------------------- furniture

export const COUNTER_Y = 66; // top of the back counter

export function drawCounter(x0, x1) {
  r(x0, COUNTER_Y, x1 - x0, 4, PAL.counterTop);
  r(x0, COUNTER_Y + 4, x1 - x0, 12, PAL.counter);
  r(x0, COUNTER_Y + 16, x1 - x0, 2, PAL.counterEdge);
  for (let x = x0 + 4; x < x1 - 6; x += 18) r(x, COUNTER_Y + 7, 12, 1, PAL.counterEdge);
}

export function drawBench(x, y, tone = 0) {
  // y = stand line of the person behind it; table top in front of their legs
  const top = y - 6;
  r(x - 20, top, 40, 3, PAL.counterTop);
  r(x - 20, top + 3, 40, 7, tone ? '#26304f' : PAL.counter);
  r(x - 20, top + 10, 40, 1, PAL.counterEdge);
  r(x - 18, top + 11, 2, 5, PAL.metalD); r(x + 16, top + 11, 2, 5, PAL.metalD);
  r(x - 6, top + 5, 12, 2, PAL.counterEdge);
}

export function drawDesk(x, y, t, active, fx) {
  // central chemistry lab bench of the lab head (replaces the old computer console)
  const top = y - 6;
  r(x - 30, top, 60, 3, '#2f3d36');            // dark epoxy worktop
  r(x - 30, top, 60, 1, '#4c6358');
  r(x - 30, top + 3, 60, 10, '#26302c');
  r(x - 30, top + 13, 60, 1, PAL.counterEdge);
  for (let i = 0; i < 3; i++) { r(x - 26 + i * 19, top + 5, 15, 6, '#1d2522'); r(x - 20 + i * 19, top + 7, 3, 1, PAL.metal); } // drawers
  // test-tube rack (left)
  r(x - 28, top - 2, 14, 2, PAL.wood);
  const tubeCols = [PAL.magenta, PAL.cyan, PAL.lime, PAL.amber, PAL.violet];
  for (let i = 0; i < 5; i++) {
    const lv = active ? 2 + Math.round((Math.sin(t * 3 + i) + 1) * 1.5) : 3;
    r(x - 27 + i * 3, top - 9, 2, 7, '#a9c4dd');
    r(x - 27 + i * 3, top - 2 - lv, 2, lv, tubeCols[i]);
  }
  // beaker (centre-left) with shifting colour while mixing
  const hue = active ? [PAL.cyan, PAL.lime, PAL.magenta, PAL.amber][Math.floor(t * 1.5) % 4] : PAL.cyan;
  r(x - 11, top - 9, 7, 9, '#a9c4dd'); r(x - 10, top - 5, 5, 4, hue); r(x - 12, top - 9, 1, 1, '#a9c4dd');
  // Bunsen burner + Erlenmeyer flask on a tripod (right)
  r(x + 8, top - 2, 6, 2, PAL.metalD); r(x + 10, top - 6, 2, 4, PAL.metal);
  if (active) {
    const f = Math.floor(t * 12) % 2;
    r(x + 10, top - 8 - f, 2, 2 + f, '#5fa8ff'); px(x + 10, top - 9 - f, PAL.amber);
    glow(x + 11, top - 9, 9, '#5fa8ff', 0.35);
  }
  r(x + 6, top - 10, 10, 1, PAL.metalD); r(x + 6, top - 10, 1, 8, PAL.metalD); r(x + 15, top - 10, 1, 8, PAL.metalD);
  const fl = active ? PAL.lime : '#4f9a5a';
  r(x + 10, top - 17, 2, 3, '#a9c4dd');
  [[-1, 4], [-2, 6], [-3, 8], [-3, 8]].forEach(([dx, w], i) => r(x + 11 + dx, top - 14 + i, w, 1, i ? fl : '#a9c4dd'));
  // round flask (far right)
  r(x + 20, top - 7, 6, 6, '#a9c4dd'); r(x + 21, top - 5, 4, 3, active ? PAL.magenta : '#8a3d7a'); r(x + 22, top - 10, 2, 3, '#a9c4dd');
  if (active) {
    glow(x - 7, top - 5, 10, hue, 0.3);
    if (fx && Math.random() < 0.3) fx.spawn('bubble', x - 8 + Math.random() * 3, top - 9, { color: hue });
    if (fx && Math.random() < 0.2) fx.spawn('bubble', x + 11, top - 17, { color: fl });
    if (fx && Math.random() < 0.06) fx.spawn('steam', x + 23, top - 11, {});
  }
}

/** Small periodic-table poster on the back wall. */
export function drawPoster(x, y) {
  r(x - 1, y - 1, 24, 18, PAL.trim); r(x, y, 22, 16, '#e9e4d4');
  const cols = ['#ff9f80', '#ffd479', '#a4f59a', '#7fd6ff', '#b7a3ff', '#ff9bd9'];
  for (let row = 0; row < 4; row++) for (let c = 0; c < 9; c++) {
    if (row === 0 && c > 0 && c < 8) continue;
    if (row === 1 && c > 1 && c < 6) continue;
    r(x + 2 + c * 2, y + 3 + row * 3, 1, 2, cols[(c + row) % cols.length]);
  }
  r(x + 2, y + 1, 10, 1, '#555');
}

// ---------------------------------------------------------------- props
// (x, y) = centre of the surface the prop stands on

export function propMicroscope(x, y, t, active) {
  r(x - 4, y - 2, 9, 2, PAL.metalD);
  r(x + 2, y - 10, 2, 8, PAL.metal);
  r(x - 3, y - 5, 7, 1, PAL.metalD);
  r(x - 1, y - 13, 3, 5, PAL.metalL); r(x - 1, y - 14, 3, 1, PAL.dark);
  r(x - 1, y - 8, 3, 2, PAL.metal);
  const on = active && Math.floor(t * 4) % 2 === 0;
  px(x, y - 6, on ? PAL.cyan : PAL.metalD);
  if (active) glow(x, y - 5, 6, PAL.cyan, 0.35);
}

export function propComputer(x, y, t, active) {
  r(x - 7, y - 11, 14, 9, PAL.dark); r(x - 6, y - 10, 12, 7, active ? '#0b2a33' : '#101828');
  if (active) for (let i = 0; i < 3; i++) {
    const w = 3 + ((Math.floor(t * 10) + i * 4) % 8);
    r(x - 5, y - 9 + i * 2, w, 1, i === 2 ? PAL.lime : PAL.cyan);
  }
  r(x - 8, y - 2, 16, 2, PAL.metal); r(x - 8, y - 1, 16, 1, PAL.metalD);
  if (active) glow(x, y - 7, 9, PAL.cyan, 0.25);
}

export function propFlask(x, y, t, active, fx) {
  const liquid = PAL.lime;
  r(x - 1, y - 14, 3, 4, '#a9c4dd'); r(x - 2, y - 15, 5, 1, PAL.metalL);
  const rows = [[-2, 3], [-3, 5], [-4, 7], [-4, 7], [-5, 9], [-5, 9]];
  rows.forEach(([dx, w], i) => r(x + dx, y - 10 + i, w, 1, i < 1 ? '#a9c4dd' : liquid));
  r(x - 5, y - 4, 9, 1, '#a9c4dd');
  if (active) {
    // burner
    r(x - 2, y - 3, 5, 3, PAL.metalD);
    const f = Math.floor(t * 12) % 2;
    r(x - 1, y - 4 - f, 3, 1, PAL.amber);
    glow(x, y - 8, 10, liquid, 0.3);
    if (fx && Math.random() < 0.25) fx.spawn('bubble', x + (Math.random() * 6 - 3), y - 10, { color: liquid });
  } else r(x - 3, y - 3, 7, 3, PAL.metalD);
}

export function propCentrifuge(x, y, t, active, result, now, fx) {
  r(x - 7, y - 8, 14, 8, PAL.metalD); r(x - 6, y - 7, 12, 6, PAL.metal);
  r(x - 5, y - 11, 10, 3, PAL.metalL);
  const spin = active ? t * 18 : 0;
  for (let i = 0; i < 4; i++) {
    const a = spin + (i * Math.PI) / 2;
    px(x + Math.round(Math.cos(a) * 3), y - 4 + Math.round(Math.sin(a) * 2), PAL.dark);
  }
  let light = '#3a2a10';
  const age = result ? now - result.at : Infinity;
  if (result && age < 3500) {
    if (result.ok) { light = PAL.lime; glow(x + 5, y - 10, 10, PAL.lime, 0.4); }
    else { light = PAL.red; if (fx && Math.random() < 0.5) fx.spawn('smoke', x + (Math.random() * 8 - 4), y - 10, { dark: true }); }
  } else if (active) light = Math.floor(t * 6) % 2 ? PAL.amber : '#6a4a10';
  r(x + 4, y - 12, 2, 1, light);
  if (active) { r(x - 8 + (Math.floor(t * 30) % 2), y - 8, 1, 8, PAL.metalD); }
}

export function propAntenna(x, y, t, active) {
  r(x - 1, y - 8, 2, 8, PAL.metalD);
  // dish
  r(x - 5, y - 13, 10, 2, PAL.metalL); r(x - 4, y - 11, 8, 2, PAL.metal); r(x - 3, y - 15, 6, 2, PAL.metal);
  r(x, y - 18, 1, 4, PAL.metalL); px(x, y - 19, PAL.red);
  if (active) {
    for (let i = 0; i < 3; i++) {
      const p = ((t * 1.4 + i / 3) % 1);
      const rad = 3 + p * 12;
      ctx.strokeStyle = hexA(PAL.cyan, 1 - p);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(x + 0.5, y - 19, rad, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
    }
  }
}

export function propRocket(x, y, t, active, result, now, fx) {
  r(x - 6, y - 2, 12, 2, PAL.metalD); // pad
  const age = result && result.station === 'rocket' ? now - result.at : Infinity;
  let ry = 0; let tilt = 0;
  if (age < 3500 && result.ok) ry = Math.min(200, (age / 1000) ** 2 * 45);
  else if (age < 3500 && !result.ok) tilt = 2;
  else if (active) ry = (Math.floor(t * 20) % 2) * 0.5;
  const bx = x - 2 + tilt, by = y - 14 - ry;
  if (by < -30) return;
  r(bx, by + 2, 4, 9, PAL.coat); r(bx + 1, by, 2, 2, PAL.red); r(bx, by + 1, 4, 1, PAL.red);
  px(bx + 1, by + 4, PAL.cyan); px(bx + 2, by + 4, PAL.cyan);
  r(bx - 1, by + 9, 1, 3, PAL.red); r(bx + 4, by + 9, 1, 3, PAL.red);
  if (age < 3500 && result.ok) {
    const f = Math.floor(t * 20) % 2;
    r(bx + 1, by + 11, 2, 2 + f * 2, PAL.amber); px(bx + 1, by + 13 + f, PAL.red);
    glow(bx + 2, by + 13, 10, PAL.amber, 0.45);
    if (fx) { fx.spawn('spark', bx + 2, by + 13); if (Math.random() < 0.5) fx.spawn('smoke', bx + 2, by + 14, {}); }
  } else if (age < 3500 && fx && Math.random() < 0.4) fx.spawn('smoke', bx + 2, by + 8, { dark: true });
  else if (active && fx && Math.random() < 0.15) fx.spawn('steam', bx + 2, by + 12, {});
}

// Pneumatic document tube (MCP tools). (x, y) = centre of the surface, h = tube height.
// active: a document capsule is loaded and whooshes up; result ok: a capsule drops back
// down with a green light; result failed: the capsule is stuck half-way, red light.
export function propTube(x, y, t, active, res, now, fx, h = 26, mail = null) {
  const top = y - 8 - h;
  // tube (glass) + rings
  r(x - 3, top, 6, h, hexA(PAL.cyan, 0.12));
  r(x - 3, top, 1, h, hexA(PAL.cyan, 0.55)); r(x + 2, top, 1, h, hexA(PAL.cyan, 0.35));
  for (let yy = top + 6; yy < y - 9; yy += 10) r(x - 4, yy, 8, 1, PAL.metalD);
  r(x - 4, top, 8, 2, PAL.metal);
  // receiver box
  r(x - 6, y - 9, 12, 9, PAL.metalD); r(x - 5, y - 8, 10, 7, PAL.metal);
  r(x - 4, y - 5, 8, 3, PAL.dark);
  const age = res && res.station === 'tube' ? now - res.at : Infinity;
  const capsule = (cy, doc = false) => {
    r(x - 1, cy - 5, 3, 5, '#d9a441'); r(x - 1, cy - 5, 3, 1, '#8a6420'); r(x - 1, cy - 1, 3, 1, '#8a6420');
    if (doc) px(x, cy - 6, PAL.paper);
  };
  let light = '#4a3a12';
  if (mail) { drawMailCapsule(x, y, t, top, mail, fx); return; }
  if (age < 2600 && res.ok) {
    // reply arrives: capsule falls and bounces into the receiver
    const p = Math.min(1, age / 600);
    const cy = top + 6 + (y - 3 - (top + 6)) * p * p;
    capsule(cy - (p === 1 ? Math.abs(Math.sin(age / 90)) * Math.max(0, 2 - age / 400) : 0));
    light = PAL.lime; glow(x + 4, y - 7, 8, PAL.lime, 0.4);
  } else if (age < 2600) {
    // stuck half-way
    const shake = Math.floor(t * 20) % 2;
    capsule(top + h / 2 + shake);
    light = Math.floor(t * 6) % 2 ? PAL.red : '#5a1020';
    glow(x, top + h / 2, 8, PAL.red, 0.35);
    if (fx && Math.random() < 0.15) fx.spawn('smoke', x, top + h / 2 - 3, { dark: true });
  } else if (active) {
    const p = (t / 1.2) % 1;
    if (p < 0.35) capsule(y - 3 + Math.round((0.35 - p) * 4), true);
    else {
      const q = (p - 0.35) / 0.65;
      const cy = y - 3 - (y - 3 - top) * q * q;
      capsule(cy, true);
      for (let i = 1; i <= 3; i++) r(x - 1, cy + i * 3, 3, 1, hexA(PAL.cyan, 0.5 - i * 0.12));
    }
    light = Math.floor(t * 5) % 2 ? PAL.amber : '#6a4a10';
    glow(x, top + 4, 8, PAL.cyan, 0.25);
  } else capsule(y - 3);
  r(x + 3, y - 8, 2, 1, light);
}

// A message from the owner arriving through the tube: a bigger capsule with a source icon.
// mail = { age (ms since it arrived), source: 'telegram' | 'terminal' | 'channel', opened }
function drawMailCapsule(x, y, t, top, mail, fx) {
  const big = (cy) => {
    r(x - 2, cy - 7, 5, 7, '#e3b04b'); r(x - 2, cy - 7, 5, 1, '#8a6420'); r(x - 2, cy - 1, 5, 1, '#8a6420');
    sourceIcon(x - 1, cy - 5, mail.source);
  };
  let light;
  if (mail.age < 900) {
    const p = mail.age / 900;
    big(top + 8 + (y - 2 - (top + 8)) * p * p);
    for (let i = 1; i <= 3; i++) r(x - 1, top + 8 + (y - 2 - (top + 8)) * p * p - 7 - i * 3, 3, 1, hexA(PAL.cyan, 0.5 - i * 0.12));
    light = PAL.cyan;
  } else if (!mail.opened) {
    big(y - 2 - (mail.age < 1300 ? Math.round(Math.abs(Math.sin(mail.age / 70)) * 2) : 0));
    light = Math.floor(t * 4) % 2 ? PAL.cyan : '#0e3a44';
    if (mail.age < 1600) { glow(x, y - 6, 14, PAL.cyan, 0.45); if (fx && Math.random() < 0.4) fx.spawn('spark', x + (Math.random() * 8 - 4), y - 10); }
  } else {
    // opened: two empty halves in the tray
    r(x - 4, y - 3, 3, 2, '#e3b04b'); r(x + 2, y - 3, 3, 2, '#e3b04b');
    light = PAL.lime;
  }
  r(x + 3, y - 8, 2, 1, light);
}

/** 3x3 source icon: Telegram paper plane, terminal prompt, or a generic channel dot. */
export function sourceIcon(x, y, source) {
  if (source === 'telegram') {
    px(x, y + 1, '#5fc8ff'); px(x + 1, y + 1, '#ffffff'); px(x + 2, y, '#ffffff'); px(x + 2, y + 1, '#5fc8ff'); px(x + 1, y + 2, '#5fc8ff');
  } else if (source === 'terminal') {
    r(x, y, 3, 3, PAL.dark); px(x, y, PAL.lime); px(x + 1, y + 1, PAL.lime); px(x, y + 2, PAL.lime);
  } else {
    r(x, y, 3, 3, PAL.violet); px(x + 1, y + 1, '#ffffff');
  }
}

function line(x0, y0, x1, y1, c, w = 1) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= n; i++) r(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, w, w, c);
}

export function propCoffeeMachine(x, y, t, active, fx) {
  r(x - 6, y - 16, 12, 16, '#3b2c2c'); r(x - 5, y - 15, 10, 4, '#1a1414');
  px(x - 3, y - 13, PAL.red); px(x + 2, y - 13, PAL.lime);
  r(x - 2, y - 8, 4, 2, PAL.metalD);
  r(x - 2, y - 4, 4, 4, PAL.paper);
  if (active && fx && Math.random() < 0.1) fx.spawn('steam', x, y - 6, {});
}

export function propRecycleBin(x, y, t, active, fx) {
  r(x - 6, y - 12, 12, 12, '#1d4a35'); r(x - 7, y - 13, 14, 2, '#2a6a4a');
  // arrows
  const a = active ? t * 4 : 0;
  for (let i = 0; i < 3; i++) {
    const an = a + (i * Math.PI * 2) / 3;
    r(x + Math.round(Math.cos(an) * 3) - 1, y - 7 + Math.round(Math.sin(an) * 3) - 1, 2, 2, PAL.lime);
  }
  if (active) { glow(x, y - 7, 10, PAL.lime, 0.25); if (fx && Math.random() < 0.2) fx.spawn('paper', x - 20 + Math.random() * 10, y - 4, { tx: x }); }
}

export function propMug(x, y, fx) {
  r(x, y, 3, 3, PAL.paper); px(x + 3, y + 1, PAL.paper);
  if (fx && Math.random() < 0.04) fx.spawn('steam', x + 1, y - 1, {});
}

// Coffee corner: rug + sofa (drawn behind the sitters) and a low table (drawn in front).
export function drawLoungeBack(x, y, t) {
  // rug
  r(x - 30, y - 6, 60, 18, '#2a1d3d'); r(x - 28, y - 4, 56, 14, '#33244b');
  for (let i = 0; i < 6; i++) px(x - 24 + i * 10, y + 4, hexA(PAL.magenta, 0.5));
  glow(x, y - 10, 34, PAL.amber, 0.08);
  // sofa backrest + cushions + arms
  r(x - 24, y - 20, 48, 11, '#5b2f73'); r(x - 24, y - 20, 48, 2, '#7a4597');
  for (let i = 0; i < 3; i++) r(x - 22 + i * 15, y - 18, 13, 8, '#663683');
  r(x - 24, y - 9, 48, 4, '#7a4597');
  r(x - 24, y - 5, 48, 3, '#40204f');
  r(x - 28, y - 14, 5, 12, '#4d2763'); r(x + 23, y - 14, 5, 12, '#4d2763');
  r(x - 28, y - 14, 5, 2, '#7a4597'); r(x + 23, y - 14, 5, 2, '#7a4597');
  // small neon cup sign on the backrest
  const on = 0.7 + 0.3 * Math.sin(t * 3);
  ctx.globalAlpha = on;
  r(x - 3, y - 26, 6, 4, PAL.amber); r(x + 3, y - 25, 1, 2, PAL.amber); r(x - 2, y - 28, 1, 1, PAL.amber); r(x + 1, y - 29, 1, 1, PAL.amber);
  ctx.globalAlpha = 1;
  glow(x, y - 25, 10, PAL.amber, 0.25);
}

export function drawLoungeFront(x, y, t, fx) {
  r(x - 10, y + 4, 20, 3, PAL.wood); r(x - 9, y + 7, 2, 3, PAL.woodD); r(x + 7, y + 7, 2, 3, PAL.woodD);
  r(x - 6, y + 1, 3, 3, PAL.paper); r(x + 3, y + 1, 3, 3, PAL.paper); px(x + 6, y + 2, PAL.paper);
  if (fx && Math.random() < 0.05) fx.spawn('steam', x - 5, y, {});
  // plant
  r(x + 30, y - 4, 6, 6, PAL.woodD);
  for (let i = 0; i < 5; i++) r(x + 29 + i * 2, y - 10 + (i % 2) * 2, 2, 6 - (i % 2) * 2, i % 2 ? '#3f9b4c' : '#5cc56a');
}

export function propPortal(x, y, t) {
  for (let i = 0; i < 6; i++) {
    const a = t * 4 + i;
    px(x + Math.round(Math.cos(a) * 6), y + Math.round(Math.sin(a) * 9), i % 2 ? PAL.magenta : PAL.violet);
  }
  glow(x, y, 14, PAL.magenta, 0.3);
}

export const PROPS = {
  microscope: (x, y, t, a) => propMicroscope(x, y, t, a),
  computer: (x, y, t, a) => propComputer(x, y, t, a),
  flask: (x, y, t, a, res, now, fx) => propFlask(x, y, t, a, fx),
  centrifuge: (x, y, t, a, res, now, fx) => propCentrifuge(x, y, t, a, res && res.station === 'centrifuge' ? res : null, now, fx),
  antenna: (x, y, t, a) => propAntenna(x, y, t, a),
  rocket: (x, y, t, a, res, now, fx) => propRocket(x, y, t, a, res, now, fx),
  tube: (x, y, t, a, res, now, fx, h, mail) => propTube(x, y, t, a, res, now, fx, h, mail),
};

// ---------------------------------------------------------------- people
// (x, y) = feet centre. pose: stand | walk | work | raise | sip | sweep | point
export function drawPerson(x, y, o) {
  const { t = 0, facing = 'front', coat = PAL.coat, skin = SKINS[0], hair = HAIRS[0], head = false, alpha = 1, phase = 0, clipboard = false } = o;
  let { pose = 'stand' } = o;
  x = Math.round(x); y = Math.round(y);
  ctx.globalAlpha = alpha;
  if (pose === 'sit') {
    // seated: shins in front of the seat, body raised onto the cushion
    r(x - 3, y - 5, 2, 4, PAL.pants); r(x + 1, y - 5, 2, 4, PAL.pants);
    r(x - 4, y - 1, 3, 1, PAL.shoe); r(x + 1, y - 1, 3, 1, PAL.shoe);
    r(x - 4, y - 8, 9, 3, PAL.pants); // thighs
    y -= 4;
    pose = 'sip';
  } else {
    // shadow
    ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(x - 5, y - 1, 11, 2);
    // legs
    const step = pose === 'walk' ? Math.round(Math.sin(phase) * 1.5) : 0;
    r(x - 3, y - 6, 2, 5 + step, PAL.pants); r(x + 1, y - 6, 2, 5 - step, PAL.pants);
    r(x - 3, y - 1 + step, 3, 1, PAL.shoe); r(x + 1, y - 1 - step, 3, 1, PAL.shoe);
  }
  // coat
  const coatS = shade(coat);
  r(x - 4, y - 14, 9, 9, coat);
  r(x - 4, y - 6, 3, 1, coat); r(x + 2, y - 6, 3, 1, coat);
  r(x - 4, y - 14, 1, 9, coatS); r(x + 4, y - 14, 1, 9, coatS);
  if (facing === 'front') {
    r(x, y - 13, 1, 8, coatS); // opening
    r(x - 1, y - 14, 3, 2, head ? '#3a4a7a' : PAL.pants); // collar / shirt
    if (head) px(x, y - 12, PAL.red); // tie
    r(x - 3, y - 11, 2, 1, coatS); // pocket
    if (head) { px(x - 3, y - 12, PAL.cyan); }
  }
  // arms
  const bob = pose === 'work' ? Math.round(Math.sin(t * 14 + phase) * 1) : 0;
  const swing = pose === 'walk' ? Math.round(Math.sin(phase) * 1) : 0;
  if (pose === 'raise') {
    r(x - 6, y - 13, 2, 6, coatS); r(x - 6, y - 7, 2, 1, skin);
    r(x + 5, y - 21, 2, 8, coatS); r(x + 5, y - 23, 2, 2, skin);
  } else if (pose === 'sip') {
    r(x - 6, y - 13, 2, 6, coatS); r(x - 6, y - 7, 2, 1, skin);
    r(x + 4, y - 13, 2, 3, coatS); r(x + 2, y - 15, 3, 2, coatS); r(x + 1, y - 16, 2, 1, skin);
    r(x + 1, y - 18, 3, 3, PAL.paper);
  } else if (pose === 'work') {
    r(x - 6, y - 13, 2, 4, coatS); r(x - 5, y - 9 + bob, 2, 2, skin);
    r(x + 5, y - 13, 2, 4, coatS); r(x + 4, y - 9 - bob, 2, 2, skin);
  } else if (pose === 'sweep') {
    const s = Math.round(Math.sin(t * 8) * 2);
    r(x - 6, y - 13, 2, 5, coatS); r(x + 5, y - 13, 2, 5, coatS);
    line(x + 6, y - 10, x + 8 + s, y, PAL.wood, 1); r(x + 6 + s, y - 1, 5, 2, PAL.amber);
  } else if (pose === 'read') {
    // holding an opened scroll in front of the chest
    r(x - 6, y - 13, 2, 4, coatS); r(x + 5, y - 13, 2, 4, coatS);
    r(x - 5, y - 11, 11, 6, PAL.paper); r(x - 6, y - 11, 1, 6, '#c9b98a'); r(x + 6, y - 11, 1, 6, '#c9b98a');
    for (let i = 0; i < 3; i++) r(x - 3, y - 10 + i * 2, 4 + ((i * 3) % 4), 1, '#8a8a99');
    r(x - 5, y - 9, 1, 2, skin); r(x + 5, y - 9, 1, 2, skin);
  } else if (pose === 'point') {
    r(x - 6, y - 13, 2, 6, coatS); r(x - 6, y - 7, 2, 1, skin);
    r(x + 5, y - 13, 4, 2, coatS); r(x + 9, y - 13, 2, 2, skin);
  } else {
    r(x - 6, y - 13 + swing, 2, 6, coatS); r(x - 6, y - 7 + swing, 2, 1, skin);
    r(x + 5, y - 13 - swing, 2, 6, coatS); r(x + 5, y - 7 - swing, 2, 1, skin);
  }
  // clipboard (lab head)
  if ((head || clipboard) && (pose === 'stand' || pose === 'walk' || pose === 'point')) {
    r(x - 8, y - 12, 4, 5, PAL.wood); r(x - 7, y - 11, 2, 3, PAL.paper); px(x - 7, y - 13, PAL.metal);
  }
  // head
  r(x - 3, y - 21, 7, 7, skin);
  if (facing === 'front') {
    r(x - 3, y - 22, 7, 2, hair); r(x - 3, y - 20, 1, 2, hair); r(x + 3, y - 20, 1, 2, hair);
    const blink = Math.floor(t * 1.3 + phase) % 7 === 0 && (t * 1.3 + phase) % 1 < 0.15;
    if (head) {
      r(x - 2, y - 18, 2, 2, PAL.dark); r(x + 1, y - 18, 2, 2, PAL.dark);
      px(x - 2, y - 18, '#9fdcff'); px(x + 1, y - 18, '#9fdcff'); px(x, y - 18, PAL.dark);
    } else if (!blink) { px(x - 1, y - 18, PAL.dark); px(x + 2, y - 18, PAL.dark); }
    else { r(x - 1, y - 18, 1, 1, shade(skin)); r(x + 2, y - 18, 1, 1, shade(skin)); }
    px(x, y - 16, shade(skin));
    // goggles band for researchers
    if (!head) { r(x - 3, y - 20, 7, 1, hexA(PAL.cyan, 0.6)); }
  } else {
    r(x - 3, y - 22, 7, 6, hair);
  }
  ctx.globalAlpha = 1;
}

function shade(hex) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.round(v * 0.75));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

// ---------------------------------------------------------------- particles

export class Particles {
  constructor() { this.list = []; }
  spawn(kind, x, y, o = {}) {
    if (this.list.length > 400) return;
    const p = { kind, x, y, vx: 0, vy: 0, life: 0, max: 1, color: '#fff', size: 1, ...o };
    if (kind === 'bubble') { p.vy = -10 - Math.random() * 8; p.vx = (Math.random() - 0.5) * 3; p.max = 0.9; p.color = o.color || PAL.lime; }
    if (kind === 'smoke') { p.vy = -8 - Math.random() * 6; p.vx = (Math.random() - 0.5) * 6; p.max = 1.6; p.size = 2; p.color = o.dark ? '#151515' : '#9aa3bd'; }
    if (kind === 'steam') { p.vy = -6; p.vx = (Math.random() - 0.5) * 2; p.max = 1.4; p.color = '#c9d2ee'; }
    if (kind === 'spark') { p.vy = 20 + Math.random() * 20; p.vx = (Math.random() - 0.5) * 16; p.max = 0.5; p.color = Math.random() < 0.5 ? PAL.amber : PAL.red; }
    if (kind === 'paper') { p.vy = -14; p.vx = ((o.tx || x) - x) / 0.9; p.max = 0.9; p.color = PAL.paper; p.size = 2; }
    if (kind === 'confetti') { p.vy = -20 - Math.random() * 20; p.vx = (Math.random() - 0.5) * 30; p.max = 1.2; p.color = [PAL.cyan, PAL.magenta, PAL.lime, PAL.amber][Math.floor(Math.random() * 4)]; }
    this.list.push(p);
  }
  step(dt) {
    for (const p of this.list) {
      p.life += dt; p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.kind === 'paper' || p.kind === 'confetti') p.vy += 40 * dt;
      if (p.kind === 'smoke') { p.size = 2 + p.life * 2; }
    }
    this.list = this.list.filter((p) => p.life < p.max);
  }
  draw() {
    for (const p of this.list) {
      const a = 1 - p.life / p.max;
      ctx.globalAlpha = Math.max(0, a * (p.kind === 'smoke' ? 0.8 : 1));
      const s = Math.round(p.size);
      if (p.kind === 'bubble') { ctx.strokeStyle = p.color; ctx.lineWidth = 1; ctx.strokeRect(Math.round(p.x), Math.round(p.y), 2, 2); }
      else r(p.x - s / 2, p.y - s / 2, s, s, p.color);
    }
    ctx.globalAlpha = 1;
  }
}
