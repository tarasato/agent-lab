// What is heard of the tool calls, from the side of their session. In a town every call rings a bell. At a
// computer node the speaker beeps as its lines blink, and the machine for that kind of work (machines.ts) runs
// for as long as the call does.
import type { Mix } from './ambient.js';
import { layer, type Layer } from './layer.js';
import { machines, RATE, type Reel } from './machines.js';
import { pitchOf, tape, type Stroke } from './morse.js';

/** The bell of each tool in a town, all of one pentatonic scale: whatever plays together fits. */
const NOTES: Record<string, number> = {
  flask: 261.63, centrifuge: 293.66, console: 329.63, microscope: 392, computer: 440,
  rocket: 523.25, tube: 587.33, antenna: 659.26, summon: 783.99, talk: 880,
};
/** Seconds between two notes, at least. */
const NOTE_GAP = 0.11;
/** The beep of a PC that starts (Hz), and what its small speaker makes of a square wave: how loud each harmonic is. */
const BEEP = 896, SPEAKER = [0, 0.8, 0, 0.43, 0, 0.2, 0, 0.07, 0, 0.03];

export const callParts = ['bells', 'beeps', 'machines', 'morse'] as const;
export interface Calls extends Layer {
  /** The bell of a tool, from the town where it was called. False = not heard (too soon, or off the screen). */
  note(station: string | undefined, sid: string): boolean;
  /**
   * The speaker of a computer node: a beep for every flash of a line (when it is lit, ms from now), an
   * octave lower if the call failed. It has one voice: a line that starts to blink takes over from the last.
   */
  beep(sid: string, flashes: [on: number, off: number][], failed?: boolean): boolean;
  /** Somebody talks at a computer node: the Morse key, `delay` ms from now. The speaker is quiet until it is over. */
  morse(sid: string, strokes: Stroke[], delay?: number): boolean;
}

export function createCalls(ctx: BaseAudioContext, out: AudioNode, level = 1, random: () => number = Math.random): Calls {
  const { amp, chain, glide, texture, master, volume, duck, end } = layer(ctx, out, level, 0.2);
  const hall = ctx.createConvolver();
  hall.buffer = texture(1.9, ctx.sampleRate, add => { for (const side of [-1, 1]) { let v = 0; add(0, 1.88, side, t => { v += (random() * 2 - 1 - v) * (0.5 - 0.22 * t); return v * Math.exp(-t * 3.4); }); } });
  chain(hall, amp(0.5), master);
  /** Each kind of sound has a volume of its own, and sends its part into the hall. */
  const bus = Object.fromEntries(Object.entries({ bells: 0.8, beeps: 0.12, machines: 0.25, morse: 0.15 }).map(([part, echo]) => {
    const g = amp(1); g.connect(master); chain(g, amp(echo), hall);
    return [part, g];
  })) as Record<typeof callParts[number], GainNode>;
  let levels: Record<string, number> = {};
  const off = (part: typeof callParts[number]) => levels[part] === 0;

  let at: Mix['at'] = {}, crowd = 0, last = -1;
  /** Many at once play softer, so that a busy crew is a shimmer and not a hail. */
  const share = (fade: number) => { crowd = 1 + crowd * Math.exp(-(ctx.currentTime - last) / fade); last = ctx.currentTime; return Math.sqrt(crowd); };

  let wave: PeriodicWave | undefined;
  /** What the speaker of each node plays now. */
  const speakers = new Map<string, { hit: GainNode; tone: OscillatorNode; since: number }>();
  /** Until when the Morse key of a node is in use. */
  const keys = new Map<string, number>();
  const reels = new Map<string, { buffer: AudioBuffer; starts: number[] }>();
  /** The machines that run now, by node and station. */
  const running = new Map<string, { gain: GainNode; pan: StereoPannerNode; source: AudioBufferSourceNode; since: number }>();
  function reel(station: string) {
    let r = reels.get(station);
    if (!r) {
      const { wave, starts }: Reel = machines[station](random), buffer = ctx.createBuffer(1, wave.length, RATE);
      buffer.getChannelData(0).set(wave);
      reels.set(station, r = { buffer, starts });
    }
    return r;
  }

  return {
    /** Start the machines of the work that goes on, stop the others. */
    set(mix) {
      at = mix.at;
      const now = ctx.currentTime, on = new Set<string>();
      const many = Object.values(at).reduce((n, { gain, work }) => n + gain * (work?.filter(w => machines[w.station]).length ?? 0), 0);
      for (const [sid, place] of Object.entries(at)) for (const { station, pan: side, calls } of off('machines') ? [] : place.work ?? []) if (machines[station]) {
        const key = sid + '/' + station;
        on.add(key);
        let m = running.get(key);
        if (!m) {
          const { buffer, starts } = reel(station), source = ctx.createBufferSource(), gain = amp(0), pan = ctx.createStereoPanner();
          source.buffer = buffer; source.loop = true; pan.pan.value = side;
          chain(source, gain, pan, bus.machines);
          source.start(0, starts[Math.floor(random() * starts.length)]);
          running.set(key, m = { gain, pan, source, since: now });
        }
        // Many machines share the room, and a long job moves into the background.
        const loud = place.gain * Math.min(1.6, Math.sqrt(calls)) / Math.sqrt(Math.max(1, 0.6 * many + 0.4)) * (0.55 + 0.45 * Math.exp(-(now - m.since) / 6));
        glide(m.gain.gain, loud, now === m.since ? 0.02 : 0.5); glide(m.pan.pan, side, 0.5);
      }
      for (const [key, { gain, pan, source }] of running) if (!on.has(key)) {
        running.delete(key);
        glide(gain.gain, 0, 0.25);
        source.stop(now + 0.6); source.onended = () => { gain.disconnect(); pan.disconnect(); };
      }
    },
    volume, duck,
    parts(to) { levels = to; for (const part of callParts) glide(bus[part].gain, to[part] ?? 1, 0.1); },
    note(station, sid) {
      const place = at[sid], hz = NOTES[station ?? ''], now = ctx.currentTime;
      if (!place || off('bells') || place.kind === 'node' || !hz || now - last < NOTE_GAP) return false;
      const hit = amp(0), pan = ctx.createStereoPanner(), loud = 0.075 * place.gain / share(1.5);
      pan.pan.value = place.pan;
      chain(hit, pan, bus.bells);
      hit.gain.setValueAtTime(0, now); hit.gain.linearRampToValueAtTime(loud, now + 0.006); hit.gain.setTargetAtTime(0, now + 0.006, 0.28);
      for (const [partial, part, fade] of [[1, 1, 0], [2, 0.28, 0.12], [3.01, 0.07, 0.05]]) {
        const o = ctx.createOscillator(), g = amp(part);
        o.frequency.value = hz * partial; o.start(now); o.stop(now + 1.8);
        if (fade) g.gain.setTargetAtTime(0, now, fade);
        chain(o, g, hit);
        if (partial === 1) o.onended = () => { hit.disconnect(); pan.disconnect(); };
      }
      return true;
    },
    beep(sid, flashes, failed = false) {
      const place = at[sid], now = ctx.currentTime, before = speakers.get(sid);
      if (place?.kind !== 'node' || off('beeps') || !failed && now < (keys.get(sid) ?? 0) || before && now - before.since < NOTE_GAP && !failed) return false;
      if (before) { before.hit.gain.cancelScheduledValues(now); before.hit.gain.setTargetAtTime(0, now, 0.002); before.tone.stop(now + 0.02); }
      const hit = amp(0), pan = ctx.createStereoPanner(), loud = 0.06 * place.gain / Math.min(4, share(4)), tone = ctx.createOscillator();
      wave ??= ctx.createPeriodicWave(new Float32Array(SPEAKER.length), new Float32Array(SPEAKER));
      tone.setPeriodicWave(wave); tone.frequency.value = failed ? BEEP / 2 : BEEP;
      pan.pan.value = place.pan;
      chain(tone, hit, pan, bus.beeps);
      for (const [on, off] of flashes) {
        const from = now + on / 1000, to = now + off / 1000;
        hit.gain.setValueAtTime(0, from); hit.gain.linearRampToValueAtTime(loud, from + 0.002);
        hit.gain.setValueAtTime(loud, to - 0.004); hit.gain.linearRampToValueAtTime(0, to);
      }
      tone.start(now); tone.stop(now + flashes[flashes.length - 1][1] / 1000 + 0.02);
      tone.onended = () => { hit.disconnect(); pan.disconnect(); if (speakers.get(sid)?.tone === tone) speakers.delete(sid); };
      speakers.set(sid, { hit, tone, since: now });
      return true;
    },
    morse(sid, strokes, delay = 0) {
      const place = at[sid], now = ctx.currentTime;
      if (place?.kind !== 'node' || off('morse')) return false;
      const wave = tape(strokes, RATE, random, pitchOf(sid)), buffer = ctx.createBuffer(1, wave.length, RATE), source = ctx.createBufferSource();
      buffer.getChannelData(0).set(wave); source.buffer = buffer;
      const gain = amp(0.34 * place.gain), pan = ctx.createStereoPanner(), from = now + Math.max(0, delay) / 1000;
      pan.pan.value = place.pan;
      chain(source, gain, pan, bus.morse);
      source.start(from, Math.max(0, -delay) / 1000); keys.set(sid, from + wave.length / RATE);
      source.onended = () => { gain.disconnect(); pan.disconnect(); };
      return true;
    },
    stop() { at = {}; end([...running.values()].map(m => m.source)); },
  };
}
