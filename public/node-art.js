import { along } from '/lib/board.mjs';
import { staticSize } from '/lib/city.mjs';
import { share } from '/lib/runs.mjs';
import { agentCount, clock, colors, overNote, jobCounts, jobNote, lasted, lastOutput, led, progress, elapsed, runTitle } from './runs.js';
import { CPAL } from './city-art.js';
import { newPicture } from './canvas.js';
import { LINGER, measured, blocks, branch, trunk, main, centre, between, toStation, activeStation, failed, stations, workOf, BURST, FAR, FLASHES, TALK_MS, TRAVEL, USER } from './node.js';
import { keyed } from './morse.js';
import { BOOT, DOWN } from './power-sounds.js';
import { plain, skins } from './skins.js';
const gold = '#ffd480', ink = '#06111f', mint = '#55ffce', white = '#eef8ff';
const accents = ['#62edff', '#ff9b63', '#ffd02e', '#b4f88b', '#bda0ff', '#ff90d1', '#ffb96c', '#63ffcf', '#83baff', '#97f5e1'];
const icons = [
    ['111101111', '100111001', '100010001', '100010001', '100010001', '111101111', '000111000'],
    ['000000110', '000001011', '000010101', '000101010', '001010100', '010101000', '011110000', '111000000'],
    ['110000000', '011000000', '001100000', '000110000', '001100000', '011001111', '110001111'],
    ['011111110', '000101000', '000101000', '001000100', '001111100', '010111010', '011101110', '111111111'],
    ['001111100', '010010010', '100101001', '111111111', '100101001', '010010010', '001111100'],
    ['001000100', '001000100', '111111111', '010000010', '001111100', '000010000', '000011110'],
    ['000001111', '000011101', '000111011', '011111110', '110111100', '000101100', '110001000', '100010000'],
    ['001111100', '011000110', '110010011', '110101011', '010010010', '001000100', '000111000', '000111000'],
    ['000111000', '000101000', '000111000', '000010000', '011111110', '010000010', '111000111', '111000111'],
    ['011111110', '100000001', '101010101', '100000001', '011111110', '001100000', '001000000'],
];
/** The picture and the colour of each kind of work, for the signs of a village too. */
export const signs = Object.fromEntries(stations.map((id, i) => [id, { icon: icons[i], color: accents[i] }]));
export function fill(g, x, y, w, h, color) {
    g.fillStyle = color;
    g.fillRect(Math.round(x), Math.round(y), w, h);
}
export function bevel(g, x, y, w, h, c, d = 5) {
    fill(g, x + d, y, w - 2 * d, h, c);
    fill(g, x, y + d, w, h - 2 * d, c);
    fill(g, x + d / 2, y + d / 2, w - d, h - d, c);
}
function line(g, pts, color, w) {
    g.strokeStyle = color;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++)
        g.lineTo(pts[i].x, pts[i].y);
    g.stroke();
}
/** Copper without power. It keeps its shine low, so that a lit trace (see trace()) stands out. */
function copper(g, pts, lanes = false) {
    if (lanes)
        for (const d of [-8, 8]) {
            const p = pts.map(a => ({ x: a.x, y: a.y + d }));
            line(g, p, '#281c19', 5);
            line(g, p, '#b06a38', 2);
        }
    line(g, pts, '#301e18', 7);
    line(g, pts, '#96592c', 4);
    line(g, pts, '#d39a58', 2);
}
function via(g, x, y, c) {
    bevel(g, x - 5, y - 5, 10, 10, c, 3);
    fill(g, x - 3, y - 3, 6, 6, ink);
}
function ic(g, b) {
    const { x, y, w, h } = b;
    bevel(g, x - 3, y - 2, w + 6, h + 10, '#02091499');
    for (let a = 8; a < w - 4; a += 10)
        for (const j of [y - 8, y + h - 1]) {
            fill(g, x + a, j, 6, 10, '#a56841');
            fill(g, x + a, j, 4, 8, gold);
        }
    for (let a = 7; a < h - 4; a += 10)
        for (const i of [x - 8, x + w - 1]) {
            fill(g, i, y + a, 10, 6, '#9e6b47');
            fill(g, i, y + a, 10, 4, gold);
        }
    bevel(g, x, y, w, h + 3, '#050b17', 8);
    bevel(g, x + 2, y + 2, w - 4, h - 5, '#5b6b7c');
    bevel(g, x + 4, y + 5, w - 8, h - 10, '#1e2e41');
    bevel(g, x + 7, y + 7, w - 14, h - 15, '#091524', 3);
    fill(g, x + 6, y + 6, 4, 4, white);
}
/** Where the board begins at the left, at this height: its corners are cut off. */
const sideOf = (y, H) => 24 + Math.max(0, 76 - Math.min(y, H - y));
/** Only the board itself, for as long as it is on its way to another size. */
export function withinBoard(g, H) {
    g.beginPath();
    for (let y = 28; y < H - 28; y += 4) {
        const x = sideOf(y, H);
        g.rect(x, y, 1000 - 2 * x, Math.min(4, H - 28 - y) + 0.5);
    }
    g.clip();
}
/** A board on its way from one size to another: the larger picture of the two, as far as its lower edge is now. */
export function drawSliding(g, was, is, now, skin) {
    const H = now.base, { edge } = skins[skin], top = was.base > is.base ? was : is, rack = was.all - was.base > is.all - is.base ? was : is;
    for (let y = H - 104; y < H - 28; y += 4) {
        const x = sideOf(y, H);
        fill(g, x - 4, y + 3, 1008 - 2 * x, 15, '#081b25');
    }
    g.save();
    withinBoard(g, H);
    g.drawImage(top.cv, 0, 0, top.w, top.all);
    g.restore();
    for (let y = H - 104; y < H - 28; y += 4) {
        const x = sideOf(y, H);
        fill(g, x, y, 5, 4, edge);
        fill(g, 995 - x, y, 5, 4, edge);
    }
    const x = sideOf(H - 28, H);
    fill(g, x, H - 32, 1000 - 2 * x, 4, edge);
    if (rack.all - rack.base < 1)
        return;
    g.save();
    g.beginPath();
    g.rect(-20, H - 28, rack.w + 40, now.all - H + 28);
    g.clip();
    g.drawImage(rack.cv, 0, H - rack.base, rack.w, rack.all);
    g.restore();
}
/** The power goes or comes back: the tool blocks one after the other. The face follows by itself (powerless()). */
export function drawPower(g, dark, age) {
    if (age < 0 || age > (dark ? DOWN.main : BOOT.end))
        return;
    g.save();
    blocks.forEach((block, i) => {
        const at = age - (dark ? DOWN : BOOT).block(i), { x, y, w, h } = block, color = accents[i];
        // it struggles before it goes, and flashes twice before it stays
        const a = dark ? (at > 0 ? Math.max(0, 1 - at / 140) : at > -260 && Math.floor(at / 45) % 2 ? 0.15 : 0.55)
            : at < 0 || at > 60 && at < 120 ? 0 : Math.min(1, (BOOT.end - age) / 900);
        if (!a)
            return;
        g.globalAlpha = a;
        if (!dark && at < 420)
            pulse(g, trunk(block), color, at / 420, false);
        fill(g, x, y, w, h, color + '38');
        g.strokeStyle = color;
        g.lineWidth = 4;
        g.strokeRect(x + 2, y + 2, w - 4, h - 4);
        light(g, { x: x + w - 11, y: y + 12 }, color);
    });
    g.restore();
}
/** Is the main chip without power at this moment? It flickers before it goes out. */
export const powerless = (dark, age) => dark ? age > DOWN.main || age > DOWN.main - 900 && Math.floor(age / 90) % 3 === 0 : age < BOOT.main;
/** The skin that a node has as long as nobody picks one. */
export const ownSkin = (city) => plain[city.seed % plain.length];
export function buildNodeStatic(city, board, skin = ownSkin(city)) {
    const { w, h, s } = staticSize(city.w, city.h);
    const { cv, g } = newPicture(w, h);
    g.scale(s, s);
    let seed = city.seed;
    // The pattern is made in bands from the top, so that a board that grows keeps the part that it had.
    const BAND = 76, bands = (each) => { for (let k = 0; k * BAND < H; k++) {
        seed = Math.imul(city.seed + 1, 7919 * k + 1);
        for (let j = 0; j < 9; j++)
            rnd();
        each(k * BAND);
    } };
    const rnd = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    const { base, mask, edge, print } = skins[skin];
    const H = board.baseHeight;
    // Stepped chamfers, edge plating and the dark laminated edge underneath.
    g.beginPath();
    for (let y = 28; y < H - 28; y += 4) {
        const x = sideOf(y, H) + (rnd() < 0.3 ? 4 : 0);
        fill(g, x - 4, y + 3, 1008 - 2 * x, 15, '#081b25');
        g.rect(x, y, 1000 - 2 * x, 4);
        fill(g, x, y, 1000 - 2 * x, 4, edge);
        if (y > 28 && y < H - 32)
            fill(g, x + 5, y, 990 - 2 * x, 4, base);
    }
    g.save();
    g.clip();
    if (print === 'carbon')
        for (let y = 0; y < H; y += 8)
            for (let x = 0; x < 1000; x += 8)
                fill(g, x, y, 8, 8, (x + y) / 8 % 4 < 2 ? '#ffffff0b' : '#00000038');
    if (print === 'camo')
        bands(top => {
            for (let i = 0; i < BAND / 5; i++) {
                const x = rnd() * 1000, y = top + rnd() * BAND, color = ['#57683d', '#232d1d', '#77734c'][i % 3];
                for (let j = 0; j < 5; j++)
                    bevel(g, x + rnd() * 70, y + rnd() * 36, 40 + rnd() * 60, 18 + rnd() * 26, color, 8);
            }
        });
    bands(top => { for (let i = 0; i < BAND * 4; i++)
        fill(g, rnd() * 1000, top + rnd() * BAND, 6, 6, rnd() < 0.6 ? '#ffffff08' : '#00041116'); });
    bands(top => {
        for (let j = 0; j < BAND / 4; j++) {
            const x = Math.floor(rnd() * 1000), y = Math.floor(top + rnd() * BAND), dir = rnd() < 0.5 ? -1 : 1;
            for (let i = 0; i < 3; i++) {
                const a = y + 7 * i;
                line(g, [{ x, y: a }, { x: x + dir * 52, y: a }, { x: x + dir * 80, y: a + 28 }, { x: x + dir * 142, y: a + 28 }], mask, 2);
            }
            via(g, x, y, j % 6 ? edge : gold);
        }
    });
    bands(top => {
        for (let j = 0; j < BAND / 11; j++) {
            const x = rnd() * 950 + 24, y = top + rnd() * BAND;
            if (y < 40 || y > H - 50)
                continue;
            for (let k = 0; k < 3; k++) {
                fill(g, x, y + k * 12, 18, 8, '#bec6ae');
                fill(g, x + 4, y + k * 12, 10, 8, j % 4 ? '#101b29' : '#bd7234');
                fill(g, x + 4, y + k * 12, 10, 2, j % 4 ? '#455269' : gold);
            }
        }
    });
    g.restore();
    const port = board.socket, side = port.h > port.w;
    const plug = centre(port);
    for (const corner of [100, 900])
        for (const y of [46, H - 46]) {
            if (y > 46 && corner === 100 && !side && plug.y > main.y)
                continue;
            // Where the fibre comes round there is no room for a screw.
            if (y === 46 && plug.x !== 500 && (corner < 500) === (plug.x < 500))
                continue;
            const x = corner;
            bevel(g, x - 12, y - 10, 24, 24, ink);
            bevel(g, x - 10, y - 10, 20, 20, gold);
            bevel(g, x - 7, y - 7, 14, 14, '#536071', 4);
            fill(g, x - 6, y - 1, 12, 3, ink);
        }
    for (const x of [308, 692]) {
        for (const y of [74, 108, 330, 364]) {
            bevel(g, x - 14, y - 10, 30, 30, '#081622', 8);
            bevel(g, x - 13, y - 13, 26, 26, '#748a9c', 8);
            bevel(g, x - 11, y - 13, 22, 20, '#ccdae1');
            fill(g, x - 7, y - 9, 14, 4, white);
            fill(g, x - 6, y - 4, 13, 3, '#5d7182');
            fill(g, x - 1, y - 9, 3, 13, '#5d7182');
        }
        for (let i = 0; i < 10; i++)
            for (let j = 0; j < 2; j++) {
                const a = x + (x < 500 ? 34 : -144) + i * 12, y = 52 + j * 12;
                fill(g, a, y, 12, 12, ink);
                fill(g, a + 2, y + 2, 8, 8, '#b3833c');
                fill(g, a + 2, y + 2, 6, 6, gold);
            }
    }
    for (const block of blocks)
        copper(g, trunk(block), true);
    for (const right of [false, true]) {
        const x = right ? 748 : 252;
        copper(g, [{ x, y: 94 }, { x, y: 410 }]);
        if (board.chips.size > 1)
            copper(g, [{ x: 500, y: 291 }, { x: 500, y: 334 }, { x: right ? 544 : 456, y: 378 }, { x, y: 378 }], true);
        for (const b of blocks)
            if ((b.x > 500) === right)
                copper(g, toStation(board.overflow, b).slice(-4));
    }
    for (const c of board.chips.values())
        if (c.slot >= 0)
            for (const right of [false, true])
                copper(g, branch(c.box, right));
    for (const c of board.chips.values())
        if (c.slot >= 0)
            ic(g, c.box);
    if (board.more.length)
        ic(g, board.overflow);
    blocks.forEach(({ x, y, w, h }, i) => {
        for (let a = 16; a < w - 6; a += 16)
            for (const v of [y - 5, y + h])
                fill(g, x + a, v, 8, 6, gold);
        bevel(g, x - 4, y - 2, w + 8, h + 9, ink, 8);
        bevel(g, x, y, w, h, '#708494');
        bevel(g, x + 4, y + 4, w - 8, h - 8, '#122336');
        fill(g, x + 9, y + 6, w - 18, 2, '#334556');
        icons[i].forEach((row, j) => { for (let k = 0; k < row.length; k++)
            if (row[k] === '1')
                fill(g, x + 13 + k * 4, y + 11 + j * 4, 4, 4, accents[i]); });
        fill(g, x + w - 14, y + 9, 6, 6, '#607382');
    });
    ic(g, main);
    for (const x of [417, 564])
        for (let j = 0; j < 3; j++)
            fill(g, x, 168 + j * 15, 19, 5, '#455d68');
    g.save();
    g.translate(plug.x, plug.y);
    if (side)
        g.rotate(Math.PI / 2);
    bevel(g, -28, -18, 56, 36, ink);
    for (let i = 0; i < 5; i++) {
        fill(g, -24 + i * 10, -14, 8, 28, '#788b9d');
        fill(g, -24 + i * 10, -14, 4, 28, '#bbcdda');
    }
    g.restore();
    /** A board below the controller: its name plate, and the plug where the feed comes in. */
    const plugged = ({ x, y, w, h }, feed) => {
        bevel(g, x - 4, y - 3, w + 8, h + 11, ink, 13);
        bevel(g, x, y, w, h, edge, 11);
        bevel(g, x + 4, y + 4, w - 8, h - 8, '#102237', 9);
        bevel(g, x + 8, y + 7, w - 16, 39, '#203854', 6);
        // The plug sits at the left end of the name plate, or on top of it.
        const [from, to] = feed.slice(-2), above = from.x === to.x;
        copper(g, feed);
        for (let j = -2; j <= 2; j++)
            if (above)
                fill(g, to.x - 1 + 5 * j, y - 9, 3, 16, gold);
            else
                fill(g, x - 8, to.y - 1 + 5 * j, 16, 3, gold);
        for (const i of [x + 24, x + w - 24])
            via(g, i, y + 26, gold);
    };
    if (board.bay) {
        plugged(board.bay.box, board.bay.feed);
        for (const { box: r } of board.bay.slots) {
            bevel(g, r.x - 4, r.y - 3, r.w + 8, r.h + 7, '#4d6880', 5);
            bevel(g, r.x - 1, r.y - 1, r.w + 2, r.h + 2, ink, 4);
            for (let j = 10; j < r.w - 12; j += 14)
                fill(g, r.x + j, r.y - 6, 7, 5, gold);
        }
    }
    for (const e of board.expansions) {
        const { x, y, w } = e.box;
        plugged(e.box, e.feed);
        for (const p of e.blocks)
            copper(g, p.input);
        bevel(g, x + w / 2 - 17, y + 41, 34, 11, ink, 3);
        bevel(g, x + w / 2 - 15, y + 43, 30, 7, gold, 3);
        for (const p of e.blocks) {
            for (const c of p.chips) {
                line(g, c.path, '#60879d', 2);
                const r = c.box;
                bevel(g, r.x - 2, r.y - 1, r.w + 4, r.h + 4, '#658097', 4);
                bevel(g, r.x, r.y, r.w, r.h, ink, 4);
                for (let j = 6; j < r.w - 4; j += 10)
                    for (const d of [-4, r.h])
                        fill(g, r.x + j, r.y + d, 4, 4, gold);
            }
        }
    }
    return cv;
}
/** What stands on a computer node, for the shader: the board over the ground, and the packages and boards on it. */
export function nodeTall(b) {
    const board = 13, on = (r, z, m = 4, cut = 4) => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m + 4, z: board + z, cut });
    return [{ x: 24, y: 28, w: 952, h: b.baseHeight - 44, z: board, cut: 48 }, on(main, 16, 4, 8), ...blocks.map(r => on(r, 9, 4, 8)),
        ...[...b.chips.values()].filter(c => c.slot >= 0 && !c.end).map(c => on(c.box, 9)), ...(b.more.length ? [on(b.overflow, 9)] : []),
        ...[...(b.bay ? [b.bay.box] : []), ...b.expansions.map(e => e.box)].map(r => on(r, 0, 4, 13)),
        ...(b.bay?.slots || []).map(s => on(s.box, 7)), ...b.expansions.flatMap(e => e.blocks.flatMap(p => p.chips.map(c => on(c.box, 6, 2))))];
}
/** The colour of the tool that the main agent uses, else that of its board. */
function faceColor(b, effective, skin, asleep) {
    const a = b.chips.get('main')?.agent, st = !asleep && a ? activeStation(a, effective(a)) : null;
    return st ? signs[st].color : skins[skin].face;
}
/** Its lights: the face of the main agent, the blocks where work is done, the chips and the cards of what runs. */
export function nodeLamps(b, now, effective, asleep, skin) {
    const at = (r, reach, c, a) => ({ ...centre(r), w: r.w, h: r.h, r: reach, c, a }), boards = [...(b.bay ? [b.bay.box] : []), ...b.expansions.map(e => e.box)];
    const list = [at(main, 90, faceColor(b, effective, skin, asleep), asleep ? 0.25 : 0.55), ...boards.map(r => at(r, 60, '#2c8fd0', asleep ? 0.12 : 0.35))];
    if (asleep)
        return list;
    for (const c of b.chips.values()) {
        const p = power(c, now, effective);
        if (c.end || !p.on && !p.fail)
            continue;
        if (c.slot >= 0)
            list.push(at(c.box, 46, p.color, 0.7));
    }
    // one light for a block, however many agents work there: many of the same colour would add up to white
    for (const [block, color] of litBlocks(b, now, effective))
        list.push(at(block, 60, color, 0.7));
    for (const s of b.bay?.slots || [])
        if (s.job?.state === 'running')
            list.push(at(s.box, 30, colors.running, 0.5));
    return list;
}
const face = (g, size) => { g.font = 'bold ' + size + 'px "Leelawadee UI", "Segoe UI", sans-serif'; };
const mono = (g, size) => { g.font = '600 ' + size + 'px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace'; };
const fits = new Map();
/** A whole name in a box of w × h: the largest type (`max` at most) and the lines that it takes. The text of
 * a program (`least`) breaks anywhere if it has to, and is cut before its type gets smaller than that. */
function fit(g, name, w, h, max, least = 0) {
    const key = [name, w, h, max, least].join('|'), known = fits.get(key);
    if (known)
        return known;
    (least ? mono : face)(g, 20);
    const wide = (s) => (g.measureText(s)?.width || 0) / 20;
    const letters = (s) => s.match(/\P{M}\p{M}*/gu) || [];
    let size = max, lines = [name];
    /** Lines that end after one of these words, or inside of one that is longer than a line. Is there room for them all? */
    const wrap = (words) => {
        for (size = max; size > 6; size = size > least ? Math.max(least, size - 0.5) : 0) {
            lines = [''];
            for (const word of words)
                for (const part of wide(word.trimEnd()) * size > w ? letters(word) : [word]) {
                    if (lines.at(-1) && wide((lines.at(-1) + part).trimEnd()) * size > w)
                        lines.push('');
                    lines[lines.length - 1] += part;
                }
            if (lines.length * size * 1.15 <= h)
                return true;
        }
        return false;
    };
    if (!wrap(name.match(/[^\s/:,_-]*[\s/:,_-]*/g)) && least && !wrap(letters(name))) {
        size = least;
        lines.length = Math.max(1, Math.floor(h / size / 1.15));
        const last = letters(lines.pop());
        while (last.length && wide(last.join('') + '…') * size > w)
            last.pop();
        lines.push(last.join('').trimEnd() + '…');
    }
    if (fits.size > 5000)
        fits.clear();
    const best = { size, lines: lines.map(s => s.trim()) };
    fits.set(key, best);
    return best;
}
function text(g, s, x, y, max, size, color) { label(g, { size, lines: [s] }, x, y, max, color); }
function label(g, { size, lines }, x, y, max, color, type = face) {
    type(g, size);
    g.fillStyle = color;
    lines.forEach((s, i) => g.fillText(s, x, y + (i - (lines.length - 1) / 2) * size * 1.15, max));
}
/** What a program wrote last, in a small terminal: in type of `max` when there is room for all of it. */
export function terminal(g, s, { x, y, w, h }, max, least, color, edge = 1) {
    g.fillStyle = ink;
    g.fillRect(x, y, w, h);
    g.strokeStyle = color + '80';
    g.lineWidth = edge;
    g.strokeRect(x, y, w, h);
    g.textAlign = 'left';
    label(g, fit(g, s, Math.floor(w - max * 0.8), h - 2, max, least), x + max * 0.4, y + h / 2 + 0.5, w, '#c9ffe2', mono);
}
/** What a step is up to, for the eye that skims: a mark and a word say the same as the colour. What runs has lights(). */
const marks = {
    done: ['000000011', '000000111', '110001110', '111011100', '011111000', '001110000', '000100000'],
    coming: ['1111111', '0100010', '0011100', '0001000', '0010100', '0111110', '1111111'],
    waiting: ['0011100', '0011100', '0011100', '0011100', '0000000', '0011100', '0011100'],
    failed: ['1100011', '1110111', '0111110', '0011100', '0111110', '1110111', '1100011'],
    stopped: ['1111111', '1111111', '1111111', '1111111', '1111111', '1111111', '1111111'],
};
/** Whole runs of dots that overlap a little, so that no seams show at any zoom. One shape: it may be see-through. */
function mark(g, rows, x, y, dot, color) {
    g.fillStyle = color;
    g.beginPath();
    rows.forEach((row, j) => { for (const m of row.matchAll(/1+/g))
        g.rect(x + m.index * dot, y + j * dot, m[0].length * dot, dot * 1.12); });
    g.fill();
}
/** Something runs: a field of lights over w × h, `cols` in a row. Each goes on, off and to another colour on its own. */
function lights(g, x, y, w, h, cols, gap, now) {
    const size = (w - (cols - 1) * gap) / cols, n = cols * Math.round((h + gap) / (size + gap)), seed = Math.round(x) * 7919 + Math.round(y) * 104729;
    for (let i = 0; i < n; i++) {
        g.fillStyle = led(seed + i, now) ?? '#9fc4e61e';
        g.fillRect(x + i % cols * (size + gap), y + Math.floor(i / cols) * (size + gap), size, size);
    }
}
/** The mark of a state in a field that is 7 dots high. */
export function stateMark(g, state, x, y, dot, color, now) {
    if (state === 'running')
        lights(g, x, y, 7 * dot, 7 * dot, dot > 2 ? 4 : 3, 1, now);
    else
        mark(g, marks[state], x, y, dot, color);
}
/** How wide it is, in dots. */
export const markWidth = (state) => (state === 'running' ? 7 : marks[state][0].length);
const backs = { running: '#08304a', done: '#0b2b20', coming: '#0d1a2b', waiting: '#38290a', failed: '#3a121d', stopped: '#1e1a34' };
const busy = ['coming', 'done', 'stopped', 'failed', 'waiting', 'running'];
const atWork = (p) => p.phase.state === 'running' || p.phase.state === 'waiting';
/** Live layer for a run. Wires, sockets and solder mask stay on the cached board. */
export function drawExpansions(g, b, t, now, still, asleep) {
    /** One card per step: a strip in the colour of its state, then its name, crew and how far it is. */
    const card = (p, i, active) => {
        const a = p.phase, { x, y, w, h } = p.box, cx = x + w / 2, color = colors[a.state];
        const live = active && atWork(p), coming = a.state === 'coming';
        bevel(g, x, y, w, h, backs[a.state], 5);
        if (live) {
            g.strokeStyle = color + '45';
            g.lineWidth = 12;
            g.strokeRect(x, y, w, h);
        }
        g.strokeStyle = coming ? color + '90' : color;
        g.lineWidth = live ? 4 : 2;
        if (coming)
            g.setLineDash([9, 7]);
        g.strokeRect(x, y, w, h);
        g.setLineDash([]);
        fill(g, x, y, w, 32, coming ? '#22344b' : color);
        // a light runs over the strip of a step at work
        if (live && !still) {
            const u = x - 40 + ((now / 1700 + i * 0.3) % 1) * (w + 40), from = Math.max(x, u), to = Math.min(x + w, u + 40);
            if (to > from)
                fill(g, from, y, to - from, 32, '#ffffff66');
        }
        const tone = coming ? '#b9c9e0' : '#04121f', word = String(i + 1).padStart(2, '0') + '  ' + t[a.state], tick = active && !still ? now : 0;
        face(g, 21);
        const left = markWidth(a.state) * 3 + 9, wide = Math.min(w - 20 - left, g.measureText(word)?.width || 0), x0 = cx - (left + wide) / 2;
        if (a.state === 'running')
            fill(g, x0 - 3, y + 2, 27, 28, ink);
        stateMark(g, a.state, x0, y + 5.5, 3, tone, tick);
        text(g, word, x0 + left + wide / 2, y + 17, w - 20 - left, 21, tone);
        label(g, fit(g, a.name || t.other, w - 16, 27, 23), cx, y + 51, w - 16, coming ? '#a9b9d2' : white);
        if (!a.count)
            return;
        text(g, agentCount(a.count, t) + ' · ' + elapsed(a, now), cx, y + 74, w - 12, 17, '#c4d6ea');
        // done and failed in full, the rest of the agents seen so far as an open track
        const bar = x + 14, len = w - 28, part = (n) => Math.round(len * n / Math.max(1, a.count));
        fill(g, bar, y + 88, len, 7, live ? color + '3c' : '#ffffff1c');
        fill(g, bar, y + 88, part(a.done), 7, colors.done);
        if (a.failed)
            fill(g, bar + part(a.done), y + 88, part(a.failed), 7, colors.failed);
        const counts = [['done', a.done], ['running', a.working], ['waiting', a.waiting], ['failed', a.failed]].filter(([, n]) => n);
        counts.forEach(([k, n], j) => {
            const px = cx + (j - (counts.length - 1) / 2) * 45;
            stateMark(g, k, px - 19, y + 100, 2, colors[k], tick);
            text(g, String(n), px + 10, y + 107.5, 24, 17, colors[k]);
        });
    };
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const e of b.expansions) {
        const r = e.run, mid = centre(e.title);
        g.save();
        if (r.end !== null || asleep) {
            fill(g, e.box.x, e.box.y, e.box.w, e.box.h, '#050d1e55');
            g.globalAlpha = 0.76;
        }
        const active = !asleep && r.end === null, shows = active && !still;
        // Copper shines on its own: without power it goes dim here, so a lit branch stands out.
        for (const p of e.blocks)
            if (p.phase.state === 'coming')
                line(g, p.input, '#0a1728b8', 8);
        if (active)
            trace(g, [e.feed], colors[r.state]);
        // The branch that is busiest comes last: it owns the stem they share.
        const tree = e.blocks.filter(p => p.phase.state !== 'coming').sort((p, q) => busy.indexOf(p.phase.state) - busy.indexOf(q.phase.state));
        for (const p of tree) {
            if (active && atWork(p))
                trace(g, [p.input], colors[p.phase.state]);
            else
                line(g, p.input, colors[p.phase.state], 5);
        }
        // A call blinks all the way from the controller to the agent, and so does news of the step or the run.
        const lines = [{ pts: e.feed, color: colors[r.state], at: Math.max(e.beat, e.sent), w: 5 },
            ...tree.map(p => ({ pts: p.input, color: colors[p.phase.state], at: Math.max(p.beat, p.sent), w: 5 }))];
        text(g, [runTitle(r, t), t[r.state], elapsed(r, now), agentCount(r.count, t), progress(r, t)].join('   ·   '), mid.x, mid.y, e.title.w - 58, 23, colors[r.state]);
        for (const [i, p] of e.blocks.entries()) {
            for (const c of p.chips) {
                const { worker, box: r } = c, pos = centre(r), signal = colors[worker.state], on = active && worker.end === null;
                if (on)
                    line(g, c.path, signal, 3);
                lines.push({ pts: c.path, color: signal, at: c.beat, w: 3 });
                if (on)
                    fill(g, r.x, r.y, r.w, r.h, signal + '30');
                // its light is on the side where the wire comes in
                const side = c.path.at(-1).x > pos.x ? -1 : 1;
                fill(g, side > 0 ? r.x + 3 : r.x + r.w - 8, r.y + 3, 5, r.h - 6, signal);
                label(g, fit(g, (worker.state === 'failed' ? '× ' : '') + worker.label, r.w - 22, r.h - 4, 16), pos.x + side * 3, pos.y, r.w - 18, on ? white : signal);
                if (on || worker.state === 'failed') {
                    g.strokeStyle = signal;
                    g.lineWidth = 2;
                    g.strokeRect(r.x, r.y, r.w, r.h);
                }
            }
        }
        if (shows) {
            blink(g, lines, now);
            // the result of a finished agent goes up into its step and on to the next one
            for (const p of e.blocks)
                for (const { worker, path } of p.chips) {
                    const age = worker.end === null ? Infinity : now - worker.end;
                    if (p.next && age >= 0 && age < 1800) {
                        light(g, age < 600 ? along([...path].reverse(), age / 600) : along(p.next, (age - 600) / 1200), colors[worker.state], 5);
                    }
                }
        }
        e.blocks.forEach((p, i) => card(p, i, active));
        g.restore();
    }
}
/** How far a job is. The bar of one that does not say is a row of lights, and is gone with its end. */
export function track(g, job, x, y, w, h, now, still) {
    const color = colors[job.state], far = share(job);
    if (far !== null) {
        g.fillStyle = color + '30';
        g.fillRect(x, y, w, h);
        g.fillStyle = color;
        g.fillRect(x, y, w * far, h);
    }
    else if (job.state === 'running' && w > h)
        lights(g, x, y, w, h, Math.max(1, Math.round(w / h / 1.8)), h * 0.3, still ? 0 : now);
}
/** What runs in the background, also while the agents of the node sleep. The light of a card that has news blinks with the feed. */
export function drawBay(g, bay, t, who, now, still, hot) {
    const on = bay.jobs.some(j => j.endedAt === null), tint = on ? colors.running : colors.coming, { box, title } = bay;
    g.save();
    g.textBaseline = 'middle';
    if (on)
        trace(g, [bay.feed], tint);
    g.textAlign = 'center';
    text(g, [t.jobs.title, jobCounts(bay.jobs, t), ...(bay.more ? ['+' + bay.more + ' ' + t.jobs.more] : [])].join('   ·   '), centre(title).x, centre(title).y, title.w - 58, 23, tint);
    for (const { job, box: r, beat } of bay.slots) {
        if (!job) {
            g.setLineDash([9, 7]);
            g.lineWidth = 2;
            g.strokeStyle = colors.coming + '50';
            g.strokeRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
            g.setLineDash([]);
            continue;
        }
        const color = colors[job.state], live = job.state === 'running', x = r.x + 66, end = r.x + r.w - 12, low = r.y + 56;
        const news = still ? null : flicker(now - beat), sizeOf = (s) => g.measureText(s)?.width || 0;
        fill(g, r.x, r.y, r.w, r.h, backs[job.state]);
        if (news ?? !live)
            fill(g, r.x, r.y, 52, r.h, color);
        else if (live)
            fill(g, r.x, r.y, 52, r.h, ink);
        if (!live)
            stateMark(g, job.state, r.x + 26 - markWidth(job.state) * 2, r.y + r.h / 2 - 14, 4, '#04121f', now);
        else if (news === null)
            lights(g, r.x + 3.5, r.y + 5.5, 45, 69, 4, 3, still ? 0 : now);
        g.textAlign = 'right';
        const time = lasted(job, now), out = lastOutput(job, now, t), helper = r.w > 500 && job.aid !== 'main' ? who(job.aid) + '  ·  ' : '';
        text(g, time, end, r.y + 21, 130, 24, live ? white : '#c4d6ea');
        let left = end - sizeOf(time) - 14;
        if (live) {
            const when = clock(job);
            text(g, when, left, r.y + 22, r.w * 0.3, 17, color);
            left -= sizeOf(when) + 10;
        } // since when, by the clock
        const note = !live ? overNote(job) : out ? out.after : helper + jobNote(job, now, t), size = out ? 16 : 19;
        text(g, note, end, low, r.w * 0.6, size, live ? '#c4d6ea' : color);
        const right = note ? end - Math.min(r.w * 0.6, sizeOf(note)) - 12 : end;
        g.textAlign = 'left';
        label(g, fit(g, job.label || t.jobs.title, left - x, 34, 26), x, r.y + 21, left - x, white);
        if (out) {
            text(g, helper + out.before, x, low, r.w * 0.4, size, live ? '#c4d6ea' : color);
            const from = x + Math.min(r.w * 0.4, sizeOf(helper + out.before)) + 10;
            terminal(g, out.line, { x: from, y: low - 18, w: right - from, h: 37 }, 18, 14, color);
        }
        else
            track(g, job, x, low - 6, right - x, 12, now, still);
        if (live || hot(job.id)) {
            g.strokeStyle = hot(job.id) ? white : color;
            g.lineWidth = 3;
            g.strokeRect(r.x, r.y, r.w, r.h);
        }
    }
    const news = Math.max(-Infinity, ...bay.slots.map(s => s.beat));
    if (!still)
        blink(g, [{ pts: bay.feed, color: tint, at: news, w: 5 }], now);
    g.restore();
}
/** Powered traces of one colour: an even light from end to end, until something is sent (see blink()).
 * They are one path, so that the glow does not add up where they share a bus. */
function trace(g, paths, color) {
    g.beginPath();
    for (const pts of paths)
        pts.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y));
    for (const [w, c] of [[13, color + '2c'], [8, color + '66'], [4, color], [1.5, '#ffffff88']]) {
        g.lineWidth = w;
        g.strokeStyle = c;
        g.stroke();
    }
}
/** Is a light that started to blink `age` ms ago on (true), off (false), or done with it (null)? */
export const flicker = (age) => (age >= 0 && age < BURST ? FLASHES.some(([on, off]) => age >= on && age < off) : null);
/** Something is sent: the whole trace flashes and goes dark, a few times in a second. Flashes come last, so
 * that a wire which many agents share stays bright while any of them sends. */
function blink(g, signals, now) {
    const sent = signals.map(s => ({ ...s, flash: flicker(now - s.at) })).filter(s => s.flash !== null);
    for (const { pts, w } of sent.filter(s => !s.flash)) {
        line(g, pts, '#07101ce0', w + 5);
        line(g, pts, '#5a3a22', w - 1);
    }
    for (const { pts, color, w } of sent.filter(s => s.flash)) {
        line(g, pts, color + '50', w * 2 + 8);
        line(g, pts, color, w + 3);
        line(g, pts, '#ffffff', w - 0.5);
    }
}
export function light(g, p, color, r = 5) {
    fill(g, p.x - r * 2, p.y - r * 2, r * 4, r * 4, color + '3a');
    fill(g, p.x - r, p.y - r, r * 2, r * 2, color);
    fill(g, p.x - r / 2, p.y - r / 2, r, r, white);
}
export function pulse(g, pts, color, u, still) {
    line(g, pts, color + '44', 8);
    line(g, pts, color, 3);
    if (!still)
        light(g, along(pts, u), color);
}
/** A number from 0 to 1 that is always the same for `n`. */
const dice = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
/** Eyes that shut for a moment, and every fourth time twice. */
const shut = (now) => {
    const n = Math.floor(now / 3700), age = now - n * 3700 - dice(n) * 2500;
    return age >= 0 && age < 130 || dice(n + 0.5) < 0.25 && age >= 260 && age < 390;
};
/** A colour in the dark: half of it, on the chip. */
const dim = (c) => '#' + [1, 3, 5].map((i, k) => Math.round((parseInt(c.slice(i, i + 2), 16) + [9, 21, 36][k]) / 2).toString(16).padStart(2, '0')).join('');
/** The face on the main controller, in the colour of the tool it uses, or of its board. It looks at the block where the main agent works and nods along, looks around when
 * there is nothing to do, looks up when it waits for you, moves its mouth with the Morse key and sleeps with the node. */
export function drawFace(g, b, now, effective, still, asleep, skin, seed = 0) {
    const a = b.chips.get('main')?.agent, t = now + seed % 9973, waiting = a?.status === 'waiting', fail = !!a && failed(a, now);
    const st = a && activeStation(a, effective(a)), block = blocks.find(k => k.id === st), said = still || asleep ? null : spoken(b, now);
    const speaks = said?.from === 'main', glad = a?.status === 'idle' && now - a.since >= 0 && now - a.since < 4000;
    let x = 0, y = 0, dx = 0, dy = 0;
    if (!still && !asleep) {
        const n = Math.floor(t / 1900);
        if (waiting) {
            dy = -3;
            x = Math.floor(t / 600) % 2 ? 2 : -2;
        }
        else if (block) {
            // now and then a look at something else
            const to = dice(n) < 0.2 ? { x: 500, y: 300 } : centre(block);
            dx = Math.sign(to.x - 500) * 7;
            dy = Math.max(-3, Math.min(4, (to.y - 185) / 25));
            y = Math.floor(t / 280) % 2 ? 2 : 0;
        }
        else {
            dx = Math.round(dice(n) * 2 - 1) * 6;
            dy = Math.round(dice(n + 0.3) * 2 - 1) * 2;
            y = Math.floor(t / 1400) % 2 ? 1 : 0;
        }
        if (glad) {
            dx = 0;
            y = Math.floor(t / 180) % 2 ? -4 : 0;
        }
        if (fail) {
            dx = dy = y = 0;
            x = Math.floor(t / 110) % 2 ? 3 : -3;
        } // it shakes its head
    }
    const own = faceColor(b, effective, skin, asleep), tint = asleep ? dim(own) : fail ? CPAL.red : own;
    // the amber lamp flashes: on a golden face it would not stand out otherwise
    const lamp = fail ? CPAL.red : waiting ? (still || t % 1200 < 800 ? CPAL.amber : ink) : speaks && said.on ? white : tint;
    for (const side of [417, 564])
        fill(g, side, 183, 19, 5, tint);
    bevel(g, 462 + x, 163 + y, 76, 44, tint, 9);
    bevel(g, 470 + x, 170 + y, 60, 28, ink, 6);
    fill(g, 497 + x, 151 + y, 6, 14, tint);
    fill(g, 493 + x, 147 + y, 14, 8, lamp);
    for (const ear of [452, 538])
        fill(g, ear + x, 174 + y, 10, 22, tint);
    for (const eye of [480 + x + dx, 510 + x + dx]) {
        const top = 177 + y + dy - (speaks ? 3 : 0);
        if (fail && !asleep)
            mark(g, ['10001', '01010', '00100', '01010', '10001'], eye - 2, 177 + y, 3, white);
        else if (asleep || !still && !glad && shut(t))
            fill(g, eye - 1, 185 + y, 12, 3, asleep ? '#9fc3cf' : white);
        else if (glad) {
            fill(g, eye, 180 + y, 10, 4, white);
            fill(g, eye - 3, 184 + y, 4, 5, white);
            fill(g, eye + 9, 184 + y, 4, 5, white);
        }
        else
            fill(g, eye, top, 10, speaks ? 12 : 15, white);
    }
    if (fail && !asleep)
        fill(g, 494 + x, 193 + y, 12, 3, white);
    else if (speaks)
        fill(g, 494 + x + dx / 2, (said.on ? 190 : 192) + y, 12, said.on ? 6 : 2, white);
}
const layers = new WeakMap();
export const repaint = (b) => { layers.delete(b); };
/** What the trace of a chip shows: where it leads, whether it has power and in which colour. A chip that
 * waits or has just stopped keeps the trace of its last station. */
function power(c, now, effective) {
    const a = c.agent, waiting = a.status === 'waiting', st = activeStation(a, effective(a));
    const fail = failed(a, now);
    const i = blocks.findIndex(b => b.id === (st || c.lane));
    return { st, fail, waiting, on: !!st || waiting, block: blocks[i], color: waiting ? CPAL.amber : fail ? CPAL.red : i < 0 ? '#7991aa' : accents[i] };
}
/** The blocks where somebody works, each with its colour; red and amber win. */
function litBlocks(b, now, effective) {
    const lit = new Map();
    for (const c of b.chips.values()) {
        const p = c.end ? null : power(c, now, effective);
        if (p?.block && p.on && lit.get(p.block) !== CPAL.red)
            lit.set(p.block, p.color);
    }
    return lit;
}
const rest = [0, 0];
const moving = {
    // a page of the book turns
    microscope: { dot: () => rest, extra: n => { const c = 7 - n % 10; return c > 0 && c !== 4 ? [1, 2, 3, 4].map(r => [c, r, white]) : []; } },
    // the pencil writes a line
    computer: { dot: (c, r, n) => [n % 8 / 2, n % 2 ? -0.5 : 0], extra: n => Array.from({ length: n % 8 >> 1 }, (_, i) => [i, 8, white]) },
    // the prompt waits, and its cursor blinks
    flask: { dot: (c, r, n) => c > 4 && r > 4 ? (n % 6 < 3 ? [0, 0, white] : null) : [n % 12 < 2 ? 0.5 : 0, 0] },
    // it boils
    centrifuge: { dot: (c, r, n) => r > 4 && (c + r + n) % 5 === 0 ? [0, 0, white] : rest, extra: n => [[4, 5 - n % 7, white], [n % 14 < 7 ? 3 : 5, 5 - (n + 3) % 7, white]] },
    // the globe turns
    antenna: { dot: (c, r) => r === 0 || r === 6 || r === 3 || c === 0 || c === 8 || (c === 1 || c === 7) && r % 4 === 1 ? rest : null,
        extra: n => [1, 2, 4, 5].flatMap(r => [0, 4].map(k => (n / 2 + k) % 8 | 0).filter(c => c > (r % 4 === 1 ? 1 : 0) && c < 8 - (r % 4 === 1 ? 1 : 0)).map(c => [c, r, white])) },
    // the plug goes in, and there is power
    tube: { dot: (c, r, n) => [0, n % 10 < 3 ? -1 : 0, n % 10 > 2 && r > 3 && r === 4 + (n % 10 - 3 >> 1) ? white : undefined] },
    // the rocket shakes over its flame
    rocket: { dot: (c, r, n) => c < 2 && r > 5 ? (n % 2 ? [-0.5, 0.5, '#ffd02e'] : [0, 0, '#ff5a3c']) : [0.5 + n % 2 * 0.25, -0.5 - n % 2 * 0.25] },
    // an idea: the bulb lights up
    console: { dot: (c, r, n) => n % 12 < 5 && r < 6 ? [0, 0, white] : rest, extra: n => n % 12 < 5 ? [[-1, 1], [9, 1], [-1, 4], [9, 4]] : [] },
    // the order goes down, and the new ones appear
    summon: { dot: (c, r, n) => { const k = n % 14; return r > 5 && k < 4 ? null : [0, r > 5 && k === 4 ? -0.5 : 0, k < 7 && (k === r || k === r + 1) || r > 5 && k < 7 ? white : undefined]; } },
    // somebody types
    talk: { dot: (c, r, n) => r === 2 && c > 1 && c < 7 ? [0, n % 6 === c - 2 >> 1 ? -1 : 0, white] : rest },
};
const crossed = ['011000110', '011101110', '001111100', '000111000', '001111100', '011101110', '011000110'];
const inside = new Map();
/** The ground of a lit block: its tint over the dark of the package. */
function groundOf(color) {
    let c = inside.get(color);
    if (!c)
        inside.set(color, c = '#' + [1, 3, 5].map((i, k) => Math.round(parseInt(color.slice(i, i + 2), 16) * 0.157 + [18, 35, 54][k] * 0.843).toString(16).padStart(2, '0')).join(''));
    return c;
}
/** The pictures of the tools in use move. With reduced motion they keep still. */
export function drawTools(g, b, now, effective, still, asleep) {
    if (still || asleep)
        return;
    const n = Math.floor(now / 130) % 5040; // all the rounds above fit in it
    for (const [{ id, x, y, h }, color] of litBlocks(b, now, effective)) {
        const { icon, color: own } = signs[id], { dot, extra } = moving[id], put = (c, r, to) => fill(g, x + 13 + c * 4, y + 11 + Math.round(r * 4), 4, 4, to);
        fill(g, x + 7, y + 8, 46, h - 14, groundOf(color));
        if (color === CPAL.red) {
            // it failed: the picture jolts, and a cross takes its place
            const cross = n % 8 > 3, jolt = n % 2 ? 0.5 : -0.5;
            (cross ? crossed : icon).forEach((row, r) => { for (let c = 0; c < row.length; c++)
                if (row[c] === '1')
                    put(c + jolt, r, cross ? white : CPAL.red); });
            continue;
        }
        icon.forEach((row, r) => { for (let c = 0; c < row.length; c++)
            if (row[c] === '1') {
                const d = dot(c, r, n);
                if (d)
                    put(c + d[0], r + d[1], d[2] || own);
            } });
        for (const [c, r, to] of extra?.(n) || [])
            put(c, r, to || own);
    }
}
/** Where the line of a talk ends when the other side has no chip on this board: the user, or an agent of another session. */
const outside = { x: 572, y: 373, w: 132, h: 42 };
const lastSaid = (b, now) => b.talk.filter(m => now >= m.at && now < m.end + LINGER).at(-1) || null;
const here = (b, id) => { const c = b.chips.get(id); return c && !c.end ? c : null; };
const farEnd = (b, m) => here(b, m.from) ? here(b, m.to) ? null : m.to : m.from;
/** Who talks to whom: a line from the one over the Chat block to the other, and light that runs along it. It is bright
 * while the Morse key is down. */
export function drawTalk(g, b, now, still, asleep) {
    const m = asleep ? null : lastSaid(b, now);
    if (!m)
        return;
    const chat = blocks.find(k => k.id === 'talk'), tone = signs.talk.color, y = outside.y + outside.h / 2;
    const leg = (id) => { const c = here(b, id); return c ? toStation(c.box, chat) : [{ x: outside.x + outside.w, y }, { x: chat.x, y }]; };
    const pts = [...leg(m.from), ...leg(m.to).reverse()], path = measured(pts), on = !still && !!keyed(m.strokes, now - m.at);
    line(g, pts, '#07101ce0', 12);
    line(g, pts, tone + (on ? '70' : '40'), 20);
    line(g, pts, tone, on ? 9 : 6);
    if (on)
        line(g, pts, white, 4.5);
    if (!still)
        for (let d = (now - m.at) * 0.35 % 110; d < path.length; d += 110) {
            const p = path.at(d);
            fill(g, Math.round(p.x) - 6, Math.round(p.y) - 6, 12, 12, white);
        }
    g.strokeStyle = tone;
    g.lineWidth = 4;
    g.strokeRect(chat.x + 2, chat.y + 2, chat.w - 4, chat.h - 4);
    if (!farEnd(b, m))
        return;
    const { x, y: top, w, h } = outside;
    bevel(g, x - 3, top - 3, w + 6, h + 6, tone);
    bevel(g, x + 1, top + 1, w - 2, h - 2, '#0b2030');
}
/** On a busy rack, reuse one transparent overlay for steady traces. What is being sent goes
 * on last so a later stroke on a shared bus cannot cover it. */
export function drawNode(ctx, b, now, effective, still, asleep) {
    if (asleep && b.next === Infinity)
        return;
    let g = ctx, cache;
    if (b.chips.size > 21) {
        let key = b.signature;
        for (const c of b.chips.values()) {
            // During power transitions or a blink, draw directly until the state settles.
            if (c.end || now - c.born < TRAVEL || c.agent.status === 'waiting') {
                key = '';
                break;
            }
            const { st, fail } = power(c, now, effective);
            key += '|' + c.slot + ':' + (st || '-') + (fail ? '!' : '');
        }
        if (key) {
            let layer = layers.get(b);
            if (!layer || layer.cv.height !== b.height) {
                const { w, h } = staticSize(1000, b.height);
                layer = { ...newPicture(w, h), key: '' };
                layers.set(b, layer);
            }
            if (layer.key === key) {
                ctx.drawImage(layer.cv, 0, 0);
                if (!still)
                    drawSent(ctx, b, now, effective);
                return;
            }
            layer.key = key;
            cache = layer.cv;
            g = layer.g;
            g.clearRect(0, 0, cache.width, cache.height);
        }
    }
    else
        layers.delete(b);
    const lit = new Map(), powered = new Map();
    const shown = [...b.chips.values()].filter(c => !asleep || c.end).map(chip => {
        const p = power(chip, now, effective), trip = (now - (chip.end || chip.born)) / TRAVEL;
        const travels = chip.slot >= 0 && trip < 1 && (!!chip.end || (!still && p.on));
        if (p.block && p.on && !travels && !chip.end) {
            if (lit.get(p.block.id) !== CPAL.red)
                lit.set(p.block.id, p.color);
            powered.set(p.color, [...powered.get(p.color) || [], toStation(chip.box, p.block)]);
        }
        return { chip, ...p, trip, travels };
    });
    // An agent that waits for an answer breathes.
    const breath = still ? 1 : 0.65 + 0.35 * Math.sin(now * Math.PI / 850);
    for (const [color, paths] of powered) {
        g.globalAlpha = color === CPAL.amber ? breath : 1;
        trace(g, paths, color);
    }
    for (const { chip, fail, waiting, on, color: tint, trip, travels } of shown) {
        const { box: r, slot, end } = chip;
        let color = on || fail ? tint : '#7991aa';
        g.globalAlpha = waiting ? breath : 1;
        if (travels) {
            color = fail ? CPAL.red : mint;
            if (!still)
                pulse(g, between(b.chips.get(chip.parent)?.box || main, r), color, end ? 1 - trip : trip, false);
        }
        else if (end)
            continue;
        if (slot < 0 && on) {
            // the chip lights up in its own shape, brighter to the middle
            for (const d of [8, 22, 38])
                bevel(g, r.x + d, r.y + d, r.w - 2 * d, r.h - 2 * d, color + '0c', 6);
        }
        fill(g, r.x + 14, r.y + 5, r.w - 28, 4, color);
        fill(g, r.x + 14, r.y + r.h - 8, r.w - 28, 3, color);
        if (on || fail || end)
            light(g, { x: r.x + r.w - 10, y: r.y + 10 }, color, 4);
    }
    g.globalAlpha = 1;
    for (const block of blocks) {
        const color = lit.get(block.id);
        if (!color)
            continue;
        const { x, y, w, h } = block;
        fill(g, x, y, w, h, color + '28');
        g.strokeStyle = color;
        g.lineWidth = 4;
        g.strokeRect(x + 2, y + 2, w - 4, h - 4);
        light(g, { x: x + w - 11, y: y + 12 }, color);
    }
    if (cache)
        ctx.drawImage(cache, 0, 0);
    if (!still && !asleep)
        drawSent(ctx, b, now, effective);
}
/** A new call, another station, a failure, a question or the end of the work: the trace of that chip blinks. */
function drawSent(g, b, now, effective) {
    const signals = [], talk = spoken(b, now), chat = blocks.find(k => k.id === 'talk');
    for (const c of b.chips.values()) {
        if (c.end || talk && c.agent.status !== 'waiting' && [talk.from, talk.to].includes(c.agent.id) || now - c.beat >= BURST || (c.slot >= 0 && now - c.born < TRAVEL))
            continue;
        const { block, color } = power(c, now, effective);
        if (block)
            signals.push({ pts: toStation(c.box, block), color, at: c.beat, w: 5 });
    }
    blink(g, signals, now);
    if (!talk)
        return;
    // who talks and who listens: both lines blink in the rhythm of the Morse key
    const ends = [talk.from, talk.to].flatMap(id => { const c = b.chips.get(id); return c && !c.end ? [toStation(c.box, chat)] : []; });
    for (const pts of ends)
        taps(g, pts, accents[blocks.indexOf(chat)], talk.on);
    if (talk.on && ends.length) {
        const { x, y, w, h } = chat;
        g.strokeStyle = white;
        g.lineWidth = 4;
        g.strokeRect(x + 2, y + 2, w - 4, h - 4);
    }
}
/** What is said at this moment, and whether the key is down. */
function spoken(b, now) {
    for (const { from, to, at, strokes } of b.talk) {
        const on = keyed(strokes, now - at);
        if (on !== null)
            return { from, to, on };
    }
    return null;
}
function taps(g, pts, color, on) {
    if (on) {
        line(g, pts, color + '50', 18);
        line(g, pts, color, 8);
        line(g, pts, '#ffffff', 4.5);
    }
    else {
        line(g, pts, '#07101ce0', 10);
        line(g, pts, '#5a3a22', 4);
    }
}
export function nodeLabels(g, b, strings, head, scale, dpr, hot, now, asleep, sessionName = () => '') {
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const text = (s, r, size, color, dx = 0, dy = 0) => {
        const p = centre(r);
        g.font = 'bold ' + Math.min(r.h * 0.58, Math.max(size, 7 * dpr / scale)) + 'px "Leelawadee UI", "Segoe UI", sans-serif';
        g.fillStyle = color;
        g.fillText(s, p.x + dx, p.y + dy, r.w - 20 - dx * 2);
    };
    const frame = (r) => { g.strokeStyle = white; g.lineWidth = 2 * dpr / scale; g.strokeRect(r.x, r.y, r.w, r.h); };
    for (const block of blocks) {
        text(strings.stations[workOf(b, block.id)], block, 26, white, 20);
        if (hot('block', block.id))
            frame(block);
    }
    for (const c of b.chips.values()) {
        const { agent: a, box: r } = c;
        if (c.end && now - c.end > TRAVEL)
            continue;
        if (hot('agent', a.id))
            frame(r);
        if (c.slot === -1) {
            text(head, r, 31, white, 0, 36);
            continue;
        }
        const name = b.names[a.id] || a.label || a.id;
        const color = asleep ? '#90a1b5' : a.status === 'waiting' ? CPAL.amber : failed(a, now) ? CPAL.red : white;
        const p = centre(r);
        label(g, fit(g, name, r.w - 16, r.h - 18, r.w < 100 ? 15 : 22), p.x, p.y, r.w - 12, color);
    }
    if (b.more.length)
        text('+' + b.more.length, b.overflow, 21, gold);
    const m = asleep ? null : lastSaid(b, now), far = m && farEnd(b, m);
    if (m && far) {
        const name = m.via ? strings.via[m.via] : m.sid && sessionName(m.sid) || m.names[far === m.from ? 0 : 1] || strings.someone;
        label(g, fit(g, name, outside.w - 16, outside.h - 6, 24), centre(outside).x, centre(outside).y, outside.w - 12, white);
    }
}
const TRAVEL_MS = 1400;
/** Are its ends lit now? They blink like the light of a network port; with reduced motion they are lit all the while. */
export const talking = (talk, still) => !!talk && talk.age >= 0 && talk.age < TALK_MS && (still || !!flicker(talk.age % BURST));
/**
 * The cable from a computer node to one that its agent opened: a jacket in the colour of the first, plugged into the top of
 * both chips. The plugs blink while the two talk. Lights run through it to the second. A fibre to the Datacenter is thinner and has the colour of its own node.
 */
export function patchCable(g, { pts, length, at }, color, seconds, pixel, asleep, still, talk = null) {
    const unit = Math.max(1.25, Math.min(2.6, pixel)), lit = talking(talk, still);
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.globalAlpha = asleep ? 0.6 : 1;
    for (const [w, c] of [[11, '#030a18'], [8.5, '#22324f'], [6, color]])
        line(g, pts, c, w * unit);
    g.globalAlpha *= 0.4;
    g.translate(-unit, -unit);
    line(g, pts, white, 1.2 * unit);
    g.translate(unit, unit);
    g.globalAlpha = asleep ? 0.6 : 1;
    if (!still && !asleep)
        for (let i = 0, n = Math.max(1, Math.round(length / 420)); i < n; i++) {
            const d = ((i + (seconds * 0.45) % 1) / n) * length;
            for (let j = 5; j >= 0; j--) {
                const p = at(Math.max(0, d - j * 4 * unit)), s = (3.4 - j * 0.4) * unit;
                g.globalAlpha = 1 - j * 0.16;
                fill(g, p.x - s / 2, p.y - s / 2, s, s, white);
            }
        }
    g.globalAlpha = asleep ? 0.6 : 1;
    if (talk && !still && talk.age < TRAVEL_MS) {
        const u = talk.age / TRAVEL_MS;
        g.globalAlpha = 1;
        light(g, at((talk.back ? 1 - u : u) * length), gold, 5 * unit);
    }
    for (const { x, y } of [pts[0], pts[pts.length - 1]]) { // a socket on the rim of the chip, the plug in it, and its boot
        bevel(g, x - 16, y - 12, 32, 20, ink, 4);
        bevel(g, x - 13, y - 9, 26, 14, '#b0c8da', 3);
        if (lit) {
            g.globalAlpha = 1;
            const R = Math.max(30, 13 * pixel);
            for (const [f, tint] of [[1, gold + '55'], [0.72, gold + 'aa'], [0.46, white]]) {
                const r = R * f;
                bevel(g, x - r, y - 16 - r, 2 * r, 2 * r, tint, r * 0.5);
            }
        } // it shows from afar
        fill(g, x - 9, y - 24, 18, 24, ink);
        fill(g, x - 7, y - 22, 14, 21, lit ? gold : '#dbe7f2');
        for (let i = 0; i < 3; i++)
            fill(g, x - 5 + i * 4, y - 7, 2, 6, gold);
        bevel(g, x - 8, y - 36, 16, 15, ink, 3);
        fill(g, x - 6, y - 34, 12, 11, lit ? white : color);
        fill(g, x - 6, y - 30, 12, 2, ink);
        fill(g, x - 6, y - 26, 12, 2, ink);
    }
    g.restore();
}
export function fibre(g, path, color, flow, pixel, working, messages, still, sleeping = false) {
    const unit = Math.max(1.25, Math.min(2, pixel));
    const { pts, length, at, connector } = path;
    const chip = pts[0], core = sleeping ? '#526579' : color;
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(chip.x, chip.y);
    for (let i = 1; i < pts.length; i++)
        g.lineTo(pts[i].x, pts[i].y);
    for (const [w, c] of [[10, '#051025'], [7, '#587792'], [5, '#0b1b33'], [2.5, core]]) {
        g.strokeStyle = c;
        g.lineWidth = w * unit;
        g.stroke();
    }
    if (connector) {
        // A metal socket straddles the chip rim, perpendicular to the last leg.
        g.save();
        g.translate(chip.x, chip.y);
        g.rotate(Math.atan2(pts[1].y - chip.y, pts[1].x - chip.x));
        bevel(g, -9, -17, 24, 34, ink, 4);
        bevel(g, -6, -14, 18, 28, '#b0c8da', 3);
        fill(g, -3, -10, 18, 20, ink);
        fill(g, 0, -5, 16, 10, core);
        g.restore();
    }
    if (still) {
        const arrow = (distance, inbound, tint) => {
            const p = at(distance), q = at(distance + (inbound ? -1 : 1));
            g.save();
            g.translate(p.x, p.y);
            g.rotate(Math.atan2(q.y - p.y, q.x - p.x));
            g.scale(unit, unit);
            const tip = [{ x: -4, y: -4 }, { x: 2, y: 0 }, { x: -4, y: 4 }];
            line(g, tip, ink, 5);
            line(g, tip, tint, 2.5);
            g.restore();
        };
        if (working) {
            if (connector)
                arrow(connector * 0.45, false, white);
            arrow((connector + length) / 2, false, white);
        }
        for (const inbound of [true, false])
            if (messages.some(m => m.inbound === inbound)) {
                const f = inbound ? 0.75 : 0.2;
                if (connector)
                    arrow(connector * f, inbound, gold);
                arrow(connector + (length - connector) * f, inbound, gold);
            }
    }
    else {
        const packet = (u, inbound, tint) => {
            for (let j = 4; j > 0; j--) {
                const p = at(u * length + (inbound ? 1 : -1) * j * 2.5 * unit);
                fill(g, p.x - unit, p.y - unit, 2 * unit, 2 * unit, white);
            }
            light(g, at(u * length), tint, 3 * unit);
        };
        if (!sleeping)
            for (const c of flow.out.slice(0, 4))
                if (c.on)
                    packet(c.u, false, color);
        for (const m of messages)
            packet(m.u, m.inbound, gold);
    }
    g.restore();
}
