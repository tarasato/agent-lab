// Light that means something in a village: the pad of the skyport gathers it while something is pushed or
// deployed and lets it go as a beam into the sky once that has worked, a magic circle opens where a
// sub-agent is called, and a ley-line carries the work to the Datacenter.
// All of it is drawn in world px, so it has the grain of the village around it. `still` = reduced motion.
import type { Ctx2D, Color, FxSink } from './art.js';
import type { Point, Rect } from '/lib/city.mjs';
import type { LinePath } from './node.js';
import type { LineMessage } from './node-art.js';
import { CPAL, hexA } from './city-art.js';

const GOLD = '#ffa53a', PALE = '#fff0c2', DUSK = '#0b0826';
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (u: number) => 1 - (1 - clamp(u)) ** 3;
/** The same number between 0 and 1 for the same `i`, with no pattern in a row of them. */
const scatter = (i: number) => { const v = Math.sin(i * 12.9898 + 4.1) * 43758.5453; return v - Math.floor(v); };

function fill(g: Ctx2D, x: number, y: number, w: number, h: number, c: Color) {
  g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
}
function oval(g: Ctx2D, x: number, y: number, rx: number, ry: number, from = 0, to = Math.PI * 2) {
  g.beginPath(); g.ellipse(x, y, Math.max(0, rx), Math.max(0, ry), 0, from, to);
}
/** A soft pool of colour on the ground, or in the air. */
function pool(g: Ctx2D, x: number, y: number, rx: number, ry: number, c: Color, a: number) {
  if (a <= 0 || rx <= 0) return;
  g.save(); g.translate(x, y); g.scale(1, ry / rx);
  const light = g.createRadialGradient(0, 0, 0, 0, 0, rx);
  light.addColorStop(0, hexA(c, a)); light.addColorStop(0.45, hexA(c, a * 0.5)); light.addColorStop(1, hexA(c, 0));
  g.fillStyle = light; g.fillRect(-rx, -rx, rx * 2, rx * 2);
  g.restore();
}

// ------------------------------------------------------------ shipping

/** A push is often over in no time: its light is gathered for this long at least. */
export const CHARGE_MIN = 1400;
export const BEAM_MS = 3200, BEAM_H = 640;
/** The airship rides up in the beam, and is back on its pad this long after the launch. */
export const LIFT_MS = 850, TRIP_MS = 6000;
const BACK = 4600, LAMPS = 14, FILL_S = 1.8;

/** The H of the skyport: where the light is gathered, and where the beam starts. */
export const padOf = (b: { body: Rect }): Point => ({ x: b.body.x + 6 + (b.body.w - 30) / 2, y: b.body.y + 50 });
/** How full the pad is after `ms`: fast at first, and never quite full. */
export const chargeOf = (ms: number) => 1 - Math.exp(-Math.max(0, ms) / 1000 / FILL_S);

const lampAt = (p: Point, i: number) => { const a = (i / LAMPS) * Math.PI * 2 - Math.PI / 2; return { x: p.x + Math.cos(a) * 30, y: p.y + Math.sin(a) * 13 }; };

/** Below the airship, `ms` after the start: it gets dusky, the lamps round the pad come on one after another, and a ball of light grows on the H. */
export function drawPadCharge(g: Ctx2D, p: Point, ms: number, still: boolean) {
  const t = ms / 1000, level = chargeOf(ms), ball = 5 + (13 + (still ? 0 : 1.5 * Math.sin(t * 13))) * level;
  pool(g, p.x, p.y - 6, 150, 88, DUSK, 0.95 * level); pool(g, p.x, p.y, 84, 46, DUSK, 0.6 * level);
  pool(g, p.x, p.y, 40 + 48 * level, 19 + 24 * level, GOLD, 0.55 + 0.45 * level);
  const full = level > 0.9;
  for (let i = 0; i < LAMPS; i++) {
    const l = lampAt(p, i), on = i < level * LAMPS + 1 && (!full || still || (Math.floor(t * 8) + i) % 3 !== 0);
    if (on) fill(g, l.x - 2, l.y - 2, 5, 4, hexA(GOLD, 0.7));
    fill(g, l.x - 1, l.y - 1, 3, 2, on ? '#ffffff' : '#4a3524');
  }
  for (const [d, c, a] of [[5, GOLD, 0.5], [2, PALE, 0.8], [-1, '#ffffff', 1]] as const) { oval(g, p.x, p.y - ball * 0.35, ball + d, (ball + d) * 0.72); g.fillStyle = hexA(c, a); g.fill(); }
}

/** Over the airship: light is drawn in from all sides and sparks jump to the ball. None of it goes up: the sky is for what has worked. */
export function drawGathering(g: Ctx2D, p: Point, ms: number, still: boolean) {
  const t = ms / 1000, level = chargeOf(ms), y0 = p.y - 6;
  g.save(); g.globalCompositeOperation = 'lighter';
  pool(g, p.x, y0, 26 + 44 * level, 20 + 32 * level, GOLD, 0.25 + 0.4 * level);
  g.restore();
  if (still) return;
  // rings that close in on the pad
  for (let i = 0; i < 3; i++) {
    const k = (t * 1.1 + i / 3) % 1;
    oval(g, p.x, p.y, 96 - 74 * k, 44 - 34 * k); g.lineWidth = 1 + 1.5 * k; g.strokeStyle = hexA(k > 0.5 ? PALE : GOLD, (0.35 + 0.65 * level) * Math.sin(k * Math.PI)); g.stroke();
  }
  const way = t - level * FILL_S / 2; // the fuller the pad, the faster they come: half a round in a second at first, one in the end
  for (let i = 0, n = 16 + Math.round(30 * level); i < n; i++) {
    const u = (way + scatter(i)) % 1, from = i * 2.4, reach = 74 + (i % 5) * 11;
    for (let j = 5; j >= 0; j--) { // a mote and its tail
      const k = Math.max(0, u - j * 0.022), d = (1 - k) ** 1.4 * reach + 4, a = from + k * 1.8, size = j ? 1 + Number(j < 3) : 3;
      fill(g, p.x + Math.cos(a) * d - size / 2, y0 + Math.sin(a) * d * 0.6 - size / 2, size, size, hexA(j ? GOLD : '#ffffff', Math.min(1, u * 5) * (1 - j * 0.15)));
    }
  }
  const step = Math.floor(t * 14);
  for (let i = 0; i < Math.round(level * 4); i++) { // sparks
    const l = lampAt(p, (step * 5 + i * 4) % LAMPS), jag = (n: number) => ((step * 7 + i * 13 + n * 5) % 9) - 4;
    g.beginPath(); g.moveTo(l.x, l.y); g.lineTo(l.x + (p.x - l.x) * 0.35 + jag(1), l.y + (y0 - l.y) * 0.35 + jag(2) - 3); g.lineTo(l.x + (p.x - l.x) * 0.68 + jag(3), l.y + (y0 - l.y) * 0.68 + jag(4)); g.lineTo(p.x, y0);
    g.lineJoin = 'miter'; g.lineWidth = 1.4; g.strokeStyle = hexA('#ffffff', 0.9); g.stroke();
  }
}

/** It failed: the lamps turn red and go out. */
export function drawMisfire(g: Ctx2D, p: Point, age: number, still: boolean) {
  const left = 1 - clamp(age / 1500);
  if (!left) return;
  pool(g, p.x, p.y, 60, 28, CPAL.red, 0.7 * left);
  for (let i = 0; i < left * LAMPS; i++) if (still || age > 420 || Math.floor(age / 105) % 2 === 0) { const l = lampAt(p, i); fill(g, l.x - 1, l.y - 1, 3, 2, CPAL.red); }
}

/** It worked: everything that was gathered goes up into the sky. It is dusk around the beam for a moment, so that it shows by day too. */
export function drawBeam(g: Ctx2D, p: Point, age: number, still: boolean) {
  if (age < 0 || age >= BEAM_MS) return;
  const out = age > 2000 ? 1 - (age - 2000) / (BEAM_MS - 2000) : 1, in_ = still ? ease(age / 400) : 1;
  const high = still ? BEAM_H : BEAM_H * ease(age / 260), top = p.y - high, t = age / 1000;
  const wide = still ? 1 : (1 + 0.5 * Math.exp(-age / 160) + 0.05 * Math.sin(age / 45)) * (0.15 + 0.85 * out);
  /** A strip of light, from the pad up to where the sky takes it. */
  const strip = (w: number, c: Color, a: number) => {
    const light = g.createLinearGradient(0, p.y - BEAM_H, 0, p.y);
    light.addColorStop(0, hexA(c, 0)); light.addColorStop(0.45, hexA(c, a * 0.75)); light.addColorStop(1, hexA(c, a));
    g.fillStyle = light; g.fillRect(Math.round(p.x - w / 2), Math.round(top), Math.max(1, Math.round(w)), Math.round(high));
  };
  const ring = (y: number, rx: number, ry: number, c: Color, a: number, w: number, from: number, to: number) => { oval(g, p.x, y, rx, ry, from, to); g.lineWidth = w; g.strokeStyle = hexA(c, a); g.stroke(); };
  /** Rings that ride up the beam: the far half behind it, the near half in front. */
  const rings = (from: number, to: number) => {
    if (!still) for (let i = 0; i < 4; i++) {
      const k = (t * 0.9 + i / 4) % 1;
      if (t * 0.9 + i / 4 >= 1 || i === 0) ring(p.y - 14 - k * 330, (15 + 16 * k) * (0.4 + 0.6 * out), (5 + 5 * k) * (0.4 + 0.6 * out), PALE, (1 - k) * out, 2, from, to);
    }
  };
  pool(g, p.x, p.y - BEAM_H * 0.42, 105, BEAM_H * 0.56, DUSK, 0.9 * out * in_ * high / BEAM_H);
  pool(g, p.x, p.y, 150, 66, GOLD, 0.75 * out * in_);
  if (!still && age < 1300) { // the ground takes the blow
    const k = age / 1300;
    for (const [d, w] of [[0, 3], [0.14, 1.5]]) if (k > d) ring(p.y, 24 + ease(k - d) * 190, 10 + ease(k - d) * 78, PALE, (1 - k) * 0.9, w, 0, Math.PI * 2);
  }
  rings(Math.PI, Math.PI * 2);
  g.save(); g.globalCompositeOperation = 'lighter';
  for (const [w, c, a] of [[64, GOLD, 0.14], [44, GOLD, 0.24], [30, GOLD, 0.4], [21, '#ffc870', 0.6]] as const) strip(w * wide, c, a * out * in_);
  g.restore();
  strip(14 * wide, PALE, 0.95 * Math.min(1, out * 1.6) * in_);
  strip(7 * wide, '#ffffff', Math.min(1, out * 2) * in_);
  if (!still) for (let i = 0; i < 9; i++) { // it streams
    const k = (t * 1.7 + i * 0.137) % 1, x = p.x + ((i * 7) % 5 - 2) * 3.4 * wide;
    if (k * BEAM_H < high) fill(g, x, p.y - k * BEAM_H, 2, Math.min(26, k * BEAM_H), hexA('#ffffff', (1 - k) * 0.8 * out));
  }
  rings(0, Math.PI);
  oval(g, p.x, p.y, 25 * wide, 10 * wide); g.fillStyle = hexA('#ffffff', 0.9 * out * in_); g.fill();
  if (!still && age < 240) pool(g, p.x, p.y - 10, 210, 150, '#ffffff', 0.85 * (1 - age / 240));
}

/** Where the airship is, `age` ms after its launch: up inside of the beam, away, and back again. Null = away. */
export function tripOf(age: number): { up: number; alpha: number } | null {
  if (age < LIFT_MS) return { up: (age / LIFT_MS) ** 2 * BEAM_H, alpha: 1 };
  if (age < BACK) return null;
  const k = clamp((age - BACK) / (TRIP_MS - BACK));
  return { up: (1 - k) ** 2 * 90, alpha: k };
}

// ------------------------------------------------------------ calling a sub-agent

/** The circle draws itself, an agent rises out of it, stands in its light for a moment and goes to work. */
export const OPEN_MS = 380, RISE_MS = 760, STAND_MS = 380, CLOSE_MS = 420;
const RX = 46, RY = 16, RUNES = 12;
const ARCANE = '#c65bff', GLOW = '#ff7be5';
/** Marks between its two rings, 3 × 3. */
const SIGNS = ['111010010', '101010101', '010111010', '110010011', '111101111', '100111001'];
/** Where several agents come up at the same time, seen from its middle. */
export const PLACES_IN_CIRCLE = [[0, 0], [-19, 1], [19, 1], [-9, 6], [10, 6], [-29, 3], [29, 3], [0, 9]] as const;

/** How far out of the ground someone is, 0 = below it, 1 = on it. It is a leap: a little too far at first. */
export function riseOf(age: number) {
  const u = clamp(age / RISE_MS) - 1;
  return age <= 0 ? 0 : 1 + 2.4 * u ** 3 + 1.4 * u ** 2;
}

/** How far the circle turns in a second, burning with `power`. */
export const spinOf = (power: number) => 0.5 + power * 0.9;
/**
 * The magic circle on the ground, turned by `turn`. `open`: how far it is drawn, 0…1. `power`: how brightly it burns.
 * `near`: only the curtain of light on this side, which goes over the people in it.
 */
export function drawCircle(g: Ctx2D, x: number, y: number, open: number, power: number, turn: number, near = false) {
  if (open <= 0) return;
  const k = ease(open), rx = RX * k, ry = RY * k;
  const curtain = (from: number, to: number) => {
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * Math.PI * 2 + turn * 0.5, s = Math.sin(a);
      if (s < from || s >= to) continue;
      const h = (9 + 13 * power * (0.6 + 0.4 * Math.sin(i * 2.7 + turn * 5))) * k, cx = Math.round(x + Math.cos(a) * rx), cy = y + s * ry;
      for (let j = 0; j < 4; j++) fill(g, cx, cy - (h * (j + 1)) / 4, 1, h / 4 + 1, hexA(j < 1 ? '#ffffff' : GLOW, (0.75 - j * 0.18) * power * open));
    }
  };
  if (near) { curtain(0.05, 2); return; }
  pool(g, x, y, rx * 1.7, ry * 1.9, ARCANE, 0.55 * power * open);
  oval(g, x, y, rx, ry); g.fillStyle = hexA('#1c0636', (0.45 + 0.4 * power) * open); g.fill();
  // seen from above it is round: everything on it is drawn flat and pressed together
  g.save(); g.translate(x, y); g.scale(1, RY / RX);
  const line = (r: number, w: number, c: Color, a: number) => { oval(g, 0, 0, r * k, r * k, -Math.PI / 2 + turn, -Math.PI / 2 + turn + Math.PI * 2 * open); g.lineWidth = w; g.strokeStyle = hexA(c, a * open); g.stroke(); };
  line(RX - 1, 3.4, GLOW, 0.5 + 0.5 * power); line(RX - 1, 1.4, '#ffffff', power); line(RX - 11, 2, GLOW, 0.45 + 0.55 * power);
  g.lineJoin = 'round';
  for (const side of [0, 1]) { // two triangles: a star that turns the other way
    g.beginPath();
    for (let i = 0; i < 3; i++) { const a = -turn * 1.4 + side * Math.PI + (i * Math.PI * 2) / 3; const px = Math.cos(a) * (RX - 12) * k, py = Math.sin(a) * (RX - 12) * k; if (i) g.lineTo(px, py); else g.moveTo(px, py); }
    g.closePath(); g.lineWidth = 2.2; g.strokeStyle = hexA(side ? ARCANE : GLOW, (0.4 + 0.6 * power) * open); g.stroke();
  }
  g.restore();
  for (let i = 0; i < RUNES * open; i++) {
    const a = turn + (i / RUNES) * Math.PI * 2, cx = x + Math.cos(a) * (rx - 5.5 * k), cy = y + Math.sin(a) * (ry - 2 * k), rows = SIGNS[i % SIGNS.length];
    for (let j = 0; j < 9; j++) if (rows[j] === '1') fill(g, cx - 1 + (j % 3), cy - 1 + Math.floor(j / 3), 1, 1, hexA('#ffe9ff', (0.4 + 0.6 * power) * open));
  }
  pool(g, x, y, rx * 0.7, ry * 0.8, '#ffffff', 0.4 * power * open);
  curtain(-2, 0.05);
}

/** The light in which someone comes up, behind them. `age`: ms since they began to rise. */
export function drawRiseLight(g: Ctx2D, x: number, y: number, age: number) {
  const u = age / (RISE_MS + STAND_MS);
  if (u <= 0 || u >= 1) return;
  const a = Math.min(1, u * 6) * (1 - u) ** 0.8, high = 40 + 60 * Math.min(1, u * 4);
  for (const [w, c, s] of [[28, ARCANE, 0.55], [18, GLOW, 0.75], [8, '#ffffff', 0.95]] as const) {
    const light = g.createLinearGradient(0, y - high, 0, y);
    light.addColorStop(0, hexA(c, 0)); light.addColorStop(1, hexA(c, s * a));
    g.fillStyle = light; g.fillRect(Math.round(x - w / 2), Math.round(y - high), w, high);
  }
}

/** Sparks that go up: out of the circle, or along the beam. */
export function rising(fx: FxSink, p: Point, spread: number, colors: Color[], speed: number) {
  fx.spawn('ember', p.x + (Math.random() - 0.5) * spread * 2, p.y + (Math.random() - 0.5) * spread * 0.5, { vy: -speed * (0.6 + Math.random() * 0.8), color: colors[Math.floor(Math.random() * colors.length)], size: Math.random() < 0.35 ? 2 : 1 });
}
export const BEAM_SPARKS = ['#ffffff', PALE, GOLD], CIRCLE_SPARKS = ['#ffffff', GLOW, ARCANE];

// ------------------------------------------------------------ who opened whom

/**
 * The line from an island to one that its agent opened, in the colour of the first: beads run along it to the arrow at the
 * other end. Not a ley-line and not a fibre, so that nobody takes it for the network. `unit`: world px in a px of the screen.
 */
export function drawTether(g: Ctx2D, { pts, length, at }: { pts: Point[]; length: number; at(d: number): Point }, seconds: number, color: Color, unit: number, asleep: boolean, still: boolean) {
  g.save(); g.lineJoin = 'round'; g.lineCap = 'round'; g.globalAlpha = asleep ? 0.5 : 1;
  const path = (to: number) => { g.beginPath(); for (let d = 0; d < to; d += 8 * unit) { const p = at(d); g.lineTo(p.x, p.y); } const p = at(to); g.lineTo(p.x, p.y); };
  path(length - 8 * unit);
  g.strokeStyle = DUSK; g.lineWidth = 7 * unit; g.stroke();
  g.setLineDash([0.01, 9 * unit]); g.lineDashOffset = still || asleep ? 0 : -((seconds * 14) % 9) * unit;
  g.strokeStyle = color; g.lineWidth = 5 * unit; g.stroke();
  g.strokeStyle = '#ffffff'; g.lineWidth = 2 * unit; g.stroke();
  g.setLineDash([]);
  const dot = (r: number, c: Color) => { g.fillStyle = c; g.beginPath(); g.arc(pts[0].x, pts[0].y, r * unit, 0, Math.PI * 2); g.fill(); };
  dot(8, DUSK); dot(6, color); dot(2.5, '#ffffff');
  // one at the end, and one half way in case a board covers the end
  for (const d of length > 120 * unit ? [length / 2, length] : [length]) {
    const p = at(d), q = at(d - 14 * unit);
    g.save(); g.translate(p.x, p.y); g.rotate(Math.atan2(p.y - q.y, p.x - q.x)); g.scale(unit, unit);
    g.beginPath(); g.moveTo(3, 0); g.lineTo(-14, -10); g.lineTo(-10, 0); g.lineTo(-14, 10); g.closePath();
    g.strokeStyle = DUSK; g.lineWidth = 5; g.stroke(); g.fillStyle = color; g.fill(); g.strokeStyle = '#ffffff'; g.lineWidth = 1.5; g.stroke();
    g.restore();
  }
  g.restore();
}

// ------------------------------------------------------------ the ley-line

/** What runs on a line: the places of its comets and of the spark that comes back, each 0…1 of the way. */
export interface Flow { t: number; out: { u: number; on: boolean }[]; back: { u: number; on: boolean } }
/** Where the comets of a line start: each new one goes into the widest gap, and the others stay where they are. */
const STARTS = [0, 1 / 2, 1 / 4, 3 / 4, 1 / 8, 5 / 8];
export const createFlow = (phase: number): Flow => ({ t: NaN, out: STARTS.map((s) => ({ u: (s + phase) % 1, on: false })), back: { u: (phase * 1.7) % 1, on: false } });
/**
 * Move it on to `seconds`. `speed`: of a comet, in lines per second. It changes how fast a comet goes from here, never where it is; one comes and goes
 * only at an end of the line. The first look at a line finds it as if it had always run.
 */
export function flowOn(f: Flow, seconds: number, working: number, speed: number, down = 0): Flow {
  const first = Number.isNaN(f.t), dt = first ? 0 : Math.max(0, Math.min(0.25, seconds - f.t));
  f.t = seconds;
  const go = (c: { u: number; on: boolean }, speed: number, wanted: boolean) => { c.u += dt * speed; if (c.u >= 1 || first) { c.u %= 1; c.on = wanted; } };
  f.out.forEach((c, i) => go(c, speed, i < working));
  go(f.back, 0.15 + 0.3 * clamp(down), down > 0.05);
  return f;
}

export interface Ley {
  color: Color; sleeping: boolean;
  /** Agents at work in the village, the load of this machine and what its network receives (both 0…1). */
  working: number; cpu: number; down: number;
  messages: LineMessage[];
  /** What runs on it (flowOn). `unit`: world px in a px of the screen, so that it shows from afar. */
  flow: Flow; unit: number;
}
/**
 * The line from the crystal on the mast of a village to its port on the Datacenter: a thread of light in the colour of
 * the country, in the sky over all the islands. A comet runs down it for every agent at work, faster with the load of
 * this machine. A pale spark comes back while the network receives. Dim and still while the village sleeps.
 */
export function drawLeyLine(g: Ctx2D, { pts, length, at }: LinePath, seconds: number, l: Ley, still: boolean) {
  const { color } = l, t = still ? 0 : seconds, unit = Math.min(l.unit, Math.max(1, length / 220)); // a comet takes a ninth of a short line at most
  g.save(); g.lineJoin = 'round';
  g.beginPath(); for (const p of pts) g.lineTo(p.x, p.y);
  const thread = (w: number, c: Color, a: number) => { g.strokeStyle = hexA(c, l.sleeping ? a * 0.4 : a); g.lineWidth = w * unit; g.stroke(); };
  thread(15, DUSK, 0.07); thread(9, DUSK, 0.12); // dusk around it, so that it shows over a meadow by day too
  thread(5, color, 0.28);
  g.setLineDash([6 * unit, 4 * unit]); g.lineDashOffset = l.sleeping ? 0 : -t * 12 * unit;
  thread(2, color, 1); if (!l.sleeping) thread(0.8, '#ffffff', 0.6);
  g.restore();
  if (l.sleeping) return;
  /** A white head and a tail that fades, `u` of the way along. */
  const comet = (u: number, c: Color, back = false, size = 5) => {
    const head = at(u * length);
    pool(g, head.x, head.y, size * 2.4 * unit, size * 2.4 * unit, c, 0.8);
    for (let j = 7; j >= 0; j--) {
      const p = at(u * length + (back ? j : -j) * 3 * unit), s = size * (1 - j * 0.1) * unit;
      g.fillStyle = hexA(j > 1 ? c : '#ffffff', 1 - j * 0.12); g.fillRect(p.x - s / 2, p.y - s / 2, s, s);
    }
  };
  const { out, back } = still ? l.flow : flowOn(l.flow, seconds, l.working, 0.12 + 0.35 * clamp(l.cpu), l.down);
  if (still) for (let i = 0, n = Math.min(STARTS.length, l.working); i < n; i++) comet((i + 0.5) / n, color);
  else for (const c of out) if (c.on) comet(c.u, color);
  if (still ? l.down > 0.05 : back.on) comet(still ? 0.6 : 1 - back.u, '#9fe8ff', true, 3.5);
  for (const m of l.messages) comet(still ? (m.inbound ? 0.75 : 0.2) : m.u, GOLD, m.inbound, 6);
}
