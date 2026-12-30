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

/** An alarm that goes on until it is stopped. */
export function ring(ctx: AudioContext, out: AudioNode, wave: AudioBuffer) {
  let source: AudioBufferSourceNode | undefined, level: GainNode | undefined, from = 0, late = 0;
  const amp = ctx.createGain(), delay = () => ctx.outputLatency || ctx.baseLatency || 0;
  amp.connect(out);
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
    /** Step back while somebody speaks. */
    duck(seconds: number) { if (level) { level.gain.setTargetAtTime(0.3, ctx.currentTime, 0.05); level.gain.setTargetAtTime(1, ctx.currentTime + seconds, 0.2); } },
    stop() { end(); setTimeout(() => amp.disconnect(), 300); },
  };
}
