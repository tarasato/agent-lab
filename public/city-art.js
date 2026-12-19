// Original pixel art for the world: a map of countries (one per session) in an animated sea, each
// a walled, blended sci-fi + magic city on its own landmass. Drawn with plain rectangles in code (no image assets), reusing art.js pieces.
// World px, 3/4 view; every function draws in its country's local coordinates.
import { PHASE_COLORS } from '/lib/groups.mjs';
import { valueNoise } from '/lib/world.mjs';
import { spotAt, YARD, CORE_ROWS, CORE_COLS, REPO_ROW, CORE_H, staticSize, STATIC_MAX } from '/lib/city.mjs';
import * as A from './art.js';
export const CPAL = {
    void: '#04050d', rock: '#1a1430', rockD: '#110d22', rockL: '#2a2148', rim: '#3ef0ff',
    road: '#20253f', roadD: '#1a1f36', roadL: '#2a3050', lot: '#171c33', yard: '#262d4c', yardL: '#2f375a',
    cyan: '#3ef0ff', magenta: '#ff4fd8', lime: '#7dff6a', amber: '#ffc247', red: '#ff5468', violet: '#9b7bff', white: '#eef2ff',
    stone: '#3a4270', stoneD: '#2b3158', stoneL: '#4d5893', glass: '#0b1430', warm: '#ffb347', dark: '#0b0f1c', wood: '#6b4630', woodD: '#4a2f1f',
};
let ctx = null; // set by setCtx() before any drawing
export function setCtx(c) { ctx = c; }
export function r(x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); }
const px = (x, y, c) => r(x, y, 1, 1, c);
export function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
export function glow(x, y, rad, color, a = 0.25) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, hexA(color, a));
    g.addColorStop(1, hexA(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
}
function shade(hex, f = 0.7) {
    const n = parseInt(hex.slice(1), 16);
    const c = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
    return '#' + [c((n >> 16) & 255), c((n >> 8) & 255), c(n & 255)].map((v) => v.toString(16).padStart(2, '0')).join('');
}
function rnd(a, b = 0) {
    let h = Math.imul(a * 374761393 + b * 668265263, 1274126177) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1103515245) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function ellipse(cx, cy, rx, ry, c) { ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.fill(); }
function windows(x, y, cols, rows, dx, dy, c, w = 3, h = 4) { for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++)
        r(x + i * dx, y + j * dy, w, h, c); }
/** Gable roof in 3/4 view: eave band + slope with shingle rows. */
function roof(x, y, w, h, c) {
    const d = shade(c, 0.75), l = shade(c, 1.2);
    for (let i = 0; i < h; i++) {
        const inset = Math.max(0, Math.round((h - i) * 0.6));
        r(x + inset, y + i, w - 2 * inset, 1, i % 3 === 0 ? d : c);
    }
    r(x - 2, y + h, w + 4, 2, d);
    r(x + Math.round(h * 0.6), y, w - 2 * Math.round(h * 0.6), 1, l);
}
function wall(x, y, w, h, c) { r(x, y, w, h, c); r(x, y, 2, h, shade(c, 0.8)); r(x + w - 2, y, 2, h, shade(c, 0.8)); r(x, y + h - 1, w, 1, shade(c, 0.6)); }
// ------------------------------------------------------------ static city layer
const newCanvas = (w, h) => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));
/**
 * Everything that never moves: city wall, roads, lots, building bodies (transparent around the city). One offscreen
 * canvas per country, at most `max` px a side: a bigger city is drawn scaled down (staticSize) and
 * the caller stretches it back to city.w × city.h.
 */
export function buildCityStatic(city, max = STATIC_MAX) {
    const sz = staticSize(city.w, city.h, max);
    const cv = newCanvas(sz.w, sz.h);
    const prev = ctx;
    ctx = cv.getContext('2d');
    if (sz.s < 1)
        ctx.setTransform(sz.s, 0, 0, sz.s, 0, 0);
    const L = city.land;
    // no backdrop: the country's land (drawTerrain) shows around the city. The city wall: a stone
    // rampart with corner towers and crystal lamps, open at the harbour gate on the south side.
    r(L.x - 2, L.y - 2, L.w + 4, L.h + 4, CPAL.road);
    const wallC = '#4a4f78', wallD = '#2c3052', gate = city.harbour ? city.harbour.x : -1e9;
    for (let x = L.x - 5; x < L.x + L.w + 5; x += 1) {
        const merlon = ((x - L.x) >> 2) % 2 === 0;
        r(x, L.y - 6, 1, merlon ? 4 : 3, wallC);
        r(x, L.y - 2, 1, 1, wallD);
        if (Math.abs(x - gate) > 16) {
            r(x, L.y + L.h + 2, 1, merlon ? 4 : 3, wallC);
            r(x, L.y + L.h + 5, 1, 1, wallD);
        }
    }
    for (let y = L.y - 5; y < L.y + L.h + 5; y += 1) {
        const merlon = ((y - L.y) >> 2) % 2 === 0;
        r(L.x - 6, y, merlon ? 4 : 3, 1, wallC);
        r(L.x + L.w + 2 + (merlon ? 0 : 1), y, merlon ? 4 : 3, 1, wallC);
    }
    for (const [tx, ty] of [[L.x - 8, L.y - 8], [L.x + L.w, L.y - 8], [L.x - 8, L.y + L.h], [L.x + L.w, L.y + L.h]]) {
        r(tx, ty, 8, 8, wallC);
        r(tx + 1, ty + 1, 6, 6, '#5a6090');
        r(tx + 3, ty + 3, 2, 2, (tx + ty) % 3 ? CPAL.cyan : CPAL.violet);
    }
    for (let x = L.x + 40; x < L.x + L.w - 20; x += 96) {
        px(x, L.y - 7, CPAL.cyan);
        if (Math.abs(x - gate) > 16)
            px(x, L.y + L.h + 6, CPAL.cyan);
    }
    // cobbles everywhere on the land
    for (let y = L.y; y < L.y + L.h; y += 4)
        for (let x = L.x + ((y / 4) % 2) * 3; x < L.x + L.w; x += 6) {
            if (rnd(x, y) < 0.45)
                r(x, y, 4, 2, rnd(y, x) < 0.5 ? CPAL.roadD : CPAL.roadL);
        }
    // district lots + yards
    for (const b of city.buildings) {
        r(b.x, b.y, b.w, b.h - YARD, CPAL.lot);
        r(b.x, b.y + b.h - YARD, b.w, YARD, CPAL.yard);
        for (let x = b.x; x < b.x + b.w; x += 8)
            r(x, b.y + b.h - YARD, 1, YARD, CPAL.yardL);
        for (let y = b.y + b.h - YARD; y < b.y + b.h; y += 8)
            r(b.x, y, b.w, 1, CPAL.yardL);
        r(b.x, b.y + b.h - 1, b.w, 1, shade(CPAL.yard, 0.6));
        const fn = BUILDINGS[b.id];
        if (fn)
            fn(b.body.x, b.body.y, b.body.w, b.body.h, b);
        const add = BLEND[b.id];
        if (add)
            add(b.body.x, b.body.y, b.body.w, b.body.h, b);
    }
    for (const b of city.repoBlocks || [])
        drawRepoBlock(b);
    drawPlaza(city);
    // rune line down the middle of the roads (dim; pulses are dynamic)
    for (const y of roadRows(city))
        for (let x = L.x + 4; x < L.x + L.w - 4; x += 8)
            r(x, y, 4, 1, hexA(CPAL.cyan, 0.18));
    for (const x of roadCols())
        for (let y = L.y + 4; y < roadBottom(city); y += 8)
            r(x, y, 1, 4, hexA(CPAL.cyan, 0.18));
    // quarters: ground and street stripes (houses are drawn per frame: residents come and go)
    for (const q of city.quarters) {
        r(q.x, q.y, q.w, q.h, '#1b1f38');
        r(q.x, q.y, q.w, 1, hexA(CPAL.violet, 0.4));
        for (const s of q.streets) {
            for (const ly of s.lanes) {
                r(q.x, ly, q.w, 16, CPAL.road);
                r(q.x, ly + 7, q.w, 1, hexA(s.color, 0.28));
            }
            r(q.x, s.y, 3, s.rows * 48, hexA(s.color, 0.7)); // phase colour along the street start
        }
    }
    // parks on spare land: glowing trees and crystal lamps
    for (const pk of city.parks || []) {
        r(pk.x + 4, pk.y + 4, pk.w - 8, pk.h - 8, '#132238');
        for (let i = 0; i < (pk.w * pk.h) / 40; i++)
            px(pk.x + 4 + Math.floor(rnd(i, pk.x) * (pk.w - 8)), pk.y + 4 + Math.floor(rnd(i, pk.y + 1) * (pk.h - 8)), rnd(i, 5) < 0.5 ? '#1b3350' : '#0f1b2e');
        for (let ty = pk.y + 26; ty < pk.y + pk.h - 4; ty += 30)
            for (let tx = pk.x + 14; tx < pk.x + pk.w - 10; tx += 30) {
                const jx = tx + Math.floor(rnd(tx, ty) * 10) - 5, jy = ty + Math.floor(rnd(ty, tx) * 8) - 4;
                if (rnd(jx, jy) < 0.25) {
                    r(jx - 1, jy - 10, 3, 10, '#55608a');
                    r(jx - 2, jy - 14, 5, 4, rnd(jx, 1) < 0.5 ? CPAL.cyan : CPAL.violet);
                    continue;
                }
                const c = ['#2f7a6a', '#5a3e8a', '#2a5a8a'][Math.floor(rnd(jx, jy + 3) * 3)];
                r(jx - 1, jy - 6, 2, 6, CPAL.woodD);
                ellipse(jx, jy - 11, 7, 6, c);
                ellipse(jx - 2, jy - 13, 3, 2, shade(c, 1.4));
                r(jx - 4, jy, 9, 1, 'rgba(0,0,0,0.35)');
            }
    }
    ctx = prev;
    return cv;
}
const repoRows = (city) => Math.ceil(((city && city.repoBlocks) || []).length / CORE_COLS);
export const roadRows = (city) => { const out = []; for (let k = 0; k <= CORE_ROWS + repoRows(city); k++)
    out.push(city.land.y + 11 + k * 120); return out; };
const roadBottom = (city) => city.land.y + CORE_H + repoRows(city) * REPO_ROW;
export const roadCols = () => { const out = []; for (let k = 0; k <= 4; k++)
    out.push(32 + 11 + k * 136); return out; };
export function drawHouse(h) {
    const { x, y, color } = h;
    r(x, y + 12, 20, 20, '#2a2c48');
    r(x, y + 12, 2, 20, '#232540');
    r(x + 18, y + 12, 2, 20, '#232540');
    r(x, y + 31, 20, 1, '#141628');
    roof(x - 1, y + 3, 22, 9, shade(color, 0.6));
    r(x + 14, y, 3, 6, '#3a3550'); // chimney
    r(x + 8, y + 23, 5, 9, '#1a1426');
    px(x + 12, y + 27, CPAL.amber); // door
    r(x + 3, y + 16, 4, 4, CPAL.glass);
    r(x + 14, y + 16, 4, 4, CPAL.glass);
    r(x + 2, y + 32, 16, 1, 'rgba(0,0,0,0.35)');
}
// ------------------------------------------------------------ district buildings (static parts)
// Each draws inside its body rect (x, y, w, h); the yard below the body is open ground.
const BUILDINGS = {
    library(x, y, w, h) {
        const gx = x + 8, gw = w - 16;
        wall(gx, y + 30, gw, h - 30, CPAL.stoneD);
        for (let i = 0; i < 7; i++) {
            const cx = gx + 4 + i * ((gw - 10) / 6);
            r(cx, y + 32, 4, h - 36, CPAL.stoneL);
            r(cx, y + 32, 1, h - 36, '#6a76b8');
        }
        for (let i = 0; i < 6; i++) {
            const cx = gx + 9 + i * ((gw - 10) / 6);
            r(cx, y + 36, 5, 14, CPAL.glass);
        }
        for (let i = 0; i < 3; i++)
            r(gx - 2 - i * 2, y + h - 3 + i, gw + 4 + i * 4, 1, CPAL.stoneL); // steps
        // pediment
        for (let i = 0; i < 10; i++)
            r(gx + 2 + (10 - i) * 3, y + 20 + i, gw - 4 - (10 - i) * 6, 1, i % 3 ? CPAL.stone : CPAL.stoneL);
        r(gx - 2, y + 30, gw + 4, 2, CPAL.stoneL);
        // spire with a book emblem
        const sx = x + w / 2 - 6;
        wall(sx, y + 6, 12, 18, CPAL.stone);
        for (let i = 0; i < 6; i++)
            r(sx + i, y + 6 - i, 12 - 2 * i, 1, CPAL.violet);
        r(sx + 3, y + 10, 6, 5, CPAL.glass);
        r(x + w / 2 - 5, y + 24, 10, 5, '#e8e2cc');
        r(x + w / 2, y + 24, 1, 5, '#9a8f70');
    },
    forge(x, y, w, h) {
        wall(x + 6, y + 26, w - 12, h - 26, '#45293a');
        for (let j = 0; j < 4; j++)
            for (let i = 0; i < 12; i++)
                if ((i + j) % 2)
                    r(x + 8 + i * 8, y + 30 + j * 8, 6, 1, '#553246');
        roof(x + 4, y + 14, w - 8, 12, '#6b3b3b');
        // chimney stack
        wall(x + w - 30, y + 2, 12, 22, '#3b2633');
        r(x + w - 32, y, 16, 3, '#2a1a24');
        // big doorway
        r(x + w / 2 - 15, y + 38, 30, h - 38, '#1a0f14');
        r(x + w / 2 - 16, y + 36, 32, 2, '#7a4a3a');
        // anvil silhouette in the doorway
        r(x + w / 2 - 6, y + h - 9, 12, 3, '#3a3a48');
        r(x + w / 2 - 3, y + h - 6, 6, 5, '#2a2a36');
        // holo screen frame
        r(x + 12, y + 32, 22, 14, '#0b2030');
        r(x + 11, y + 31, 24, 1, CPAL.cyan);
        // sign: hammer
        r(x + w - 26, y + 34, 14, 10, '#2a1a24');
        r(x + w - 22, y + 36, 6, 3, CPAL.amber);
        r(x + w - 20, y + 39, 2, 4, CPAL.wood);
    },
    alchemy(x, y, w, h) {
        // side hut + cauldron
        wall(x + 10, y + 40, 30, h - 40, '#2e2850');
        roof(x + 8, y + 32, 34, 8, '#4a3a78');
        r(x + 16, y + 48, 6, 6, CPAL.glass);
        r(x + 28, y + 52, 6, h - 52, '#1a1426');
        // tower
        const tx = x + w / 2 - 10;
        wall(tx, y + 22, 22, h - 22, '#3a2f66');
        for (let i = 0; i < 4; i++)
            r(tx + 8, y + 28 + i * 9, 6, 5, CPAL.glass);
        for (let i = 0; i < 5; i++)
            r(tx - 1, y + 26 + i * 8, 24, 1, '#4a3d80');
        // giant flask on top (glass bulb + neck)
        ellipse(tx + 11, y + 13, 13, 11, '#a9c4dd');
        ellipse(tx + 11, y + 13, 11, 9, '#13203a');
        r(tx + 8, y - 4 + 4, 6, 6, '#a9c4dd');
        r(tx + 9, y + 1, 4, 5, '#13203a');
        // pipes to the right
        r(tx + 22, y + 34, 20, 3, '#55608a');
        r(tx + 40, y + 34, 3, h - 34, '#55608a');
        r(tx + 22, y + 34, 20, 1, '#7a86b8');
        r(x + w - 26, y + h - 14, 16, 14, '#2a2346');
        r(x + w - 25, y + h - 13, 14, 2, '#3e3466');
    },
    colosseum(x, y, w, h) {
        const cx = x + w / 2, cy = y + h - 26;
        ellipse(cx, cy, w / 2 - 4, 24, '#6b5534');
        ellipse(cx, cy - 3, w / 2 - 14, 15, '#8a6d40');
        ellipse(cx, cy - 1, w / 2 - 22, 10, '#b89a5e'); // sand
        // front wall with arches
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(cx, cy, w / 2 - 4, 24, 0, 0, Math.PI);
        ctx.clip();
        r(x, cy + 6, w, 30, '#7a6038');
        for (let i = 0; i < 10; i++) {
            const ax = x + 8 + i * 10;
            r(ax, cy + 11, 5, 8, '#2a1f14');
            r(ax, cy + 10, 5, 1, '#9a7a48');
        }
        r(x, cy + 6, w, 1, '#a48552');
        ctx.restore();
        // pennants on the rim
        for (let i = 0; i < 5; i++) {
            const fx = x + 16 + i * 20;
            r(fx, cy - 30 + Math.abs(i - 2) * 3, 1, 8, '#ccc');
            r(fx + 1, cy - 30 + Math.abs(i - 2) * 3, 4, 3, PHASE_COLORS[i]);
        }
        // proving pillar in the middle
        r(cx - 2, cy - 12, 5, 10, CPAL.stoneL);
        r(cx - 3, cy - 13, 7, 2, CPAL.stone);
    },
    skyport(x, y, w, h) {
        // pad
        r(x + 6, y + 38, w - 30, h - 40, '#2c3352');
        r(x + 6, y + 38, w - 30, 1, '#4a557f');
        r(x + 6, y + h - 3, w - 30, 1, '#141a30');
        const cx = x + 6 + (w - 30) / 2;
        ellipse(cx, y + 50, 18, 8, '#353e64');
        ellipse(cx, y + 50, 16, 7, '#2c3352');
        r(cx - 5, y + 47, 2, 7, CPAL.amber);
        r(cx + 4, y + 47, 2, 7, CPAL.amber);
        r(cx - 4, y + 50, 9, 1, CPAL.amber); // H
        // control tower
        const tx = x + w - 22;
        wall(tx + 4, y + 16, 10, h - 16, CPAL.stone);
        r(tx, y + 8, 18, 9, '#55608a');
        r(tx + 2, y + 10, 14, 4, CPAL.glass);
        r(tx + 8, y + 2, 2, 6, '#888');
        // fuel tanks
        for (let i = 0; i < 2; i++) {
            r(x + 8 + i * 12, y + 22, 9, 15, '#4a3d63');
            r(x + 8 + i * 12, y + 22, 9, 2, '#6a5d8a');
        }
    },
    observatory(x, y, w, h) {
        const cx = x + w / 2;
        wall(x + 18, y + 34, w - 36, h - 34, '#353d68');
        for (let i = 0; i < 5; i++)
            r(x + 24 + i * 14, y + 42, 5, 8, CPAL.glass);
        r(x + 16, y + 33, w - 32, 2, CPAL.stoneL);
        // dome
        ctx.fillStyle = '#8f9bc9';
        ctx.beginPath();
        ctx.arc(cx, y + 34, 26, Math.PI, 0);
        ctx.fill();
        ctx.fillStyle = '#6e7aa8';
        ctx.beginPath();
        ctx.arc(cx + 4, y + 34, 22, Math.PI * 1.1, Math.PI * 1.9);
        ctx.fill();
        for (let i = -2; i <= 2; i++)
            r(cx + i * 10, y + 14 + Math.abs(i) * 3, 1, 20 - Math.abs(i) * 3, '#5c6894');
        // dish on the roof
        r(x + w - 20, y + 22, 2, 12, '#666e90');
    },
    teleport(x, y, w, h) {
        wall(x + 14, y + 36, w - 28, h - 36, '#3a2448');
        r(x + 12, y + 34, w - 24, 3, '#5a3470');
        for (let i = 0; i < 4; i++)
            r(x + 22 + i * 20, y + 44, 8, 6, CPAL.glass);
        r(x + w / 2 - 6, y + h - 12, 12, 12, '#1a1022');
        // two pneumatic tubes rising into the sky
        for (const tx of [x + 30, x + w - 36]) {
            r(tx, y, 6, 36, 'rgba(169,196,221,0.35)');
            r(tx, y, 1, 36, '#a9c4dd');
            r(tx + 5, y, 1, 36, '#6f8aa8');
            for (let j = 4; j < 36; j += 8)
                r(tx - 1, y + j, 8, 2, '#55608a');
        }
        // portal ring frame
        ctx.strokeStyle = '#7a4a9a';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + 20, 13, 13, 0, 0, Math.PI * 2);
        ctx.stroke();
    },
    tavern(x, y, w, h, b) {
        wall(x + 10, y + 26, w - 20, h - 26, '#5a3d30');
        for (const fx of [x + 10, x + 40, x + 70, x + w - 12])
            r(fx, y + 26, 2, h - 26, CPAL.woodD);
        r(x + 10, y + 42, w - 20, 2, CPAL.woodD);
        roof(x + 6, y + 10, w - 12, 15, '#7a3b2b');
        r(x + 22, y + 2, 8, 12, '#3b2a22');
        r(x + w / 2 - 6, y + h - 14, 12, 14, '#2a1a12');
        // hanging sign with a mug
        r(x + w - 30, y + 28, 1, 4, '#888');
        r(x + w - 36, y + 32, 14, 9, CPAL.wood);
        r(x + w - 32, y + 34, 5, 5, CPAL.amber);
        px(x + w - 27, y + 35, CPAL.amber);
        // terrace benches under the first row of seats
        if (b) {
            const s0 = spotAt(b, 0), s1 = spotAt(b, Math.max(0, Math.floor((b.w - 12) / 14) - 1));
            r(s0.x - 7, s0.y - 7, s1.x - s0.x + 14, 3, CPAL.wood);
            r(s0.x - 7, s0.y - 4, s1.x - s0.x + 14, 1, CPAL.woodD);
        }
    },
    gate(x, y, w, h) {
        // wall + two towers + arch
        wall(x, y + 24, w, h - 24, '#2f3560');
        for (let i = 0; i < w; i += 6)
            r(x + i, y + 20, 4, 4, '#2f3560');
        for (const tx of [x + 4, x + 60]) {
            wall(tx, y + 8, 22, h - 8, '#39407a');
            for (let i = 0; i < 22; i += 6)
                r(tx + i, y + 4, 4, 4, '#39407a');
            r(tx + 8, y + 18, 6, 8, CPAL.glass);
        }
        r(x + 28, y + 30, 30, h - 30, '#0b0f24');
        ctx.fillStyle = '#0b0f24';
        ctx.beginPath();
        ctx.arc(x + 43, y + 30, 15, Math.PI, 0);
        ctx.fill();
        // herald post (capsule receiver) on the right
        const hx = x + w - 18;
        r(hx, y + 4, 8, h - 16, 'rgba(169,196,221,0.3)');
        r(hx, y + 4, 1, h - 16, '#a9c4dd');
        r(hx + 7, y + 4, 1, h - 16, '#6f8aa8');
        r(hx - 3, y + h - 14, 14, 12, '#55608a');
        r(hx - 2, y + h - 12, 12, 5, '#0b1430');
    },
    citadel(x, y, w, h, b) {
        const cx = x + w / 2;
        wall(x + 10, y + 40, w - 20, h - 40, '#2d3466');
        for (let i = 0; i < 4; i++)
            r(x + 18 + i * 18, y + 46, 6, 8, CPAL.glass);
        r(cx - 8, y + h - 16, 16, 16, '#141836');
        wall(cx - 16, y + 14, 32, 28, '#39428a');
        for (let i = 0; i < 3; i++)
            r(cx - 10 + i * 8, y + 20, 4, 10, CPAL.glass);
        for (let i = 0; i < 10; i++)
            r(cx - 14 + i * 1.4, y + 14 - i, 28 - i * 2.8, 1, i % 2 ? '#4d58a8' : '#5a66c0');
        r(cx - 1, y + 1, 2, 4, '#9fb3ff');
        if (b) {
            // plaza: rune circle in the yard, recycling well on the west, fountain on the east
            ctx.strokeStyle = hexA(CPAL.cyan, 0.25);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.ellipse(cx, b.y + b.h - YARD / 2, 40, 11, 0, 0, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.ellipse(cx, b.y + b.h - YARD / 2, 30, 7, 0, 0, Math.PI * 2);
            ctx.stroke();
            const wl = citadelWell(b);
            ellipse(wl.x, wl.y, 12, 6, '#4a5290');
            ellipse(wl.x, wl.y - 1, 9, 4, '#0b1430');
            r(wl.x - 10, wl.y - 14, 2, 13, CPAL.wood);
            r(wl.x + 8, wl.y - 14, 2, 13, CPAL.wood);
            r(wl.x - 11, wl.y - 16, 22, 3, '#7a3b2b');
            const fn = { x: b.x + b.w - 34, y: b.y + 40 };
            ellipse(fn.x, fn.y, 14, 6, '#4a5290');
            ellipse(fn.x, fn.y - 1, 11, 4, '#1a3a6a');
            r(fn.x - 1, fn.y - 12, 3, 10, CPAL.stoneL);
        }
    },
    guild(x, y, w, h) {
        wall(x + 6, y + 24, w - 12, h - 24, '#3a2a5c');
        roof(x + 2, y + 8, w - 4, 16, '#5a3e8a');
        for (let i = 0; i < 5; i++) {
            const bx = x + 12 + i * ((w - 30) / 4);
            r(bx, y + 28, 6, 14, PHASE_COLORS[i]);
            r(bx, y + 42, 3, 2, PHASE_COLORS[i]);
            r(bx, y + 27, 6, 1, '#ddd');
        }
        // portal arch (swirl is dynamic)
        r(x + w / 2 - 12, y + 34, 24, h - 34, '#5a3e8a');
        r(x + w / 2 - 9, y + 38, 18, h - 38, '#0d0820');
        ctx.fillStyle = '#0d0820';
        ctx.beginPath();
        ctx.arc(x + w / 2, y + 38, 9, Math.PI, 0);
        ctx.fill();
    },
};
/** The recycling well on the citadel plaza (west side). */
export const citadelWell = (b) => ({ x: b.x + 30, y: b.y + 44 });
// ------------------------------------------------------------ dynamic layer
/**
 * Animated details of one district. info: { n: agents working here, res: newest result here
 * ({ ok, at }) or null, now: ms, mail: {age, source, opened} (gate), summon: bool (guild), recycle: bool }.
 */
export function drawBuildingFx(b, t, info, fx) {
    const { x, y, w, h } = b.body;
    const on = info.n > 0;
    const pulse = 0.5 + 0.5 * Math.sin(t * 3);
    switch (b.id) {
        case 'library': {
            const gx = x + 8, gw = w - 16;
            for (let i = 0; i < 6; i++) {
                const cx = gx + 9 + i * ((gw - 10) / 6);
                ctx.globalAlpha = on ? 0.55 + 0.3 * Math.sin(t * 2 + i) : 0.25;
                r(cx, y + 36, 5, 14, CPAL.cyan);
            }
            ctx.globalAlpha = 1;
            r(x + w / 2 - 3, y + 10, 6, 5, on ? CPAL.cyan : '#2a4a6a');
            if (on) { // books orbiting the spire
                for (let i = 0; i < 3; i++) {
                    const a = t * 1.6 + (i * Math.PI * 2) / 3;
                    const bx = x + w / 2 + Math.cos(a) * 16, by = y + 8 + Math.sin(a) * 5;
                    r(bx - 2, by - 1, 4, 3, ['#ff9bd9', '#7fd6ff', '#ffd479'][i]);
                    px(bx, by - 1, '#fff');
                }
                glow(x + w / 2, y + 12, 24, CPAL.cyan, 0.18);
            }
            break;
        }
        case 'forge': {
            const cx = x + w / 2;
            glow(cx, y + 54, 22, CPAL.warm, on ? 0.35 + 0.15 * pulse : 0.12);
            r(cx - 14, y + 40, 28, 2, hexA(CPAL.warm, on ? 0.7 : 0.3));
            glow(x + w - 24, y + 1, 10, CPAL.warm, 0.4);
            if (Math.random() < 0.15)
                fx.spawn('smoke', x + w - 24, y - 1, {});
            // holo screen lines
            for (let i = 0; i < 4; i++) {
                const lw = 4 + ((i * 7 + Math.floor(t * (on ? 6 : 1))) % 14);
                r(x + 14, y + 34 + i * 3, lw, 1, hexA(CPAL.cyan, on ? 0.9 : 0.35));
            }
            if (on && Math.random() < 0.35)
                fx.spawn('spark', cx + (Math.random() - 0.5) * 8, y + h - 10, {});
            break;
        }
        case 'alchemy': {
            const tx = x + w / 2 - 10;
            const lvl = Math.round(Math.sin(t * 2) * (on ? 2 : 0.5));
            ctx.save();
            ctx.beginPath();
            ctx.ellipse(tx + 11, y + 13, 11, 9, 0, 0, Math.PI * 2);
            ctx.clip();
            r(tx, y + 12 + lvl, 22, 12, on ? CPAL.lime : '#3f8a3a');
            ctx.restore();
            if (on) {
                glow(tx + 11, y + 12, 26, CPAL.lime, 0.2);
                if (Math.random() < 0.4)
                    fx.spawn('bubble', tx + 9 + Math.random() * 4, y + 2, { color: Math.random() < 0.5 ? CPAL.lime : CPAL.violet });
            }
            for (let i = 0; i < 4; i++)
                r(tx + 8, y + 28 + i * 9, 6, 5, hexA(CPAL.violet, on ? 0.5 + 0.3 * Math.sin(t * 3 + i) : 0.2));
            if (Math.random() < (on ? 0.12 : 0.03))
                fx.spawn('steam', x + w - 18, y + h - 16, {});
            break;
        }
        case 'colosseum': {
            const cx = x + w / 2, cy = y + h - 26;
            const age = info.res ? info.now - info.res.at : Infinity;
            if (age < 2600 && info.res.ok) {
                ctx.globalAlpha = Math.max(0, 1 - age / 2600);
                r(cx - 2, y - 40, 5, cy - y + 28, CPAL.lime);
                glow(cx, cy - 12, 30, CPAL.lime, 0.4);
                ctx.globalAlpha = 1;
                if (Math.random() < 0.3)
                    fx.spawn('confetti', cx, cy - 14);
            }
            else if (age < 2600) {
                glow(cx, cy - 8, 26, CPAL.red, 0.35 * (1 - age / 2600));
                if (Math.random() < 0.6)
                    fx.spawn('smoke', cx + (Math.random() - 0.5) * 10, cy - 12, { dark: true });
            }
            else if (on) {
                ctx.strokeStyle = hexA(CPAL.amber, 0.8);
                ctx.lineWidth = 1;
                for (let i = 0; i < 8; i++) {
                    const a = t * 2 + (i * Math.PI) / 4;
                    px(cx + Math.cos(a) * 16, cy - 1 + Math.sin(a) * 6, CPAL.amber);
                }
                glow(cx, cy - 8, 18, CPAL.amber, 0.2 + 0.1 * pulse);
            }
            // torches
            for (const tx of [x + 10, x + w - 12]) {
                r(tx, cy - 8, 2, 8, CPAL.wood);
                px(tx, cy - 10 + (Math.floor(t * 8) % 2), CPAL.amber);
                px(tx + 1, cy - 9, CPAL.red);
            }
            break;
        }
        case 'skyport': {
            // pad lights chase
            const n = 8;
            for (let i = 0; i < n; i++)
                px(x + 8 + i * ((w - 34) / (n - 1)), y + h - 4, Math.floor(t * 6) % n === i ? CPAL.amber : '#4a3a20');
            px(x + w - 13, y + 1, Math.floor(t * 2) % 2 ? CPAL.red : '#4a1a20');
            break;
        }
        case 'observatory': {
            const cx = x + w / 2;
            if (on) {
                r(cx - 2, y + 9, 5, 25, '#0b1430');
                const a = -Math.PI / 2 + Math.sin(t * 0.6) * 0.5;
                ctx.strokeStyle = hexA('#c9e9ff', 0.5);
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.moveTo(cx, y + 12);
                ctx.lineTo(cx + Math.cos(a) * 70, y + 12 + Math.sin(a) * 70);
                ctx.stroke();
                glow(cx, y + 12, 16, CPAL.white, 0.25);
            }
            else
                r(cx - 1, y + 10, 3, 24, '#4a5682');
            // rotating dish
            const da = t * (on ? 2 : 0.4);
            const dw = Math.round(Math.abs(Math.cos(da)) * 6) + 1;
            r(x + w - 19 - dw / 2, y + 17, dw, 5, '#b9c2e0');
            px(x + w - 19, y + 16, on ? CPAL.lime : '#888');
            break;
        }
        case 'teleport': {
            const cx = x + w / 2;
            // portal ring swirl
            for (let i = 0; i < 8; i++) {
                const a = t * (on ? 4 : 1) + (i * Math.PI) / 4;
                px(cx + Math.cos(a) * 10, y + 20 + Math.sin(a) * 10, i % 2 ? CPAL.magenta : CPAL.violet);
            }
            glow(cx, y + 20, 16, CPAL.magenta, on ? 0.3 : 0.1);
            if (on)
                for (const [k, tx] of [x + 31, x + w - 35].entries()) {
                    const p = ((t * 0.9 + k * 0.5) % 1);
                    const cyy = k ? y + 34 - p * 36 : y + p * 34;
                    r(tx + 1, cyy, 3, 4, k ? CPAL.lime : CPAL.amber);
                }
            const age = info.res ? info.now - info.res.at : Infinity;
            const light = age < 3000 ? (info.res.ok ? CPAL.lime : CPAL.red) : '#3a2a4a';
            r(x + w / 2 - 2, y + 37, 4, 2, light);
            if (age < 3000)
                glow(x + w / 2, y + 38, 10, light, 0.4);
            break;
        }
        case 'tavern': {
            for (let i = 0; i < 3; i++) {
                const wx = x + 18 + i * 30;
                ctx.globalAlpha = 0.75 + 0.2 * Math.sin(t * 5 + i * 2) * (Math.random() < 0.1 ? 1 : 0.3);
                r(wx, y + 30, 8, 8, CPAL.warm);
                r(wx + 3, y + 30, 1, 8, CPAL.woodD);
            }
            ctx.globalAlpha = 1;
            glow(x + w / 2, y + 40, 40, CPAL.warm, 0.1 + (on ? 0.06 : 0));
            if (Math.random() < 0.05)
                fx.spawn('smoke', x + 26, y + 1, {});
            for (const lx of [x + 14, x + w - 16]) {
                r(lx, y + 46, 3, 4, CPAL.amber);
                glow(lx + 1, y + 48, 8, CPAL.amber, 0.3);
            }
            break;
        }
        case 'gate': {
            // shimmering barrier in the arch
            for (let i = 0; i < 6; i++) {
                ctx.globalAlpha = 0.25 + 0.2 * Math.sin(t * 3 + i);
                r(x + 30 + i * 5, y + 32 + ((i * 7 + Math.floor(t * 10)) % 20), 2, 6, CPAL.cyan);
            }
            ctx.globalAlpha = 1;
            const hx = x + w - 18;
            const m = info.mail;
            if (m) {
                const drop = Math.min(1, m.age / 800);
                const cyy = y + 4 + drop * (h - 26);
                r(hx + 2, cyy, 4, 7, '#d8dee9');
                r(hx + 2, cyy + 2, 4, 1, CPAL.amber);
                if (!m.opened) {
                    glow(hx + 4, y + h - 10, 14, CPAL.cyan, 0.4 + 0.2 * pulse);
                    px(hx + 4, y + h - 9, Math.floor(t * 4) % 2 ? CPAL.lime : CPAL.cyan);
                }
            }
            break;
        }
        case 'citadel': {
            const cx = x + w / 2;
            const bob = Math.sin(t * 1.5) * 2;
            // floating crystal
            const cy = y - 8 + bob;
            ctx.fillStyle = on ? '#7ff6ff' : '#4fb8d8';
            ctx.beginPath();
            ctx.moveTo(cx, cy - 8);
            ctx.lineTo(cx + 5, cy);
            ctx.lineTo(cx, cy + 8);
            ctx.lineTo(cx - 5, cy);
            ctx.closePath();
            ctx.fill();
            r(cx - 1, cy - 5, 1, 6, '#e8ffff');
            glow(cx, cy, on ? 26 : 16, CPAL.cyan, on ? 0.35 : 0.18);
            for (let i = 0; i < 3; i++)
                r(cx - 10 + i * 8, y + 20, 4, 10, hexA(CPAL.cyan, on ? 0.6 : 0.25));
            const wl = citadelWell(b);
            if (info.recycle) {
                for (let i = 0; i < 6; i++) {
                    const a = t * 6 + i;
                    px(wl.x + Math.cos(a) * 7, wl.y - 1 + Math.sin(a) * 3, i % 2 ? CPAL.lime : CPAL.cyan);
                }
                glow(wl.x, wl.y, 14, CPAL.lime, 0.3);
            }
            const fn = { x: b.x + b.w - 34, y: b.y + 40 };
            for (let i = 0; i < 3; i++)
                px(fn.x - 1 + i, fn.y - 13 - ((t * 8 + i * 3) % 4), '#9fd6ff');
            break;
        }
        case 'guild': {
            const cx = x + w / 2;
            const s = info.summon ? 1 : 0.35;
            for (let i = 0; i < 10; i++) {
                const a = t * (info.summon ? 5 : 1.5) + (i * Math.PI) / 5;
                px(cx + Math.cos(a) * 6, y + 46 + Math.sin(a) * 9, i % 2 ? CPAL.magenta : CPAL.violet);
            }
            glow(cx, y + 46, 20, CPAL.magenta, 0.3 * s);
            break;
        }
        default: break;
    }
    const add = BLEND_FX[b.id];
    if (add)
        add(b, t, info, fx, on, pulse);
}
/** House windows: lit while the resident works, dark with a green check when done. */
export function drawHouseFx(hs, t, mode) {
    const { x, y } = hs;
    if (mode === 'done') {
        r(x + 6, y + 5, 8, 7, '#0e2a18');
        px(x + 8, y + 9, CPAL.lime);
        px(x + 9, y + 10, CPAL.lime);
        px(x + 10, y + 9, CPAL.lime);
        px(x + 11, y + 8, CPAL.lime);
        px(x + 12, y + 7, CPAL.lime);
        return;
    }
    const c = mode === 'waiting' ? CPAL.amber : mode === 'idle' ? '#7f8fb8' : CPAL.warm;
    const a = 0.75 + 0.2 * Math.sin(t * 2 + x);
    ctx.globalAlpha = a;
    r(x + 3, y + 16, 4, 4, c);
    r(x + 14, y + 16, 4, 4, c);
    ctx.globalAlpha = 1;
    if (mode !== 'idle' && Math.random() < 0.01)
        px(x + 15, y - 1, '#9aa3bd');
}
/** A coloured disc under an agent's feet (its street / phase colour). */
export function drawFootRing(x, y, color, a = 0.55) { ctx.globalAlpha = a; ellipse(x, y, 7, 2.5, color); ctx.globalAlpha = 1; }
/** Pulsing ring under the hovered / selected agent. */
export function drawSelectRing(x, y, t, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.6 + 0.4 * Math.sin(t * 6);
    ctx.beginPath();
    ctx.ellipse(x + 0.5, y + 0.5, 9, 3.5, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
}
/** Yellow beacon over someone waiting for approval. */
export function drawBeacon(x, y, t) {
    const b = Math.round(Math.sin(t * 6) * 1.5);
    glow(x, y - 36 + b, 10, CPAL.amber, 0.45);
    r(x - 2, y - 42 + b, 4, 8, CPAL.amber);
    r(x - 2, y - 32 + b, 4, 3, CPAL.amber);
    r(x - 1, y - 41 + b, 2, 6, '#2a1600');
    r(x - 1, y - 31 + b, 2, 1, '#2a1600');
}
/** Summon / leave flash. p = 0..1. */
export function drawPortalFlash(x, y, p) {
    const a = Math.max(0, 1 - p);
    glow(x, y - 12, 18 + p * 10, CPAL.magenta, 0.5 * a);
    ctx.globalAlpha = a;
    for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4 + p * 3;
        px(x + Math.cos(ang) * (4 + p * 12), y - 12 + Math.sin(ang) * (6 + p * 14), i % 2 ? CPAL.magenta : CPAL.white);
    }
    r(x - 1, y - 30, 2, 30, CPAL.violet);
    ctx.globalAlpha = 1;
}
/** The airship of the skyport: docked, lifting off (ok) or tilting with smoke (failed). */
export function drawAirship(b, t, res, now, fx) {
    const cx = b.body.x + 6 + (b.body.w - 30) / 2, baseY = b.body.y + 40;
    const age = res ? now - res.at : Infinity;
    let dy = Math.sin(t * 1.5) * 1, tilt = 0;
    if (age < 3000 && res.ok) {
        dy -= Math.pow(age / 1000, 2) * 40;
        if (Math.random() < 0.8)
            fx.spawn('smoke', cx, baseY + dy + 6, {});
    }
    else if (age < 3000) {
        tilt = 4;
        if (Math.random() < 0.5)
            fx.spawn('smoke', cx + 6, baseY + dy - 4, { dark: true });
    }
    if (age >= 3000 && age < 6000 && res.ok)
        return; // away on its trip, back in a moment
    const y0 = baseY + dy;
    ellipse(cx + tilt, y0 - 8, 16, 6, '#9aa6d8');
    ellipse(cx + tilt, y0 - 9, 14, 4, '#b9c2e0');
    r(cx - 16 + tilt, y0 - 9, 4, 2, CPAL.magenta);
    r(cx + 13 + tilt, y0 - 12, 3, 8, '#6a76b8');
    r(cx - 6, y0 - 2, 12, 4, CPAL.wood);
    r(cx - 4, y0 - 1, 2, 2, CPAL.warm);
    r(cx + 2, y0 - 1, 2, 2, CPAL.warm);
    r(cx - 5, y0 - 3, 1, 2, '#666');
    r(cx + 4, y0 - 3, 1, 2, '#666');
    if (age < 3000 && res.ok) {
        r(cx - 1, y0 + 3, 3, 4, CPAL.amber);
        px(cx, y0 + 7, CPAL.red);
    }
    // rocket boosters under the envelope (the airship is also a rocket)
    r(cx - 12 + tilt, y0 - 4, 3, 4, '#55608a');
    r(cx + 9 + tilt, y0 - 4, 3, 4, '#55608a');
    const burn = age < 3000 && res.ok ? 1 : 0.35 + 0.25 * Math.sin(t * 9);
    ctx.globalAlpha = burn;
    px(cx - 11 + tilt, y0, CPAL.amber);
    px(cx + 10 + tilt, y0, CPAL.amber);
    ctx.globalAlpha = 1;
}
// ------------------------------------------------------------ activity glyphs (over heads)
const GLYPHS = {
    microscope: ['.#####.', '#.....#', '#.###.#', '#.....#', '#.###.#', '#.....#', '.#####.'], // book
    computer: ['.####..', '.#####.', '..##...', '..##...', '..##...', '..##...', '..##...'], // hammer
    flask: ['..###..', '..#.#..', '..#.#..', '.#...#.', '#.###.#', '#######', '.#####.'],
    centrifuge: ['#.....#', '.#...#.', '..#.#..', '...#...', '..#.#..', '.#...#.', '#.....#'], // crossed swords
    antenna: ['...#...', '...#...', '.#####.', '..###..', '..#.#..', '.#...#.', '.......'], // star
    rocket: ['..###..', '.#####.', '#######', '.#####.', '..#.#..', '..###..', '.......'], // airship
    tube: ['..###..', '.#...#.', '.#####.', '.#...#.', '.#####.', '.#...#.', '..###..'], // capsule
    summon: ['..###..', '.#...#.', '#..#..#', '#.#.#.#', '#..#..#', '.#...#.', '..###..'],
    talk: ['#####..', '#...#..', '#...#..', '#####..', '.#.....', '.......', '.......'],
    console: ['...#...', '.#.#.#.', '..###..', '#######', '..###..', '.#.#.#.', '...#...'], // spark
    recycle: ['..###..', '.#...#.', '#.....#', '#..#..#', '#.....#', '.#...#.', '..##...'],
};
const GLYPH_COLOR = { microscope: CPAL.cyan, computer: CPAL.warm, flask: CPAL.lime, centrifuge: CPAL.amber, antenna: CPAL.white, rocket: '#9fd6ff', tube: CPAL.magenta, summon: CPAL.violet, talk: '#c9ffec', console: CPAL.cyan, recycle: CPAL.lime };
/** Small activity glyph on a dark chip, centred at (x, y). */
export function drawGlyph(station, x, y, alpha = 1) {
    const g = GLYPHS[station];
    if (!g)
        return;
    ctx.globalAlpha = alpha * 0.85;
    r(x - 5, y - 5, 11, 11, '#0b0f1c');
    ctx.globalAlpha = alpha;
    const c = GLYPH_COLOR[station] || CPAL.white;
    for (let j = 0; j < 7; j++)
        for (let i = 0; i < 7; i++)
            if (g[j][i] === '#')
                px(x - 3 + i, y - 3 + j, c);
    ctx.globalAlpha = 1;
}
/** Mug in hand for agents at the tavern. */
export function drawMug(x, y) { r(x + 4, y - 14, 3, 3, CPAL.amber); px(x + 7, y - 13, CPAL.amber); px(x + 5, y - 15, '#fff'); }
/** Tiny holo-desk at a house door while the resident thinks at home. */
export function drawHoloDesk(x, y, t) {
    r(x - 5, y - 6, 10, 1, hexA(CPAL.cyan, 0.8));
    ctx.globalAlpha = 0.35 + 0.15 * Math.sin(t * 4);
    r(x - 5, y - 13, 10, 7, CPAL.cyan);
    ctx.globalAlpha = 1;
    for (let i = 0; i < 2; i++)
        r(x - 4, y - 12 + i * 3, 3 + ((Math.floor(t * 4) + i * 3) % 6), 1, '#e8ffff');
}
/** Rune pulses travelling along the main roads (cheap: a few pixels). */
export function drawRoadPulses(city, t) {
    const rows = roadRows(city);
    rows.forEach((y, i) => { const x = city.land.x + ((t * 60 + i * 97) % city.land.w); r(x, y, 6, 1, CPAL.cyan); glow(x + 3, y, 6, CPAL.cyan, 0.25); });
}
/**
 * Ley-line pulses (ambience hum): more and faster with more working agents, each in the colour of
 * an active workflow phase (cyan when there are none). hum = ambience().hum or null.
 */
export function drawLeyPulses(city, t, hum) {
    if (!hum || !hum.pulses) {
        drawRoadPulses(city, t * 0.5);
        return;
    }
    const rows = roadRows(city), cols = roadCols();
    const L = city.land, bottom = roadBottom(city);
    for (let i = 0; i < hum.pulses; i++) {
        const c = hum.colors[i % hum.colors.length] || CPAL.cyan;
        const sp = 40 + hum.speed * 50;
        if (i % 3 === 2) {
            const x = cols[i % cols.length];
            const y = L.y + ((t * sp + i * 131) % (bottom - L.y));
            r(x - 1, y, 3, 6, c);
            glow(x, y + 3, 7, c, 0.3);
        }
        else {
            const y = rows[i % rows.length];
            const x = L.x + ((t * sp + i * 173) % L.w);
            r(x, y - 1, 7, 3, c);
            glow(x + 3, y, 7, c, 0.3);
        }
    }
}
/** Static art of one district (for the guide icons): lot, yard and building. */
export function drawDistrict(b) {
    r(b.x, b.y, b.w, b.h - YARD, CPAL.lot);
    r(b.x, b.y + b.h - YARD, b.w, YARD, CPAL.yard);
    const fn = BUILDINGS[b.id];
    if (fn)
        fn(b.body.x, b.body.y, b.body.w, b.body.h, b);
}
// ------------------------------------------------------------ blended sci-fi + magic districts
// Static additions drawn over each district building (BLEND) and animated ones (BLEND_FX).
function runeCircle(cx, cy, rx, ry, c, a = 0.4, points = 5) {
    ctx.strokeStyle = hexA(c, a);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i <= points; i++) {
        const k = (i * 2) % points;
        const ang = -Math.PI / 2 + (k * Math.PI * 2) / points;
        const px0 = cx + Math.cos(ang) * rx * 0.9, py0 = cy + Math.sin(ang) * ry * 0.9;
        if (i)
            ctx.lineTo(px0, py0);
        else
            ctx.moveTo(px0, py0);
    }
    ctx.stroke();
}
function holoScreen(x, y, w, h, c = CPAL.cyan) { r(x, y, w, h, hexA(c, 0.16)); r(x, y, w, 1, hexA(c, 0.8)); r(x, y + h - 1, w, 1, hexA(c, 0.4)); }
const BLEND = {
    observatory(x, y, w, h, b) {
        // holo dish on the east roof + star rune circle in the yard
        r(x + w - 24, y + 24, 2, 10, '#666e90');
        ctx.strokeStyle = hexA(CPAL.cyan, 0.7);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x + w - 23, y + 22, 7, Math.PI * 0.1, Math.PI * 0.9);
        ctx.stroke();
        runeCircle(b.x + 22, b.y + b.h - YARD / 2, 14, 6, CPAL.white, 0.35, 5);
    },
    teleport(x, y, w, h) {
        // a tube joining the two pneumatic tubes: the shuttle line
        r(x + 30, y + 30, w - 60, 4, 'rgba(169,196,221,0.28)');
        r(x + 30, y + 30, w - 60, 1, '#a9c4dd');
    },
    skyport(x, y, w) {
        // rocket rails on the airship pad
        const cx = x + 6 + (w - 30) / 2;
        for (const dx of [-14, 13]) {
            r(cx + dx, y + 30, 2, 20, '#55608a');
            r(cx + dx, y + 30, 2, 1, CPAL.amber);
        }
    },
    tavern(x, y, w, h, b) {
        // potion café: bottle shelf in the window + an espresso alembic on the terrace
        for (let i = 0; i < 5; i++)
            r(x + 16 + i * 5, y + 46, 3, 5, [CPAL.lime, CPAL.magenta, CPAL.cyan, CPAL.amber, CPAL.violet][i]);
        const ax = b.x + 12, ay = b.y + b.h - YARD + 2;
        ellipse(ax, ay + 6, 5, 5, '#a9c4dd');
        ellipse(ax, ay + 6, 4, 4, '#3a2418');
        r(ax - 1, ay - 4, 2, 6, '#a9c4dd');
        r(ax + 1, ay - 4, 8, 1, '#a9c4dd');
        r(ax + 8, ay - 4, 1, 10, '#a9c4dd');
        r(ax + 6, ay + 6, 5, 4, '#d8dee9');
    },
    citadel(x, y, w, h, b) {
        // holo rings anchored on the tower top; the recycling well is a mana well (rune rim)
        const wl = citadelWell(b);
        runeCircle(wl.x, wl.y, 15, 7, CPAL.violet, 0.5, 6);
    },
    library(x, y, w) {
        // archive scanner emitters on the cornice
        for (const sx of [x + 10, x + w - 14]) {
            r(sx, y + 28, 4, 3, '#55608a');
            px(sx + 2, y + 29, CPAL.cyan);
        }
    },
    forge(x, y, w) {
        // rune forge: glowing runes on the anvil + a second holo screen
        r(x + w / 2 - 5, y + 46, 2, 1, CPAL.violet);
        r(x + w / 2 + 2, y + 46, 2, 1, CPAL.violet);
        holoScreen(x + w - 40, y + 50, 12, 8, CPAL.cyan);
    },
    alchemy(x, y, w, h, b) {
        // rune-lit chemistry bench in the yard (west)
        const bx = b.x + 8, by = b.y + b.h - YARD + 4;
        r(bx, by, 26, 4, CPAL.wood);
        r(bx, by + 4, 2, 6, CPAL.woodD);
        r(bx + 24, by + 4, 2, 6, CPAL.woodD);
        for (let i = 0; i < 3; i++) {
            r(bx + 3 + i * 8, by - 4, 3, 4, '#a9c4dd');
            px(bx + 4 + i * 8, by - 2, [CPAL.lime, CPAL.magenta, CPAL.cyan][i]);
        }
        holoScreen(x + 6, y + 20, 14, 10, CPAL.lime);
    },
    colosseum(x, y, w, h) {
        // centrifuge cradle around the proving pillar
        const cx = x + w / 2, cy = y + h - 26;
        ctx.strokeStyle = '#9aa6d8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(cx, cy - 18, 9, 3, 0, 0, Math.PI * 2);
        ctx.stroke();
    },
    gate(x, y) {
        // mail portal: rune ring around the arch
        ctx.strokeStyle = hexA(CPAL.cyan, 0.5);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x + 43, y + 32, 17, Math.PI, 0);
        ctx.stroke();
    },
};
const BLEND_FX = {
    observatory(b, t, info, fx, on) {
        const { x, y, w } = b.body;
        ctx.globalAlpha = on ? 0.55 + 0.3 * Math.sin(t * 4) : 0.25;
        r(x + w - 29, y + 15, 12, 1, CPAL.cyan);
        r(x + w - 27, y + 13, 8, 1, CPAL.cyan);
        ctx.globalAlpha = 1;
        // the star rune circle turns
        const cx = b.x + 22, cy = b.y + b.h - YARD / 2;
        for (let i = 0; i < 5; i++) {
            const a = t * (on ? 1.5 : 0.3) + (i * Math.PI * 2) / 5;
            px(cx + Math.cos(a) * 14, cy + Math.sin(a) * 6, on ? CPAL.white : '#6a76b8');
        }
    },
    teleport(b, t, info, fx, on) {
        const { x, y, w } = b.body;
        const p = (t * (on ? 0.8 : 0.2)) % 1, sx = x + 30 + p * (w - 66);
        r(sx, y + 30, 6, 4, on ? CPAL.amber : '#8a7a5a');
        px(sx + 1, y + 31, '#ffffff');
    },
    library(b, t, info, fx, on) {
        if (!on)
            return;
        const { x, y, w, h } = b.body;
        const sy = y + 32 + ((t * 30) % (h - 34));
        ctx.globalAlpha = 0.55;
        r(x + 10, sy, w - 20, 1, CPAL.cyan);
        ctx.globalAlpha = 0.15;
        r(x + 10, sy - 3, w - 20, 3, CPAL.cyan);
        ctx.globalAlpha = 1;
    },
    forge(b, t, info, fx, on) {
        const { x, y, w } = b.body;
        for (let i = 0; i < 2; i++)
            r(x + w - 39, y + 52 + i * 3, 2 + ((i * 5 + Math.floor(t * (on ? 7 : 1))) % 9), 1, hexA(CPAL.cyan, on ? 0.9 : 0.3));
        if (on)
            glow(x + w / 2 - 1, y + 46, 8, CPAL.violet, 0.3 + 0.2 * Math.sin(t * 6));
    },
    alchemy(b, t, info, fx, on) {
        const { x, y } = b.body;
        for (let i = 0; i < 3; i++)
            r(x + 8, y + 23 + i * 2, 3 + ((i * 4 + Math.floor(t * (on ? 5 : 1))) % 8), 1, hexA(CPAL.lime, on ? 0.9 : 0.35));
        const bx = b.x + 8, by = b.y + b.h - YARD + 4;
        for (let i = 0; i < 3; i++) {
            ctx.globalAlpha = on ? 0.5 + 0.5 * Math.sin(t * 4 + i) : 0.2;
            r(bx + 2 + i * 8, by + 1, 5, 1, CPAL.violet);
        }
        ctx.globalAlpha = 1;
    },
    colosseum(b, t, info, fx, on) {
        const { x, y, w, h } = b.body;
        const cx = x + w / 2, cy = y + h - 44;
        const a = t * (on ? 9 : 1.2);
        const ox = Math.cos(a) * 8, oy = Math.sin(a) * 3;
        glow(cx + ox, cy + oy, 6, on ? CPAL.amber : CPAL.violet, on ? 0.5 : 0.25);
        r(cx + ox - 1, cy + oy - 1, 3, 3, on ? '#ffe9a8' : '#9b7bff');
    },
    gate(b, t, info) {
        const { x, y } = b.body;
        const m = info.mail;
        for (let i = 0; i < 10; i++) {
            const a = t * (m ? 6 : 2) + (i * Math.PI) / 5;
            px(x + 43 + Math.cos(a) * 9, y + 44 + Math.sin(a) * 9, i % 2 ? CPAL.cyan : CPAL.violet);
        }
        glow(x + 43, y + 44, 14, CPAL.cyan, m ? 0.35 : 0.12);
    },
    citadel(b, t, info, fx, on) {
        // holo rings around the Archmage tower (brighter with the reactor / effort level)
        const cx = b.body.x + b.body.w / 2;
        const lvl = info.reactor == null ? 0.4 : info.reactor;
        for (let i = 0; i < 2; i++) {
            const ry = b.body.y + 6 + i * 8 + Math.sin(t * 2 + i) * 1.5;
            ctx.strokeStyle = hexA(CPAL.cyan, 0.25 + 0.5 * lvl);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.ellipse(cx, ry, 20 - i * 4, 3, 0, 0, Math.PI * 2);
            ctx.stroke();
        }
        const wl = citadelWell(b);
        ctx.globalAlpha = 0.4 + 0.3 * Math.sin(t * 2);
        r(wl.x - 6, wl.y - 2, 12, 2, info.recycle ? CPAL.lime : CPAL.violet);
        ctx.globalAlpha = 1;
    },
};
// ------------------------------------------------------------ repo districts, plaza, landmarks
/** Repo colour from its key (stable). */
export function repoColor(key) {
    let h = 0;
    for (const ch of String(key))
        h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return PHASE_COLORS[h % PHASE_COLORS.length];
}
/** A repo district: a guild workshop with a banner in the repo's colour and a holo signboard. */
export function drawRepoBlock(b) {
    const c = repoColor(b.repo);
    r(b.x, b.y, b.w, b.h - YARD, CPAL.lot);
    r(b.x, b.y + b.h - YARD, b.w, YARD, CPAL.yard);
    for (let x = b.x; x < b.x + b.w; x += 8)
        r(x, b.y + b.h - YARD, 1, YARD, CPAL.yardL);
    const { x, y, w, h } = b.body;
    wall(x + 4, y + 24, w - 8, h - 24, '#2c3354');
    roof(x + 2, y + 12, w - 4, 12, shade(c, 0.55));
    for (let i = 0; i < 4; i++)
        r(x + 12 + i * ((w - 30) / 3), y + 32, 6, 8, CPAL.glass);
    r(x + w / 2 - 6, y + h - 14, 12, 14, '#141836');
    r(x + 6, y + 2, 1, 22, '#aaa');
    r(x + 7, y + 2, 9, 6, c); // banner
    holoScreen(x + w - 26, y + 26, 18, 10, c);
}
export function drawRepoFx(b, t, n) {
    const c = repoColor(b.repo);
    const { x, y, w } = b.body;
    for (let i = 0; i < 4; i++) {
        ctx.globalAlpha = n ? 0.55 + 0.35 * Math.sin(t * 3 + i) : 0.2;
        r(x + 12 + i * ((w - 30) / 3), y + 32, 6, 8, c);
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < 2; i++)
        r(x + w - 24, y + 29 + i * 3, 3 + ((i * 5 + Math.floor(t * (n ? 6 : 1))) % 12), 1, hexA(c, n ? 0.9 : 0.4));
}
/** Civic plaza on the south coast: flagstones and a harbour dock where messengers land. */
function drawPlaza(city) {
    const p = city.plaza;
    if (!p)
        return;
    r(p.x, p.y, p.w, p.h, '#232a48');
    for (let y = p.y + 2; y < p.y + p.h - 2; y += 8)
        for (let x = p.x + ((y / 8) % 2) * 6; x < p.x + p.w; x += 12)
            r(x, y, 10, 6, rnd(x, y) < 0.5 ? '#2a3254' : '#262d4c');
    r(p.x, p.y, p.w, 1, hexA(CPAL.violet, 0.35));
    const hb = city.harbour;
    r(hb.x - 14, hb.y - 2, 28, 6, CPAL.wood);
    r(hb.x - 14, hb.y + 4, 28, 2, CPAL.woodD);
    for (const dx of [-12, 10])
        r(hb.x + dx, hb.y + 4, 2, 8, CPAL.woodD);
    glow(hb.x, hb.y + 2, 10, CPAL.cyan, 0.25);
}
export function drawLandmark(m, t, info = {}) {
    const { x: cx, y: by } = m.base;
    r(cx - m.w / 2 - 1, by - 1, m.w + 2, 3, 'rgba(0,0,0,0.35)');
    if (m.id === 'rack') {
        const x = cx - 9, y = by - 46;
        wall(x, y, 18, 46, '#262c4c');
        for (let i = 0; i < 4; i++)
            r(x + 3 - i, y - 4 + i, 12 + 2 * i, 1, i % 2 ? CPAL.violet : '#4d58a8'); // arcane cap
        const sys = info.sys || {};
        const cpu = sys.on ? Math.max(0, Math.min(100, sys.cpu || 0)) : 0;
        const lit = Math.round((cpu / 100) * 8);
        for (let j = 0; j < 8; j++) {
            const ly = y + 38 - j * 4;
            r(x + 3, ly, 12, 3, '#141836');
            const on = sys.on && j < lit;
            const c = j >= 6 ? CPAL.red : j >= 4 ? CPAL.amber : CPAL.lime;
            for (let i = 0; i < 3; i++)
                px(x + 5 + i * 3, ly + 1, on && (Math.floor(t * 6 + i + j) % 5) ? c : '#2a3050');
        }
        // beacon on top: the live connection to this server (ok = slow cyan blink, rebuilding = amber,
        // lost = fast red blink); a dim stub when the machine monitor sends no samples
        const conn = info.conn || 'ok';
        const bc = conn === 'bad' ? CPAL.red : conn === 'warn' ? CPAL.amber : CPAL.cyan;
        const blink = conn === 'bad' ? Math.floor(t * 5) % 2 : conn === 'warn' ? 1 : Math.floor(t * 2) % 2;
        r(cx - 1, y - 7, 3, 2, '#3a4270');
        px(cx, y - 8, blink ? bc : sys.on || conn !== 'ok' ? '#1a3a4a' : '#4a2a30');
        if (blink)
            glow(cx, y - 8, conn === 'ok' ? 6 : 9, bc, conn === 'ok' ? 0.3 : 0.5);
    }
    else if (m.id === 'board') {
        const x = cx - 20, y = by - 34;
        r(x + 3, y + 16, 2, 18, CPAL.woodD);
        r(x + 35, y + 16, 2, 18, CPAL.woodD);
        r(x, y, 40, 22, CPAL.wood);
        r(x + 1, y + 1, 38, 20, '#3a2418');
        r(x - 2, y - 2, 44, 3, '#7a3b2b');
        // pinned notes: the legend
        const notes = [[4, 4, '#e8e2cc'], [15, 3, '#d8f0ff'], [27, 5, '#ffe9c8'], [7, 12, '#ffd6f6'], [21, 12, '#e8e2cc']];
        for (const [nx, ny, c] of notes) {
            r(x + nx, y + ny, 9, 7, c);
            px(x + nx + 4, y + ny, CPAL.red);
            r(x + nx + 1, y + ny + 3, 6, 1, '#8a8a99');
        }
        glow(cx, y + 10, 18, CPAL.amber, 0.08 + 0.04 * Math.sin(t * 2));
    }
    else if (m.id === 'obelisk') {
        const x = cx - 7, y = by - 40;
        for (let i = 0; i < 40; i++) {
            const w = Math.max(4, 14 - Math.floor(i / 6));
            r(cx - w / 2, by - i, w, 1, i % 6 ? '#3a4270' : '#4d5893');
        }
        const al = info.alarm || 'none';
        const c = al === 'crit' ? CPAL.red : al === 'warn' ? CPAL.amber : CPAL.cyan;
        for (let i = 0; i < 3; i++) {
            ctx.globalAlpha = 0.5 + 0.5 * Math.sin(t * 3 + i);
            r(cx - 1, y + 10 + i * 8, 3, 4, c);
        }
        ctx.globalAlpha = 1;
        glow(cx, y + 4, al === 'none' ? 6 : 10, c, al === 'crit' ? 0.5 + 0.3 * Math.sin(t * 8) : 0.3);
        px(cx, y + 2, c);
    }
    else if (m.id === 'flag') {
        const x = cx, y = by - 48;
        r(x, y, 2, 48, '#c9cfe0');
        px(x, y - 1, CPAL.amber);
        drawFlag(x + 2, y + 2, 22, 14, info.flag, t);
    }
    if (info.sleeping && m.id === 'flag') {
        ctx.globalAlpha = 0.5;
        r(cx + 2, by - 46, 22, 14, CPAL.void);
        ctx.globalAlpha = 1;
    }
}
/** A country flag (3 bands + rune) waving a little. */
export function drawFlag(x, y, w, h, flag, t = 0) {
    if (!flag) {
        r(x, y, w, h, CPAL.violet);
        return;
    }
    const [a, b, c] = flag.bands;
    for (let i = 0; i < w; i++) {
        const wave = Math.round(Math.sin(t * 3 + i * 0.4) * 1);
        for (let j = 0; j < h; j++) {
            const band = flag.pattern === 'h' ? Math.floor((j * 3) / h) : flag.pattern === 'v' ? Math.floor((i * 3) / w) : Math.min(2, Math.floor(((i / w + j / h) * 3) / 2));
            ctx.fillStyle = [a, b, c][band];
            ctx.fillRect(x + i, y + j + wave, 1, 1);
        }
    }
}
// ------------------------------------------------------------ ambience in the city (lib/ambience.mjs)
/** Fog over the land (context fills up) and dim lanterns. */
export function drawFog(land, t, haze, lampDim) {
    if (lampDim > 0) {
        r(land.x, land.y, land.w, land.h, `rgba(2,3,10,${(lampDim * 0.9).toFixed(3)})`);
    }
    if (haze > 0) {
        for (let i = 0; i < 6; i++) {
            const y = land.y + ((i + 0.5) * land.h) / 6 + Math.sin(t * 0.4 + i) * 6;
            ctx.globalAlpha = Math.min(0.5, haze * 1.6);
            r(land.x, y - 10, land.w, 20, 'rgba(170,184,210,0.55)');
        }
        ctx.globalAlpha = 1;
    }
}
/** Sky tint over a whole country: a cool day haze, a violet dusk, a deep night. */
export function skyTint(night) {
    if (night == null)
        return null;
    if (night < 0.15)
        return 'rgba(120,170,255,0.06)';
    if (night < 0.85)
        return `rgba(90,40,120,${(0.06 + night * 0.08).toFixed(3)})`;
    return 'rgba(0,4,30,0.22)';
}
/** skyTint as [r, g, b, a] (the terrain blends it into the country's land, so land and city match). */
export function skyShade(night) {
    if (night == null)
        return null;
    if (night < 0.15)
        return [120, 170, 255, 0.06];
    if (night < 0.85)
        return [90, 40, 120, +(0.06 + night * 0.08).toFixed(3)];
    return [0, 4, 30, 0.22];
}
export const SLEEP_SHADE = [3, 4, 14, 0.55]; // = dimLayer
/** The treasury vault by the citadel: gold glow + coins from the session cost. */
export function drawVault(b, t, cost) {
    const x = b.x + b.w - 18, y = b.y + 24;
    r(x - 8, y - 8, 16, 10, '#4a3a20');
    r(x - 8, y - 9, 16, 2, '#7a6038');
    r(x - 1, y - 5, 2, 3, CPAL.amber);
    const coins = (cost && cost.coins) || 0;
    for (let i = 0; i < coins; i++)
        px(x - 7 + (i % 6) * 3, y + 3 - Math.floor(i / 6) * 2, i % 2 ? CPAL.amber : '#ffe066');
    if (coins)
        glow(x, y - 2, 8 + coins, CPAL.amber, 0.12 + 0.2 * (cost.fill || 0) + 0.05 * Math.sin(t * 2));
}
/** Cleaning golem (compaction): a stone body with a glowing rune eye and a broom. */
export function drawGolem(x, y, t, dir) {
    x = Math.round(x);
    y = Math.round(y);
    r(x - 4, y - 1, 9, 2, 'rgba(0,0,0,0.35)');
    const bob = Math.floor(t * 6) % 2;
    r(x - 4, y - 10 - bob, 9, 9, '#5a6488');
    r(x - 3, y - 13 - bob, 7, 4, '#6d78a0');
    px(x + (dir > 0 ? 1 : -1), y - 12 - bob, CPAL.lime);
    r(x - 4, y - 1, 3, 1, '#3a4270');
    r(x + 2, y - 1, 3, 1, '#3a4270');
    r(x + dir * 5, y - 8, 1, 8, CPAL.wood);
    r(x + dir * 5 - 1, y - 1, 3, 1, CPAL.amber);
}
export function golemPos(city, i, t) {
    const rows = roadRows(city);
    const y = rows[(i * 2 + 1) % rows.length] + 4;
    const L = city.land, span = Math.min(L.w, 568) - 40;
    const d = (t * 16 + i * 151) % (2 * span);
    return d < span ? { x: L.x + 20 + d, y, dir: 1 } : { x: L.x + 20 + span - (d - span), y, dir: -1 };
}
// ------------------------------------------------------------ sleeping country
/** A dimmed copy of a static layer (cached by the caller). */
export function dimLayer(src, w = src.width, h = src.height) {
    const cv = newCanvas(w, h);
    const g = cv.getContext('2d');
    g.drawImage(src, 0, 0, w, h);
    g.globalCompositeOperation = 'source-atop'; // the layer is transparent around the city: keep it so
    g.fillStyle = 'rgba(3,4,14,0.55)';
    g.fillRect(0, 0, w, h);
    return cv;
}
/** A few window lights twinkling (1 fps) in a sleeping city. */
export function drawSleepLights(city, t) {
    const sec = Math.floor(t);
    const bs = city.buildings;
    for (let i = 0; i < 14; i++) {
        const b = bs[i % bs.length].body;
        if (rnd(i, sec) < 0.45)
            continue;
        const x = b.x + 6 + Math.floor(rnd(i, 3) * (b.w - 12)), y = b.y + 26 + Math.floor(rnd(i, 5) * Math.max(1, b.h - 34));
        r(x, y, 2, 2, rnd(i, 7) < 0.5 ? CPAL.warm : '#9fd6ff');
    }
}
// ------------------------------------------------------------ messengers
/** Airship courier carrying a glowing scroll (between countries). */
export function drawCourierShip(x, y, t, dir = 1) {
    x = Math.round(x);
    y = Math.round(y);
    ellipse(x, y - 6, 9, 4, '#b9c2e0');
    ellipse(x, y - 7, 7, 2, '#dfe5f5');
    r(x - dir * 10, y - 8, 3, 4, CPAL.magenta);
    r(x - 3, y - 2, 6, 3, CPAL.wood);
    const s = 0.6 + 0.4 * Math.sin(t * 8);
    glow(x, y + 4, 7, CPAL.amber, 0.45 * s);
    r(x - 3, y + 2, 7, 3, '#f4ecd0');
    r(x - 4, y + 2, 1, 3, CPAL.amber);
    r(x + 4, y + 2, 1, 3, CPAL.amber);
}
/** A walking courier inside one country: a small runner holding a glowing scroll up. */
export function drawCourierWalker(x, y, t, phase) {
    A.drawPerson(x, y, { t, pose: 'walk', facing: 'front', coat: '#f4ecd0', skin: A.SKINS[1], hair: A.HAIRS[0], phase, visor: CPAL.amber });
    const s = 0.6 + 0.4 * Math.sin(t * 8);
    glow(x + 7, y - 22, 6, CPAL.amber, 0.5 * s);
    r(x + 5, y - 24, 5, 3, '#f4ecd0');
    px(x + 4, y - 24, CPAL.amber);
    px(x + 10, y - 24, CPAL.amber);
}
// ------------------------------------------------------------ the world map: sea + land
export const SEA = { deep: '#0f3557', mid: '#16466c', crest: '#4f97c4', foam: '#a9e4ff', grid: 'rgba(62,240,255,0.07)' };
const LAND = { base: '#2f6a4c', beach: '#d8c088', dune: '#a7a46a', islet: '#41604c', border: '#f1e6c4', borderD: '#1a1226' };
const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const mixRgb = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
/**
 * Paint the terrain grid (lib/world.mjs buildTerrain) into a canvas, 1 px per cell: country land
 * tinted with its colour, sand beaches, dashed borders where two countries meet, shallow water
 * (translucent) along the coasts, wild islets. looks[k] = { color, shade: [r, g, b, a] | null }
 * per country (shade = sleep dimming / night, blended in). The sea itself is drawSea (animated).
 */
export function buildTerrainLayer(terrain, looks) {
    const { cols, rows, owner } = terrain;
    const cv = newCanvas(cols, rows);
    const g = cv.getContext('2d');
    const img = g.createImageData(cols, rows);
    const D = img.data;
    const N = cols * rows;
    // distance (in cells, capped) from land to the sea and from the sea to land
    const toSea = new Uint8Array(N).fill(9), toLand = new Uint8Array(N).fill(9);
    for (let n = 0; n < N; n++) {
        if (owner[n] === -1)
            toSea[n] = 0;
        else
            toLand[n] = 0;
    }
    for (const d of [toSea, toLand])
        for (let pass = 0; pass < 4; pass++) {
            for (let j = 0; j < rows; j++)
                for (let i = 0; i < cols; i++) {
                    const n = j * cols + i;
                    let v = d[n];
                    if (i > 0 && d[n - 1] + 1 < v)
                        v = d[n - 1] + 1;
                    if (i < cols - 1 && d[n + 1] + 1 < v)
                        v = d[n + 1] + 1;
                    if (j > 0 && d[n - cols] + 1 < v)
                        v = d[n - cols] + 1;
                    if (j < rows - 1 && d[n + cols] + 1 < v)
                        v = d[n + cols] + 1;
                    d[n] = v;
                }
        }
    // the world's own edge counts as sea for the beaches
    const base = rgbOf(LAND.base), beach = rgbOf(LAND.beach), dune = rgbOf(LAND.dune), islet = rgbOf(LAND.islet);
    const border = rgbOf(LAND.border), borderD = rgbOf(LAND.borderD), shallow = rgbOf('#4fb4c8');
    const lk = looks.map((l) => ({ land: mixRgb(base, rgbOf(l.color), 0.26), shade: l.shade }));
    for (let j = 0; j < rows; j++)
        for (let i = 0; i < cols; i++) {
            const n = j * cols + i, o = owner[n], q = n * 4;
            if (o === -1) {
                const dl = toLand[n];
                if (dl <= 3) {
                    D[q] = shallow[0];
                    D[q + 1] = shallow[1];
                    D[q + 2] = shallow[2];
                    D[q + 3] = [0, 150, 90, 45][dl];
                }
                continue;
            }
            const L = o >= 0 ? lk[o] : null;
            let c = L ? L.land : islet;
            const h = rnd(i, j);
            // texture: forests and hills in patches (noise), a light meadow dither, rare glowing crystals
            // (magic) and beacon lights (sci-fi)
            const f = valueNoise(911, i / 9, j / 9);
            if (f > 0.7)
                c = mixRgb(c, [10, 34, 28], h < 0.5 ? 0.5 : 0.35);
            else if (f < 0.22)
                c = mixRgb(c, [200, 190, 140], 0.12);
            if (h < 0.12)
                c = mixRgb(c, [0, 0, 0], 0.1);
            else if (h > 0.9)
                c = mixRgb(c, [255, 255, 255], 0.06);
            const ds = toSea[n];
            if (ds === 1)
                c = beach;
            else if (ds === 2)
                c = mixRgb(dune, c, 0.35);
            if (ds > 3 && h > 0.9965)
                c = (i + j) % 2 ? [62, 240, 255] : [180, 140, 255];
            // border: the next cell east / south belongs to another country (a dashed line, map style)
            if (o >= 0) {
                const e = i < cols - 1 ? owner[n + 1] : o, s2 = j < rows - 1 ? owner[n + cols] : o;
                if ((e >= 0 && e !== o) || (s2 >= 0 && s2 !== o))
                    c = ((i + j) >> 1) % 2 ? border : borderD;
            }
            if (L && L.shade)
                c = mixRgb(c, L.shade, L.shade[3]);
            D[q] = c[0];
            D[q + 1] = c[1];
            D[q + 2] = c[2];
            D[q + 3] = 255;
        }
    g.putImageData(img, 0, 0);
    return cv;
}
/**
 * The sea under the whole view (buffer px; world → buffer = x * bs - ix): deep water, a faint
 * holo graticule (the map's lat/long lines), drifting wave crests and a few twinkling spirit
 * lights. Everything is a function of world position + time: no per-frame randomness.
 */
export function drawSea(c, cam, ch, bs, ix, iy, BW, BH, t) {
    const prev = ctx;
    ctx = c;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = SEA.deep;
    c.fillRect(0, 0, BW, BH);
    const X = (wx) => Math.floor(wx * bs) - ix, Y = (wy) => Math.floor(wy * bs) - iy;
    const x0 = cam.x, y0 = cam.y, x1 = cam.x + cam.w, y1 = cam.y + ch;
    // swells: broad lighter bands
    const SW = 64;
    for (let gy = Math.floor(y0 / SW); gy <= Math.floor(y1 / SW); gy++) {
        if ((gy & 3) !== 1)
            continue;
        c.fillStyle = SEA.mid;
        c.globalAlpha = 0.35;
        c.fillRect(0, Y(gy * SW + Math.sin(t * 0.5 + gy) * 4), BW, Math.max(1, Math.round(10 * bs)));
    }
    c.globalAlpha = 1;
    // graticule
    c.fillStyle = SEA.grid;
    const G = 256;
    for (let gx = Math.floor(x0 / G); gx <= Math.floor(x1 / G); gx++)
        c.fillRect(X(gx * G), 0, 1, BH);
    for (let gy = Math.floor(y0 / G); gy <= Math.floor(y1 / G); gy++)
        c.fillRect(0, Y(gy * G), BW, 1);
    // wave crests: one per 40 px cell, drifting east; each fades in and out (its own slow phase, and
    // to nothing at the ends of its drift) so nothing pops on or off between frames
    const S = bs < 0.4 ? 80 : 40;
    const cw = Math.max(1, Math.round(6 * bs)), chh = Math.max(1, Math.round(bs));
    for (let gy = Math.floor(y0 / S); gy <= Math.floor(y1 / S); gy++)
        for (let gx = Math.floor(x0 / S) - 1; gx <= Math.floor(x1 / S); gx++) {
            const h = rnd(gx, gy);
            const ph = Math.sin(t * (0.5 + h * 0.4) + h * 40);
            if (ph <= 0)
                continue;
            const fr = ((h * 997 + t * 5) % S) / S;
            const a = ph * Math.sin(Math.PI * fr);
            if (a < 0.04)
                continue;
            const wx = gx * S + fr * S, wy = gy * S + Math.floor(rnd(gy, gx) * S);
            c.globalAlpha = a;
            c.fillStyle = h < 0.15 ? SEA.foam : SEA.crest;
            c.fillRect(X(wx), Y(wy), cw, chh);
        }
    c.globalAlpha = 1;
    // spirit lights (magic) / buoys (sci-fi): rare, slow twinkle
    const P = 160;
    for (let gy = Math.floor(y0 / P); gy <= Math.floor(y1 / P); gy++)
        for (let gx = Math.floor(x0 / P); gx <= Math.floor(x1 / P); gx++) {
            const h = rnd(gx + 7, gy + 3);
            if (h > 0.22)
                continue;
            const a = 0.5 + 0.5 * Math.sin(t * 1.3 + h * 60);
            c.globalAlpha = 0.25 + 0.6 * a;
            c.fillStyle = h < 0.11 ? CPAL.cyan : CPAL.magenta;
            const s = Math.max(1, Math.round(2 * bs));
            c.fillRect(X(gx * P + h * 700 % P), Y(gy * P + (h * 1300) % P), s, s);
        }
    c.globalAlpha = 1;
    ctx = prev;
}
