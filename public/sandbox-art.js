import { newPicture } from './canvas.js';
import { drawLamps, drawTall } from './relief.js';
import { AIRFIELD, CHUNK, COLS, FIELD, GROWN, HOUSE, PORT, RIPE, ROWS, SAND, STEP, TILE, TREE, TRIBES } from './sandbox.js';
const SIDE = CHUNK * TILE, ACROSS = COLS / CHUNK, CELL = 4;
const dice = (a, b) => { let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 7, 0xc2b2ae35); h = Math.imul(h ^ h >>> 15, 0x2c1b3c6d); return ((h ^ h >>> 12) >>> 0) / 2 ** 32; };
export function createSandboxArt(s) {
    const chunks = new Map(), stands = new Map();
    const land = (i, j) => (i < 0 || j < 0 || i >= COLS || j >= ROWS ? 0 : s.tile[j * COLS + i] ? 1 : 0);
    function paint(n) {
        const ci = (n % ACROSS) * CHUNK, cj = Math.floor(n / ACROSS) * CHUNK;
        let some = false;
        for (let j = cj - 1; j <= cj + CHUNK && !some; j++)
            for (let i = ci - 1; i <= ci + CHUNK; i++)
                if (land(i, j)) {
                    some = true;
                    break;
                }
        if (!some)
            return null;
        const { cv, g } = newPicture(SIDE, SIDE), r = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
        // the ground in cells of 4 px, its coast rounded and frayed
        for (let y = 0; y < SIDE; y += CELL)
            for (let x = 0; x < SIDE; x += CELL) {
                const fx = ci + (x + 2) / TILE - 0.5, fy = cj + (y + 2) / TILE - 0.5, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
                const h = dice(ci * 4 + x / CELL, cj * 4 + y / CELL), much = (land(i, j) * (1 - u) + land(i + 1, j) * u) * (1 - v) + (land(i, j + 1) * (1 - u) + land(i + 1, j + 1) * u) * v + (h - 0.5) * 0.16;
                if (much < 0.45) {
                    if (much > 0.1)
                        r(x, y, CELL, CELL, much > 0.3 ? 'rgba(79,180,200,.55)' : 'rgba(79,180,200,.25)');
                    continue;
                }
                const kind = s.tile[Math.floor(cj + y / TILE) * COLS + Math.floor(ci + x / TILE)];
                if (much < 0.68 || kind === SAND || !kind)
                    r(x, y, CELL, CELL, h < 0.15 ? '#c9b078' : h > 0.9 ? '#e6d29c' : '#d8c088');
                else
                    r(x, y, CELL, CELL, h < 0.14 ? '#74a94f' : h > 0.88 ? '#9acb6d' : '#86bd5c');
            }
        for (let j = 0; j <= CHUNK; j++)
            for (let i = 0; i < CHUNK; i++) { // one row more: what is tall there reaches up into this picture
                if (cj + j >= ROWS)
                    continue;
                const at = (cj + j) * COLS + ci + i, kind = s.tile[at], lv = s.level[at], x = i * TILE, y = j * TILE, h = dice(at, 3);
                if (kind === FIELD) {
                    r(x + 1, y + 1, 14, 14, '#8a6440');
                    for (let k = 0; k < 4; k++)
                        r(x + 1, y + 2 + k * 4, 14, 1, '#6d4c30');
                    const stage = lv >= RIPE ? 3 : Math.floor(lv / 20);
                    if (stage)
                        for (let k = 0; k < 4; k++)
                            for (let m = 0; m < 5; m++) {
                                const tall = [0, 1, 2, 3][stage];
                                r(x + 2 + m * 3, y + 4 + k * 4 - tall, stage > 1 ? 2 : 1, tall, stage === 3 ? (m % 2 ? '#f2c84b' : '#e0ad36') : '#5fae4a');
                            }
                }
                if (kind === TREE) {
                    const big = lv >= GROWN ? 2 : lv >= 40 ? 1 : 0, cx = x + 8 + Math.round(h * 4 - 2), foot = y + 14, w = [4, 8, 12][big], tall = [4, 8, 12][big];
                    r(cx - w / 2, foot, w, 2, 'rgba(20,40,20,.3)');
                    r(cx - 1, foot - 4, 2, 5, '#7a5236');
                    const leaf = h > 0.5 ? '#2f7a45' : '#3a8a4a', cut = big ? 2 : 1;
                    r(cx - w / 2, foot - 3 - tall + cut, w, tall - 2 * cut, leaf);
                    r(cx - w / 2 + cut, foot - 3 - tall, w - 2 * cut, tall, leaf);
                    r(cx - w / 2 + cut, foot - 3 - tall, w - 2 * cut, 1, '#57ab5c');
                    r(cx - w / 2 + 1, foot - 2 - tall, Math.max(1, w / 2 - 1), 2, '#57ab5c');
                }
                if (kind === PORT) { // planks out over the water, wherever that is, and a shed with the colour of the tribe
                    const c = TRIBES[s.owner[at] - 1] || '#ddd', wood = '#9a6d42', dark = '#6d4c30', wx = ci + i, wy = cj + j;
                    r(x + 1, y + 1, 14, 14, wood);
                    for (let k = 0; k < 4; k++)
                        r(x + 1, y + 4 + k * 4, 14, 1, dark);
                    if (!land(wx + 1, wy))
                        r(x + 13, y + 6, 14, 5, wood);
                    if (!land(wx - 1, wy))
                        r(x - 11, y + 6, 14, 5, wood);
                    if (!land(wx, wy + 1))
                        r(x + 6, y + 13, 5, 12, wood);
                    if (!land(wx, wy - 1))
                        r(x + 6, y - 9, 5, 12, wood);
                    r(x + 3, y + 3, 9, 7, '#e8dcc0');
                    r(x + 2, y + 1, 11, 3, c);
                    r(x + 6, y + 6, 3, 4, dark);
                    r(x + 12, y + 10, 3, 3, '#b98a52');
                }
                if (kind === AIRFIELD) {
                    const c = TRIBES[s.owner[at] - 1] || '#ddd';
                    r(x - 6, y + 2, 28, 12, '#7d8590');
                    r(x - 6, y + 2, 28, 1, '#a3abb5');
                    for (let k = 0; k < 4; k++)
                        r(x - 3 + k * 7, y + 8, 4, 1, '#f3f5f7');
                    r(x + 18, y - 5, 1, 9, '#d7dce2');
                    r(x + 13, y - 5, 5, 3, c);
                }
                if (kind === HOUSE) {
                    const c = TRIBES[s.owner[at] - 1] || '#ddd', up = lv * 4;
                    r(x + 1, y + 14, 15, 2, 'rgba(20,30,20,.35)');
                    r(x + 2, y + 7 - up, 12, 8 + up, '#f0e4c8');
                    r(x + 12, y + 7 - up, 2, 8 + up, '#cdbd9c');
                    r(x, y + 4 - up, 16, 4, c);
                    r(x + 2, y + 1 - up, 12, 3, c);
                    r(x + 2, y + 1 - up, 12, 1, 'rgba(255,255,255,.4)');
                    r(x, y + 7 - up, 16, 1, 'rgba(0,0,0,.3)');
                    r(x + 7, y + 10, 3, 5, '#7a5236');
                    for (let k = 0; k <= lv; k++) {
                        r(x + 3, y + 9 - k * 4, 2, 2, '#6fb4dc');
                        if (k)
                            r(x + 9, y + 9 - k * 4, 2, 2, '#6fb4dc');
                    }
                }
            }
        return cv;
    }
    /** What stands in a chunk, and its windows. */
    function standing(n) {
        const ci = (n % ACROSS) * CHUNK, cj = Math.floor(n / ACROSS) * CHUNK, tall = [], lamps = [];
        for (let j = cj; j < cj + CHUNK; j++)
            for (let i = ci; i < ci + CHUNK; i++) {
                const at = j * COLS + i, kind = s.tile[at], lv = s.level[at], x = i * TILE, y = j * TILE;
                if (kind === TREE && lv >= 40) {
                    const w = lv >= GROWN ? 12 : 8;
                    tall.push({ x: x + 8 + Math.round(dice(at, 3) * 4 - 2) - w / 2, y: y + 11 - w, w, h: w + 3, z: w, cut: 2 });
                }
                if (kind === HOUSE) {
                    tall.push({ x: x + 1, y: y + 1 - lv * 4, w: 14, h: 14 + lv * 4, z: 12 + lv * 5 });
                    if (dice(at, 9) < 0.8)
                        lamps.push({ x: x + 8, y: y + 11, r: 34, c: '#ffb95e', a: 0.8 });
                }
            }
        return { tall, lamps };
    }
    /** `f`: how much of the step has passed; they are drawn on the way to where they are. */
    const between = (p, f) => ({ x: (p.ox ?? p.x) + (p.x - (p.ox ?? p.x)) * f, y: (p.oy ?? p.y) + (p.y - (p.oy ?? p.y)) * f });
    function person(g, p, t, f) {
        const at = between(p, f), x = Math.round(at.x), y = Math.round(at.y), c = TRIBES[p.tribe - 1] || '#fff', sea = !s.tile[s.at(p.x, p.y)] && !p.held, small = p.age < 60 ? 1 : 0;
        const r = (dx, dy, w, h, ink) => { g.fillStyle = ink; g.fillRect(x + dx, y + dy, w, h); };
        const lift = p.held ? -8 : sea ? -2 + Math.round(Math.sin(t * 2 + p.id)) : p.mood === 'hi' || p.afraid ? -Math.round(Math.abs(Math.sin(t * 9 + p.id)) * 3) : 0, walking = p.path.length > 0 && !sea, foot = walking && Math.sin(t * 12 + p.id) > 0 ? 1 : 0;
        if (sea) {
            r(-7, lift + 1, 14, 3, '#7a5236');
            r(-6, lift + 4, 12, 1, '#543621');
            r(-9, lift + 5, 18, 1, 'rgba(169,228,255,.6)');
        }
        else {
            r(-3, 1, 6, 1, 'rgba(15,30,20,.35)');
            r(-2, lift - 2 - foot, 1, 3, '#33283a');
            r(1, lift - 3 + foot, 1, 3, '#33283a');
        }
        r(-3, lift - 7 + small, 6, 5 - small, c);
        r(-2, lift - 11 + small, 4, 4, '#f0c79c');
        r(-2, lift - 12 + small, 4, 2, p.id % 3 ? '#4b3223' : '#c98b3c');
        if (p.job && !p.path.length) {
            const hit = Math.sin(t * 8 + p.id) > 0;
            r(p.dir > 0 ? 3 : -5, lift - (hit ? 9 : 5), 2, 5, '#a8744a');
            r(p.dir > 0 ? 3 : -6, lift - (hit ? 10 : 6), 3, 2, '#cdd2da');
        }
        if (p.mood === '!') {
            r(-1, lift - 19, 2, 4, '#ffca65');
            r(-1, lift - 14, 2, 1, '#ffca65');
        }
        if (p.mood === 'hi') {
            r(-3, lift - 18, 2, 2, '#ff8fc4');
            r(1, lift - 18, 2, 2, '#ff8fc4');
            r(-3, lift - 16, 6, 1, '#ff8fc4');
            r(-1, lift - 15, 2, 1, '#ff8fc4');
        }
    }
    function boat(g, c, t, f) {
        const at = between(c, f), x = Math.round(at.x), y = Math.round(at.y + Math.sin(t * 2 + c.id) * 0.8), ink = TRIBES[c.tribe - 1] || '#fff', way = c.dx < 0 ? -1 : 1, L = [8, 11, 14][c.stage] ?? 11;
        const r = (dx, dy, w, h, color) => { g.fillStyle = color; g.fillRect(way > 0 ? x + dx : x - dx - w, y + dy, w, h); };
        if (c.leg !== 'there') {
            r(-L - 6, 4, 6, 1, 'rgba(200,238,255,.55)');
            r(-L - 10, 6, 8, 1, 'rgba(200,238,255,.35)');
        }
        r(-L - 1, 5, L * 2 + 2, 1, 'rgba(169,228,255,.6)');
        if (c.stage === 0) {
            r(-L, 1, L * 2, 4, '#8a5f3a');
            for (let k = 0; k < 4; k++)
                r(-L + k * 4, 1, 1, 4, '#5d3e24');
            r(0, -11, 1, 12, '#5d3e24');
            r(1, -10, 6, 7, ink);
        }
        else if (c.stage === 1) {
            r(-L, 0, L * 2, 3, '#7a5236');
            r(-L + 2, 3, L * 2 - 4, 2, '#543621');
            r(-L, 0, L * 2, 1, '#b98a52');
            r(-4, -18, 1, 18, '#543621');
            r(4, -15, 1, 15, '#543621');
            r(-3, -17, 6, 6, '#f3ead2');
            r(-3, -10, 7, 7, '#f3ead2');
            r(5, -14, 5, 9, ink);
            r(-4, -20, 5, 2, ink);
        }
        else {
            r(-L, -2, L * 2, 5, c.war ? '#5c6673' : '#a8433c');
            r(-L + 2, 3, L * 2 - 4, 2, '#2c323b');
            r(-L, -2, L * 2, 1, '#e6ecf5');
            r(-7, -7, 11, 5, '#e6ecf5');
            r(-5, -6, 2, 2, '#6fb4dc');
            r(-1, -6, 2, 2, '#6fb4dc');
            r(-3, -13, 4, 6, ink);
            r(-3, -13, 4, 1, '#2c323b');
            for (let k = 0; k < 4; k++) {
                const u = (t * 0.7 + k / 4) % 1;
                g.globalAlpha = 0.5 * (1 - u);
                r(-4 - u * 16, -16 - u * 12, 3 + u * 5, 3 + u * 4, '#dfe5ea');
            }
            g.globalAlpha = 1;
        }
        if (c.war) {
            r(L - 5, -3, 7, 2, '#20252c');
            if (c.stage < 2)
                r(L - 5, -1, 3, 2, '#20252c');
            r(-L, -8, 1, 9, '#543621');
            r(-L + 1, -8, 5, 3, '#e2453c');
        }
        else if (c.load && c.stage < 2)
            r(-L + 2, -3, 5, 3, c.load === 'food' ? '#f2c84b' : '#8a5a34');
        else if (c.load)
            r(6, -5, 5, 3, c.load === 'food' ? '#f2c84b' : '#8a5a34');
    }
    /** Seen from the side: its shadow says how high it is. */
    function plane(g, c, t, f) {
        const at = between(c, f), low = c.leg === 'there' ? 4 : 26, x = Math.round(at.x), ground = Math.round(at.y), y = ground - low, ink = TRIBES[c.tribe - 1] || '#fff', way = c.dx < 0 ? -1 : 1;
        const r = (dx, dy, w, h, color) => { g.fillStyle = color; g.fillRect(way > 0 ? x + dx : x - dx - w, y + dy, w, h); };
        g.fillStyle = 'rgba(8,16,30,.28)';
        g.fillRect(x - 9, ground + 2, 18, 3);
        g.fillRect(x - 3, ground, 6, 7);
        r(-10, -2, 19, 5, ink);
        r(-10, 2, 17, 1, 'rgba(0,0,0,.3)');
        r(-12, -7, 4, 6, ink);
        r(2, -5, 5, 3, '#9fd8f5');
        r(-4, 0, 9, 3, '#f3f5f7');
        r(-6, 3, 9, 3, '#d5dbe2');
        r(-6, 6, 9, 1, '#9aa3ad');
        const turn = Math.sin(t * 40 + c.id) > 0;
        r(9, turn ? -5 : -2, 1, turn ? 11 : 5, '#e9edf2');
        if (c.war) {
            r(-9, -1, 3, 3, '#e2453c');
            for (let k = 0; k < c.bombs; k++)
                r(-4 + k * 4, 7, 2, 2, '#20252c');
        }
    }
    return {
        forget() { chunks.clear(); stands.clear(); },
        /** For the shader: how tall it is, and what gives light (`null`: not asked for). */
        relief(tall, lamps, see, t) {
            for (let b = Math.max(0, Math.floor((see.y - 60) / SIDE)); b <= Math.min(ROWS / CHUNK - 1, Math.floor((see.y + see.h + 60) / SIDE)); b++)
                for (let a = Math.max(0, Math.floor((see.x - 60) / SIDE)); a <= Math.min(ACROSS - 1, Math.floor((see.x + see.w + 60) / SIDE)); a++) {
                    const n = b * ACROSS + a;
                    let on = stands.get(n);
                    if (!on)
                        stands.set(n, on = standing(n));
                    drawTall(tall, on.tall);
                    if (lamps)
                        drawLamps(lamps, on.lamps);
                }
            if (lamps)
                drawLamps(lamps, [...s.fire.keys()].map((i) => ({ ...s.mid(i), r: 62 + 8 * Math.sin(t * 9 + i), c: '#ff8a3c', a: 0.9 })));
            if (lamps)
                drawLamps(lamps, s.fleets.crafts.filter((c) => c.kind === 'boat').map((c) => ({ x: c.x, y: c.y - 5, r: 30, c: '#ffd28a', a: 0.7 })));
        },
        /** `g` stands at the corner of the grid; `see` = the part of it in the picture. */
        draw(g, see, t, far, still, f = 1) {
            for (const n of s.dirty) {
                chunks.delete(n);
                stands.delete(n);
            }
            s.dirty.clear();
            const inside = (x, y, m) => x > see.x - m && y > see.y - m && x < see.x + see.w + m && y < see.y + see.h + m;
            for (let b = Math.max(0, Math.floor(see.y / SIDE)); b <= Math.min(ROWS / CHUNK - 1, Math.floor((see.y + see.h) / SIDE)); b++)
                for (let a = Math.max(0, Math.floor(see.x / SIDE)); a <= Math.min(ACROSS - 1, Math.floor((see.x + see.w) / SIDE)); a++) {
                    const n = b * ACROSS + a;
                    let cv = chunks.get(n);
                    if (cv === undefined)
                        chunks.set(n, cv = paint(n));
                    if (cv)
                        g.drawImage(cv, a * SIDE, b * SIDE);
                }
            for (const i of s.fire.keys()) {
                const { x, y } = s.mid(i);
                if (!inside(x, y, 20))
                    continue;
                for (let k = 0; k < 4; k++) {
                    const h = 5 + 6 * Math.abs(Math.sin((still ? 0 : t) * 7 + k * 2 + i));
                    g.fillStyle = ['#ff6a2b', '#ffb13b', '#ff8a2b', '#ffe27a'][k];
                    g.fillRect(Math.round(x - 7 + k * 4), Math.round(y + 6 - h), 3, Math.round(h));
                }
            }
            for (const p of [...s.people].sort((a, b) => a.y - b.y))
                if (inside(p.x, p.y, 20)) {
                    if (far) {
                        g.fillStyle = TRIBES[p.tribe - 1] || '#fff';
                        g.fillRect(p.x - 3, p.y - 7, 6, 8);
                    }
                    else
                        person(g, p, still ? 0 : t, f);
                }
            for (const c of s.fleets.crafts)
                if (c.kind === 'boat' && inside(c.x, c.y, 40)) {
                    if (far) {
                        g.fillStyle = TRIBES[c.tribe - 1] || '#fff';
                        g.fillRect(c.x - 7, c.y - 4, 14, 6);
                        g.fillStyle = c.war ? '#e2453c' : '#f3ead2';
                        g.fillRect(c.x - 3, c.y - 13, 7, 9);
                    }
                    else
                        boat(g, c, still ? 0 : t, f);
                }
            for (const e of s.effects) {
                const age = e.age + f * STEP, u = Math.min(1, age / e.lasts);
                if (e.kind === 'rain') {
                    g.fillStyle = 'rgba(205,220,240,.55)';
                    for (let k = 0; k < 7; k++)
                        g.fillRect(e.x - 70 + k * 18, e.y - 96 - (k % 3) * 7, 34, 16);
                    g.fillStyle = 'rgba(150,205,255,.8)';
                    for (let k = 0; k < 40; k++)
                        g.fillRect(e.x - 66 + dice(k, 1) * 132, e.y - 80 + ((dice(k, 2) + (still ? 0 : t * 1.6)) % 1) * 120, 1, 7);
                }
                if (e.kind === 'bolt') {
                    g.fillStyle = `rgba(255,255,255,${0.9 * (1 - u)})`;
                    let x = e.x + 30;
                    for (let y = e.y - 300; y < e.y; y += 20) {
                        const next = y + 20 >= e.y ? e.x : x + (dice(y, Math.floor(e.x)) - 0.55) * 26;
                        for (let k = 0; k < 20; k += 2)
                            g.fillRect(x + (next - x) * k / 20 - 1, y + k, 4, 3);
                        x = next;
                    }
                    g.fillStyle = `rgba(255,240,170,${0.5 * (1 - u)})`;
                    g.beginPath();
                    g.arc(e.x, e.y, 34, 0, 7);
                    g.fill();
                }
                if (e.kind === 'meteor') {
                    const x = e.x + (1 - u) * 260, y = e.y - (1 - u) * 420;
                    for (let k = 6; k >= 0; k--) {
                        g.fillStyle = `rgba(255,${200 - k * 22},80,${0.8 - k * 0.1})`;
                        g.fillRect(x - 8 + k * 9, y - 8 - k * 14, 16 - k, 16 - k);
                    }
                    g.fillStyle = '#5a4038';
                    g.fillRect(x - 7, y - 7, 14, 14);
                }
                if (e.kind === 'shot' && e.tx !== undefined && e.ty !== undefined) {
                    const x = e.x + (e.tx - e.x) * u, y = e.y + (e.ty - e.y) * u - Math.sin(u * Math.PI) * 16;
                    g.fillStyle = '#161a20';
                    g.fillRect(x - 2, y - 2, 4, 4);
                    if (u < 0.4) {
                        g.fillStyle = `rgba(255,210,120,${1 - u * 2.5})`;
                        g.fillRect(e.x - 5, e.y - 5, 10, 8);
                        g.fillStyle = `rgba(230,235,240,${0.8 - u * 2})`;
                        g.fillRect(e.x - 8, e.y - 11, 14, 7);
                    }
                }
                if (e.kind === 'puff') {
                    g.fillStyle = `rgba(255,${190 - u * 60 | 0},90,${0.9 * (1 - u)})`;
                    g.fillRect(e.x - 5 - u * 5, e.y - 6 - u * 5, 10 + u * 10, 9 + u * 9);
                    g.fillStyle = `rgba(235,240,245,${0.6 * (1 - u)})`;
                    g.fillRect(e.x - 3, e.y - 12 - u * 12, 7, 7);
                }
                if (e.kind === 'sink') {
                    g.fillStyle = `rgba(190,232,255,${0.7 * (1 - u)})`;
                    g.fillRect(e.x - 10 - u * 14, e.y + 3, 20 + u * 28, 2);
                    g.fillRect(e.x - 6 - u * 8, e.y + 7, 12 + u * 16, 1);
                    g.fillStyle = '#6d4c30';
                    const down = u * 12;
                    g.fillRect(e.x - 3, e.y - 9 + down, 6, Math.max(0, 13 - down));
                }
                if (e.kind === 'deal') {
                    for (let k = 0; k < 3; k++) {
                        const y = e.y - 14 - u * 22 - k * 6;
                        g.fillStyle = `rgba(255,205,70,${1 - u})`;
                        g.fillRect(e.x - 7 + k * 5, y, 4, 4);
                        g.fillStyle = `rgba(255,244,190,${1 - u})`;
                        g.fillRect(e.x - 7 + k * 5, y, 2, 1);
                    }
                }
                if (e.kind === 'learn') {
                    g.fillStyle = `rgba(125,240,255,${1 - u})`;
                    const y = e.y - 22 - u * 16;
                    g.fillRect(e.x - 2, y - 8, 4, 14);
                    g.fillRect(e.x - 6, y - 4, 12, 3);
                    g.fillRect(e.x - 4, y - 7, 8, 3);
                }
                if (e.kind === 'boom') {
                    g.fillStyle = `rgba(255,190,90,${0.7 * (1 - u)})`;
                    g.beginPath();
                    g.arc(e.x, e.y, 16 + u * 70, 0, 7);
                    g.fill();
                }
                if (e.kind === 'food') {
                    const y = e.y - Math.max(0, 1 - age * 1.5) * 90;
                    g.fillStyle = '#a8744a';
                    g.fillRect(e.x - 7, y - 10, 14, 10);
                    g.fillStyle = '#f2c84b';
                    g.fillRect(e.x - 5, y - 13, 10, 4);
                    g.fillStyle = '#7a5236';
                    g.fillRect(e.x - 7, y - 6, 14, 1);
                }
            }
        },
        /** What flies, over all islands. */
        sky(g, see, t, far, still, f = 1) {
            for (const c of s.fleets.crafts)
                if (c.kind === 'plane' && c.x > see.x - 40 && c.y > see.y - 40 && c.x < see.x + see.w + 40 && c.y < see.y + see.h + 60) {
                    if (far) {
                        g.fillStyle = TRIBES[c.tribe - 1] || '#fff';
                        g.fillRect(c.x - 9, c.y - 28, 18, 5);
                        g.fillRect(c.x - 2, c.y - 33, 6, 15);
                    }
                    else
                        plane(g, c, still ? 0 : t, f);
                }
        },
        /** All land, for the little map. */
        whole(g, scale, x, y) { for (const [n, cv] of chunks)
            if (cv)
                g.drawImage(cv, x + (n % ACROSS) * SIDE * scale, y + Math.floor(n / ACROSS) * SIDE * scale, SIDE * scale, SIDE * scale); },
    };
}
