/** How the power of a computer node goes and comes back. The picture (node-art.ts) and the sounds, made here so that they need
 * no file, follow the same times. */
import { clamp, line, sine, sweep } from './siren.js';
/** When each of the ten tool blocks goes dark or comes back, and the main agent after them (ms). */
export const DOWN = { block: (i) => 150 + 160 * i, main: 2200 };
export const BOOT = { block: (i) => 500 + 170 * i, main: 2500, end: 4200 };
/** The same noise every time. */
const noise = (seed) => () => (seed = Math.imul(seed, 1103515245) + 12345 | 0) / 2147483648;
function made(seconds, rate, loud, at) {
    const n = Math.round(seconds * rate), wave = new Float32Array(n);
    let top = 0;
    for (let i = 0; i < n; i++)
        top = Math.max(top, Math.abs(wave[i] = at(i / rate)));
    return wave.map((v, i) => v / top * loud * clamp((n - i) / rate / 0.08));
}
/** One small thing goes out: a chip whose tone sinks, a job like a disk that runs down, a workflow step by step. */
export function goesOut(part, rate) {
    const hiss = noise(5), air = sweep();
    let p = 0, q = 0;
    const click = (t) => t < 0 ? 0 : hiss() * Math.exp(-t / 0.004) * 0.9 + sine(150 * t) * Math.exp(-t / 0.03);
    if (part === 'sub') {
        const hz = line([0, 720], [0.12, 560], [0.5, 210], [1, 85]);
        return made(1.1, rate, 0.7, t => { p += hz(t) / rate; return click(t) * 0.7 + (sine(p) + 0.35 * sine(2 * p) + 0.2 * sine(3 * p)) * clamp(t / 0.01) * Math.exp(-t / 0.36) * (0.75 + 0.25 * sine(23 * t)); });
    }
    if (part === 'job') {
        const turns = line([0, 34], [0.5, 19], [1.1, 7], [1.5, 2]), whine = line([0, 380], [1.5, 60]);
        return made(1.5, rate, 0.7, t => {
            p += turns(t) / rate;
            q += whine(t) / rate;
            const tick = Math.exp(-(p % 1) * 9);
            return click(t) * 0.5 + (air(hiss(), 300 + 1500 * Math.exp(-t / 0.5), 2, rate).band * 3.2 * tick + 0.5 * (2 * (q % 1) - 1) * (0.4 + 0.6 * tick)) * Math.exp(-t / 0.7);
        });
    }
    const steps = [523, 392, 311, 196], phases = steps.map(() => 0);
    return made(1.9, rate, 0.7, t => steps.reduce((sum, hz, i) => {
        const age = t - i * 0.24;
        phases[i] += hz * (1 - 0.45 * clamp((age - 0.1) / 0.7)) / rate;
        return age < 0 ? sum : sum + click(age) * 0.4 + (sine(phases[i]) + 0.4 * sine(2 * phases[i]) + 0.25 * sine(3 * phases[i])) * clamp(age / 0.008) * Math.exp(-age / 0.33);
    }, 0));
}
/** The power is back: a relay, the fans and the hum rise, a tone for every block that lights up, and a chord when the main agent opens its eyes. */
export function bootUp(rate) {
    const hiss = noise(9), air = sweep(), hum = line([0, 30], [1.2, 62], [2.5, 98], [4.8, 98]), fan = line([0, 90], [1.6, 620], [2.6, 900], [4.8, 700]);
    const loud = line([0, 0], [0.25, 0.7], [2.4, 1], [3.2, 0.7], [4.8, 0]), scale = [262, 294, 330, 392, 440, 523, 587, 659, 784, 880], chord = [392, 523, 659, 1047];
    let p = 0;
    return made(4.8, rate, 0.8, t => {
        p += hum(t) / rate;
        let v = (0.5 * (sine(p) + 0.6 * sine(2 * p) + 0.4 * sine(3 * p) + 0.2 * sine(5 * p)) + 1.1 * air(hiss(), fan(t), 1.2, rate).band) * loud(t);
        for (const [at, hz] of [[0, 62], [0.17, 84]])
            if (t >= at) {
                const a = t - at;
                v += 1.3 * sine(hz * a) * Math.exp(-a / 0.07) + 0.8 * hiss() * Math.exp(-a / 0.006);
            }
        scale.forEach((hz, i) => { const a = t - BOOT.block(i) / 1000; if (a >= 0 && a < 0.6)
            v += 0.5 * (sine(hz * a) + 0.3 * sine(3 * hz * a)) * clamp(a / 0.004) * Math.exp(-a / 0.07); });
        chord.forEach((hz, i) => { const a = t - BOOT.main / 1000 - i * 0.07; if (a >= 0)
            v += 0.5 * (sine(hz * a) + 0.35 * sine(2.001 * hz * a)) * clamp(a / 0.012) * Math.exp(-a / 0.75); });
        return Math.tanh(v * 0.7);
    });
}
