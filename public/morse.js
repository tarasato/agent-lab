// Morse code: what a computer node keys while somebody talks there. The texts are the short ones of a
// telegraph operator: who is called, and what it is about. What was really said never gets here.
const CODE = {
    A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--',
    N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
    0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.', '?': '..--..',
};
/** Length of a dot in ms: about 22 words a minute. A dash has three of them, the pause between letters too. */
export const DOT = 55;
/** The strokes of a text, from `at` on. Words are seven dots apart. */
export function key(text, at = 0, back = false) {
    const out = [];
    let t = at;
    for (const ch of text.toUpperCase()) {
        if (ch === ' ') {
            t += 4 * DOT;
            continue;
        }
        for (const s of CODE[ch] || '') {
            const on = t;
            t += (s === '.' ? 1 : 3) * DOT;
            out.push({ on, off: t, back });
            t += DOT;
        }
        t += 2 * DOT;
    }
    return out;
}
/** The first letters and digits of a name, as a call sign. A name in another script has none. */
export const callSign = (name, other = 'AG') => (name.normalize('NFD').toUpperCase().match(/[A-Z0-9]/g) || []).slice(0, 3).join('') || other;
/** `to` is called, told what kind of message it is, and answers R (received). */
export function message(to, about) {
    const say = key(to + ' ' + about);
    return [...say, ...key('R', say[say.length - 1].off + 5 * DOT, true)];
}
/** Is the key down, `age` ms after the start? null: the message is over, or has not begun. */
export function keyed(strokes, age) {
    if (age < 0 || age >= strokes[strokes.length - 1].off)
        return null;
    return strokes.some(({ on, off }) => age >= on && age < off);
}
/** Pitch of the two sides, Hz. */
const TONES = [660, 495];
/** Every station has a pitch of its own, so that two at once can be told apart. */
export const pitchOf = (sid) => [1, 1.2, 0.84, 1.1, 0.92][[...sid].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 5];
/** The whole message as sound: the tone, and the brass key that clacks down on its contact and springs back up. */
export function tape(strokes, rate, random = Math.random, pitch = 1) {
    const wave = new Float32Array(Math.ceil((strokes[strokes.length - 1].off / 1000 + 0.12) * rate));
    /** A knock: a short burst of noise with the ring of the brass, over the thud of the wooden base. */
    const knock = (ms, loud, ring, thud) => {
        const from = Math.round(ms / 1000 * rate), hard = loud * (0.8 + 0.4 * random());
        let low = 0;
        for (let i = 0; i < 0.05 * rate && from + i < wave.length; i++) {
            const t = i / rate, n = random() * 2 - 1;
            low += (n - low) * 0.35;
            wave[from + i] += hard * ((n - low) * 0.8 * Math.exp(-t * 900) + 0.4 * Math.sin(2 * Math.PI * ring * t) * Math.exp(-t * 320) + 0.7 * Math.sin(2 * Math.PI * thud * t) * Math.exp(-t * 110));
        }
    };
    for (const { on, off, back } of strokes) {
        const from = Math.round(on / 1000 * rate), n = Math.round((off - on) / 1000 * rate), step = 2 * Math.PI * TONES[+back] * pitch / rate, soft = 0.005 * rate;
        for (let i = 0; i < n; i++)
            wave[from + i] += 0.5 * Math.min(1, i / soft, (n - i) / soft) * (Math.sin(step * i) + 0.12 * Math.sin(3 * step * i));
        knock(on, 0.55, 2900, 190);
        knock(off, 0.3, 3700, 260);
    }
    return wave;
}
