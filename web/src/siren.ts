/** The alarms for a limit that is used up, made here, so that they need no file: the horns of a missile silo before a launch, in
 * step with the warning lights (limit.ts), with the engine underneath. The five hours have a harsh two-tone horn, the week a
 * deep one with a blow at the start of each blast. */
export type Alarm = 'quota' | 'week';
/** The lights are on for so long, and then off for as long. */
export const BLINK_MS = 450;
/** How often the lights blink before the sound starts over. */
const BLASTS = 4;
export const LOOP_S = BLASTS * 2 * BLINK_MS / 1000;

interface Horn { tones: number[]; rise: number; edge: number; growl: number; blow: number; engine: number; hall: number }
const horns: Record<Alarm, Horn> = {
  quota: { tones: [392, 554, 397], rise: 0.12, edge: 0.95, growl: 31, blow: 0.15, engine: 0.5, hall: 0.3 },
  week: { tones: [110, 164.8, 111.3], rise: 0.35, edge: 1, growl: 17, blow: 0.9, engine: 0.9, hall: 0.42 },
};
export const isAlarm = (kind: string): kind is Alarm => kind in horns;

/** One round of an alarm. Its end runs on into its start, so that it can go on for as long as it has to. */
export function siren(kind: Alarm, rate: number): Float32Array<ArrayBuffer> {
  const { tones, rise, edge, growl, blow, engine, hall } = horns[kind];
  const n = Math.round(LOOP_S * rate), beat = 2 * BLINK_MS / 1000, on = BLINK_MS / 1000, dry = new Float32Array(n);
  const blast = Math.round(beat * rate), one = new Float32Array(blast), phase = tones.map(() => 0);
  for (let i = 0; i < on * rate; i++) {
    const t = i / rate, bend = 2 ** (-rise * Math.exp(-t / 0.07)), body = Math.min(1, t / 0.012, Math.max(0, (on - t) / 0.03));
    let v = 0;
    tones.forEach((hz, j) => {
      phase[j] += hz * bend / rate;
      for (let k = 1; k <= 24 && k * hz < 5200; k++) v += Math.sin(2 * Math.PI * k * phase[j]) * edge / k * (1 + 1.6 * Math.exp(-(((k * hz - 1100) / 500) ** 2)));
    });
    one[i] = Math.tanh(v * 0.75 * (1 + 0.35 * Math.sin(2 * Math.PI * growl * t))) * 0.62 * body
      + blow * Math.sin(2 * Math.PI * (48 * t + 3.2 * (1 - Math.exp(-t / 0.05)))) * Math.exp(-t / 0.16) * Math.min(1, t / 0.004);
  }
  for (let b = 0; b < BLASTS; b++) for (let i = 0; i < blast; i++) dry[(Math.round(b * beat * rate) + i) % n] += one[i];
  // The engine: noise, the same every time, deep with some crackle. It steps back while the lights are off.
  let seed = 7, low = 0, lower = 0;
  const noise = Float32Array.from({ length: n }, () => (seed = Math.imul(seed, 1103515245) + 12345 | 0) / 2147483648), cut = 1 - Math.exp(-2 * Math.PI * 260 / rate);
  for (let i = -n; i < n; i++) {
    const at = (i + n) % n, t = at / rate, u = (t % beat) / on;
    low += (noise[at] - low) * cut; lower += (low - lower) * cut;
    if (i >= 0) dry[i] += engine * (1.7 * lower + 0.35 * low * (0.6 + 0.4 * Math.sin(2 * Math.PI * 25 / LOOP_S * t))) * (u < 1 ? 0.5 + 0.5 * Math.min(1, u * 6) : 0.5);
  }
  // The silo: four echoes that go around, twice through the loop until they repeat too.
  const wet = new Float32Array(n);
  for (const [ms, back] of [[61, 0.52], [83, 0.47], [107, 0.42], [149, 0.36]]) {
    const d = Math.round(ms / 1000 * rate), line = new Float32Array(n);
    for (let r = 0; r < 2; r++) for (let i = 0; i < n; i++) line[i] = dry[(i - d + n) % n] + back * line[(i - d + n) % n];
    for (let i = 0; i < n; i++) wet[i] += line[i] * 0.4;
  }
  const wave = new Float32Array(n);
  let top = 0;
  for (let i = 0; i < n; i++) top = Math.max(top, Math.abs(wave[i] = Math.tanh(dry[i] + hall * wet[i])));
  return wave.map(v => v / top * 0.85) as Float32Array<ArrayBuffer>;
}

/** Where in the sound it has to be at `ms` of the clock that the lights follow, in seconds. */
export const placeAt = (ms: number) => ((ms / 1000) % LOOP_S + LOOP_S) % LOOP_S;
/** How far the sound is from there: less than half a round, either way. */
export const offBy = (is: number, ms: number) => { const d = placeAt((is - placeAt(ms)) * 1000); return d > LOOP_S / 2 ? d - LOOP_S : d; };

/** An alarm that goes on until it is stopped. `rising`: it leaves room for the power that goes, and is at its full strength some seconds later. */
export function ring(ctx: AudioContext, out: AudioNode, wave: AudioBuffer, rising = false) {
  let source: AudioBufferSourceNode | undefined, level: GainNode | undefined, from = 0, late = 0;
  const amp = ctx.createGain(), rise = ctx.createGain(), delay = () => ctx.outputLatency || ctx.baseLatency || 0;
  amp.connect(rise); rise.connect(out);
  const comeUp = () => { const g = rise.gain, t = ctx.currentTime; g.cancelScheduledValues(t); g.setTargetAtTime(0.3, t, 0.03); g.setValueAtTime(0.3, t + 0.2); g.linearRampToValueAtTime(0.4, t + 3); g.linearRampToValueAtTime(1, t + 9); };
  if (rising) { rise.gain.value = 0.3; comeUp(); }
  const end = () => {
    if (!source || !level) return;
    level.gain.setTargetAtTime(0, ctx.currentTime, 0.02); source.stop(ctx.currentTime + 0.15);
    const gone = level; source.onended = () => gone.disconnect();
    source = undefined;
  };
  return {
    /** `ms` = the clock of the lights now. The two clocks drift apart: then it starts anew at the right place. */
    follow(ms: number, loud: number) {
      amp.gain.setTargetAtTime(loud, ctx.currentTime, 0.03);
      late = source && Math.abs(offBy(ctx.currentTime - from - delay(), ms)) > 0.05 ? late + 1 : 0;
      if (source && late < 3) return;
      end(); late = 0;
      const when = ctx.currentTime + 0.05;
      source = ctx.createBufferSource(); source.buffer = wave; source.loop = true;
      level = ctx.createGain(); level.gain.value = 1;
      source.connect(level); level.connect(amp);
      const place = placeAt(ms + (0.05 + delay()) * 1000);
      source.start(when, place); from = when - place;
    },
    /** Make room for the power that goes, also when it goes some time after the limit. */
    comeUp,
    stop() { end(); setTimeout(() => rise.disconnect(), 300); },
  };
}

/** The power goes: a rush of air, and everything that ran sinks into one deep note. It is as long as the horns need to take over. */
export const FALL_S = 14;
const SINE = Float32Array.from({ length: 4096 }, (_, i) => Math.sin(2 * Math.PI * i / 4096));
export const sine = (turns: number) => SINE[(turns - Math.floor(turns)) * 4096 | 0];
export const clamp = (v: number) => Math.max(0, Math.min(1, v));
/** A line through points of time and value. */
export const line = (...pts: [at: number, value: number][]) => (t: number) => {
  let i = 1; while (i < pts.length - 1 && pts[i][0] < t) i++;
  const [a, x] = pts[i - 1], [b, y] = pts[i];
  return x + (y - x) * clamp((t - a) / (b - a));
};
/** A filter that can be moved while it runs: its band and its low part. */
export function sweep() {
  let a = 0, b = 0;
  const out = { band: 0, low: 0 };
  return (x: number, hz: number, q: number, rate: number) => {
    const g = Math.tan(Math.PI * Math.min(hz, rate * 0.45) / rate), v = (g * (x - b) + a) / (1 + g * (g + 1 / q));
    out.low = b + g * v; a = 2 * v - a; b = 2 * out.low - b; out.band = v / q;
    return out;
  };
}
export function powerDown(rate: number): Float32Array<ArrayBuffer>[] {
  const n = Math.round(FALL_S * rate), dry = new Float32Array(n), air = sweep(), closed = sweep(), knot = sweep(), room = sweep(), end = sweep();
  const note = line([0, 96], [0.6, 88], [1.7, 66], [2.4, 56], [3.2, 47], [4.2, 41], [7, 38.5], [FALL_S, 33]), hum = line([0, 560], [0.8, 510], [1.8, 455], [2.8, 405], [4, 368], [6, 340], [9, 305], [FALL_S, 235]);
  const loud = line([0, 0.2], [0.35, 0.7], [0.8, 1], [5, 1], [8, 0.72], [11, 0.42], [FALL_S, 0]), deep = [0, 0, 0], choir = Array.from({ length: 9 }, (_, j) => j * 0.37);
  let seed = 11;
  for (let i = 0; i < n; i++) {
    const t = i / rate, f = note(t), h = hum(t), x = (seed = Math.imul(seed, 1103515245) + 12345 | 0) / 2147483648;
    let low = 0, many = 0;
    for (let j = 0; j < 3; j++) { const p = deep[j] += f * [1, 1.013, 0.991][j] / rate; low += (j ? 0.45 : 1) * (sine(p) + 0.8 * sine(2 * p) + 0.5 * sine(3 * p) + 0.22 * sine(4 * p)); }
    for (let j = 0; j < 9; j++) { choir[j] += h * (0.8 + 0.045 * j + 0.01 * sine((0.05 + 0.011 * j) * t)) / rate; many += sine(choir[j]) * (0.6 + 0.4 * sine((0.14 + 0.037 * j) * t + j / 3)); }
    const body = low * 0.5 * clamp((t - 0.15) / 0.7) + (0.28 * many + 9 * knot(x, h, 3, rate).band) * clamp((t - 0.1) / 0.4)
      + 7 * room(x, 175 - 4 * t, 1.6, rate).band * (0.35 + 1.3 * Math.exp(-(((t - 0.55) / 0.6) ** 2)));
    const cut = 300 + 7000 * Math.exp(-t / 0.2), rush = closed(air(x, cut, 0.6, rate).low, cut, 0.6, rate).low;
    dry[i] = end(body, 1000, 0.8, rate).low * loud(t) + 1.1 * rush * clamp(t / 0.012) * Math.exp(-t / 0.42) + 0.5 * sine(82 * t) * Math.exp(-t / 0.09) * clamp(t / 0.003);
  }
  // A long corridor, a little different on each side.
  const sides = [0, 1].map(side => {
    const w = dry.slice();
    for (const [ms, back] of [[83, 0.7], [109, 0.68], [137, 0.65], [173, 0.6]]) {
      const d = Math.round((ms + side * 6) / 1000 * rate), echo = new Float32Array(n);
      for (let i = d; i < n; i++) { echo[i] = dry[i - d] + back * echo[i - d]; w[i] += 0.16 * echo[i]; }
    }
    return w;
  });
  let top = 0; for (const w of sides) for (const v of w) top = Math.max(top, Math.abs(v));
  return sides.map(w => w.map((v, i) => Math.tanh(1.8 * v / top) / Math.tanh(1.8) * 0.9 * clamp((n - i) / rate / 1.5)) as Float32Array<ArrayBuffer>);
}
