/** A computer node whose account is out of quota: a barrier tape around the board, with warning lights and the time left. */
import { bevel, fill } from './node-art.js';
import { BLINK_MS } from './siren.js';
import { newPicture } from './canvas.js';
import { countdown, lastSl, liveWindow } from '/lib/statusline.mjs';
/** The window that is used up, the week before the five hours. Sessions of one account share their windows and only the one
 * that works hears the news: whoever has the same time of reset knows it for the others. */
export function limitOf(s, sessions, now) {
    for (const of of ['seven', 'five']) {
        const own = liveWindow(lastSl(s)?.[of], now);
        if (!own)
            continue;
        const full = (pct) => Math.round(pct) >= 100;
        if (full(own.pct) || own.resets && Object.values(sessions).some(o => { const w = o.sl?.[of]; return w && w.resets === own.resets && full(w.pct); }))
            return { of, resets: own.resets };
    }
    return null;
}
const tones = { five: { tape: '#ffcf1a', dark: '#6b5200', glint: '#a98a2a', hot: '#fffbe0' }, seven: { tape: '#ff3b36', dark: '#5e1013', glint: '#a84a45', hot: '#ffe9e4' } };
const DOT = 4, WIDE = 18, ROUND = 10, STEP_MS = 90;
/** Is this point on the board, or at most `m` outside of it? The dark lower edge of the board counts as board. */
function within(x, y, m, H) {
    const level = Math.max(28, Math.min(H - 28, y)), side = 24 - m + Math.max(0, 76 - Math.min(level, H - level));
    return y >= 28 - m && y < H - 14 + m && x >= side && x < 1000 - side;
}
/** The tape in dots of the board, `n` steps on: 1 = its colour, 0 = black. It runs clockwise. */
export function tape(H, n) {
    const dots = [];
    for (let y = 8; y < H + 12; y += DOT)
        for (let x = 4; x < 996; x += DOT) {
            if (!within(x, y, WIDE, H) || within(x, y, 0, H))
                continue;
            const hem = !within(x, y, WIDE - 3, H), left = x < 100, top = y < 76, right = x > 900, low = y > H - 76;
            // on two of the corners the stripes would lie along the tape: there they lean the other way
            const along = left && top || right && low ? (x - y) / (2 * DOT) : (x + y) / DOT, back = low && !right || left || right && low;
            const u = Math.floor(along) + (back ? n : -n);
            dots.push([x, y, !hem && (u % ROUND + ROUND) % ROUND < ROUND / 2 ? 1 : 0]);
        }
    return dots;
}
const rolls = new Map();
/** One of the pictures of a tape, a pixel for each dot. */
function picture(H, of, n) {
    const key = [H, of, n].join();
    let cv = rolls.get(key);
    if (!cv) {
        const made = newPicture(250, Math.ceil((H + 16) / DOT));
        for (const [x, y, on] of tape(H, n))
            fill(made.g, x / DOT, y / DOT, 1, 1, on ? tones[of].tape : '#0b0d10');
        if (rolls.size > 120)
            rolls.clear();
        rolls.set(key, cv = made.cv);
    }
    return cv;
}
const beacons = (H) => [[250, 20], [750, 20], [984, H * 0.3], [984, H * 0.7], [820, H - 5], [180, H - 5], [16, H * 0.7], [16, H * 0.3]];
/** The lights blink all at once. With reduced motion they stay on. */
const shine = (now, still) => still || Math.floor(now / BLINK_MS) % 2 === 0;
export const limitLamps = (b, limit, now, still) => shine(now, still) ? beacons(b.baseHeight).map(([x, y]) => ({ x, y, w: 26, h: 20, r: 80, c: tones[limit.of].tape, a: 0.9 })) : [];
export function drawLimit(g, b, limit, now, still) {
    const H = b.baseHeight, tone = tones[limit.of], cv = picture(H, limit.of, still ? 0 : Math.floor(now / STEP_MS) % ROUND), smooth = g.imageSmoothingEnabled;
    g.imageSmoothingEnabled = false;
    g.drawImage(cv, 0, 0, cv.width * DOT, cv.height * DOT);
    g.imageSmoothingEnabled = smooth;
    const on = shine(now, still);
    for (const [x, y] of beacons(H)) {
        bevel(g, x - 17, y - 14, 34, 28, '#05070a', 6);
        bevel(g, x - 14, y - 11, 28, 22, '#4b5561', 5);
        bevel(g, x - 11, y - 8, 22, 16, on ? tone.tape : tone.dark, 5);
        fill(g, x - 7, y - 5, on ? 14 : 5, on ? 8 : 3, on ? tone.hot : tone.glint);
    }
}
/** The plate with the time left. It is the switch of the alarm as well (`rings`: it can be heard). Where it is, on the board. */
export function limitLabel(g, b, limit, t, now, rings = false) {
    const says = limit.resets ? t[limit.of] + ' · ' + t.resets.replace('{}', countdown(limit.resets - now / 1000)) : t[limit.of];
    g.font = 'bold 23px "Leelawadee UI", "Segoe UI", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const w = Math.min(600, (g.measureText(says)?.width || 0) + 92), x = 500 - w / 2, y = b.baseHeight - 31, { tape, glint } = tones[limit.of];
    bevel(g, x - 4, y - 4, w + 8, 46, tape, 8);
    bevel(g, x, y, w, 38, '#0b0d10', 6);
    g.fillStyle = tape;
    g.fillText(says, 522, y + 20, w - 68);
    // a loudspeaker in dots of 3: with waves, or crossed out
    const dot = (dx, dy, dw, dh, c) => fill(g, x + 14 + dx * 3, y + 7 + dy * 3, dw * 3, dh * 3, c), c = rings ? tape : glint;
    dot(0, 3, 2, 2, c);
    dot(2, 2, 1, 4, c);
    dot(3, 1, 1, 6, c);
    dot(4, 0, 1, 8, c);
    if (rings) {
        dot(6, 3, 1, 2, c);
        dot(7, 1, 1, 1, c);
        dot(7, 6, 1, 1, c);
        dot(8, 2, 1, 4, c);
    }
    else
        for (const [dx, dy] of [[6, 2], [8, 2], [7, 3], [7, 4], [6, 5], [8, 5]])
            dot(dx, dy, 1, 1, c);
    return { x: x - 4, y: y - 4, w: w + 8, h: 46 };
}
