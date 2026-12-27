// The sounds that Agent Lab has of its own, for the alerts that need no preset: a few struck bars each, painted
// as sums of fading tones. There are no audio files.
import { RATE, ring } from './machines.js';
import type { Kind } from './presets.js';

type Note = [at: number, hz: number, loud: number];
/** The parts of a struck bar: how much higher than the note, how loud, and how much sooner they fade. */
const bell = [[1, 1, 1], [2.76, 0.32, 2.4], [5.4, 0.12, 5]], wood = [[1, 1, 1], [2, 0.5, 1.5], [3, 0.3, 2.2], [4, 0.12, 3]];

export const chimes: Partial<Record<Kind, { seconds: number; fade: number; bar: number[][]; notes: Note[] }>> = {
  // up a chord, and the last note rings on
  main: { seconds: 2.2, fade: 3, bar: bell, notes: [[0, 523.25, 0.26], [0.11, 659.26, 0.26], [0.22, 783.99, 0.28], [0.36, 1046.5, 0.38]] },
  // two short ones
  sub: { seconds: 1, fade: 6, bar: bell, notes: [[0, 783.99, 0.34], [0.1, 1046.5, 0.38]] },
  // down, dull and out of tune with each other
  failed: { seconds: 1.4, fade: 4, bar: wood, notes: [[0, 311.13, 0.36], [0.24, 220, 0.48]] },
};

export function chime(kind: Kind) {
  const { seconds, fade, bar, notes } = chimes[kind]!, wave = new Float32Array(Math.round(seconds * RATE));
  for (const [at, hz, loud] of notes) {
    for (const [high, part, soon] of bar) ring(wave.subarray(Math.round(at * RATE)), hz * high, loud * part, fade * soon);
  }
  return wave;
}
