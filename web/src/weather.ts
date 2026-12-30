// The weather over the map. It falls between the islands and the words on them, so everything stays readable.
// Every drop is a function of the time: nothing is stored, and a window that slept has nothing to catch up on.
import type { Ctx2D } from './art.js';

export const kinds = ['clear', 'clouds', 'rain', 'storm', 'snow', 'fog'] as const;
export type Weather = typeof kinds[number];
/** One kind for good, one after another, or by chance. */
export const modes = ['random', 'cycle', ...kinds] as const;
export type WeatherMode = typeof modes[number];

export const CYCLE_MS = 3 * 60_000, RANDOM_MS = 6 * 60_000;
/** By chance it is clear about every third time. */
const chances: Weather[] = ['clear', 'clear', 'clear', 'clouds', 'clouds', 'rain', 'rain', 'snow', 'fog', 'storm'];
const noise = (i: number, salt: number) => {
  let h = Math.imul(i + 1, 374761393) ^ Math.imul(salt + 1, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** From the clock alone: all windows that look at one map have the same weather. */
export function weatherAt(mode: WeatherMode, now: number): Weather {
  if (mode === 'cycle') return kinds[Math.floor(now / CYCLE_MS) % kinds.length];
  if (mode === 'random') return chances[Math.floor(noise(Math.floor(now / RANDOM_MS), 7) * chances.length)];
  return mode;
}

/** How much there is of each kind: one fades out while the next comes in. */
export type Mix = Record<Weather, number>;
export const newMix = (): Mix => ({ clear: 0, clouds: 0, rain: 0, storm: 0, snow: 0, fog: 0 });
const FADE_S = 4;
export function blend(mix: Mix, want: Weather, dt: number, at = false) {
  for (const k of kinds) mix[k] = at ? Number(k === want) : Math.max(0, Math.min(1, mix[k] + (k === want ? dt : -dt) / FADE_S));
}

const wrap = (v: number, n: number) => ((v % n) + n) % n;
const puffs: Record<string, HTMLCanvasElement> = {};
/** A soft ball of one colour; clouds and fog are made of many. */
function puffOf(rgb: string) {
  if (puffs[rgb]) return puffs[rgb];
  const puff = puffs[rgb] = document.createElement('canvas'); puff.width = puff.height = 64;
  const g = puff.getContext('2d')!, r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, `rgba(${rgb},1)`); r.addColorStop(0.45, `rgba(${rgb},0.55)`); r.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  return puff;
}
/** The view: its size, the camera's corner and the size of one drop, all in px of the picture. `scale` = px per world px, `near` = nearness(). */
export interface Sky { w: number; h: number; x: number; y: number; scale: number; dot: number; near?: number }
/** 0…1: how close the viewer is, by the world px across the view (`most` = the whole map). At 1 the clouds are above the camera: only their shadows are left. */
export function nearness(across: number, most: number): number {
  const far = Math.min(2600, most * 0.8), u = Math.max(0, Math.min(1, (far - across) / (far * 0.35)));
  return u * u * (3 - 2 * u);
}

/** Lightning: one flash every 11 s at most, and never a flicker. 0…1 = how bright, `n` = which one. */
export function flash(t: number): { light: number; n: number; age: number } {
  const n = Math.floor(t / 11), age = t - n * 11 - noise(n, 3) * 8;
  return { light: age < 0 || age > 0.7 ? 0 : (1 - age / 0.7) ** 2, n, age };
}

export function drawWeather(g: Ctx2D, mix: Mix, sky: Sky, t: number, still: boolean) {
  const { w, h, x, y, scale, dot, near = 0 } = sky, time = still ? 0 : t;
  const wet = Math.max(mix.rain, mix.storm);
  const shade = (color: string, a: number) => { if (a > 0.004) { g.globalAlpha = a; g.fillStyle = color; g.fillRect(0, 0, w, h); } };
  g.save();
  shade('#0b1630', mix.rain * 0.2 + mix.storm * 0.36 + mix.clouds * 0.06);
  shade('#cfe0f5', mix.snow * 0.1 + mix.fog * 0.14);

  const drops = (n: number) => Math.round(Math.min(1, (w * h) / (dot * dot) / 420_000 + 0.25) * n);
  if (wet > 0) {
    const n = drops(260 + 240 * mix.storm), slant = 0.16 + 0.26 * mix.storm;
    for (const near of [0, 1]) {
      g.globalAlpha = wet * (near ? 0.68 : 0.4); g.strokeStyle = near ? '#b5d3ff' : '#86a9e0'; g.lineWidth = dot;
      g.beginPath();
      for (let i = near; i < n; i += 2) {
        const len = (near ? 13 : 8) * dot, fall = time * (near ? 560 : 400) * dot * (0.85 + noise(i, 1) * 0.3);
        const py = wrap(noise(i, 2) * h + fall - y, h + len) - len, px = wrap(noise(i, 4) * w - fall * slant - x, w + len) - len * slant;
        g.moveTo(px + len * slant, py); g.lineTo(px, py + len);
      }
      g.stroke();
    }
    // rings where it lands
    if (!still) {
      g.globalAlpha = wet * 0.35; g.fillStyle = '#d6e6ff';
      for (let i = 0; i < n / 3; i++) {
        const turn = time * 2.4 + noise(i, 5), k = Math.floor(turn), r = (turn - k) * 4 * dot;
        const px = wrap(noise(i + k * 31, 6) * w - x, w), py = wrap(noise(i + k * 17, 8) * h - y, h);
        g.fillRect(px - r, py, dot, dot); g.fillRect(px + r, py, dot, dot);
      }
    }
  }
  if (mix.snow > 0) {
    const n = drops(420);
    g.fillStyle = '#ffffff';
    for (let i = 0; i < n; i++) {
      const size = i % 4 ? 2 * dot : 3 * dot, fall = time * (18 + noise(i, 1) * 26) * dot * (i % 4 ? 1 : 1.4);
      const px = wrap(noise(i, 4) * w + Math.sin(time * 0.8 + i) * 9 * dot - fall * 0.25 - x, w), py = wrap(noise(i, 2) * h + fall - y, h);
      g.globalAlpha = mix.snow * (0.45 + noise(i, 9) * 0.5);
      g.fillRect(Math.round(px), Math.round(py), size, size);
    }
  }
  // clouds and fog lie over the map: they keep their size on it, within reason, and move on with the wind
  const soft = (n: number, a: number, size: number, speed: number, flat: number, salt: number, shadow: number, seen: number) => {
    if (a <= 0.004) return;
    const unit = Math.max(scale, w / 1500), span = size * 2 * unit, W = w + 2 * span, H = h + 2 * span, ball = puffOf('224,233,249'), under = puffOf('4,9,24');
    for (let i = 0; i < n; i++) {
      const cx = wrap(noise(i, salt) * W + time * speed * unit * (0.7 + noise(i, salt + 1) * 0.6) - x, W) - span, cy = wrap(noise(i, salt + 2) * H - y, H) - span;
      for (let j = 0; j < 5; j++) {
        const s = size * unit * (0.7 + noise(i * 7 + j, salt + 3) * 0.7), px = cx + (noise(i * 7 + j, salt + 4) - 0.5) * size * 1.7 * unit, py = cy + (noise(i * 7 + j, salt + 5) - 0.5) * size * 0.5 * unit;
        if (px + s + 30 * unit < 0 || px - s > w || py + s * flat + 80 * unit < 0 || py - s * flat > h) continue; // nothing of it in view
        if (shadow > 0) { g.globalAlpha = a * shadow; g.drawImage(under, px - s + 30 * unit, py - s * flat + 80 * unit, 2 * s, 2 * s * flat); }
        if (seen > 0.004) g.globalAlpha = a * seen, g.drawImage(ball, px - s, py - s * flat, 2 * s, 2 * s * flat);
      }
    }
  };
  soft(15, mix.clouds * 0.62 + mix.storm * 0.26 + mix.rain * 0.2, 170, 14, 0.5, 20, 0.7 * mix.clouds * (1 - near) + 0.3 * near, 1 - near);
  soft(16, mix.fog * 0.34, 260, 7, 0.42, 40, 0, 1);

  if (mix.storm > 0 && !still) {
    const { light, n } = flash(t);
    if (light > 0) {
      shade('#dfe8ff', light * 0.26 * mix.storm);
      let px = (0.12 + noise(n, 11) * 0.76) * w, py = 0;
      const end = h * (0.45 + noise(n, 12) * 0.35);
      g.globalAlpha = light * mix.storm; g.strokeStyle = '#f4f7ff'; g.lineWidth = 2 * dot; g.beginPath(); g.moveTo(px, py);
      for (let i = 0; py < end; i++) { px += (noise(n * 50 + i, 13) - 0.5) * 34 * dot; py += (10 + noise(n * 50 + i, 14) * 18) * dot; g.lineTo(Math.round(px), Math.round(py)); }
      g.stroke();
    }
  }
  g.restore();
}
