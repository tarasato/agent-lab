// Original pixel art for the world: a map of countries (one per session) in an animated sea, each
// a walled, blended sci-fi + magic city on its own landmass. Drawn with plain rectangles in code (no image assets), reusing art.js pieces.
// World px, 3/4 view; every function draws in its country's local coordinates.
import { PHASE_COLORS } from '/lib/groups.mjs';
import { valueNoise, DC_RING } from '/lib/world.mjs';
import { spotAt, YARD, staticSize, STATIC_MAX, roadPoint, cityFootprint, laneLength } from '/lib/city.mjs';
import * as A from './art.js';
export const CPAL = {
    void: '#04050d', rock: '#1a1430', rockD: '#110d22', rockL: '#2a2148', rim: '#3ef0ff',
    road: '#39416a', roadD: '#1b2036', roadL: '#4a5486', lot: '#171c33', lotEdge: '#10142a', yard: '#262d4c', yardL: '#2f375a',
    ground: '#171d2e', groundD: '#131827', groundL: '#1e2539', moss: '#1a302c', mossL: '#213b35',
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
 * Everything that never moves: fields and the landing pad outside the walls, the city wall (water
 * gates where the river passes), open ground, lots (each with its own outline), the river, roads,
 * bridges, roundabouts, building bodies, amenities, repo workshops, the plaza, quarters and parks
 * (transparent around the city). One offscreen canvas per country, at most `max` px a side: a
 * bigger city is drawn scaled down (staticSize) and the caller stretches it back to city.w × city.h.
 */
export function buildCityStatic(city, max = STATIC_MAX) {
    const sz = staticSize(city.w, city.h, max);
    const cv = newCanvas(sz.w, sz.h);
    const prev = ctx;
    ctx = cv.getContext('2d');
    if (sz.s < 1)
        ctx.setTransform(sz.s, 0, 0, sz.s, 0, 0);
    const L = city.land;
    const S = city.seed || 0;
    // fields outside the walls (the margin band is always land) and the landing pad north of the wall
    for (const f of city.fields || [])
        drawField(f, S);
    if (city.pad)
        drawPadBase(city.pad);
    // the built-up area: dark flagstones with moss patches, only where the city is (cityFootprint:
    // around lots, districts, the plaza and along the roads, with a ragged organic edge); no wall and
    // no rectangle: the country's own land shows through everywhere else
    const fp = cityFootprint(city);
    const fc = fp.cell;
    for (let j = 0; j < fp.rows; j++)
        for (let i = 0; i < fp.cols; i++) {
            const m = fp.mask[j * fp.cols + i];
            if (!m)
                continue;
            const x = i * fc, y = j * fc, k = rnd(x, y);
            if (m === 2) { // the edge frays into the meadow: a scatter of stones and moss
                if (k < 0.45)
                    r(x, y, fc, fc, k < 0.2 ? CPAL.groundD : CPAL.ground);
                else if (k < 0.6)
                    r(x + 1, y + 1, 2, 2, CPAL.groundL);
                continue;
            }
            const n = valueNoise(S ^ 0x6a55, x / 60, y / 60);
            r(x, y, fc, fc, n > 0.62 && k < 0.7 ? (k < 0.35 ? CPAL.moss : CPAL.mossL) : k < 0.15 ? CPAL.groundD : k < 0.3 ? CPAL.groundL : CPAL.ground);
        }
    const gate = city.harbour ? city.harbour.x : -1e9;
    const rv = city.river;
    void gate;
    // lots: each with its own outline (front yard clipped to it)
    const lotOf = new Map((city.lots || []).map((l) => [l.id, l.pts]));
    const lotFill = (id, b, yardTop) => {
        const pts = lotOf.get(id);
        ctx.save();
        if (pts) {
            polyPath(pts);
            ctx.fillStyle = CPAL.lotEdge;
            ctx.fill();
            ctx.clip();
        }
        r(b.x - 8, b.y - 8, b.w + 16, yardTop - b.y + 8, CPAL.lot);
        r(b.x - 8, yardTop, b.w + 16, b.y + b.h - yardTop + 8, CPAL.yard);
        for (let x = b.x; x < b.x + b.w; x += 8)
            r(x, yardTop, 1, b.y + b.h - yardTop, CPAL.yardL);
        for (let y = yardTop; y < b.y + b.h; y += 8)
            r(b.x - 8, y, b.w + 16, 1, CPAL.yardL);
        ctx.restore();
        if (pts) {
            polyPath(pts);
            ctx.strokeStyle = hexA(CPAL.violet, 0.35);
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    };
    for (const b of city.buildings)
        lotFill(b.id, b, b.y + b.h - YARD);
    for (const a of city.amenities || [])
        if (a.id !== 'power')
            lotFill(a.id, a, a.id === 'garden' ? a.y : a.body.y + a.body.h);
    for (const b of city.repoBlocks || [])
        lotFill(b.id, b, b.y + b.h - YARD);
    // parks on spare land
    for (const pk of city.parks || [])
        drawPark(pk);
    // the river: banks, water, a few ripples
    if (rv)
        drawRiverStatic(rv.pts, rv.w);
    // roads: kerb, paving, cobbles, a dim rune line down the middle (the pulses are dynamic)
    for (const rd of city.roads || [])
        strokePoly(rd.pts, rd.w + 2, CPAL.roadD);
    for (const rd of city.roads || [])
        strokePoly(rd.pts, rd.w, CPAL.road);
    for (const rd of city.roads || []) {
        for (let d = 0; d < rd.len; d += 5) {
            const p = roadPoint(rd, d), k = rnd(Math.round(p.x), Math.round(p.y));
            const off = (k - 0.5) * (rd.w - 4), nx = -Math.sin(p.ang), ny = Math.cos(p.ang);
            r(p.x + nx * off - 1, p.y + ny * off, 3, 1, k < 0.5 ? CPAL.roadL : CPAL.roadD);
        }
        ctx.setLineDash([4, 4]);
        strokePoly(rd.pts, 1, hexA(CPAL.cyan, 0.2));
        ctx.setLineDash([]);
    }
    // bridges over the river (stone deck + crystal-lit parapets)
    for (const br of city.bridges || [])
        drawBridge(br.x, br.y, br.ang, rv ? rv.w : 10);
    // roundabouts: a paved ring around a crystal fountain
    for (const rb of city.roundabouts || []) {
        ellipse(rb.x, rb.y, rb.r + 2, rb.r + 2, CPAL.roadD);
        ellipse(rb.x, rb.y, rb.r, rb.r, CPAL.road);
        ellipse(rb.x, rb.y, 6, 6, '#3a4270');
        ellipse(rb.x, rb.y, 4, 4, '#1d5f8a');
        r(rb.x - 1, rb.y - 7, 2, 6, '#9fe8ff');
        px(rb.x, rb.y - 8, CPAL.white);
    }
    // district buildings
    for (const b of city.buildings) {
        const fn = BUILDINGS[b.id];
        if (fn)
            fn(b.body.x, b.body.y, b.body.w, b.body.h, b);
        const add = BLEND[b.id];
        if (add)
            add(b.body.x, b.body.y, b.body.w, b.body.h, b);
    }
    for (const a of city.amenities || [])
        if (a.id !== 'power')
            drawAmenity(a);
    for (const b of city.repoBlocks || [])
        drawRepoBlock(b, true);
    drawPlaza(city);
    for (const a of city.amenities || [])
        if (a.id === 'power')
            drawAmenity(a); // stands on the plaza
    // quarters: ground and street stripes (houses are drawn per frame: residents come and go)
    for (const q of city.quarters) {
        // no slab: the quarter's streets lie on the city's own paving
        for (const s of q.streets) {
            s.lanes.forEach((ly, ri) => {
                const lw = laneLength(q, s, ri); // a lane runs as far as its row of houses, with a round end
                r(q.x, ly, lw - 8, 16, CPAL.road);
                ellipse(q.x + lw - 8, ly + 8, 8, 8, CPAL.road);
                r(q.x, ly + 7, lw - 4, 1, hexA(s.color, 0.28));
            });
            r(q.x, s.y, 3, s.rows * 48, hexA(s.color, 0.7)); // phase colour along the street start
        }
    }
    ctx = prev;
    return cv;
}
function polyPath(pts) {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
}
function strokePoly(pts, w, c) {
    if (pts.length < 2)
        return;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.strokeStyle = c;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
}
/** A park: dark lawn, glowing trees and crystal lamps. */
function drawPark(pk) {
    // a grove on the country's own meadow: darker grass in noisy patches (no slab, no straight edge)
    const cx = pk.x + pk.w / 2, cy = pk.y + pk.h / 2;
    for (let y = pk.y + 2; y < pk.y + pk.h - 2; y += 4)
        for (let x = pk.x + 2; x < pk.x + pk.w - 2; x += 4) {
            const ex = Math.abs(x - cx) / (pk.w / 2), ey = Math.abs(y - cy) / (pk.h / 2);
            const n = valueNoise(911 + pk.x, x / 24, y / 24) - Math.max(ex, ey) * 0.55;
            if (n > 0.12)
                r(x, y, 4, 4, n > 0.3 ? 'rgba(10,40,30,0.55)' : 'rgba(10,40,30,0.3)');
        }
    for (let ty = pk.y + 26; ty < pk.y + pk.h - 4; ty += 30)
        for (let tx = pk.x + 14; tx < pk.x + pk.w - 10; tx += 30) {
            const jx = tx + Math.floor(rnd(tx, ty) * 10) - 5, jy = ty + Math.floor(rnd(ty, tx) * 8) - 4;
            if (rnd(jx, jy) < 0.25) {
                r(jx - 1, jy - 10, 3, 10, '#55608a');
                r(jx - 2, jy - 14, 5, 4, rnd(jx, 1) < 0.5 ? CPAL.cyan : CPAL.violet);
                continue;
            }
            tree(jx, jy, ['#2f7a6a', '#5a3e8a', '#2a5a8a'][Math.floor(rnd(jx, jy + 3) * 3)]);
        }
}
function tree(x, y, c) {
    r(x - 1, y - 6, 2, 6, CPAL.woodD);
    ellipse(x, y - 11, 7, 6, c);
    ellipse(x - 2, y - 13, 3, 2, shade(c, 1.4));
    r(x - 4, y, 9, 1, 'rgba(0,0,0,0.35)');
}
/** A field outside the walls: crop rows (wheat, mana-moss or glowing rune-lettuce) in a fence. */
function drawField(f, seed, kindOf = null) {
    const kind = kindOf ?? Math.floor(rnd(Math.round(f.x) ^ seed, Math.round(f.y)) * 3);
    const base = ['#3d4a22', '#24404a', '#3a2c4c'][kind], row = ['#a89a4a', '#3fa58a', '#9b7bff'][kind];
    r(f.x, f.y, f.w, f.h, base);
    const vertical = f.h > f.w;
    if (vertical)
        for (let x = f.x + 2; x < f.x + f.w - 1; x += 3)
            r(x, f.y + 1, 1, f.h - 2, row);
    else
        for (let y = f.y + 2; y < f.y + f.h - 1; y += 3)
            r(f.x + 1, y, f.w - 2, 1, row);
    if (kind === 2)
        for (let i = 0; i < 3; i++)
            px(f.x + 2 + Math.floor(rnd(i, f.x) * (f.w - 4)), f.y + 2 + Math.floor(rnd(f.y, i) * (f.h - 4)), CPAL.cyan);
    ctx.strokeStyle = 'rgba(107,70,48,0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(f.x) + 0.5, Math.round(f.y) + 0.5, Math.round(f.w) - 1, Math.round(f.h) - 1);
}
/** A field (guide icon): kind 0 wheat, 1 mana-moss, 2 rune-lettuce. */
export const drawFieldIcon = (f, kind) => drawField(f, 0, kind);
/** The landing pad (guide icon). */
export const drawPadIcon = (p) => drawPadBase(p);
/** The landing pad north of the wall (static part; its lights are drawPadFx). */
function drawPadBase(p) {
    const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
    ellipse(cx, cy, p.w / 2, p.h / 2, '#2a3050');
    ellipse(cx, cy, p.w / 2 - 3, p.h / 2 - 2, '#3a4270');
    ctx.strokeStyle = hexA(CPAL.amber, 0.7);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(cx, cy, p.w / 2 - 7, p.h / 2 - 4, 0, 0, Math.PI * 2);
    ctx.stroke();
    r(cx - 6, cy - 1, 12, 2, CPAL.white);
    r(cx - 1, cy - 4, 2, 8, CPAL.white); // the landing mark
}
/** River banks and water (static). */
function drawRiverStatic(pts, w) {
    strokePoly(pts, w + 6, '#3b3a2a');
    strokePoly(pts, w + 3, '#2a4a5a');
    strokePoly(pts, w, '#17507a');
    strokePoly(pts, Math.max(2, w - 6), '#1d6496');
    for (let i = 4; i < pts.length - 1; i += 5) {
        const p = pts[i];
        r(p.x - 2, p.y - 1, 3, 1, hexA(SEA.foam, 0.35));
    }
}
/** A bridge across the river at (x, y), the road running at angle `ang`. */
function drawBridge(x, y, ang, rw) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    const len = rw + 12, w = 12;
    ctx.fillStyle = '#5a6090';
    ctx.fillRect(-len / 2, -w / 2 - 2, len, w + 4);
    ctx.fillStyle = '#3a4270';
    ctx.fillRect(-len / 2, -w / 2, len, w);
    for (let i = -len / 2 + 2; i < len / 2; i += 3) {
        ctx.fillStyle = '#4d5893';
        ctx.fillRect(i, -w / 2, 1, w);
    }
    ctx.fillStyle = '#8a92c0';
    ctx.fillRect(-len / 2, -w / 2 - 2, len, 1);
    ctx.fillRect(-len / 2, w / 2 + 1, len, 1);
    ctx.fillStyle = CPAL.cyan;
    ctx.fillRect(-len / 2, -w / 2 - 3, 1, 2);
    ctx.fillRect(len / 2 - 1, -w / 2 - 3, 1, 2);
    ctx.fillRect(-len / 2, w / 2 + 1, 1, 2);
    ctx.fillRect(len / 2 - 1, w / 2 + 1, 1, 2);
    ctx.restore();
}
/** Static art of the amenities (market, temple, garden, power plant). */
export function drawAmenity(a) {
    const { x, y, w } = a, b = a.body;
    if (a.id === 'temple') {
        // a mage temple: a stepped plinth, columns, a tall spire with a floating crystal
        wall(b.x + 6, b.y + 34, b.w - 12, b.h - 34, '#3a3560');
        for (let i = 0; i < 4; i++)
            r(b.x + 10 + i * ((b.w - 24) / 3), b.y + 36, 4, b.h - 40, '#6a66a0');
        for (let i = 0; i < 3; i++)
            r(b.x + 4 - i, b.y + b.h - 3 + i, b.w - 8 + 2 * i, 1, '#6a66a0');
        for (let i = 0; i < 12; i++)
            r(b.x + 6 + i * 2, b.y + 22 + i, b.w - 12 - i * 4, 1, i % 3 ? '#5a3e8a' : '#7a5eb0');
        wall(x + w / 2 - 5, b.y + 4, 10, 20, '#4d4890');
        for (let i = 0; i < 5; i++)
            r(x + w / 2 - 5 + i, b.y + 4 - i, 10 - 2 * i, 1, CPAL.violet);
        r(x + w / 2 - 3, b.y + b.h - 14, 6, 14, '#120c24');
    }
    else if (a.id === 'market') {
        // market stalls under striped awnings round an open square
        const n = 3, sw = (b.w - 8) / n;
        for (let i = 0; i < n; i++) {
            const sx = b.x + 4 + i * sw, c = [CPAL.magenta, CPAL.amber, CPAL.cyan][i % 3];
            r(sx + 1, b.y + 18, sw - 2, b.h - 18, '#3a2a2a');
            for (let k = 0; k < sw - 2; k += 4)
                r(sx + 1 + k, b.y + 10, 2, 8, k % 8 ? CPAL.white : c);
            r(sx, b.y + 9, sw, 1, shade(c, 0.6));
            r(sx + 3, b.y + 26, sw - 6, 4, ['#c9a26b', '#7dff6a', '#ff9f80'][i % 3]); // goods on the counter
            r(sx + 3, b.y + 30, sw - 6, 2, CPAL.woodD);
        }
        r(x + 6, b.y + b.h + 4, w - 12, 24, '#262d4c'); // the square
        for (let k = x + 8; k < x + w - 8; k += 6)
            r(k, b.y + b.h + 4 + ((k / 6) % 2) * 3, 4, 2, '#2f375a');
    }
    else if (a.id === 'garden') {
        // a walled garden: hedges, flower beds, trees, a pond with a crystal lily (only the pond blocks)
        r(x + 4, y + 4, w - 8, a.h - 8, '#14301f');
        for (let k = x + 8; k < x + w - 8; k += 4) {
            r(k, y + 6, 2, 2, ['#ff9bea', '#ffe066', '#9fe8ff'][Math.floor(rnd(k, y) * 3)]);
            r(k, y + a.h - 10, 2, 2, ['#ff9bea', '#ffe066', '#9fe8ff'][Math.floor(rnd(y, k) * 3)]);
        }
        ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2 + 2, b.h / 2 + 2, '#2c3a4a');
        ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, '#1d6496');
        px(b.x + b.w / 2, b.y + b.h / 2 - 2, CPAL.magenta);
        tree(x + 14, y + 30, '#2f7a6a');
        tree(x + w - 14, y + 30, '#5a3e8a');
        tree(x + 16, y + 74, '#2a5a8a');
        tree(x + w - 16, y + 74, '#2f7a6a');
        r(x + w / 2 - 1, y + 44, 2, a.h - 48, '#3a4a3a'); // the path to the gate
    }
    else if (a.id === 'power') {
        // a power plant: a mana reactor dome between a solar crystal array and a cooling stack
        const by = b.y + b.h;
        r(x, by - 18, w, 18, '#2a3050');
        r(x, by - 18, w, 1, '#4d5893');
        for (let i = 0; i < 4; i++) {
            r(x + 3 + i * 7, by - 30 + (i % 2) * 2, 6, 10, '#1d3f6a');
            r(x + 3 + i * 7, by - 30 + (i % 2) * 2, 6, 1, '#9fe8ff');
        }
        ellipse(x + w - 22, by - 18, 12, 10, '#3a4270');
        ellipse(x + w - 22, by - 20, 9, 7, '#4d5893');
        wall(x + w - 8, by - 40, 6, 24, '#3a3f60');
        r(x + w - 9, by - 41, 8, 2, '#5a6090');
    }
}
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
/** Rune pulses travelling along the roads (cheap: a few pixels). */
export function drawRoadPulses(city, t) {
    const roads = city.roads || [];
    roads.forEach((rd, i) => { if (i % 2)
        return; const p = roadPoint(rd, t * 60 + i * 97); r(p.x - 2, p.y, 5, 1, CPAL.cyan); glow(p.x, p.y, 6, CPAL.cyan, 0.25); });
}
/**
 * Ley-line pulses (ambience hum): more and faster with more working agents, each in the colour of
 * an active workflow phase (cyan when there are none), running along the city's roads.
 * hum = ambience().hum or null.
 */
export function drawLeyPulses(city, t, hum) {
    if (!hum || !hum.pulses) {
        drawRoadPulses(city, t * 0.5);
        return;
    }
    const roads = city.roads || [];
    if (!roads.length)
        return;
    for (let i = 0; i < hum.pulses; i++) {
        const c = hum.colors[i % hum.colors.length] || CPAL.cyan;
        const sp = 40 + hum.speed * 50;
        const rd = roads[(i * 7) % roads.length];
        const p = roadPoint(rd, t * sp + i * 173);
        r(p.x - 3, p.y - 1, 7, 3, c);
        glow(p.x, p.y, 7, c, 0.3);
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
export function drawRepoBlock(b, lotDrawn = false) {
    const c = repoColor(b.repo);
    if (!lotDrawn) {
        r(b.x, b.y, b.w, b.h - YARD, CPAL.lot);
        r(b.x, b.y + b.h - YARD, b.w, YARD, CPAL.yard);
        for (let x = b.x; x < b.x + b.w; x += 8)
            r(x, b.y + b.h - YARD, 1, YARD, CPAL.yardL);
    }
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
    // the plaza's paving: a long, rounded square whose edges wander (no straight slab)
    const pts = [];
    const S = city.seed || 0, rad = p.h / 2;
    const wob = (x, k) => 3 + 6 * valueNoise(S ^ k, x / 40, 0.5);
    for (let x = p.x + rad; x <= p.x + p.w - rad; x += 12)
        pts.push({ x, y: p.y + wob(x, 0x31) });
    for (let a = -Math.PI / 2; a <= Math.PI / 2; a += Math.PI / 8)
        pts.push({ x: p.x + p.w - rad + Math.cos(a) * (rad - 3), y: p.y + rad + Math.sin(a) * (rad - 3) });
    for (let x = p.x + p.w - rad; x >= p.x + rad; x -= 12)
        pts.push({ x, y: p.y + p.h - wob(x, 0x47) });
    for (let a = Math.PI / 2; a <= Math.PI * 1.5; a += Math.PI / 8)
        pts.push({ x: p.x + rad + Math.cos(a) * (rad - 3), y: p.y + rad + Math.sin(a) * (rad - 3) });
    ctx.save();
    polyPath(pts);
    ctx.fillStyle = '#232a48';
    ctx.fill();
    ctx.clip();
    for (let y = p.y + 2; y < p.y + p.h - 2; y += 8)
        for (let x = p.x + ((y / 8) % 2) * 6; x < p.x + p.w; x += 12)
            r(x, y, 10, 6, rnd(x, y) < 0.5 ? '#2a3254' : '#262d4c');
    ctx.restore();
    polyPath(pts);
    ctx.strokeStyle = hexA(CPAL.violet, 0.35);
    ctx.lineWidth = 1;
    ctx.stroke();
    // the river runs under the plaza: a wide stone bridge with parapets and crystal lamps
    const rv = city.river;
    if (rv) {
        const rx = rv.mouthS.x, hw = rv.w / 2 + 4;
        r(rx - hw + 2, p.y + 2, 2 * hw - 4, p.h - 4, '#2a3254');
        for (const sx of [rx - hw, rx + hw - 2]) {
            r(sx, p.y, 2, p.h, '#8a92c0');
            r(sx, p.y, 2, 1, CPAL.cyan);
            r(sx, p.y + p.h - 1, 2, 1, CPAL.cyan);
        }
    }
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
    if (m.id === 'uplink') {
        drawUplink(cx, by, t, info);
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
/**
 * A country's uplink mast on the plaza: a lattice mast with a dish turned to the sky and a crystal
 * relay on top where the country's ley-line to the shared Datacenter starts. The relay hut's runes
 * light up with the agents working in this country; the beacon is the live connection (slow cyan
 * blink = connected, amber = server restarted and rebuilding, fast red blink = lost).
 */
export function drawUplink(cx, by, t, info) {
    const sleeping = !!info.sleeping, conn = info.conn || 'ok';
    const col = info.color || CPAL.cyan;
    const work = Math.min(6, info.working || 0);
    // relay hut (left) with a rune strip: one lit rune per working agent
    const hx = cx - 30, hy = by - 22;
    wall(hx, hy, 26, 22, '#262c4c');
    roof(hx - 2, hy - 5, 30, 5, '#3a2f66');
    for (let i = 0; i < 6; i++) {
        const lit = !sleeping && i < work && (Math.floor(t * 4 + i) % 5) !== 0;
        r(hx + 3 + i * 4, hy + 6, 3, 3, lit ? col : '#1a2036');
    }
    r(hx + 9, hy + 13, 8, 9, '#10142c');
    r(hx + 10, hy + 14, 6, 1, hexA(col, 0.6));
    // cable vault: where the line goes into the ground
    r(hx + 26, by - 5, 8, 5, '#2a3050');
    r(hx + 27, by - 4, 6, 1, sleeping ? '#1a2036' : hexA(col, 0.8));
    // lattice mast
    const mx = cx + 14, top = by - 58;
    r(mx - 1, top + 8, 3, 50, '#8a92c0');
    for (let k = 10; k < 58; k += 6) {
        r(mx - 4 + Math.floor(k / 12), top + k, 9 - 2 * Math.floor(k / 12) + 2, 1, '#5a6090');
    }
    r(mx - 6, by - 2, 15, 2, '#3a4270');
    // dish (turned to the sky, toward the Datacenter)
    ellipse(mx - 7, top + 20, 7, 4, '#c9cfe0');
    ellipse(mx - 6, top + 20, 4, 2, '#8a92c0');
    px(mx - 6, top + 19, CPAL.violet);
    // crystal relay on top: the ley-line starts here
    for (let i = 0; i < 7; i++)
        r(mx + 0.5 - Math.min(i, 6 - i) * 0.8, top + i, 1 + Math.min(i, 6 - i) * 1.6, 1, sleeping ? '#3a4270' : col);
    if (!sleeping)
        glow(mx + 1, top + 3, 7 + 2 * work + Math.sin(t * 3) * 1.5, col, 0.25 + 0.06 * work);
    // the connection beacon
    const bc = conn === 'bad' ? CPAL.red : conn === 'warn' ? CPAL.amber : CPAL.cyan;
    const blink = conn === 'bad' ? Math.floor(t * 5) % 2 : conn === 'warn' ? 1 : Math.floor(t * 2) % 2;
    r(hx + 2, hy - 9, 3, 4, '#3a4270');
    px(hx + 3, hy - 10, blink ? bc : '#1a3a4a');
    if (blink)
        glow(hx + 3, hy - 10, conn === 'ok' ? 6 : 9, bc, conn === 'ok' ? 0.3 : 0.5);
}
/**
 * The shared Datacenter on its own island (world px; `dc` = DcSite): a circuit-board plateau
 * with this machine's datacenter building in the middle, drawn twice the size of the old plaza
 * one (CPU hall per core, RAM tank, disk drums, network mast, GPU crystal), a mana spire behind it
 * glowing with total CPU, and a ring of ports, one per country, each in the country colour, lit
 * while that country has agents working. Only numbers the btop sample has; nothing invented.
 */
export function drawDcIsland(dc, t, sys, conn, ports) {
    const on = !!sys.on, cpu = on ? Math.max(0, Math.min(100, sys.cpu || 0)) / 100 : 0;
    const { core } = dc;
    const R = DC_RING, RY = 0.6;
    // the ring road (where the ley-lines land) around the hall, with rune studs
    ctx.strokeStyle = 'rgba(62,240,255,0.3)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(core.x, core.y, R, R * RY, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(155,123,255,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(core.x, core.y, R - 6, (R - 6) * RY, 0, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2 + t * 0.05;
        px(core.x + Math.cos(a) * R, core.y + Math.sin(a) * R * RY, i % 3 ? '#3a4270' : CPAL.violet);
    }
    // the mana spire behind the hall: an obelisk of light, brighter with CPU
    const sx = core.x + 196, sy = core.y + 56; // east of the hall, inside the ring
    for (let i = 0; i < 120; i++) {
        const w = Math.max(4, 20 - Math.floor(i / 8));
        r(sx - w / 2, sy - i, w, 1, i % 10 ? '#2b3158' : '#4d5893');
    }
    ctx.globalAlpha = (0.25 + 0.6 * cpu) * (0.75 + 0.25 * Math.sin(t * 3));
    r(sx - 2, sy - 170, 4, 40, CPAL.cyan);
    ctx.globalAlpha = 1;
    for (let i = 0; i < 13; i++)
        r(sx - Math.min(i, 12 - i), sy - 132 + i, 1 + 2 * Math.min(i, 12 - i), 1, cpu > 0.02 ? CPAL.cyan : '#3a4270');
    glow(sx, sy - 126, 20 + 40 * cpu, CPAL.cyan, 0.2 + 0.4 * cpu);
    // orbiting rune motes: as many as cores busy over half (sci-fi + magic)
    const busyCores = on && sys.cores ? sys.cores.filter((v) => v > 50).length : 0;
    const nm = Math.min(16, busyCores);
    for (let i = 0; i < nm; i++) {
        const a = t * 1.2 + (i / Math.max(1, nm)) * Math.PI * 2;
        r(sx + Math.cos(a) * 26 - 1, sy - 100 + Math.sin(a) * 8 - 1, 2, 2, i % 2 ? CPAL.magenta : CPAL.cyan);
    }
    // the datacenter hall itself, three times the old plaza size
    ctx.save();
    ctx.translate(core.x - 20, core.y + 70);
    ctx.scale(3, 3);
    r(-56, -1, 112, 3, 'rgba(0,0,0,0.35)');
    drawDatacenter(0, 0, t, sys, conn);
    ctx.restore();
    // the ports: one per country on the ring, in its colour
    for (const p of ports) {
        const x = core.x + Math.cos(p.angle) * R, y = core.y + Math.sin(p.angle) * R * RY;
        r(x - 7, y - 5, 14, 10, '#1a2036');
        r(x - 5, y - 3, 10, 6, p.sleeping ? '#2a3050' : hexA(p.color, 0.75));
        if (!p.sleeping && p.working > 0) {
            glow(x, y, 12 + 3 * Math.min(6, p.working), p.color, 0.35 + 0.2 * Math.sin(t * 4 + p.angle));
            r(x - 1, y - 1, 2, 2, '#ffffff');
        }
    }
}
/**
 * A country's ley-line to the Datacenter (world px): a faint arc in the country colour with pulses
 * running up it, one per agent working there (none while idle, the line dims while asleep), faster
 * with this machine's CPU; a white pulse runs back down while the network receives.
 */
export function drawLeyLink(l, t, info) {
    const u0 = Math.max(1, info.unit || 1); // world px per screen px when zoomed out: the line stays visible
    const at = (k) => { const u = 1 - k; return { x: u * u * l.from.x + 2 * u * k * l.ctrl.x + k * k * l.to.x, y: u * u * l.from.y + 2 * u * k * l.ctrl.y + k * k * l.to.y }; };
    // a soft glow under a dashed core: the ley-line
    ctx.strokeStyle = info.color;
    ctx.globalAlpha = info.sleeping ? 0.08 : 0.18;
    ctx.lineWidth = 5 * u0;
    ctx.beginPath();
    ctx.moveTo(l.from.x, l.from.y);
    ctx.quadraticCurveTo(l.ctrl.x, l.ctrl.y, l.to.x, l.to.y);
    ctx.stroke();
    ctx.globalAlpha = info.sleeping ? 0.3 : 0.75;
    ctx.lineWidth = 1.5 * u0;
    ctx.setLineDash([6 * u0, 4 * u0]);
    ctx.lineDashOffset = info.sleeping ? 0 : -t * 12 * u0;
    ctx.beginPath();
    ctx.moveTo(l.from.x, l.from.y);
    ctx.quadraticCurveTo(l.ctrl.x, l.ctrl.y, l.to.x, l.to.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    ctx.globalAlpha = 1;
    if (info.sleeping)
        return;
    const n = Math.min(6, info.working);
    const speed = 0.12 + 0.35 * Math.max(0, Math.min(1, info.cpu / 100));
    for (let i = 0; i < n; i++) {
        const k = (t * speed + i / Math.max(1, n) + info.phase) % 1;
        for (let tr = 3; tr >= 0; tr--) { // a short comet: fading tail, white head
            const p = at(Math.max(0, k - tr * 0.012));
            const sz = (3.5 - tr * 0.7) * u0;
            ctx.globalAlpha = 1 - tr * 0.22;
            r(p.x - sz / 2, p.y - sz / 2, sz, sz, tr ? info.color : '#ffffff');
        }
        ctx.globalAlpha = 1;
        const p = at(k);
        glow(p.x, p.y, 7 * u0, info.color, 0.45);
    }
    if (info.down > 0.05) {
        const k = 1 - ((t * (0.15 + 0.3 * info.down) + info.phase * 1.7) % 1);
        const p = at(k), sz = 2.5 * u0;
        ctx.globalAlpha = 0.5 + 0.5 * info.down;
        r(p.x - sz / 2, p.y - sz / 2, sz, sz, '#9fe8ff');
        ctx.globalAlpha = 1;
    }
}
/**
 * The datacenter building (on the Datacenter island, tap = the Datacenter view): every metric of this machine is its own
 * building part, drawn three times the plaza scale on the island. Left to right: the CPU hall (one rack column
 * per core, LEDs climbing with that core's load; more than 12 cores share columns), the RAM tank
 * (liquid level = memory used, a small swap tank beside it), the disk drums (spin with disk I/O),
 * the network mast (up / down pulses with traffic) and, when the machine has one, the GPU crystal
 * on the hall roof (glows with GPU busy). The beacon on the hall is the live connection.
 */
export function drawDatacenter(cx, by, t, sys, conn) {
    const on = !!sys.on;
    const x0 = cx - 52;
    // CPU hall
    const hx = x0, hw = 50, hy = by - 40;
    wall(hx, hy, hw, 40, '#262c4c');
    for (let i = 0; i < 4; i++)
        r(hx + 3 - i, hy - 4 + i, hw - 6 + 2 * i, 1, i % 2 ? CPAL.violet : '#4d58a8'); // arcane cornice
    const cores = (on && sys.cores && sys.cores.length ? sys.cores : []);
    const ncol = Math.max(1, Math.min(12, cores.length || 8));
    const per = cores.length ? Math.ceil(cores.length / ncol) : 1;
    const colW = Math.floor((hw - 6) / ncol);
    for (let c = 0; c < ncol; c++) {
        let v = 0;
        if (cores.length) {
            let s0 = 0, n = 0;
            for (let k = c * per; k < Math.min(cores.length, (c + 1) * per); k++) {
                s0 += cores[k];
                n++;
            }
            v = n ? s0 / n : 0;
        }
        const lx = hx + 3 + c * colW, top = hy + 6, hgt = 30;
        r(lx, top, colW - 1, hgt, '#10142c');
        const lit = Math.round((Math.max(0, Math.min(100, v)) / 100) * (hgt / 3));
        for (let j = 0; j < hgt / 3; j++) {
            const col = j >= 8 ? CPAL.red : j >= 5 ? CPAL.amber : CPAL.lime;
            const blink = (Math.floor(t * 6 + c + j) % 7) !== 0;
            r(lx, top + hgt - 3 - j * 3, colW - 1, 2, on && j < lit && blink ? col : '#1e2444');
        }
    }
    // GPU crystal on the roof (only when the machine reports a GPU)
    if (sys.gpu) {
        const g = on && sys.gpu.busy != null ? Math.max(0, Math.min(100, sys.gpu.busy)) / 100 : 0;
        const gx = hx + hw - 10, gy = hy - 12;
        r(gx - 3, gy + 8, 7, 3, '#3a4270');
        for (let i = 0; i < 6; i++)
            r(gx - Math.min(i, 5 - i), gy + i, 1 + 2 * Math.min(i, 5 - i), 1, g > 0.05 ? '#ff9f80' : '#5a4060');
        if (g > 0.05)
            glow(gx, gy + 3, 6 + 8 * g, '#ff9f80', 0.25 + 0.4 * g);
        if (sys.gpu.vram != null) {
            r(gx - 6, gy + 12, 13, 2, '#141836');
            r(gx - 6, gy + 12, Math.round(13 * Math.max(0, Math.min(1, sys.gpu.vram))), 2, '#ff9f80');
        }
    }
    // the connection beacon on the hall (ok = slow cyan blink, rebuilding = amber, lost = fast red)
    const bc = conn === 'bad' ? CPAL.red : conn === 'warn' ? CPAL.amber : CPAL.cyan;
    const blink = conn === 'bad' ? Math.floor(t * 5) % 2 : conn === 'warn' ? 1 : Math.floor(t * 2) % 2;
    r(hx + 8, hy - 7, 3, 3, '#3a4270');
    px(hx + 9, hy - 8, blink ? bc : on || conn !== 'ok' ? '#1a3a4a' : '#4a2a30');
    if (blink)
        glow(hx + 9, hy - 8, conn === 'ok' ? 6 : 9, bc, conn === 'ok' ? 0.3 : 0.5);
    // RAM tank (+ small swap tank)
    const tx = x0 + 54, tw = 18, th = 34, ty = by - th;
    const level = (v) => (on && v != null ? Math.max(0, Math.min(1, v)) : 0);
    r(tx, ty, tw, th, '#2a3050');
    r(tx + 2, ty + 2, tw - 4, th - 4, '#0e1430');
    const mh = Math.round((th - 4) * level(sys.mem));
    const memC = level(sys.mem) > 0.9 ? CPAL.red : level(sys.mem) > 0.75 ? CPAL.amber : '#ffc247';
    if (mh) {
        r(tx + 2, ty + th - 2 - mh, tw - 4, mh, hexA(memC, 0.8));
        r(tx + 2, ty + th - 2 - mh, tw - 4, 1, '#fff3c8');
        px(tx + 4 + Math.floor(t * 3) % (tw - 8), ty + th - 2 - mh + 2 + Math.floor(t * 5) % Math.max(1, mh - 2), '#fff3c8');
    }
    for (let k = 1; k < 4; k++)
        r(tx + tw - 4, ty + 2 + (k * (th - 4)) / 4, 2, 1, '#8a92c0');
    ellipse(tx + tw / 2, ty, tw / 2, 3, '#3a4270');
    if (sys.swap != null) {
        const sh = Math.round(14 * level(sys.swap));
        r(tx + tw + 1, by - 16, 5, 16, '#2a3050');
        if (sh)
            r(tx + tw + 2, by - 1 - sh, 3, sh, '#ff9bd9');
    }
    // disk drums: spin with disk I/O
    const dx = x0 + 80, spin = on ? (sys.disk || 0) : 0;
    for (let k = 0; k < 2; k++) {
        const dy = by - 8 - k * 11;
        ellipse(dx + 6, dy, 7, 3, '#3a4270');
        r(dx - 1, dy - 5, 14, 5, '#2a3050');
        ellipse(dx + 6, dy - 5, 7, 3, '#4d5893');
        const a = t * (1 + 14 * spin) + k;
        px(dx + 6 + Math.round(Math.cos(a) * 5), dy - 5 + Math.round(Math.sin(a) * 2), spin > 0.02 ? CPAL.lime : '#2a3a2a');
    }
    // network mast with a dish: pulses up (tx) and down (rx)
    const mx = x0 + 98, my = by - 44;
    r(mx, my, 2, 44, '#8a92c0');
    for (let k = 0; k < 44; k += 6)
        r(mx - 2, my + k, 6, 1, '#5a6090');
    ellipse(mx - 3, my + 4, 5, 4, '#c9cfe0');
    ellipse(mx - 2, my + 4, 3, 3, '#8a92c0');
    px(mx - 3, my + 4, CPAL.violet);
    if (on) {
        const up = sys.up || 0, down = sys.down || 0;
        if (up > 0.02) {
            const k = (t * (1 + 3 * up)) % 1;
            ctx.globalAlpha = 1 - k;
            r(mx - 1, my - 4 - k * 14, 4, 2, CPAL.violet);
            ctx.globalAlpha = 1;
        }
        if (down > 0.02) {
            const k = (t * (1 + 3 * down) + 0.5) % 1;
            ctx.globalAlpha = 1 - k;
            r(mx - 1, my - 18 + k * 14, 4, 2, '#9fe8ff');
            ctx.globalAlpha = 1;
        }
    }
}
/**
 * Animated parts of an amenity, from real activity only: the market's lanterns = agents working
 * in the country, the temple's candles = agents idle (resting between turns), the power plant's
 * reactor glow = this machine's CPU. info.sleeping dims them all.
 */
export function drawAmenityFx(a, t, info) {
    const b = a.body;
    if (info.sleeping)
        return;
    if (a.id === 'market') {
        const n = Math.min(6, info.working);
        for (let i = 0; i < 6; i++) {
            const lx = b.x + 6 + i * ((b.w - 12) / 5), ly = b.y + 6;
            r(lx, ly - 4, 1, 4, CPAL.woodD);
            r(lx - 1, ly, 3, 3, i < n ? CPAL.amber : '#3a2a20');
            if (i < n)
                glow(lx, ly + 1, 6, CPAL.amber, 0.3 + 0.1 * Math.sin(t * 4 + i));
        }
    }
    else if (a.id === 'temple') {
        const n = Math.min(5, info.idle);
        for (let i = 0; i < 5; i++) {
            const lx = b.x + 10 + i * ((b.w - 20) / 4), ly = b.y + b.h - 4;
            r(lx, ly - 3, 2, 3, '#e8e2cc');
            if (i < n) {
                px(lx, ly - 4 - (Math.floor(t * 8 + i) % 2), CPAL.warm);
                glow(lx + 1, ly - 4, 5, CPAL.warm, 0.35);
            }
        }
        const lit = info.idle > 0;
        const cy = b.y - 6 + Math.sin(t * 2) * 1.5;
        r(a.x + a.w / 2 - 1, cy, 3, 5, lit ? '#e0d6ff' : '#5a4a80');
        if (lit)
            glow(a.x + a.w / 2, cy + 2, 9, CPAL.violet, 0.35);
    }
    else if (a.id === 'power') {
        const lv = info.cpu == null ? 0 : Math.max(0, Math.min(1, info.cpu / 100));
        const by = b.y + b.h, x = a.x + a.w - 22;
        ellipse(x, by - 20, 5, 4, lv > 0.8 ? CPAL.red : lv > 0.5 ? CPAL.amber : CPAL.cyan);
        glow(x, by - 20, 8 + 14 * lv, lv > 0.8 ? CPAL.red : CPAL.cyan, 0.15 + 0.4 * lv);
        if (lv > 0.05) {
            const k = (t * (0.4 + lv)) % 1;
            ctx.globalAlpha = 0.5 * (1 - k);
            r(a.x + a.w - 9, by - 44 - k * 10, 6, 4, '#c9cfe0');
            ctx.globalAlpha = 1;
        }
    }
}
/** Landing pad lights: chase round the ring while an agent works at the skyport (push / deploy). */
export function drawPadFx(p, t, active) {
    const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
    for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const on = active ? Math.floor(t * 8) % 8 === i : false;
        px(cx + Math.cos(a) * (p.w / 2 - 2), cy + Math.sin(a) * (p.h / 2 - 1), on ? CPAL.lime : '#3a4a3a');
        if (on)
            glow(cx + Math.cos(a) * (p.w / 2 - 2), cy + Math.sin(a) * (p.h / 2 - 1), 5, CPAL.lime, 0.4);
    }
}
/** Ripples drifting down the river (a few pixels). */
export function drawRiverFx(pts, t) {
    for (let i = 0; i < pts.length; i += 9) {
        const k = (i + Math.floor(t * 6)) % pts.length;
        const p = pts[k];
        r(p.x - 1, p.y, 2, 1, hexA(SEA.foam, 0.5));
    }
}
/**
 * The harbour pier from the south gate to the coast (`len` px long), boats moored along it and a
 * lighthouse at its end. The beam sweeps while a messenger is in flight to / from this country;
 * otherwise the lamp just glows.
 */
export function drawPier(x, y0, len, t, beam) {
    const y1 = y0 + len;
    r(x - 5, y0, 10, len, CPAL.wood);
    for (let y = y0; y < y1; y += 3)
        r(x - 5, y, 10, 1, CPAL.woodD);
    for (let y = y0 + 6; y < y1; y += 12) {
        r(x - 6, y, 2, 4, CPAL.woodD);
        r(x + 4, y, 2, 4, CPAL.woodD);
    }
    // moored boats: a sail skiff and a hover-barge
    const bob = Math.sin(t * 2) * 0.8;
    ellipse(x - 13, y0 + len * 0.45 + bob, 6, 3, '#6b4630');
    r(x - 13, y0 + len * 0.45 - 9 + bob, 1, 9, '#c9cfe0');
    r(x - 12, y0 + len * 0.45 - 8 + bob, 4, 5, '#e8e2cc');
    r(x + 8, y0 + len * 0.6 - bob, 10, 4, '#3a4270');
    r(x + 9, y0 + len * 0.6 + 4 - bob, 8, 1, CPAL.cyan);
    // lighthouse at the end of the pier
    const ly = y1 + 2;
    r(x - 5, ly - 4, 10, 4, '#3a4270');
    for (let i = 0; i < 18; i++) {
        const w = 8 - Math.floor(i / 5);
        r(x - w / 2, ly - 4 - i, w, 1, Math.floor(i / 3) % 2 ? '#e8ecff' : CPAL.red);
    }
    r(x - 4, ly - 26, 8, 4, '#2a3050');
    r(x - 3, ly - 25, 6, 2, beam ? '#fff3c8' : '#c9a24a');
    r(x - 4, ly - 28, 8, 2, '#5a6090');
    if (beam) {
        const a = t * 2.4;
        ctx.save();
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = '#fff3c8';
        ctx.beginPath();
        ctx.moveTo(x, ly - 24);
        ctx.lineTo(x + Math.cos(a - 0.18) * 70, ly - 24 + Math.sin(a - 0.18) * 28);
        ctx.lineTo(x + Math.cos(a + 0.18) * 70, ly - 24 + Math.sin(a + 0.18) * 28);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        glow(x, ly - 24, 12, '#fff3c8', 0.5);
    }
    else
        glow(x, ly - 24, 7, '#ffc247', 0.3);
}
/** The river past the city canvas: from (x0, y0) to (x1, y1) to the coast. */
export function drawRiverMouth(x0, y0, x1, y1, w) {
    strokePoly([{ x: x0, y: y0 }, { x: x1, y: y1 }], w + 6, '#3b3a2a');
    strokePoly([{ x: x0, y: y0 }, { x: x1, y: y1 }], w, '#17507a');
    strokePoly([{ x: x0, y: y0 }, { x: x1, y: y1 }], Math.max(2, w - 6), '#1d6496');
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
    // soft-edged (radial / faded bands): no rectangle over the city
    const cx = land.x + land.w / 2, cy = land.y + land.h / 2;
    if (lampDim > 0) {
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(land.w, land.h) * 0.62);
        g.addColorStop(0, `rgba(2,3,10,${(lampDim * 0.9).toFixed(3)})`);
        g.addColorStop(0.75, `rgba(2,3,10,${(lampDim * 0.6).toFixed(3)})`);
        g.addColorStop(1, 'rgba(2,3,10,0)');
        ctx.fillStyle = g;
        ctx.fillRect(land.x - 40, land.y - 40, land.w + 80, land.h + 80);
    }
    if (haze > 0) {
        const g = ctx.createLinearGradient(land.x, 0, land.x + land.w, 0);
        g.addColorStop(0, 'rgba(170,184,210,0)');
        g.addColorStop(0.2, 'rgba(170,184,210,0.55)');
        g.addColorStop(0.8, 'rgba(170,184,210,0.55)');
        g.addColorStop(1, 'rgba(170,184,210,0)');
        for (let i = 0; i < 6; i++) {
            const y = land.y + ((i + 0.5) * land.h) / 6 + Math.sin(t * 0.4 + i) * 6;
            ctx.globalAlpha = Math.min(0.5, haze * 1.6);
            ctx.fillStyle = g;
            ctx.fillRect(land.x, Math.round(y - 10), land.w, 20);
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
    const roads = city.roads || [];
    if (!roads.length)
        return { x: city.land.x + 20, y: city.land.y + 20, dir: 1 };
    const rd = roads[(i * 3) % roads.length];
    const span = Math.max(1, rd.len);
    const d = (t * 16 + i * 151) % (2 * span);
    const p = roadPoint(rd, d < span ? d : 2 * span - d);
    const fwd = Math.cos(p.ang) >= 0;
    return { x: p.x, y: p.y + 3, dir: (d < span) === fwd ? 1 : -1 };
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
    const pcb = rgbOf('#0f3a30'), pcbEdge = rgbOf('#1a5040'), trace = rgbOf('#245a44'), pad = rgbOf('#a88a44');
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
            if (o === -3) { // the Datacenter island: a circuit-board plateau (copper traces, solder pads)
                const ds0 = toSea[n];
                let c3 = ds0 === 1 ? beach : ds0 === 2 ? pcbEdge : pcb;
                if (ds0 > 2) {
                    if (i % 8 === 0 || j % 8 === 0)
                        c3 = trace;
                    if (i % 8 === 0 && j % 8 === 0 && rnd(i, j) < 0.5)
                        c3 = pad;
                }
                D[q] = c3[0];
                D[q + 1] = c3[1];
                D[q + 2] = c3[2];
                D[q + 3] = 255;
                continue;
            }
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
