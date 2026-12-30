import { newPicture } from './canvas.js';
/** Grey for a height: 3 steps for each px, so 85 px are the most. */
export const greyOf = (z) => { const n = Math.max(0, Math.min(255, Math.round(z * 3))); return `rgb(${n},${n},${n})`; };
/** Paint them from low to high, so that what stands on a board is higher than the board. */
export function drawTall(g, list) {
    for (const { x, y, w, h, z, cut = 0 } of [...list].sort((a, b) => a.z - b.z)) {
        g.fillStyle = greyOf(z);
        if (!cut) {
            g.fillRect(x, y, w, h);
            continue;
        }
        g.beginPath();
        for (const [i, [px, py]] of [[x + cut, y], [x + w - cut, y], [x + w, y + cut], [x + w, y + h - cut], [x + w - cut, y + h], [x + cut, y + h], [x, y + h - cut], [x, y + cut]].entries())
            if (i)
                g.lineTo(px, py);
            else
                g.moveTo(px, py);
        g.closePath();
        g.fill();
    }
}
const spots = new Map(), SPOT = 32;
/** A round spot of light, painted once for each colour. */
function spot(c) {
    let cv = spots.get(c);
    if (!cv) {
        if (spots.size > 80)
            spots.clear();
        const made = newPicture(SPOT * 2, SPOT * 2), light = made.g.createRadialGradient(SPOT, SPOT, 0, SPOT, SPOT, SPOT);
        for (const [at, a] of [[0, 'ff'], [0.25, 'a6'], [0.55, '40'], [1, '00']])
            light.addColorStop(at, c + a);
        made.g.fillStyle = light;
        made.g.fillRect(0, 0, SPOT * 2, SPOT * 2);
        spots.set(c, cv = made.cv);
    }
    return cv;
}
/** A box of light: boxes in each other, so that it fades to its edge. */
const RINGS = 9;
function boxLight(g, { x, y, w = 0, h = 0, r, c, a }, strength) {
    g.fillStyle = c;
    for (let i = 0; i < RINGS; i++) {
        const out = r * i / RINGS;
        g.globalAlpha = Math.max(0, Math.min(1, a * strength * 2 * (RINGS - i) / (RINGS * (RINGS + 1))));
        g.beginPath();
        g.roundRect(x - w / 2 - out, y - h / 2 - out, w + 2 * out, h + 2 * out, 6 + out);
        g.fill();
    }
}
export function drawLamps(g, list, strength = 1) {
    g.globalCompositeOperation = 'lighter';
    for (const l of list)
        if (l.w)
            boxLight(g, l, strength);
        else {
            g.globalAlpha = Math.max(0, Math.min(1, l.a * strength));
            g.drawImage(spot(l.c), l.x - l.r, l.y - l.r * 0.8, l.r * 2, l.r * 1.6);
        }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
}
/** The silhouettes of what `paint` draws, all of them `z` tall, laid over what `g` has where they are higher. */
export function silhouettes(g, w, h, scale, z, paint) {
    const one = newPicture(w, h);
    one.g.setTransform(scale, 0, 0, scale, 0, 0);
    paint(one.g);
    one.g.setTransform(1, 0, 0, 1, 0, 0);
    one.g.globalAlpha = 1;
    one.g.globalCompositeOperation = 'source-in';
    one.g.fillStyle = greyOf(z);
    one.g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'lighten';
    g.drawImage(one.cv, 0, 0);
    g.globalCompositeOperation = 'source-over';
}
