// The golem yard of a village: every command that runs in the background has a golem of its own, called up
// out of the stones by the agent who then went on with something else. It works on a pillar, which is as high
// as the command says it is far; a watch (Monitor) stands guard with a lantern. World px, like the village.
import type { Color, Ctx2D, FxSink } from './art.js';
import type { Point, Rect } from '/lib/city.mjs';
import type { BackgroundJob } from '/lib/types.mjs';
import { share } from '/lib/runs.mjs';
import { colors } from './runs.js';
import { hexA } from './city-art.js';

export const RISE_MS = 1100;
/** Four golems have room for a long name each. More of them stand closer together. */
export const MIN_SLOTS = 4;
export const slotsOf = (seats: number) => Math.max(MIN_SLOTS, seats + seats % 2);
export function slotBox(yard: Rect, i: number, n: number): Rect {
  const w = yard.w / n;
  return { x: yard.x + i * w + 3, y: yard.y, w: w - 6, h: yard.h };
}
/** Where a golem stands in its slot, and where its board begins. */
export const footOf = (slot: Rect): Point => ({ x: Math.round(slot.x + slot.w / 2 - 10), y: Math.round(slot.y + 52) });

type Stone = [body: Color, light: Color, dark: Color];
/** How much light falls on stone and wood: what glows does not need any. */
let sun = 1;
export function setSun(v: number) { sun = v; }
const seen = new Map<string, Color>();
function lit(c: Color): Color {
  if (sun === 1 || c.length !== 7) return c;
  const key = c + sun; let v = seen.get(key);
  if (!v) { if (seen.size > 400) seen.clear(); const n = parseInt(c.slice(1), 16); v = '#' + [[16, sun], [8, sun], [0, Math.min(1, sun * 1.25)]].map(([s, f]) => Math.round(((n >> s) & 255) * f).toString(16).padStart(2, '0')).join(''); seen.set(key, v); }
  return v;
}
const STONE: Stone = ['#8b92a8', '#b3bacb', '#5d6479'], COLD: Stone = ['#7d7f8c', '#9a9ca8', '#575966'], CLAY: Stone = ['#a08c78', '#c4b09a', '#6e5d4e'];
const scatter = (i: number) => { const v = Math.sin(i * 12.9898 + 4.1) * 43758.5453; return v - Math.floor(v); };
function fill(g: Ctx2D, x: number, y: number, w: number, h: number, c: Color) { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))); }
function pool(g: Ctx2D, x: number, y: number, rad: number, c: Color, a: number) {
  const light = g.createRadialGradient(x, y, 0, x, y, rad);
  light.addColorStop(0, hexA(c, a)); light.addColorStop(1, hexA(c, 0));
  g.fillStyle = light; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
}
/** A block of stone with a lit edge and a dark one. */
function block(g: Ctx2D, x: number, y: number, w: number, h: number, [body, light, dark]: Stone) {
  const d = lit(dark), l = lit(light);
  fill(g, x, y, w, h, lit(body)); fill(g, x, y, w, 1, l); fill(g, x, y, 1, h, l); fill(g, x + w - 1, y + 1, 1, h - 1, d); fill(g, x, y + h - 1, w, 1, d);
}

/** The round plate a golem rises from: it glows in the colour of the work, and is plain while it is free. */
export function drawPlate(g: Ctx2D, p: Point, color: Color | null, power: number) {
  const x = p.x + 10, ring = (rx: number, ry: number, c: Color, w: number) => { g.beginPath(); g.ellipse(x, p.y - 1, rx, ry, 0, 0, Math.PI * 2); g.strokeStyle = c; g.lineWidth = w; g.stroke(); };
  g.beginPath(); g.ellipse(x, p.y - 1, 30, 9, 0, 0, Math.PI * 2); g.fillStyle = lit('#b9ad92'); g.fill();
  ring(30, 9, lit('#8f836a'), 1.5); ring(25, 7, color ? hexA(color, 0.35 + 0.5 * power) : lit('#a2967b'), 1);
  if (color) pool(g, x, p.y - 3, 34, color, 0.16 + 0.2 * power);
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 + 0.2; fill(g, x + Math.cos(a) * 27.5 - 1, p.y - 1 + Math.sin(a) * 8 - 0.5, 2, 1, color ? hexA(color, 0.6 + 0.4 * power) : lit('#8f836a')); }
}

/** What the golem builds: `far` 0 … 1, or null while nobody knows. */
function pillar(g: Ctx2D, x: number, y: number, job: BackgroundJob, far: number | null, t: number, seed: number) {
  const color = colors[job.state];
  block(g, x - 8, y - 4, 16, 4, CLAY);
  if (job.state === 'failed') {
    block(g, x - 5, y - 11, 10, 7, CLAY); fill(g, x - 3, y - 12, 3, 1, CLAY[1]); fill(g, x, y - 10, 1, 5, '#3c2f28');
    block(g, x + 7, y - 5, 9, 5, CLAY); block(g, x - 14, y - 3, 5, 3, CLAY);
    return;
  }
  const tall = far === null ? 13 : 5 + Math.round(25 * far), top = y - 4 - tall;
  block(g, x - 5, top, 10, tall, CLAY);
  for (let h = 6; h < tall - 2; h += 6) fill(g, x - 5, y - 4 - h, 10, 1, CLAY[2]); // its layers
  if (far !== null) {
    if (job.state === 'running') for (let h = tall; h < 30; h += 3) { fill(g, x - 6, y - 4 - h, 1, 1, '#ffffffa0'); fill(g, x + 5, y - 4 - h, 1, 1, '#ffffffa0'); } // how high it will be
    for (let h = 3; h < tall - 1; h += 6) fill(g, x - 1, y - 5 - h, 2, 3, color);
  } else for (let i = 0; i < 3; i++) if (Math.sin(t * 2.3 + i * 2.1 + seed * 6) > 0) fill(g, x - 3 + i * 2, top + 4 + (i % 2) * 3, 1, 2, color); // runes come and go
  if (job.state === 'done') { fill(g, x - 7, top - 3, 14, 3, '#ffd166'); fill(g, x - 7, top - 3, 14, 1, '#fff0c2'); fill(g, x - 1, top - 7, 2, 4, '#fff0c2'); pool(g, x, top - 4, 13, color, 0.55); }
}

/** Seconds of one stroke of the hammer. */
const BEAT = 1.15;
/**
 * A golem at `p`. `age`: ms since it was called, `over`: ms since its work ended. The moment its hammer falls
 * it strikes sparks. `still` = reduced motion.
 */
export function drawGolem(g: Ctx2D, p: Point, job: BackgroundJob, t: number, age: number, over: number, still: boolean, fx?: FxSink, dt = 0) {
  const seed = scatter(job.at % 9973), color = colors[job.state], live = job.state === 'running', watch = job.kind === 'watch';
  const u = still ? 0.1 : (t / BEAT + seed) % 1, before = still ? u : ((t - dt) / BEAT + seed) % 1;
  if (!watch) pillar(g, p.x + 26, p.y, job, share(job), still ? 0 : t, seed);
  const rise = still ? 1 : Math.min(1, age / RISE_MS), { x, y } = p;
  fill(g, x - 11, y - 1, 23, 2, 'rgba(40,40,60,0.35)');
  if (job.state === 'failed') { // it fell apart
    const fall = still ? 1 : Math.min(1, over / 500), drop = (h: number) => Math.round(h * (1 - fall));
    block(g, x - 12, y - 6 - drop(8), 10, 6, COLD); block(g, x + 1, y - 7 - drop(10), 11, 7, COLD); block(g, x - 5, y - 12 - drop(12), 11, 7, COLD);
    fill(g, x - 2, y - 9 - drop(12), 2, 2, color); fill(g, x + 2, y - 9 - drop(12), 2, 2, color);
    block(g, x + 13, y - 3, 5, 3, COLD); fill(g, x - 17, y - 3, 4, 3, COLD[0]);
    pool(g, x, y - 8, 17, color, 0.3);
    if (!still && fx && Math.random() < dt * 5) fx.spawn('smoke', x - 4 + Math.random() * 8, y - 12, { dark: true });
    return;
  }
  if (rise < 1) { // stone by stone out of the plate
    for (let i = 0; i < 9; i++) {
      const v = Math.max(0, Math.min(1, rise * 1.7 - i * 0.08)), a = i * 2.4 + (1 - v) * 4, far = (1 - v) * 24;
      block(g, x - 7 + (i % 3) * 5 + Math.cos(a) * far, y - 7 - Math.floor(i / 3) * 8 * v + Math.sin(a) * far * 0.3, 5, 6, STONE);
    }
    pool(g, x, y - 12, 30, color, 0.6 * (1 - rise));
    return;
  }
  const stone = job.state === 'stopped' ? COLD : STONE, sits = job.state === 'done', low = sits ? 6 : 0;
  // the hammer goes up slowly, falls at once and rests on the stone
  const lift = !live || watch ? 0 : u < 0.55 ? u / 0.55 : u < 0.64 ? 1 - (u - 0.55) / 0.09 : 0, bob = live && !still ? (watch ? Math.round(Math.sin(t * 1.6 + seed * 6)) : u > 0.62 && u < 0.72 ? 1 : 0) : 0;
  const top = y - 27 + low + bob;
  if (sits) { block(g, x - 11, y - 5, 9, 5, stone); block(g, x + 2, y - 5, 9, 5, stone); } else { block(g, x - 8, y - 8, 6, 8, stone); block(g, x + 2, y - 8, 6, 8, stone); }
  block(g, x - 10, top + 8, 20, 13, stone); // the chest, broad shoulders
  fill(g, x - 10, top + 8, 5, 2, lit('#74a94f')); fill(g, x - 8, top + 10, 2, 1, lit('#74a94f')); // moss
  block(g, x - 5, top, 11, 9, stone); // the head
  const blink = live && !still && Math.sin(t * 0.9 + seed * 40) > 0.985;
  if (!blink) { fill(g, x - 2, top + 4, 2, 2, job.state === 'stopped' ? stone[2] : color); fill(g, x + 3, top + 4, 2, 2, job.state === 'stopped' ? stone[2] : color); }
  const heart = job.state === 'stopped' ? stone[2] : color; // the rune in its chest
  fill(g, x - 1, top + 11, 2, 7, heart); fill(g, x - 3, top + 13, 6, 2, heart);
  if (job.state !== 'stopped') pool(g, x, top + 14, 13, color, live ? 0.4 + 0.15 * Math.sin(t * 3 + seed * 6) : 0.35);
  block(g, x - 14, top + 10, 5, 12, stone); // the arm at rest
  if (watch) {
    if (sits) return void block(g, x + 9, top + 10, 5, 11, stone);
    block(g, x + 9, top + 9, 5, 7, stone); block(g, x + 12, top + 5, 5, 5, stone);
    fill(g, x + 14, top - 14, 1, 20, lit('#7a5236')); fill(g, x + 14, top - 14, 8, 1, lit('#7a5236')); fill(g, x + 19, top - 12, 5, 7, '#54474c'); fill(g, x + 20, top - 11, 3, 5, live ? '#ffe9a8' : '#6b6470');
    if (live) {
      pool(g, x + 21, top - 9, 24, '#ffd166', 0.45);
      const a = still ? 0 : Math.sin(t * 0.8 + seed * 6) * 0.35; // its light wanders over the ground
      g.beginPath(); g.moveTo(x + 23, top - 9); g.lineTo(x + 58, y - 6 + a * 24); g.lineTo(x + 46 + a * 10, y + 2); g.closePath(); g.fillStyle = 'rgba(255,225,140,0.22)'; g.fill();
    }
    return;
  }
  if (!live) block(g, x + 9, top + 10, 5, 11, stone);
  else {
    const hand = { x: x + 14 - lift * 3, y: top + 15 - lift * 15 };
    block(g, x + 9, Math.min(top + 9, hand.y), 5, Math.max(6, Math.abs(hand.y - top - 9) + 5), stone);
    g.save(); g.translate(Math.round(hand.x), Math.round(hand.y)); g.rotate(-1.15 * lift + 0.12);
    fill(g, -2, -1, 14, 2, lit('#7a5236')); block(g, 9, -5, 6, 9, ['#6b7288', '#a9b0c4', '#454b5e']); g.restore();
    if (!still && fx && before < 0.62 && u >= 0.62) for (let i = 0; i < 5; i++) fx.spawn('spark', x + 26 + Math.random() * 4 - 2, y - 16 + Math.random() * 3);
  }
  if (sits) { // a green flag: come and look
    fill(g, x - 17, y - 30, 1, 30, lit('#7a5236'));
    const wave = still ? 0 : Math.round(Math.sin(t * 4 + seed * 6)); fill(g, x - 16, y - 30, 5, 7, color); fill(g, x - 11, y - 30 + wave, 5, 7, color);
  }
}
