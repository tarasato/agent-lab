// What the two sounds of the map have in common, the ambient one (ambient.ts) and that of the tool calls (calls.ts):
// the way to the speaker, with a volume of its own, and a few short names for the Web Audio API.
import type { Mix } from './ambient.js';

export interface Layer {
  /** What is heard where the camera is now. */
  set(mix: Mix, seconds?: number): void;
  volume(level: number): void;
  /** How loud each of its sounds is: 1 = as it was made, 0 = off. */
  parts(levels: Record<string, number>): void;
  /** Step back while an alert plays. */
  duck(seconds: number): void;
  stop(): void;
}

/** Brings a bed to about -25 LUFS at full volume, so 15 dB below an alert at the volumes a new page starts with. */
const LOUD = 1.4;

export function layer(ctx: BaseAudioContext, out: AudioNode, level: number, fadeIn: number) {
  const amp = (value: number) => { const g = ctx.createGain(); g.gain.value = value; return g; };
  const filter = (type: BiquadFilterType, hz: number, q = 0.7, db = 0) => {
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = hz; f.Q.value = q; f.gain.value = db;
    f.frequency.automationRate = 'k-rate'; // they only move slowly
    return f;
  };
  /** Connect in a row and return the last one. */
  const chain = <T extends AudioNode>(...nodes: [...AudioNode[], T]): T => {
    nodes.reduce((a, b) => { a.connect(b); return b; });
    return nodes[nodes.length - 1] as T;
  };
  const goals = new WeakMap<AudioParam, number>();
  const glide = (param: AudioParam, value: number, seconds: number) => {
    if (Math.abs((goals.get(param) ?? Infinity) - value) < 0.004) return;
    goals.set(param, value);
    param.cancelScheduledValues(ctx.currentTime);
    param.setTargetAtTime(value, ctx.currentTime, Math.max(0.001, seconds / 3));
  };
  /** A stereo loop, painted once. What runs over its end goes on at its start. */
  function texture(seconds: number, hz: number, paint: (add: (at: number, length: number, pan: number, wave: (t: number) => number) => void) => void) {
    const n = Math.round(seconds * hz), buffer = ctx.createBuffer(2, n, hz), left = buffer.getChannelData(0), right = buffer.getChannelData(1);
    paint((at, length, pan, wave) => {
      const l = Math.cos((pan + 1) * Math.PI / 4), r = Math.sin((pan + 1) * Math.PI / 4), from = Math.round(at * hz);
      for (let i = 0, end = length * hz; i < end; i++) { const v = wave(i / hz), j = (from + i) % n; left[j] += v * l; right[j] += v * r; }
    });
    return buffer;
  }

  const master = amp(0), ducked = amp(1);
  chain(master, filter('highpass', 48, 0.6), ducked, out);
  glide(master.gain, LOUD * level, fadeIn);
  return {
    amp, filter, chain, glide, texture, master,
    volume(level: number) { glide(master.gain, LOUD * level, 0.2); },
    duck(seconds: number) {
      const now = ctx.currentTime;
      ducked.gain.cancelScheduledValues(now);
      ducked.gain.setTargetAtTime(0.3, now, 0.05);
      ducked.gain.setTargetAtTime(1, now + seconds, 0.5);
    },
    /** Fade out, and with it everything that still plays. */
    end(sources: AudioScheduledSourceNode[]) {
      glide(master.gain, 0, 0.6);
      for (const s of sources) s.stop(ctx.currentTime + 1);
      setTimeout(() => ducked.disconnect(), 1000);
    },
  };
}
