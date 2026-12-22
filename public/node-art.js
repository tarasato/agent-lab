import { along } from '/lib/board.mjs';
import { staticSize } from '/lib/city.mjs';
import { agentCount, colors, progress, elapsed, runTitle } from './runs.js';
import { CPAL } from './city-art.js';
import { blocks, branch, trunk, main, centre, between, toStation, activeStation, TRAVEL } from './node.js';
const palettes = [
    ['#075036', '#267659', '#73bb80'], ['#0d306a', '#24568c', '#528bc5'],
    ['#181d28', '#55452c', '#c4994e'], ['#351e51', '#593978', '#b881d9'],
];
const gold = '#ffd480', ink = '#06111f', mint = '#55ffce', white = '#eef8ff';
const accents = ['#62edff', '#ff9b63', '#ffd477', '#b4f88b', '#bda0ff', '#ff90d1', '#ffb96c', '#63ffcf', '#83baff', '#97f5e1'];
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
function fill(g, x, y, w, h, color) {
    g.fillStyle = color;
    g.fillRect(Math.round(x), Math.round(y), w, h);
}
function bevel(g, x, y, w, h, c, d = 5) {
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
function copper(g, pts, lanes = false) {
    if (lanes)
        for (const d of [-8, 8]) {
            const p = pts.map(a => ({ x: a.x, y: a.y + d }));
            line(g, p, '#281c19', 5);
            line(g, p, '#dc8546', 2);
        }
    line(g, pts, '#301e18', 7);
    line(g, pts, '#bc7239', 4);
    line(g, pts, gold, 2);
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
export function buildNodeStatic(city, board) {
    const { w, h, s } = staticSize(city.w, city.h);
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = cv.getContext('2d');
    g.scale(s, s);
    let seed = city.seed;
    const rnd = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    const [base, mask, edge] = palettes[seed % palettes.length];
    const H = board.baseHeight;
    // Stepped chamfers, edge plating and the dark laminated edge underneath.
    g.beginPath();
    for (let y = 28; y < H - 28; y += 4) {
        const x = 24 + Math.max(0, 76 - Math.min(y, H - y)) + (rnd() < 0.3 ? 4 : 0);
        fill(g, x - 4, y + 3, 1008 - 2 * x, 15, '#081b25');
        g.rect(x, y, 1000 - 2 * x, 4);
        fill(g, x, y, 1000 - 2 * x, 4, edge);
        if (y > 28 && y < H - 32)
            fill(g, x + 5, y, 990 - 2 * x, 4, base);
    }
    g.save();
    g.clip();
    for (let i = 0; i < H * 4; i++)
        fill(g, rnd() * 1000, rnd() * H, 6, 6, rnd() < 0.6 ? '#ffffff08' : '#00041116');
    for (let j = 0; j < H / 4; j++) {
        const x = Math.floor(rnd() * 1000), y = Math.floor(rnd() * H), dir = rnd() < 0.5 ? -1 : 1;
        for (let i = 0; i < 3; i++) {
            const a = y + 7 * i;
            line(g, [{ x, y: a }, { x: x + dir * 52, y: a }, { x: x + dir * 80, y: a + 28 }, { x: x + dir * 142, y: a + 28 }], mask, 2);
        }
        via(g, x, y, j % 6 ? edge : gold);
    }
    for (let j = 0; j < H / 11; j++) {
        const x = rnd() * 950 + 24, y = rnd() * (H - 90) + 40;
        for (let k = 0; k < 3; k++) {
            fill(g, x, y + k * 12, 18, 8, '#bec6ae');
            fill(g, x + 4, y + k * 12, 10, 8, j % 4 ? '#101b29' : '#bd7234');
            fill(g, x + 4, y + k * 12, 10, 2, j % 4 ? '#455269' : gold);
        }
    }
    g.restore();
    const port = board.socket, side = port.h > port.w;
    const plug = centre(port);
    for (const corner of [100, 900])
        for (const y of [46, H - 46]) {
            if (y > 46 && corner === 100 && !side && plug.y > main.y)
                continue;
            const routed = side && y === 46 && (corner < 500) === (plug.x < 500);
            const x = routed ? (corner < 500 ? 280 : 720) : corner;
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
    // The face on the main controller.
    bevel(g, 462, 163, 76, 44, mint, 9);
    bevel(g, 470, 170, 60, 28, ink, 6);
    for (const x of [480, 510])
        fill(g, x, 177, 10, 15, white);
    fill(g, 497, 151, 6, 14, mint);
    fill(g, 493, 147, 14, 8, mint);
    for (const x of [452, 538])
        fill(g, x, 174, 10, 22, mint);
    for (const x of [417, 564])
        for (let j = 0; j < 3; j++)
            fill(g, x, 168 + j * 15, 19, 5, j === 1 ? mint : '#455d68');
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
    for (const e of board.expansions) {
        const { x, y, w, h } = e.box;
        bevel(g, x - 4, y - 3, w + 8, h + 11, ink, 13);
        bevel(g, x, y, w, h, edge, 11);
        bevel(g, x + 4, y + 4, w - 8, h - 8, '#102237', 9);
        bevel(g, x + 8, y + 7, w - 16, 39, '#203854', 6);
        for (const i of [x + 24, x + w - 24])
            via(g, i, y + 26, gold);
        for (const p of e.blocks) {
            copper(g, p.input);
            for (const c of p.chips) {
                line(g, c.path, '#60879d', 2);
                const r = c.box;
                bevel(g, r.x - 2, r.y - 1, r.w + 4, r.h + 4, '#658097', 4);
                bevel(g, r.x, r.y, r.w, r.h, ink, 4);
                for (let j = 5; j < r.w; j += 10)
                    for (const d of [-4, r.h])
                        fill(g, r.x + j, r.y + d, 4, 4, gold);
            }
        }
        for (let j = 0; j < 5; j++)
            fill(g, x - 8, y + 48 + 5 * j, 16, 3, gold);
    }
    return cv;
}
/** Live layer for a run. Wires, sockets and solder mask stay on the cached board. */
export function drawExpansions(g, b, t, now, still, asleep, zoom) {
    const text = (s, x, y, max, size, color) => {
        g.font = 'bold ' + size + 'px "Leelawadee UI", "Segoe UI", sans-serif';
        g.fillStyle = color;
        g.fillText(s, x, y, max);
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
        const active = !asleep && r.end === null;
        const flow = (now / 2600) % 1;
        for (const p of e.blocks) {
            if (active && p.phase.working)
                pulse(g, p.input, colors.working, flow, still);
        }
        text([runTitle(r, t), t[r.state], elapsed(r, now), agentCount(r.count, t), progress(r, t)].join('   ·   '), mid.x, mid.y, e.title.w - 58, 23, colors[r.state]);
        for (const [i, p] of e.blocks.entries()) {
            const a = p.phase, { x, y, w, h } = p.box, cx = x + w / 2, color = colors[a.state];
            if (a.state !== 'coming')
                bevel(g, x, y, w, h, '#061423', 5);
            g.strokeStyle = color;
            g.lineWidth = 2;
            g.strokeRect(x, y, w, h);
            text(String(i + 1).padStart(2, '0') + '   ' + (a.name || t.other), cx, y + 16, w - 16, 22, color);
            text(a.state === 'coming' ? t.coming : agentCount(a.count, t) + ' · ' + elapsed(a, now), cx, y + 39, w - 12, 17, white);
            if (a.state !== 'coming')
                text(progress(a, t), cx, y + 60, w - 10, 16, a.failed ? colors.failed : color);
            for (const [j, c] of p.chips.entries()) {
                const worker = c.worker, pos = centre(c.box), signal = colors[worker.state];
                if (active && worker.state === 'working') {
                    line(g, c.path, '#53edff80', 2);
                    if (!still)
                        light(g, along(c.path, (flow + j * 0.17) % 1), signal, 3);
                }
                fill(g, c.box.x + 3, c.box.y + 2, 5, 22, signal);
                const label = zoom < 0.7 ? String(j + 1) : worker.label.length > 6 ? worker.label.slice(0, 5) + '…' : worker.label;
                text(worker.state === 'failed' ? '× ' + label : label, pos.x + 3, pos.y, 40, 16, signal);
                if (worker.state === 'failed') {
                    g.strokeStyle = signal;
                    g.strokeRect(c.box.x, c.box.y, 54, 26);
                }
                const next = e.blocks[i + 1];
                if (!still && !asleep && next && worker.end !== null && now >= worker.end && now - worker.end < 1800) {
                    const path = [...c.path].reverse().concat([{ x: x - 11, y: y - 13 }, ...next.input.slice(-2)]);
                    light(g, along(path, (now - worker.end) / 1800), signal, 5);
                }
            }
        }
        g.restore();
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
const layers = new WeakMap();
/** On a busy rack, reuse one transparent overlay for steady traces. The moving
 * dots go on last so a later stroke on a shared bus cannot cover them. */
export function drawNode(ctx, b, now, effective, still, asleep) {
    if (asleep && b.next === Infinity)
        return;
    let cache;
    let g = ctx;
    if (b.chips.size > 21) {
        let key = b.signature;
        for (const c of b.chips.values()) {
            // During power transitions or a blink, draw directly until the state settles.
            if (c.end || now - c.born < TRAVEL || c.agent.status === 'waiting') {
                key = '';
                break;
            }
            const a = c.agent;
            key += '|' + c.slot + ':' + (activeStation(a, effective(a)) || '-') + (a.result && !a.result.ok && now - a.result.at < 3000 ? '!' : '');
        }
        if (key) {
            cache = layers.get(b);
            if (!cache || cache.cv.height !== b.height) {
                const { w, h } = staticSize(1000, b.height);
                const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
                cache = { cv, key: '', signals: [] };
                layers.set(b, cache);
            }
            if (cache.key === key) {
                ctx.drawImage(cache.cv, 0, 0);
                if (!still)
                    drawSignals(ctx, cache.signals, now);
                return;
            }
            cache.key = key;
            cache.signals = [];
            g = cache.cv.getContext('2d');
            g.clearRect(0, 0, cache.cv.width, cache.cv.height);
        }
    }
    else
        layers.delete(b);
    const signals = cache?.signals || [];
    const lit = new Map();
    for (const chip of b.chips.values()) {
        const { agent: a, box: r, slot, born, end } = chip;
        if (asleep && !end)
            continue;
        const st = activeStation(a, effective(a));
        const fail = a.result && !a.result.ok && now - a.result.at < 3000;
        const waiting = a.status === 'waiting';
        const i = blocks.findIndex(b => b.id === st);
        let color = waiting ? CPAL.amber : fail ? CPAL.red : i < 0 ? '#7991aa' : accents[i];
        const trip = end ? (now - end) / TRAVEL : (now - born) / TRAVEL;
        if (slot >= 0 && trip < 1 && (end || (!still && st))) {
            const parent = b.chips.get(chip.parent)?.box || main;
            color = fail ? CPAL.red : mint;
            if (!still)
                pulse(g, between(parent, r), color, end ? 1 - trip : trip, false);
        }
        else if (end)
            continue;
        else if (st) {
            if (lit.get(st) !== CPAL.red)
                lit.set(st, color);
            const path = toStation(r, blocks[i]);
            line(g, path, color + '44', 8);
            line(g, path, color, 3);
            signals.push({ path, color, phase: (slot + 1) * 0.618 });
        }
        if (slot < 0 && (st || waiting)) {
            const aura = g.createRadialGradient(500, 183, 0, 500, 183, 80);
            aura.addColorStop(0, color + '50');
            aura.addColorStop(1, color + '00');
            g.fillStyle = aura;
            g.fillRect(420, 103, 160, 160);
        }
        if (waiting && !still)
            g.globalAlpha = 0.65 + 0.35 * Math.sin(now * Math.PI / 850);
        fill(g, r.x + 14, r.y + 5, r.w - 28, 4, color);
        fill(g, r.x + 14, r.y + r.h - 8, r.w - 28, 3, color);
        if (i >= 0 || waiting || fail || end)
            light(g, { x: r.x + r.w - 10, y: r.y + 10 }, color, 4);
        g.globalAlpha = 1;
    }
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
        ctx.drawImage(cache.cv, 0, 0);
    if (!still)
        drawSignals(ctx, signals, now);
}
function drawSignals(g, signals, now) {
    for (const s of signals)
        light(g, along(s.path, (now / 2300 + s.phase) % 1), s.color);
}
export function nodeLabels(g, b, strings, head, scale, dpr, hot, now, asleep) {
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const text = (s, r, size, color, dx = 0, dy = 0) => {
        const p = centre(r);
        g.font = 'bold ' + Math.min(r.h * 0.58, Math.max(size, 7 * dpr / scale)) + 'px "Leelawadee UI", "Segoe UI", sans-serif';
        g.fillStyle = color;
        g.fillText(s, p.x + dx, p.y + dy, r.w - 20 - dx * 2);
    };
    const compacting = [...b.chips.values()].some(c => !c.end && c.agent.station === 'recycle' && c.agent.status === 'working');
    for (const b of blocks)
        text(strings.stations[b.id === 'console' && compacting ? 'recycle' : b.id], b, 26, white, 20);
    const dense = b.chips.size > 21, close = scale / dpr >= 0.66;
    for (const c of b.chips.values()) {
        const { agent: a, box: r } = c;
        if (c.end && now - c.end > TRAVEL)
            continue;
        if (hot(a.id)) {
            g.strokeStyle = white;
            g.lineWidth = 2 * dpr / scale;
            g.strokeRect(r.x, r.y, r.w, r.h);
        }
        if (c.slot === -1) {
            text(head, r, 31, white, 0, 36);
            continue;
        }
        const name = b.names[a.id] || a.label || a.id;
        const label = dense && !close ? String(c.address).padStart(2, '0') : !dense && b.chips.size > 7 && name.length > 8 ? name.slice(0, 7) + '…' : name;
        const color = asleep ? '#90a1b5' : a.status === 'waiting' ? CPAL.amber : a.result && !a.result.ok && now - a.result.at < 3000 ? CPAL.red : white;
        text(label, r, dense && !close ? 22 : r.w < 100 ? 15 : 22, color);
    }
    if (b.more.length)
        text('+' + b.more.length, b.overflow, 21, gold);
}
export function fibre(g, path, color, t, pixel, working, messages, still) {
    const on = working > 0 || messages.length > 0;
    const unit = Math.max(1.5, Math.min(2.4, pixel));
    const { pts, length, at, connector } = path;
    const chip = pts[0], header = pts[pts.length - 1], core = on ? color : '#526579';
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
    // A metal socket straddles the chip rim, perpendicular to the last leg.
    g.save();
    g.translate(chip.x, chip.y);
    g.rotate(Math.atan2(pts[1].y - chip.y, pts[1].x - chip.x));
    bevel(g, -9, -17, 24, 34, ink, 4);
    bevel(g, -6, -14, 18, 28, '#b0c8da', 3);
    fill(g, -3, -10, 18, 20, ink);
    fill(g, 0, -5, 16, 10, core);
    g.restore();
    fill(g, header.x - 5 * unit, header.y - 3 * unit, 10 * unit, 6 * unit, core);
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
            arrow(connector * 0.45, false, white);
            arrow((connector + length) / 2, false, white);
        }
        for (const inbound of [true, false])
            if (messages.some(m => m.inbound === inbound)) {
                const f = inbound ? 0.75 : 0.2;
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
        const n = Math.min(4, working);
        for (let i = 0; i < n; i++)
            packet((t * 0.32 + i / n) % 1, false, color);
        for (const m of messages)
            packet(m.u, m.inbound, gold);
    }
    g.restore();
}
