// Original pixel art for the world: a map of countries (one per session) in an animated sea, each
// a village on its own landmass: painted in daylight, then seen in the light of its hour (evening, night with
// lamps, asleep). Drawn with plain rectangles in code (no image assets), reusing art.js pieces.
// World px, 3/4 view; every function draws in its country's local coordinates.
import { PHASE_COLORS } from '/lib/groups.mjs';
import { CRYSTAL, valueNoise } from '/lib/world.mjs';
import { spotAt, YARD, staticSize, STATIC_MAX, roadPoint, cityFootprint, laneLength } from '/lib/city.mjs';
import * as A from './art.js';
import { newPicture } from './canvas.js';
import { silhouettes } from './relief.js';
export const CPAL = {
    void: '#04050d', stone: '#3a4270', stoneL: '#4d5893', glass: '#0b1430', wood: '#6b4630', woodD: '#4a2f1f',
    cyan: '#3ef0ff', magenta: '#ff4fd8', lime: '#7dff6a', amber: '#ffc247', red: '#ff5468', violet: '#9b7bff', white: '#eef2ff', warm: '#ffb347',
};
/** The village in daylight. Evening and night are this, seen in another light (see lightOf). */
export const DAY = {
    grass: '#86bd5c', grassD: '#74a94f', grassL: '#9acb6d', road: '#dcc492', roadD: '#a98c5c', roadL: '#ecd9ae', yard: '#d8cdb4', yardD: '#c4b898', yardL: '#e5dcc7', edge: '#9d9072',
    trim: '#fbf7ec', pane: '#6fb4dc', stone: '#cdd2da', stoneD: '#a9b0bd', stoneL: '#e6e9ee', wood: '#a8744a', woodD: '#7a5236', dark: '#33283a', water: '#3f9fd8', waterL: '#6cc0ee', bank: '#c9ae78',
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
const HOURS = [[1, 1, 1], [1, 0.8, 0.7], [0.42, 0.48, 0.7]], ASLEEP = [0.24, 0.31, 0.52];
export function lightOf(night, asleep = false) {
    if (asleep)
        return ASLEEP;
    const k = Math.max(0, Math.min(1.999, night * 2)), i = Math.floor(k);
    return HOURS[i].map((v, n) => v + (HOURS[i + 1][n] - v) * (k - i));
}
const seen = new Map();
let sunlit, sun = HOURS[0];
/** The light for what is drawn from now on (houses, landmarks, the pier). The layers have theirs baked in. */
export function setLight(l = HOURS[0]) {
    const key = l.join();
    sun = l;
    if (!seen.has(key)) {
        if (seen.size > 60)
            seen.clear();
        seen.set(key, new Map());
    }
    sunlit = seen.get(key);
}
function lit(c) {
    let v = sunlit?.get(c);
    if (!v) {
        const n = parseInt(c.slice(1), 16);
        v = '#' + [16, 8, 0].map((b, i) => Math.min(255, Math.round(((n >> b) & 255) * sun[i])).toString(16).padStart(2, '0')).join('');
        sunlit?.set(c, v);
    }
    return v;
}
function rnd(a, b = 0) {
    let h = Math.imul(a * 374761393 + b * 668265263, 1274126177) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1103515245) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function ellipse(cx, cy, rx, ry, c) { ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.fill(); }
let lights = { panes: [], lamps: [], bulbs: [] };
const lightsOf = new WeakMap();
const lamp = (x, y, rad, c = CPAL.warm) => { lights.lamps.push({ x, y, r: rad, c }); };
/** A lamp post: its bulb and the pool of light around it come on after dark. */
function post(x, y) {
    x = Math.round(x);
    y = Math.round(y);
    r(x - 1, y, 4, 1, 'rgba(40,40,60,0.3)');
    r(x, y - 11, 1, 11, '#54474c');
    r(x - 1, y - 15, 3, 1, '#54474c');
    r(x - 1, y - 14, 3, 3, '#fff2c9');
    lamp(x + 0.5, y - 1, 30);
    lights.bulbs.push({ x: x - 1, y: y - 14, w: 3, h: 3 });
}
/** Lamp posts along the roads, on open ground beside them. */
function drawStreetLamps(city) {
    const lots = [...city.buildings, ...(city.amenities || []), ...(city.repoBlocks || []), city.plaza, city.yard].filter((b) => !!b);
    const roads = city.roads || [], water = city.river ? riverFlow(city) : [], track = [], posts = [];
    for (const rd of roads)
        for (let d = 0; d < rd.len; d += 6)
            track.push({ ...roadPoint(rd, d), w: rd.w });
    const near = (pts, x, y, m) => pts.some((p) => Math.abs(p.x - x) < m && Math.abs(p.y - y) < m && Math.hypot(p.x - x, p.y - y) < m);
    for (const p of track) {
        const off = (p.w / 2 + 5) * (rnd(Math.round(p.x), Math.round(p.y)) < 0.5 ? -1 : 1), x = p.x - Math.sin(p.ang) * off, y = p.y + Math.cos(p.ang) * off;
        if (near(posts, x, y, 72) || near(track, x, y, p.w / 2 + 3) || near(water, x, y, 16))
            continue;
        if (lots.some((b) => x > b.x - 6 && x < b.x + b.w + 6 && y > b.y - 6 && y - 15 < b.y + b.h + 2))
            continue;
        posts.push({ x, y });
    }
    for (const p of posts.sort((a, b) => a.y - b.y))
        post(p.x, p.y);
}
/** A front wall in daylight: shadow under the eave and on the right, a footing of stone. */
function front(x, y, w, h, c) {
    r(x, y, w, h, c);
    r(x, y, w, 2, shade(c, 0.76));
    r(x + w - 2, y, 2, h, shade(c, 0.86));
    r(x, y, 1, h, shade(c, 1.08));
    r(x, y + h - 3, w, 3, DAY.stoneD);
    r(x, y + h - 3, w, 1, DAY.stone);
}
/** A window: pale frame, blue glass with a glint. */
function pane(x, y, w = 6, h = 8) {
    r(x - 1, y - 1, w + 2, h + 2, DAY.trim);
    r(x - 1, y + h + 1, w + 2, 1, 'rgba(60,50,60,0.35)');
    r(x, y, w, h, DAY.pane);
    r(x, y, w, 1, '#4a86ad');
    r(x + 1, y + 2, 1, Math.max(1, h - 5), '#c9ecff');
    lights.panes.push({ x, y, w, h });
}
/** A door with its step. After dark it lights the yard. */
function door(x, y, w, h, c = DAY.wood) {
    r(x - 1, y - 1, w + 2, h + 1, shade(c, 0.6));
    r(x, y, w, h, c);
    r(x + (w >> 1), y, 1, h, shade(c, 0.7));
    px(x + (w >> 1) - 2, y + (h >> 1), CPAL.amber);
    r(x - 2, y + h, w + 4, 1, DAY.stoneL);
    lamp(x + w / 2, y + h - 2, 34);
}
/** A hipped roof of tiles: a light ridge, staggered joints, the shadow of the eave below. */
function tiles(x, y, w, h, c, slope = 0.8) {
    const d = shade(c, 0.84), l = shade(c, 1.16), top = Math.round((h - 1) * slope);
    for (let i = 0; i < h; i++) {
        const inset = Math.round((h - 1 - i) * slope), x0 = x + inset, w0 = w - 2 * inset;
        r(x0, y + i, w0, 1, i % 4 === 3 ? d : c);
        if (i % 4 !== 3)
            for (let k = x0 + ((i >> 2) % 2 ? 2 : 5); k < x0 + w0 - 1; k += 6)
                px(k, y + i, d);
        r(x0 + w0 - 2, y + i, 2, 1, d);
        px(x0, y + i, l);
    }
    r(x + top, y, w - 2 * top, 1, l);
    r(x - 1, y + h, w + 2, 2, shade(c, 0.62));
}
/** Straight-sided roof of a tower, up to a point. */
function spire(cx, y, w, h, c) {
    for (let i = 0; i < h; i++) {
        const w0 = Math.max(1, Math.round((w * (i + 1)) / h));
        r(cx - w0 / 2, y + i, w0, 1, i % 4 === 3 ? shade(c, 0.84) : c);
        r(cx + w0 / 2 - Math.max(1, w0 >> 2), y + i, Math.max(1, w0 >> 2), 1, shade(c, 0.8));
    }
    r(cx - 1, y - 3, 1, 4, CPAL.amber);
    px(cx - 1, y - 4, '#fff3c8');
}
// ------------------------------------------------------------ static city layer
/**
 * Everything that never moves: fields and the landing pad outside the walls, the city wall (water
 * gates where the river passes), open ground, lots (each with its own outline), the river, roads,
 * bridges, roundabouts, building bodies, amenities, repo workshops, the plaza, quarters and parks
 * (transparent around the city). One offscreen canvas per country, at most `max` px a side: a
 * bigger city is drawn scaled down (staticSize) and the caller stretches it back to city.w × city.h.
 */
export function buildCityStatic(city, max = STATIC_MAX) {
    const sz = staticSize(city.w, city.h, max);
    const { cv, g } = newPicture(sz.w, sz.h);
    const prev = ctx;
    ctx = g;
    if (sz.s < 1)
        ctx.setTransform(sz.s, 0, 0, sz.s, 0, 0);
    lights = { panes: [], lamps: [], bulbs: [] };
    const S = city.seed || 0;
    // fields outside the walls (the margin band is always land) and the landing pad north of the wall
    for (const f of city.fields || [])
        drawField(f, S);
    if (city.pad)
        drawPadBase(city.pad);
    // the built-up area: a trimmed lawn that frays into the country's own meadow (cityFootprint)
    const fp = cityFootprint(city);
    const fc = fp.cell;
    for (let j = 0; j < fp.rows; j++)
        for (let i = 0; i < fp.cols; i++) {
            const m = fp.mask[j * fp.cols + i];
            if (!m)
                continue;
            const x = i * fc, y = j * fc, k = rnd(x, y);
            if (m === 2) {
                if (k < 0.55)
                    r(x, y, fc, fc, k < 0.25 ? DAY.grassD : DAY.grass);
                continue;
            }
            const n = valueNoise(S ^ 0x6a55, x / 60, y / 60);
            r(x, y, fc, fc, n > 0.6 ? DAY.grassL : n < 0.3 ? DAY.grassD : DAY.grass);
            if (k < 0.06) {
                r(x + 1, y, 1, 3, DAY.grassD);
                r(x + 3, y + 1, 1, 2, DAY.grassD);
            } // tufts
            else if (k > 0.985) {
                px(x + 1, y + 1, ['#fff6d8', '#ffd0e4', '#ffe27a'][Math.floor(k * 1000) % 3]);
                px(x + 3, y + 2, '#fff6d8');
            }
        }
    const rv = city.river;
    // lots: each with its own outline (front yard clipped to it)
    const lotOf = new Map((city.lots || []).map((l) => [l.id, l.pts]));
    const lotFill = (id, b, yardTop) => {
        const pts = lotOf.get(id);
        ctx.save();
        if (pts) {
            polyPath(pts);
            ctx.fillStyle = DAY.edge;
            ctx.fill();
            ctx.clip();
        }
        r(b.x - 8, b.y - 8, b.w + 16, yardTop - b.y + 8, DAY.grassD); // a hedge-green back garden
        for (let x = b.x - 8; x < b.x + b.w + 8; x += 5)
            r(x + rnd(x, b.y) * 3, b.y + 6 + rnd(b.y, x) * (yardTop - b.y - 10), 2, 2, DAY.grass);
        for (let y = yardTop, j = 0; y < b.y + b.h + 8; y += 8, j++)
            for (let x = b.x - 8 - (j % 2) * 6; x < b.x + b.w + 8; x += 12) {
                const k = rnd(x, y);
                r(x, y, 12, 8, DAY.yardD);
                r(x, y, 11, 7, k < 0.2 ? DAY.yardL : k < 0.3 ? DAY.yardD : DAY.yard);
            }
        r(b.x - 8, yardTop, b.w + 16, 2, 'rgba(60,50,60,0.22)'); // the shadow of the house
        ctx.restore();
        if (pts) {
            polyPath(pts);
            ctx.strokeStyle = DAY.edge;
            ctx.lineWidth = 1.5;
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
        drawRiverStatic(riverFlow(city), rv.w);
    // roads: kerb, sand, pebbles
    for (const rd of city.roads || [])
        strokePoly(rd.pts, rd.w + 3, DAY.roadD);
    for (const rd of city.roads || [])
        strokePoly(rd.pts, rd.w, DAY.road);
    for (const rd of city.roads || []) {
        for (let d = 0; d < rd.len; d += 4) {
            const p = roadPoint(rd, d), k = rnd(Math.round(p.x), Math.round(p.y));
            const off = (k - 0.5) * (rd.w - 4), nx = -Math.sin(p.ang), ny = Math.cos(p.ang);
            r(p.x + nx * off - 1, p.y + ny * off, k < 0.3 ? 2 : 3, 1, k < 0.6 ? DAY.roadL : '#c3a873');
        }
    }
    // bridges over the river (stone deck + crystal-lit parapets)
    for (const br of city.bridges || [])
        drawBridge(br.x, br.y, br.ang, rv ? rv.w : 10);
    // roundabouts: a paved ring around a crystal fountain
    for (const rb of city.roundabouts || []) {
        ellipse(rb.x, rb.y, rb.r + 2, rb.r + 2, DAY.roadD);
        ellipse(rb.x, rb.y, rb.r, rb.r, DAY.road);
        ellipse(rb.x, rb.y, 7, 6, DAY.stoneD);
        ellipse(rb.x, rb.y - 1, 6, 5, DAY.stoneL);
        ellipse(rb.x, rb.y - 1, 4, 3, DAY.water);
        r(rb.x - 1, rb.y - 8, 2, 7, '#d8f3ff');
        px(rb.x, rb.y - 9, CPAL.white);
    }
    drawStreetLamps(city);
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
    if (city.yard)
        drawYard(city.yard, S);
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
                r(q.x, ly - 1, lw - 8, 18, DAY.roadD);
                ellipse(q.x + lw - 8, ly + 8, 9, 9, DAY.roadD);
                r(q.x, ly, lw - 8, 16, DAY.road);
                ellipse(q.x + lw - 8, ly + 8, 8, 8, DAY.road);
                for (let x = q.x + 4; x < q.x + lw - 8; x += 7)
                    r(x + rnd(x, ly) * 4, ly + 2 + rnd(ly, x) * 11, 3, 1, DAY.roadL);
                r(q.x, ly + 7, lw - 4, 1, hexA(s.color, 0.5));
                post(q.x + lw + 4, ly + 12);
            });
            r(q.x, s.y, 3, s.rows * 48, hexA(s.color, 0.7)); // phase colour along the street start
        }
    }
    ctx = prev;
    lightsOf.set(cv, lights);
    lightsOf.set(city, lights);
    return cv;
}
/** How tall a village is, for the shader: the same strokes once more, as silhouettes. The houses of the agents come and go: they are not in it. */
export function buildCityRelief(city) {
    const { w, h, s } = staticSize(city.w / 2, city.h / 2), scale = s / 2, { cv, g } = newPicture(w, h), prev = ctx, was = lights;
    lights = { panes: [], lamps: [], bulbs: [] }; // they are known already
    const group = (z, paint) => silhouettes(g, w, h, scale, z, (c) => { ctx = c; paint(); });
    group(19, () => {
        for (const pk of city.parks || [])
            drawPark(pk, true);
        for (const a of city.amenities || [])
            if (a.id === 'garden')
                gardenTrees(a);
    });
    group(30, () => { for (const a of city.amenities || [])
        if (a.id !== 'garden')
            drawAmenity(a); for (const b of city.repoBlocks || [])
        drawRepoBlock(b, true); });
    group(42, () => { for (const b of city.buildings)
        BUILDINGS[b.id]?.(b.body.x, b.body.y, b.body.w, b.body.h, b); });
    ctx = prev;
    lights = was;
    return cv;
}
/** The lamps, doors and windows of a village. */
export function lampsOf(city) {
    const on = lightsOf.get(city);
    if (!on)
        return [];
    return [...on.lamps.map((l) => ({ x: l.x, y: l.y - 4, r: l.r * 2, c: l.c, a: 0.75 })),
        ...on.panes.filter((p) => rnd(p.x, p.y) < 0.72).map((p) => ({ x: p.x + p.w / 2, y: p.y + p.h / 2, r: 15, c: '#ffc46b', a: 0.9 }))];
}
function polyPath(pts) {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
}
function strokePoly(pts, w, c, cap = 'round') {
    if (pts.length < 2)
        return;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.strokeStyle = c;
    ctx.lineWidth = w;
    ctx.lineCap = cap;
    ctx.lineJoin = 'round';
    ctx.stroke();
}
/** A grove on spare land: trees in clumps with clearings, bushes and flowers between them. */
function drawPark(pk, tallOnly = false) {
    const plants = [];
    for (let gy = pk.y + 20; gy < pk.y + pk.h; gy += 13)
        for (let gx = pk.x + 10; gx < pk.x + pk.w - 8; gx += 17) {
            const x = gx + Math.floor(rnd(gx, gy) * 13) - 6, y = gy + Math.floor(rnd(gy, gx) * 9) - 4, n = valueNoise(911 + pk.x, x / 46, y / 38);
            if (n > 0.5)
                plants.push({ x, y, k: rnd(x, y) });
            else if (tallOnly)
                continue;
            else if (n > 0.4 && rnd(y, x) < 0.5)
                bush(x, y, rnd(x, y + 1));
            else if (rnd(x + 5, y) < 0.35)
                flowers(x, y);
        }
    for (const { x, y, k } of plants.sort((a, b) => a.y - b.y))
        k < 0.22 ? pine(x, y) : tree(x, y, LEAVES[k > 0.93 ? 6 : k > 0.84 ? 5 : Math.floor(k * 97) % 5], 0.85 + rnd(y, x) * 0.35);
}
const LEAVES = ['#5fa348', '#57984a', '#74b353', '#4c9152', '#8dbb4a', '#e39bb8', '#e0a24a'];
function tree(x, y, c, s = 1) {
    const d = shade(c, 0.76), l = shade(c, 1.18);
    ellipse(x + 1, y, 8 * s, 2.5, 'rgba(30,50,40,0.28)');
    r(x - 1, y - 8 * s, 3, 8 * s, DAY.wood);
    r(x + 1, y - 8 * s, 1, 8 * s, DAY.woodD);
    ellipse(x, y - 13 * s, 9 * s, 7.5 * s, d);
    ellipse(x - 1, y - 14.5 * s, 8 * s, 6.5 * s, c);
    ellipse(x - 3 * s, y - 17 * s, 4 * s, 2.6 * s, l);
    for (let i = 0; i < 5; i++)
        px(x - 6 * s + rnd(x + i, y) * 12 * s, y - 18 * s + rnd(y, x + i) * 9 * s, i % 2 ? d : l);
}
function pine(x, y) {
    ellipse(x + 1, y, 6, 2, 'rgba(30,50,40,0.28)');
    r(x - 1, y - 4, 2, 4, DAY.woodD);
    for (let k = 0; k < 3; k++)
        for (let i = 0; i < 8; i++) {
            const w = 3 + i + (2 - k) * 2;
            r(x - w / 2, y - 26 + k * 6 + i + 1, w, 1, i === 7 ? '#2f6b4a' : '#3f8557');
            r(x - w / 2, y - 26 + k * 6 + i + 1, 1, 1, '#69a878');
        }
}
function bush(x, y, k) {
    ellipse(x + 1, y, 6, 2, 'rgba(30,50,40,0.22)');
    ellipse(x, y - 3, 6, 4, '#4f9447');
    ellipse(x - 1, y - 4, 4.5, 2.6, '#6bb158');
    if (k < 0.4)
        for (let i = 0; i < 4; i++)
            px(x - 4 + i * 2.4, y - 5 + (i % 2) * 2, k < 0.2 ? '#ff9bc4' : '#fff6d8');
}
function flowers(x, y) {
    const c = ['#ff9bc4', '#ffe27a', '#fff6d8', '#b9a2ff'][Math.floor(rnd(x, y) * 4)];
    for (let i = 0; i < 5; i++) {
        const fx = x + Math.floor(rnd(x + i, y) * 11) - 5, fy = y + Math.floor(rnd(y + i, x) * 7) - 3;
        r(fx, fy + 1, 1, 2, DAY.grassD);
        r(fx - 1, fy - 1, 2, 2, c);
    }
}
/** A field outside the town: wheat, cabbages or lavender in leafy rows along its longer side. */
function drawField(f, seed, kindOf = null) {
    const kind = kindOf ?? Math.floor(rnd(Math.round(f.x) ^ seed, Math.round(f.y)) * 3);
    const soil = ['#b98f4e', '#8a6844', '#8b7060'][kind], crop = ['#efcb62', '#79bd55', '#a98be0'][kind], top = ['#fff0a8', '#b5e58a', '#d9c6ff'][kind];
    const down = f.h > f.w, len = down ? f.h : f.w, rows = down ? f.w : f.h;
    r(f.x - 1, f.y - 1, f.w + 2, f.h + 2, shade(soil, 0.8));
    r(f.x, f.y, f.w, f.h, soil);
    for (let i = 1; i + 3 <= rows; i += 4)
        for (let j = 1; j < len - 1; j++) {
            const k = rnd(f.x + i, f.y + j), up = k > 0.45 ? 1 : 0, c = k < 0.16 ? top : k > 0.84 ? shade(crop, 0.84) : crop;
            if (down)
                r(f.x + i, f.y + j, 2 + up, 1, c);
            else
                r(f.x + j, f.y + i + 1 - up, 1, 2 + up, c);
        }
}
/** A field (guide icon): kind 0 wheat, 1 cabbages, 2 lavender. */
export const drawFieldIcon = (f, kind) => drawField(f, 0, kind);
/** The landing pad (guide icon). */
export const drawPadIcon = (p) => drawPadBase(p);
/** The landing pad north of the wall (static part; its lights are drawPadFx). */
function drawPadBase(p) {
    const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
    ellipse(cx, cy, p.w / 2, p.h / 2, DAY.stoneD);
    ellipse(cx, cy, p.w / 2 - 2, p.h / 2 - 1.5, DAY.stone);
    ctx.strokeStyle = '#e59a3c';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(cx, cy, p.w / 2 - 7, p.h / 2 - 4, 0, 0, Math.PI * 2);
    ctx.stroke();
    r(cx - 6, cy - 1, 12, 2, CPAL.white);
    r(cx - 1, cy - 4, 2, 8, CPAL.white); // the landing mark
}
const flows = new WeakMap();
/** The river as it is drawn: its planned course without the kinks, still running under every bridge. */
export function riverFlow(city) {
    const pts = city.river.pts;
    let q = flows.get(pts);
    if (!q) {
        const flow = q = pts.map((p) => ({ ...p })), last = pts.length - 1;
        const fixed = pts.map((p, i) => !i || i === last || (city.bridges || []).some((b) => Math.hypot(b.x - p.x, b.y - p.y) < 10));
        for (let n = 0; n < 12; n++)
            flow.forEach((p, i) => { if (!fixed[i]) {
                const a = flow[i - 1], b = flow[i + 1];
                p.x = (a.x + 2 * p.x + b.x) / 4;
                p.y = (a.y + 2 * p.y + b.y) / 4;
            } });
        flows.set(pts, flow);
    }
    return q;
}
/** River banks and water (static). */
function drawRiverStatic(pts, w) {
    strokePoly(pts, w + 7, shade(DAY.bank, 0.82), 'butt');
    strokePoly(pts, w + 5, DAY.bank, 'butt');
    strokePoly(pts, w, DAY.water);
    strokePoly(pts, Math.max(2, w - 5), DAY.waterL);
    for (let i = 4; i < pts.length - 1; i += 5) {
        const p = pts[i];
        r(p.x - 2, p.y - 1, 4, 1, 'rgba(255,255,255,0.55)');
    }
}
/** A bridge across the river at (x, y), the road running at angle `ang`. */
function drawBridge(x, y, ang, rw) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    const len = rw + 12, w = 12;
    ctx.fillStyle = DAY.woodD;
    ctx.fillRect(-len / 2, -w / 2 - 2, len, w + 4);
    ctx.fillStyle = '#c08a58';
    ctx.fillRect(-len / 2, -w / 2, len, w);
    for (let i = -len / 2 + 2; i < len / 2; i += 3) {
        ctx.fillStyle = '#9a6b42';
        ctx.fillRect(i, -w / 2, 1, w);
    }
    ctx.fillStyle = '#e0b27c';
    ctx.fillRect(-len / 2, -w / 2 - 2, len, 1);
    ctx.fillRect(-len / 2, w / 2 + 1, len, 1);
    ctx.restore();
}
function gardenTrees({ x, y, w }) { tree(x + 15, y + 34, LEAVES[2], 0.9); tree(x + w - 14, y + 34, LEAVES[5], 0.9); tree(x + 16, y + 78, LEAVES[5], 0.9); tree(x + w - 16, y + 78, LEAVES[0], 0.9); }
/** Static art of the amenities (market, temple, garden, power plant). */
export function drawAmenity(a) {
    const { x, y, w } = a, b = a.body;
    if (a.id !== 'garden')
        r(b.x + 8, b.y + b.h, b.w - 12, 3, 'rgba(60,50,60,0.18)');
    if (a.id === 'temple') {
        // a mage temple: a stepped plinth, columns, a tall spire with a floating crystal
        front(b.x + 6, b.y + 34, b.w - 12, b.h - 34, '#e4dcf0');
        for (let i = 0; i < 4; i++) {
            const cx = b.x + 10 + i * ((b.w - 24) / 3);
            r(cx, b.y + 36, 4, b.h - 40, '#ffffff');
            r(cx + 3, b.y + 36, 1, b.h - 40, '#c3b8d6');
        }
        for (let i = 0; i < 3; i++)
            r(b.x + 4 - i, b.y + b.h - 3 + i, b.w - 8 + 2 * i, 1, i % 2 ? '#d5cce3' : '#f4effa');
        tiles(b.x + 3, b.y + 20, b.w - 6, 14, '#9474d4', 1.6);
        front(x + w / 2 - 6, b.y + 8, 12, 15, '#efe9f7');
        pane(x + w / 2 - 2, b.y + 12, 4, 7);
        spire(x + w / 2, b.y - 5, 14, 13, '#7f5cc6');
        door(x + w / 2 - 4, b.y + b.h - 15, 8, 14);
    }
    else if (a.id === 'market') {
        // market stalls under striped awnings round an open square
        const n = 3, sw = (b.w - 8) / n;
        for (let i = 0; i < n; i++) {
            const sx = b.x + 4 + i * sw, c = ['#f0619f', '#f2a93b', '#38a9c9'][i % 3];
            r(sx + 1, b.y + 18, sw - 2, b.h - 18, '#8a5f43');
            r(sx + 1, b.y + 18, sw - 2, 3, '#6b4733');
            r(sx, b.y + 7, 2, b.h - 7, DAY.woodD);
            r(sx + sw - 2, b.y + 7, 2, b.h - 7, DAY.woodD);
            for (let k = 0; k < sw - 1; k += 4) {
                r(sx + k, b.y + 7, 4, 11, k % 8 ? '#fff8ea' : c);
                r(sx + k, b.y + 18, 4, 2, shade(k % 8 ? '#fff8ea' : c, 0.8));
            }
            r(sx, b.y + 6, sw, 1, shade(c, 0.7));
            r(sx + 2, b.y + 28, sw - 4, 9, '#b98555');
            r(sx + 2, b.y + 28, sw - 4, 2, '#d9a876');
            for (let k = 0; k < 6; k++)
                ellipse(sx + 6 + k * 3.4, b.y + 26 + (k % 2), 2, 2, [['#e8503a', '#ff8a5c'], ['#7cc152', '#b6e07a'], ['#f2c14e', '#ffe08a']][i][k % 2]); // goods on the counter
            lamp(sx + sw / 2, b.y + 22, 22);
        }
    }
    else if (a.id === 'garden') {
        // a walled garden: hedges, flower beds, trees, a pond with a lily (only the pond blocks)
        r(x + 4, y + 4, w - 8, a.h - 8, '#4b8f42');
        r(x + 6, y + 6, w - 12, a.h - 12, '#8fca64');
        for (let k = x + 4; k < x + w - 6; k += 5) {
            px(k + 2, y + 4, '#79b867');
            px(k, y + a.h - 6, '#79b867');
        }
        r(x + w / 2 - 4, y + 42, 8, a.h - 44, DAY.road);
        r(x + w / 2 - 4, y + 42, 1, a.h - 44, DAY.roadD);
        r(x + w / 2 + 3, y + 42, 1, a.h - 44, DAY.roadD); // the path to the gate
        for (let k = x + 9; k < x + w - 10; k += 5)
            for (const fy of [y + 9, y + a.h - 13])
                if (Math.abs(k - x - w / 2 + 2) > 6 || fy < y + 20)
                    r(k, fy, 3, 3, ['#ff8fbd', '#ffe066', '#ffffff', '#b9a2ff'][Math.floor(rnd(k, fy) * 4)]);
        ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2 + 3, b.h / 2 + 3, DAY.stoneL);
        ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, DAY.water);
        ellipse(b.x + b.w / 2 - 2, b.y + b.h / 2 - 1, b.w / 2 - 4, b.h / 2 - 3, DAY.waterL);
        ellipse(b.x + b.w / 2 + 5, b.y + b.h / 2 + 2, 3, 1.6, '#4b9a4a');
        px(b.x + b.w / 2 + 5, b.y + b.h / 2 + 1, '#ff9bc4');
        gardenTrees(a);
    }
    else if (a.id === 'power') {
        // a power plant: a reactor dome between a row of solar panels and a cooling stack
        const by = b.y + b.h;
        front(x, by - 18, w, 18, '#dfe4ea');
        for (let i = 0; i < 4; i++) {
            r(x + 3 + i * 7, by - 30 + (i % 2) * 2, 6, 10, '#2f6db3');
            r(x + 3 + i * 7, by - 30 + (i % 2) * 2, 6, 1, '#a9dcff');
            r(x + 5 + i * 7, by - 29 + (i % 2) * 2, 1, 9, '#5b93d0');
        }
        ellipse(x + w - 22, by - 18, 12, 10, DAY.stoneD);
        ellipse(x + w - 22, by - 19, 11, 9, DAY.stoneL);
        front(x + w - 8, by - 40, 6, 24, '#eef1f5');
        r(x + w - 8, by - 34, 6, 3, '#e4573d');
        r(x + w - 9, by - 41, 8, 2, DAY.stoneD);
    }
}
const houses = new Map();
export const repaint = () => houses.clear();
/** A sub-agent's house, its roof in the colour of its street (painted once per colour and hour: there can be hundreds). */
export function drawHouse(h) {
    const key = h.color + sun;
    let cv = houses.get(key);
    if (!cv) {
        if (houses.size > 60)
            houses.clear();
        const { cv: house, g } = newPicture(26, 36);
        houses.set(key, cv = house);
        const prev = ctx;
        ctx = g;
        paintHouse(2, 1, h.color);
        ctx = prev;
    }
    ctx.drawImage(cv, Math.round(h.x) - 2, Math.round(h.y) - 1);
}
function paintHouse(x, y, color) {
    const c = lit(shade(color, 0.82));
    r(x + 2, y + 31, 20, 2, 'rgba(40,40,60,0.25)');
    r(x, y + 12, 20, 20, lit('#f3e8d0'));
    r(x + 18, y + 12, 2, 20, lit('#cfc0a2'));
    r(x, y + 12, 20, 2, lit('#c3b391'));
    r(x, y + 30, 20, 2, lit(DAY.stoneD));
    r(x + 14, y, 4, 8, lit('#b5705a'));
    r(x + 14, y, 4, 1, lit('#d9a08a')); // chimney
    for (let i = 0; i < 10; i++) {
        const inset = Math.round((9 - i) * 0.5);
        r(x - 1 + inset, y + 3 + i, 22 - 2 * inset, 1, i % 3 === 2 ? shade(c, 0.82) : i ? c : shade(c, 1.2));
    }
    r(x - 1, y + 13, 22, 1, shade(c, 0.6));
    r(x + 8, y + 22, 6, 10, lit(DAY.woodD));
    r(x + 9, y + 23, 4, 9, lit(DAY.wood));
    px(x + 12, y + 27, CPAL.amber); // door
    for (const wx of [x + 2, x + 14]) {
        r(wx, y + 16, 5, 6, lit(DAY.trim));
        r(wx + 1, y + 17, 3, 4, lit(DAY.pane));
    }
}
// ------------------------------------------------------------ district buildings (static parts)
// Each draws inside its body rect (x, y, w, h); the yard below the body is open ground.
const BUILDINGS = {
    library(x, y, w, h) {
        // reading: a marble hall with a sea-green roof, an open book over the entrance
        const gx = x + 8, gw = w - 16;
        front(gx, y + 30, gw, h - 30, '#e3dac4');
        for (let i = 0; i < 6; i++)
            pane(gx + 9 + i * ((gw - 10) / 6), y + 37, 5, 14);
        for (let i = 0; i < 7; i++) {
            const cx = gx + 3 + i * ((gw - 10) / 6);
            r(cx, y + 32, 5, h - 35, '#fffaf0');
            r(cx + 4, y + 32, 1, h - 35, '#c8bda3');
            r(cx - 1, y + 32, 7, 2, '#ffffff');
            r(cx - 1, y + h - 4, 7, 2, '#efe7d3');
        }
        for (let i = 0; i < 3; i++)
            r(gx - 1 - i * 2, y + h - 3 + i, gw + 2 + i * 4, 1, i % 2 ? '#cfc5ad' : '#f6f0e0'); // steps
        tiles(gx - 3, y + 16, gw + 6, 14, '#37a6bd', 2.4);
        for (let i = 0; i < 9; i++)
            r(x + w / 2 - 3 - i * 2, y + 20 + i, 6 + i * 4, 1, i ? '#fbf6ea' : '#d8cdb4');
        r(x + w / 2 - 7, y + 23, 6, 5, '#ffffff');
        r(x + w / 2 + 1, y + 23, 6, 5, '#ffffff');
        r(x + w / 2 - 1, y + 22, 2, 7, '#c98f3a');
        for (const dx of [-6, 2])
            for (const dy of [24, 26])
                r(x + w / 2 + dx, y + dy, 4, 1, '#8fb7c6');
        front(x + w / 2 - 6, y + 4, 12, 13, '#f3ecdb');
        spire(x + w / 2, y - 6, 15, 10, '#2b8ba3');
        lamp(x + w / 2, y + h - 2, 40);
    },
    forge(x, y, w, h) {
        // writing: a brick workshop with a big door, a drawing screen and a smoking stack
        front(x + 6, y + 26, w - 12, h - 26, '#d2856a');
        for (let j = 0; j < 4; j++)
            for (let i = 0; i < 12; i++)
                if (rnd(i, j) < 0.7)
                    r(x + 9 + i * 8 - (j % 2) * 3, y + 31 + j * 8, 5, 2, rnd(j, i) < 0.5 ? '#bf7058' : '#e09a7f');
        front(x + w - 31, y, 13, 22, '#b9654f');
        r(x + w - 33, y - 1, 17, 3, '#8d4a3c');
        r(x + w - 31, y + 7, 13, 1, '#8d4a3c');
        tiles(x + 3, y + 11, w - 6, 15, '#e88443', 0.9);
        r(x + w / 2 - 17, y + 35, 34, h - 35, '#7a4a35');
        r(x + w / 2 - 15, y + 37, 30, h - 37, '#2f1d20'); // the open door
        r(x + w / 2 - 7, y + h - 10, 14, 3, '#7d8494');
        r(x + w / 2 - 3, y + h - 7, 6, 6, '#5d6473');
        r(x + w / 2 - 7, y + h - 10, 14, 1, '#b8bfcc'); // anvil
        r(x + 10, y + 32, 24, 17, DAY.trim);
        r(x + 11, y + 33, 22, 15, '#14263d'); // the screen on the wall
        r(x + w - 32, y + 32, 20, 16, DAY.woodD);
        r(x + w - 31, y + 33, 18, 14, '#f0dcb4');
        for (let i = 0; i < 7; i++)
            r(x + w - 28 + i * 1.6, y + 44 - i * 1.3, 2, 2, i > 4 ? '#e4573d' : '#5d6473'); // sign: a pencil
        lamp(x + w / 2, y + h - 4, 44, '#ff9a4a');
    },
    alchemy(x, y, w, h) {
        // running commands: a tower with a giant flask on top, a hut and copper pipes
        front(x + 8, y + 40, 34, h - 40, '#f3e6c8');
        tiles(x + 5, y + 30, 40, 10, '#e3b23c', 0.9);
        pane(x + 14, y + 47, 6, 7);
        door(x + 27, y + 50, 8, h - 51);
        const tx = x + w / 2 - 10;
        r(tx + 22, y + 32, 21, 4, '#c98352');
        r(tx + 22, y + 32, 21, 1, '#f0b98c');
        r(tx + 40, y + 32, 4, h - 33, '#c98352');
        r(tx + 40, y + 32, 1, h - 33, '#f0b98c'); // pipes
        r(x + w - 29, y + h - 17, 20, 16, '#a8744a');
        for (const yy of [2, 8, 13])
            r(x + w - 29, y + h - 17 + yy, 20, 1, '#6f7685');
        r(x + w - 29, y + h - 17, 20, 1, '#d9a876'); // barrel
        front(tx, y + 22, 22, h - 22, '#efe0bd');
        r(tx - 1, y + 22, 24, 2, '#c9962c');
        for (let i = 0; i < 4; i++)
            pane(tx + 8, y + 27 + i * 9, 6, 5);
        for (const yy of [33, 42, 51])
            r(tx, y + yy, 22, 1, '#b98f5a');
        r(tx + 2, y + 19, 18, 3, '#a8744a');
        ellipse(tx + 11, y + 11, 13, 11, '#9fc4d8');
        ellipse(tx + 11, y + 11, 12, 10, '#e2f4fb'); // the flask
        r(tx + 7, y - 5, 8, 7, '#9fc4d8');
        r(tx + 8, y - 5, 6, 8, '#e2f4fb');
        r(tx + 6, y - 7, 10, 2, '#c98352');
    },
    colosseum(x, y, w, h) {
        // testing: an arena with a green field, pennants on the rim
        const cx = x + w / 2, cy = y + h - 26;
        ellipse(cx + 2, cy + 6, w / 2 - 3, 24, 'rgba(60,50,60,0.2)');
        ellipse(cx, cy, w / 2 - 4, 24, '#c9ae7a');
        ellipse(cx, cy - 1, w / 2 - 6, 22, '#eed9ab');
        ellipse(cx, cy - 3, w / 2 - 13, 16, '#cdb27c');
        ellipse(cx, cy - 2, w / 2 - 17, 12.5, '#7fc95a');
        ellipse(cx, cy - 2, w / 2 - 24, 8.5, '#95d970');
        ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(cx, cy - 2, w / 2 - 20, 10.5, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(cx, cy, w / 2 - 4, 24, 0, 0, Math.PI);
        ctx.clip();
        r(x, cy + 7, w, 30, '#dcc290');
        r(x, cy + 7, w, 2, '#f8eac6');
        for (let i = 0; i < 10; i++) {
            const ax = x + 8 + i * 10;
            r(ax, cy + 12, 6, 9, '#8f7446');
            r(ax + 1, cy + 11, 4, 1, '#8f7446');
            r(ax + 1, cy + 13, 4, 8, '#5c4a35');
        }
        ctx.restore();
        for (let i = 0; i < 5; i++) {
            const fx = x + 16 + i * 20, fy = cy - 31 + Math.abs(i - 2) * 3;
            r(fx, fy, 1, 10, '#8d8f99');
            r(fx + 1, fy, 6, 4, i % 2 ? '#ffffff' : '#6fc14a');
        }
        r(cx - 2, cy - 12, 5, 10, DAY.stoneL);
        r(cx + 2, cy - 12, 1, 10, DAY.stoneD);
        r(cx - 3, cy - 13, 7, 2, DAY.stone);
        lamp(cx, cy + 20, 40);
    },
    skyport(x, y, w, h) {
        // shipping: a landing deck with an amber H, a control tower and two tanks
        r(x + 6, y + 38, w - 30, h - 40, DAY.stone);
        r(x + 6, y + 38, w - 30, 1, '#f5f7fa');
        r(x + 6, y + h - 4, w - 30, 3, DAY.stoneD);
        for (let k = x + 6; k < x + w - 24; k += 8)
            r(k, y + h - 4, 4, 3, '#f0a43c');
        const cx = x + 6 + (w - 30) / 2;
        ellipse(cx, y + 50, 20, 9, '#f0a43c');
        ellipse(cx, y + 50, 18, 7.6, '#8f97a6');
        r(cx - 6, y + 46, 3, 9, '#ffffff');
        r(cx + 4, y + 46, 3, 9, '#ffffff');
        r(cx - 4, y + 49, 9, 3, '#ffffff'); // H
        for (let i = 0; i < 2; i++) {
            r(x + 8 + i * 13, y + 21, 10, 17, '#eb9a50');
            r(x + 8 + i * 13, y + 21, 2, 17, '#ffc58c');
            r(x + 16 + i * 13, y + 21, 2, 17, '#bf7434');
            r(x + 8 + i * 13, y + 20, 10, 2, '#fbe3c8');
        }
        const tx = x + w - 22;
        front(tx + 4, y + 16, 11, h - 16, '#f2f4f7');
        r(tx + 4, y + 26, 11, 4, '#e4573d');
        r(tx + 4, y + 40, 11, 4, '#e4573d');
        door(tx + 7, y + h - 11, 5, 10, '#6d7687');
        r(tx - 1, y + 6, 21, 11, '#8f97a6');
        r(tx, y + 7, 19, 9, '#eef1f5');
        r(tx + 1, y + 9, 17, 5, '#4f9fcb');
        r(tx + 1, y + 9, 17, 1, '#2f7299');
        r(tx + 3, y + 10, 2, 3, '#c9ecff');
        r(tx - 1, y + 5, 21, 2, '#f0a43c');
        r(tx + 9, y - 1, 1, 6, '#6d7687');
        lights.panes.push({ x: tx + 1, y: y + 9, w: 17, h: 5 });
    },
    observatory(x, y, w, h) {
        // the web: a violet dome with a telescope that opens to the sky
        const cx = x + w / 2;
        front(x + 16, y + 36, w - 32, h - 36, '#ece5f6');
        for (let i = 0; i < 5; i++)
            if (i !== 2)
                pane(x + 24 + i * 14, y + 43, 6, 9);
        door(cx - 4, y + h - 15, 8, 14, '#7b62b8');
        r(x + 13, y + 33, w - 26, 4, '#ffffff');
        r(x + 13, y + 36, w - 26, 1, '#b5a6d6');
        ctx.fillStyle = '#6f56b5';
        ctx.beginPath();
        ctx.arc(cx, y + 34, 29, Math.PI, 0);
        ctx.fill();
        ctx.fillStyle = '#9279dc';
        ctx.beginPath();
        ctx.arc(cx - 1, y + 34, 27, Math.PI, 0);
        ctx.fill();
        ctx.fillStyle = '#b09af0';
        ctx.beginPath();
        ctx.ellipse(cx - 12, y + 19, 9, 6, -0.6, 0, Math.PI * 2);
        ctx.fill();
        for (let i = -2; i <= 2; i++)
            if (i)
                r(cx + i * 10, y + 12 + Math.abs(i) * 4, 1, 22 - Math.abs(i) * 4, '#6f56b5');
        r(x + w - 20, y + 22, 2, 12, DAY.stoneD);
    },
    teleport(x, y, w, h) {
        // outside services: a pink portal between two glass tubes
        front(x + 14, y + 36, w - 28, h - 36, '#fbe4ee');
        for (let i = 0; i < 4; i++)
            if (i !== 1 && i !== 2)
                pane(x + 22 + i * 20, y + 44, 8, 7);
        door(x + w / 2 - 7, y + h - 17, 14, 16, '#b8477f');
        r(x + 11, y + 33, w - 22, 4, '#e2689f');
        r(x + 11, y + 33, w - 22, 1, '#ffb3d3');
        for (const tx of [x + 30, x + w - 36]) { // two pneumatic tubes rising into the sky
            r(tx - 1, y, 8, 34, '#9fb6c8');
            r(tx, y, 6, 34, '#dff1fa');
            r(tx + 1, y, 1, 34, '#ffffff');
            r(tx + 5, y, 1, 34, '#a9c4d6');
            for (let j = 4; j < 34; j += 9)
                r(tx - 2, y + j, 10, 2, '#e2689f');
        }
        ellipse(x + w / 2, y + 19, 16, 16, '#b8477f');
        ellipse(x + w / 2, y + 19, 14.5, 14.5, '#ff8fc4');
        ellipse(x + w / 2, y + 19, 11, 11, '#3a1c4a');
    },
    tavern(x, y, w, h, b) {
        // a rest: a timbered inn with a red roof, a mug on its sign and benches in front
        front(x + 10, y + 26, w - 20, h - 26, '#f6e2b8');
        for (const fx of [x + 10, x + 40, x + 70, x + w - 13])
            r(fx, y + 27, 3, h - 30, DAY.woodD);
        r(x + 10, y + 42, w - 20, 2, DAY.woodD);
        for (const wx of [18, 48, 78])
            pane(x + wx, y + 30, 8, 8);
        front(x + 21, y + 1, 10, 14, '#b9654f');
        r(x + 20, y, 12, 2, '#8d4a3c');
        tiles(x + 5, y + 9, w - 10, 16, '#cc5b3f', 0.9);
        door(x + w / 2 - 7, y + h - 17, 14, 16);
        r(x + w - 27, y + 45, 16, 13, DAY.woodD);
        r(x + w - 26, y + 46, 14, 11, '#ffe3a6');
        r(x + w - 23, y + 48, 6, 7, '#e39a2e');
        r(x + w - 23, y + 48, 6, 2, '#ffffff');
        r(x + w - 17, y + 50, 2, 3, '#e39a2e');
        if (b) {
            const s0 = spotAt(b, 0), s1 = spotAt(b, Math.max(0, Math.floor((b.w - 12) / 14) - 1));
            r(s0.x - 7, s0.y - 7, s1.x - s0.x + 14, 3, '#c08a58');
            r(s0.x - 7, s0.y - 4, s1.x - s0.x + 14, 1, DAY.woodD);
        }
    },
    gate(x, y, w, h) {
        // messages: a stone gate with two towers and the post box of the herald
        front(x, y + 24, w, h - 24, '#c3c8d2');
        for (let j = 0; j < 4; j++)
            for (let i = 0; i < 13; i++)
                if (rnd(i + 9, j) < 0.5)
                    r(x + 3 + i * 8 + (j % 2) * 4, y + 28 + j * 8, 6, 3, rnd(j, i + 9) < 0.5 ? '#b1b7c3' : '#d5d9e1');
        for (let i = 0; i < w; i += 7) {
            r(x + i, y + 19, 5, 6, '#c3c8d2');
            r(x + i, y + 19, 5, 1, '#eceff4');
        }
        r(x + 25, y + 28, 36, h - 28, '#a3aab8');
        ellipse(x + 43, y + 30, 18, 17, '#a3aab8');
        r(x + 28, y + 30, 30, h - 30, '#2a3352');
        ctx.fillStyle = '#2a3352';
        ctx.beginPath();
        ctx.arc(x + 43, y + 30, 15, Math.PI, 0);
        ctx.fill();
        for (const tx of [x + 3, x + 61]) {
            front(tx, y + 9, 23, h - 9, '#d9dde5');
            for (let i = 0; i < 22; i += 6) {
                r(tx + i, y + 4, 4, 6, '#d9dde5');
                r(tx + i, y + 4, 4, 1, '#ffffff');
            }
            pane(tx + 9, y + 18, 5, 9);
            r(tx + 11, y - 7, 1, 11, '#7d8494');
            r(tx + 12, y - 7, 7, 5, '#4c82d6');
        }
        const hx = x + w - 18; // the herald's tube and post box
        r(hx - 1, y + 4, 10, h - 16, '#8fa2b5');
        r(hx, y + 4, 8, h - 16, '#dff1fa');
        r(hx + 1, y + 4, 1, h - 16, '#ffffff');
        r(hx - 4, y + h - 16, 16, 15, '#e4573d');
        r(hx - 4, y + h - 16, 16, 2, '#ff8f78');
        r(hx - 2, y + h - 11, 12, 3, '#5c1f18');
        lamp(x + 43, y + h - 2, 34, '#8fd8ff');
    },
    citadel(x, y, w, h, b) {
        // the main agent: a white castle with mint roofs and the crystal it thinks with
        const cx = x + w / 2;
        front(x + 10, y + 40, w - 20, h - 40, '#eef1f4');
        for (let i = 0; i < 4; i++)
            pane(x + 17 + i * 18 + (i > 1 ? 4 : 0), y + 46, 6, 9);
        for (let i = 0; i < w - 20; i += 7) {
            r(x + 10 + i, y + 35, 5, 6, '#eef1f4');
            r(x + 10 + i, y + 35, 5, 1, '#ffffff');
        }
        for (const tx of [x + 4, x + w - 20]) {
            front(tx, y + 32, 16, h - 32, '#f8fafb');
            spire(tx + 8, y + 16, 20, 17, '#35b394');
            pane(tx + 5, y + 40, 5, 8);
        }
        front(cx - 16, y + 16, 32, 28, '#ffffff');
        r(cx - 16, y + 36, 32, 1, '#c9d2d9');
        for (let i = 0; i < 3; i++)
            pane(cx - 10 + i * 8, y + 20, 4, 10);
        for (let i = 0; i < 13; i++)
            r(cx - 19 + i * 1.3, y + 15 - i, 38 - i * 2.6, 1, i % 4 === 3 ? '#2b9a7e' : '#35b394');
        r(cx - 20, y + 16, 40, 2, '#1f7a63');
        r(cx - 1, y + 1, 2, 4, '#ffe08a');
        door(cx - 8, y + h - 19, 16, 18);
        if (b) {
            // plaza: rune circle in the yard, recycling well on the west, fountain on the east
            ctx.strokeStyle = hexA('#2fa88a', 0.55);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.ellipse(cx, b.y + b.h - YARD / 2, 40, 11, 0, 0, Math.PI * 2);
            ctx.stroke();
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.ellipse(cx, b.y + b.h - YARD / 2, 30, 7, 0, 0, Math.PI * 2);
            ctx.stroke();
            const wl = citadelWell(b);
            ellipse(wl.x, wl.y + 1, 13, 7, DAY.stoneD);
            ellipse(wl.x, wl.y, 12, 6, DAY.stoneL);
            ellipse(wl.x, wl.y - 1, 9, 4, '#27506b');
            r(wl.x - 10, wl.y - 14, 2, 13, DAY.woodD);
            r(wl.x + 8, wl.y - 14, 2, 13, DAY.woodD);
            r(wl.x - 13, wl.y - 18, 26, 5, '#cc5b3f');
            r(wl.x - 13, wl.y - 18, 26, 1, '#ef8a6c');
            const fn = { x: b.x + b.w - 34, y: b.y + 40 };
            ellipse(fn.x, fn.y + 1, 15, 7, DAY.stoneD);
            ellipse(fn.x, fn.y, 14, 6, DAY.stoneL);
            ellipse(fn.x, fn.y - 1, 11, 4, DAY.waterL);
            r(fn.x - 1, fn.y - 12, 3, 10, DAY.stoneL);
            r(fn.x + 1, fn.y - 12, 1, 10, DAY.stoneD);
        }
    },
    guild(x, y, w, h) {
        // sub-agents: a hall with a blue roof, banners, and the portal they come through
        front(x + 6, y + 24, w - 12, h - 24, '#f4e7cf');
        for (const fx of [x + 6, x + w - 9])
            r(fx, y + 25, 3, h - 28, DAY.woodD);
        tiles(x + 1, y + 6, w - 2, 18, '#4b80d8', 0.8);
        for (let i = 0; i < 5; i++)
            if (i !== 2) {
                const bx = x + 12 + i * ((w - 30) / 4);
                r(bx - 1, y + 28, 9, 1, DAY.woodD);
                r(bx, y + 29, 7, 15, PHASE_COLORS[i]);
                r(bx, y + 44, 3, 2, PHASE_COLORS[i]);
                r(bx + 5, y + 44, 2, 2, PHASE_COLORS[i]);
                r(bx + 5, y + 29, 2, 15, shade(PHASE_COLORS[i], 0.8));
            }
        r(x + w / 2 - 13, y + 36, 26, h - 36, '#3a66b5');
        ellipse(x + w / 2, y + 37, 13, 12, '#3a66b5'); // portal arch (swirl is dynamic)
        r(x + w / 2 - 9, y + 38, 18, h - 38, '#1b1440');
        ctx.fillStyle = '#1b1440';
        ctx.beginPath();
        ctx.arc(x + w / 2, y + 38, 9, Math.PI, 0);
        ctx.fill();
        lamp(x + w / 2, y + h - 2, 38, '#c79bff');
    },
};
/** Pictures for the signs of the houses that are no station of a computer node. */
export const PLACES = {
    tavern: { color: '#f0a04b', icon: ['010010000', '001001000', '111111100', '100000111', '100000101', '100000111', '111111100'] },
    gate: { color: '#ff7a5c', icon: ['111111111', '110000011', '101000101', '100101001', '100010001', '100000001', '111111111'] },
    yard: { color: '#53edff', icon: ['111111100', '111111100', '111111100', '000100000', '000100000', '000100000', '000100000'] }, // a hammer
    repo: { color: '#9b7bff', icon: ['001110000', '001010000', '111110000', '100011111', '100000001', '100000001', '111111111'] },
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
    if (mode === 'failed') {
        r(x + 6, y + 5, 9, 9, '#351025');
        for (let i = 0; i < 5; i++) {
            px(x + 8 + i, y + 7 + i, CPAL.red);
            px(x + 12 - i, y + 7 + i, CPAL.red);
        }
        return;
    }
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
    r(x + 3, y + 17, 3, 4, c);
    r(x + 15, y + 17, 3, 4, c);
    ctx.globalAlpha = 1;
    if (mode !== 'idle' && Math.random() < 0.01)
        px(x + 15, y - 1, '#9aa3bd');
}
/** A coloured disc under an agent's feet (its street / phase colour). */
export function drawFootRing(x, y, color, a = 0.55) { ctx.globalAlpha = a; ellipse(x, y, 7, 2.5, color); ctx.globalAlpha = 1; }
/** Somebody works on this plot: it is edged in the colour of the work, brighter for a moment with every call. */
export function drawInUse(pts, c, bright) {
    polyPath(pts);
    ctx.lineJoin = 'round';
    for (const [w, a] of bright ? [[9, 0.45], [4, 1]] : [[7, 0.3], [2.5, 0.95]]) {
        ctx.lineWidth = w;
        ctx.strokeStyle = hexA(c, a);
        ctx.stroke();
    }
}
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
/**
 * The airship of the skyport. `up` = how far above its pad it is, `level` = how much light the pad has gathered
 * (it trembles in it), `failed` = it tilts in smoke instead of leaving.
 */
export function drawAirship(b, t, fx, { up = 0, alpha = 1, level = 0, failed = false } = {}) {
    const cx = b.body.x + 6 + (b.body.w - 30) / 2 + (level && !up ? (Math.floor(t * 22) % 2 ? 0.8 : -0.8) * level : 0), baseY = b.body.y + 40;
    const tilt = failed ? 4 : 0, y0 = baseY + Math.sin(t * 1.5) - up;
    if (failed && Math.random() < 0.6)
        fx.spawn('smoke', cx + 6, y0 - 4, { dark: true });
    if (up > 4 && alpha === 1 && Math.random() < 0.8)
        fx.spawn('smoke', cx, y0 + 6, {});
    ctx.globalAlpha = alpha;
    ellipse(cx + tilt, y0 - 8, 16, 6, lit('#b4c0d8'));
    ellipse(cx + tilt, y0 - 9, 15, 5, lit('#f6f8fc'));
    r(cx - 12 + tilt, y0 - 9, 24, 2, lit('#f0755a'));
    r(cx + 13 + tilt, y0 - 12, 3, 8, lit('#4a7fc4'));
    r(cx - 6, y0 - 2, 12, 4, lit(DAY.wood));
    r(cx - 4, y0 - 1, 2, 2, CPAL.warm);
    r(cx + 2, y0 - 1, 2, 2, CPAL.warm);
    r(cx - 5, y0 - 3, 1, 2, '#666');
    r(cx + 4, y0 - 3, 1, 2, '#666');
    // rocket boosters under the envelope (the airship is also a rocket)
    r(cx - 12 + tilt, y0 - 4, 3, 4, lit('#6f7a8b'));
    r(cx + 9 + tilt, y0 - 4, 3, 4, lit('#6f7a8b'));
    const fire = up ? 1 : level;
    if (fire)
        for (const dx of [-11, 10]) {
            r(cx + dx - 1 + tilt, y0, 3, 2 + fire * 3, CPAL.amber);
            r(cx + dx + tilt, y0, 1, 3 + Math.random() * 4, '#ffffff');
        }
    ctx.globalAlpha = alpha * (fire ? 1 : 0.35 + 0.25 * Math.sin(t * 9));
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
/** Badge of another agent than Claude Code: a small plate in its colour on the chest / back of the coat. */
export function drawKindBadge(x, y, color) {
    r(x - 3, y - 13, 7, 5, '#0b1020');
    r(x - 2, y - 12, 5, 3, color);
    px(x - 2, y - 12, '#ffffff');
}
/** Tiny holo-desk at a house door while the resident thinks at home. */
export function drawHoloDesk(x, y, t) {
    r(x - 5, y - 6, 10, 1, hexA(CPAL.cyan, 0.8));
    ctx.globalAlpha = 0.35 + 0.15 * Math.sin(t * 4);
    r(x - 5, y - 13, 10, 7, CPAL.cyan);
    ctx.globalAlpha = 1;
    for (let i = 0; i < 2; i++)
        r(x - 4, y - 12 + i * 3, 3 + ((Math.floor(t * 4) + i * 3) % 6), 1, '#e8ffff');
}
/** A cart on the road with a load in colour `c`; `dir` = which way it rolls. */
export function drawCart(x, y, dir, c, t) {
    x = Math.round(x);
    y = Math.round(y) - (Math.floor(t * 7 + x) % 5 ? 0 : 1);
    ellipse(x, y + 3, 6, 2, 'rgba(40,30,30,0.28)');
    r(x - 5, y - 1, 10, 2, lit(DAY.woodD));
    r(x - 4, y - 6, 8, 5, lit(c));
    r(x - 4, y - 6, 8, 1, lit(shade(c, 1.35)));
    r(x - 4, y - 2, 8, 1, lit(shade(c, 0.7)));
    for (const wx of [x - 4, x + 2]) {
        r(wx, y + 1, 3, 3, '#3a2a20');
        px(wx + 1, y + 2, '#c9a27a');
    }
    r(x + (dir > 0 ? 5 : -6), y - 2, 1, 2, '#fff1b8');
    if (sun !== HOURS[0])
        glow(x + dir * 8, y, 9, '#ffe9a8', 0.3 * (1 - sun[1]) * 2);
}
/**
 * Carts on the roads show how busy the village is: more of them, and faster, with more working
 * agents, each loaded in the colour of an active workflow phase. No one at work: empty roads.
 * hum = ambience().hum or null.
 */
export function drawCarts(city, t, hum) {
    const roads = city.roads || [];
    if (!hum || !roads.length)
        return;
    for (let i = 0; i < hum.pulses; i++) {
        const p = roadPoint(roads[(i * 7) % roads.length], t * (24 + hum.speed * 24) + i * 173);
        drawCart(p.x, p.y, Math.cos(p.ang) < -0.01 ? -1 : 1, hum.colors[i % hum.colors.length] || '#e0a04a', t);
    }
}
/** Static art of one district (for the guide icons): lot, yard and building. */
export function drawDistrict(b) {
    r(b.x, b.y, b.w, b.h - YARD, DAY.grassD);
    r(b.x, b.y + b.h - YARD, b.w, YARD, DAY.yard);
    const fn = BUILDINGS[b.id];
    if (fn)
        fn(b.body.x, b.body.y, b.body.w, b.body.h, b);
}
// ------------------------------------------------------------ blended sci-fi + magic districts
// Static additions drawn over each district building (BLEND) and animated ones (BLEND_FX).
/**
 * Ultracode beacon: a magenta beam of light rising from the floating crystal (cx, cy), runes
 * climbing it, and a slowly turning rune ring on the ground (baseY) around the tower.
 */
export function drawUltraBeacon(cx, cy, baseY, t, height = 90) {
    const pulse = 0.5 + 0.5 * Math.sin(t * 4);
    const top = cy - height;
    const g = ctx.createLinearGradient(0, top, 0, cy);
    g.addColorStop(0, hexA(CPAL.magenta, 0));
    g.addColorStop(0.7, hexA(CPAL.magenta, 0.35 + 0.15 * pulse));
    g.addColorStop(1, hexA('#ffffff', 0.7));
    ctx.fillStyle = g;
    ctx.fillRect(cx - 3, top, 6, height);
    ctx.fillStyle = hexA('#ffffff', 0.55 + 0.3 * pulse);
    ctx.fillRect(cx - 0.5, top + height * 0.25, 1, height * 0.75);
    for (let i = 0; i < 4; i++) {
        const k = (t * 0.6 + i / 4) % 1;
        px(cx + (i % 2 ? 4 : -5), cy - k * height, hexA(i % 2 ? CPAL.violet : CPAL.magenta, 1 - k));
    }
    glow(cx, cy, 22 + 6 * pulse, CPAL.magenta, 0.3);
    const ry = baseY - 4;
    ctx.save();
    ctx.translate(cx, ry);
    ctx.scale(1, 0.32);
    ctx.rotate(t * 0.5);
    runeCircle(0, 0, 30, 30, CPAL.magenta, 0.35 + 0.25 * pulse, 7);
    ctx.restore();
}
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
        // holo rings around the main agent's tower (brighter with the reactor / effort level)
        const cx = b.body.x + b.body.w / 2;
        if (info.ultra)
            drawUltraBeacon(cx, b.body.y - 8, b.body.y + b.body.h, t);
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
        r(b.x, b.y, b.w, b.h - YARD, DAY.grassD);
        r(b.x, b.y + b.h - YARD, b.w, YARD, DAY.yard);
    }
    const { x, y, w, h } = b.body;
    front(x + 4, y + 24, w - 8, h - 24, '#f1e6d0');
    tiles(x + 1, y + 10, w - 2, 14, shade(c, 0.85), 0.8);
    for (let i = 0; i < 4; i++)
        if (i !== 1 && i !== 2)
            pane(x + 12 + i * ((w - 30) / 3), y + 33, 6, 8);
    door(x + w / 2 - 7, y + h - 18, 14, 17);
    r(x + 6, y - 2, 1, 26, '#8d8f99');
    r(x + 7, y - 2, 11, 7, c);
    r(x + 7, y + 4, 11, 1, shade(c, 0.7)); // banner
    r(x + w - 27, y + 26, 20, 12, DAY.woodD);
    r(x + w - 26, y + 27, 18, 10, '#14263d');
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
/** The ground of the golem yard: trodden earth inside a kerb of field stones, with chips of stone all over. */
function drawYard(b, S) {
    const pts = [], wob = (i) => 4 * valueNoise(S ^ 0x90, i / 3, 0.5), rad = 24;
    for (let x = b.x + rad; x <= b.x + b.w - rad; x += 14)
        pts.push({ x, y: b.y + wob(x) });
    pts.push({ x: b.x + b.w - 8, y: b.y + 8 }, { x: b.x + b.w - 2, y: b.y + rad }, { x: b.x + b.w - 1, y: b.y + b.h / 2 }, { x: b.x + b.w - 2, y: b.y + b.h - rad }, { x: b.x + b.w - 8, y: b.y + b.h - 8 });
    for (let x = b.x + b.w - rad; x >= b.x + rad; x -= 14)
        pts.push({ x, y: b.y + b.h - wob(x + 7) });
    pts.push({ x: b.x + 8, y: b.y + b.h - 8 }, { x: b.x + 2, y: b.y + b.h - rad }, { x: b.x, y: b.y + b.h / 2 }, { x: b.x + 2, y: b.y + rad }, { x: b.x + 8, y: b.y + 8 });
    ctx.save();
    polyPath(pts);
    ctx.fillStyle = '#cdb68c';
    ctx.fill();
    ctx.clip();
    for (let i = 0; i < b.w * b.h / 60; i++) {
        const x = b.x + rnd(i, S) * b.w, y = b.y + rnd(S, i) * b.h, k = rnd(i, 7);
        r(x, y, k < 0.5 ? 3 : 5, 1, k < 0.5 ? '#bda577' : '#dac59d');
        if (k > 0.93) {
            r(x, y - 1, 3, 2, DAY.stone);
            r(x, y + 1, 3, 1, DAY.stoneD);
        }
    }
    ctx.restore();
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length], n = Math.max(1, Math.round(Math.hypot(q.x - p.x, q.y - p.y) / 6));
        for (let j = 0; j < n; j++) {
            const x = p.x + (q.x - p.x) * j / n, y = p.y + (q.y - p.y) * j / n;
            r(x - 2, y - 2, 5, 4, rnd(x, y) < 0.4 ? DAY.stoneL : DAY.stone);
            r(x - 2, y + 1, 5, 1, DAY.stoneD);
        }
    }
    for (const x of [b.x + 14, b.x + b.w - 16])
        post(x, b.y + 26);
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
    ctx.fillStyle = DAY.yardD;
    ctx.fill();
    ctx.clip();
    for (let y = p.y + 2; y < p.y + p.h - 2; y += 8)
        for (let x = p.x + ((y / 8) % 2) * 6; x < p.x + p.w; x += 12)
            r(x, y, 11, 7, rnd(x, y) < 0.25 ? DAY.yardL : rnd(y, x) < 0.2 ? '#cdbf9f' : DAY.yard);
    ctx.restore();
    polyPath(pts);
    ctx.strokeStyle = DAY.edge;
    ctx.lineWidth = 2;
    ctx.stroke();
    // the river runs under the plaza: a wide stone bridge with parapets and crystal lamps
    const rv = city.river;
    if (rv) {
        const rx = rv.mouthS.x, hw = rv.w / 2 + 4;
        r(rx - hw + 2, p.y + 2, 2 * hw - 4, p.h - 4, '#c08a58');
        for (let y = p.y + 4; y < p.y + p.h - 3; y += 4)
            r(rx - hw + 2, y, 2 * hw - 4, 1, '#9a6b42');
        for (const sx of [rx - hw, rx + hw - 2]) {
            r(sx, p.y, 2, p.h, DAY.woodD);
            lamp(sx + 1, p.y + 4, 16);
            lamp(sx + 1, p.y + p.h - 4, 16);
        }
    }
    const hb = city.harbour;
    r(hb.x - 14, hb.y - 2, 28, 6, '#c08a58');
    for (let x = hb.x - 12; x < hb.x + 14; x += 4)
        r(x, hb.y - 2, 1, 6, '#9a6b42');
    r(hb.x - 14, hb.y + 4, 28, 2, DAY.woodD);
    for (const dx of [-12, 10])
        r(hb.x + dx, hb.y + 4, 2, 8, DAY.woodD);
    lamp(hb.x, hb.y + 2, 24);
}
export function drawLandmark(m, t, info = {}) {
    const { x: cx, y: by } = m.base;
    r(cx - m.w / 2 + 1, by - 1, m.w, 3, 'rgba(60,50,60,0.22)');
    if (m.id === 'uplink') {
        drawUplink(cx, by, t, info);
    }
    else if (m.id === 'board') {
        const x = cx - 20, y = by - 34;
        r(x + 3, y + 16, 3, 18, lit(DAY.woodD));
        r(x + 34, y + 16, 3, 18, lit(DAY.woodD));
        r(x, y, 40, 22, lit(DAY.woodD));
        r(x + 2, y + 2, 36, 18, lit('#d9b88a'));
        r(x - 3, y - 4, 46, 5, lit('#cc5b3f'));
        r(x - 3, y - 4, 46, 1, lit('#ef8a6c'));
        // pinned notes: the legend
        const notes = [[4, 4, '#e8e2cc'], [15, 3, '#d8f0ff'], [27, 5, '#ffe9c8'], [7, 12, '#ffd6f6'], [21, 12, '#e8e2cc']];
        for (const [nx, ny, c] of notes) {
            r(x + nx, y + ny, 9, 7, lit(c));
            px(x + nx + 4, y + ny, CPAL.red);
            r(x + nx + 1, y + ny + 3, 6, 1, lit('#8a8a99'));
        }
        glow(cx, y + 10, 18, CPAL.amber, 0.08 + 0.04 * Math.sin(t * 2));
    }
    else if (m.id === 'obelisk') {
        const x = cx - 7, y = by - 40;
        for (let i = 0; i < 40; i++) {
            const w = Math.max(4, 14 - Math.floor(i / 6));
            r(cx - w / 2, by - i, w, 1, lit(i % 6 ? DAY.stone : DAY.stoneD));
            r(cx + w / 2 - 2, by - i, 2, 1, lit(DAY.stoneD));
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
        r(x, y, 2, 48, lit('#dfe4ea'));
        r(x + 1, y, 1, 48, lit('#aab3c0'));
        r(x - 1, y - 2, 4, 2, CPAL.amber);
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
    r(hx, hy, 26, 22, lit('#eef1f5'));
    r(hx, hy, 26, 2, lit('#b9c0cc'));
    r(hx + 24, hy, 2, 22, lit('#cfd5de'));
    r(hx, by - 3, 26, 3, lit(DAY.stoneD));
    for (let i = 0; i < 6; i++)
        r(hx + 2 - i, hy - 6 + i, 22 + 2 * i, 1, lit(i ? '#4a7fc4' : '#7fb0ea'));
    r(hx - 4, hy, 34, 1, lit('#2c5288'));
    r(hx + 2, hy + 5, 25, 5, lit('#2c3a55'));
    for (let i = 0; i < 6; i++) {
        const on = !sleeping && i < work && (Math.floor(t * 4 + i) % 5) !== 0;
        r(hx + 3 + i * 4, hy + 6, 3, 3, on ? col : lit('#4b5a78'));
    }
    r(hx + 9, hy + 12, 8, 10, lit(DAY.woodD));
    r(hx + 10, hy + 13, 6, 9, lit(DAY.wood));
    px(hx + 14, hy + 17, CPAL.amber);
    // cable vault: where the line goes into the ground
    r(hx + 26, by - 5, 8, 5, lit(DAY.stoneD));
    r(hx + 27, by - 4, 6, 1, sleeping ? lit('#4b5a78') : hexA(col, 0.9));
    // lattice mast
    const mx = cx + CRYSTAL.x - 1, top = by + CRYSTAL.y;
    r(mx - 1, top + 8, 3, 50, lit('#9aa5b5'));
    r(mx + 1, top + 8, 1, 50, lit('#6f7a8b'));
    for (let k = 10; k < 58; k += 6) {
        r(mx - 4 + Math.floor(k / 12), top + k, 9 - 2 * Math.floor(k / 12) + 2, 1, lit('#6f7a8b'));
    }
    r(mx - 6, by - 2, 15, 2, lit(DAY.stoneD));
    // dish (turned to the sky, toward the Datacenter)
    ellipse(mx - 7, top + 20, 7, 4, lit('#ffffff'));
    ellipse(mx - 6, top + 20, 5, 2.5, lit('#c3ccd8'));
    px(mx - 6, top + 19, '#e8503a');
    // crystal relay on top: the ley-line starts here
    for (let i = 0; i < 7; i++)
        r(mx + 0.5 - Math.min(i, 6 - i) * 0.8, top + i, 1 + Math.min(i, 6 - i) * 1.6, 1, sleeping ? lit(DAY.stoneD) : col);
    if (!sleeping)
        glow(mx + 1, top + 3, 7 + 2 * work + Math.sin(t * 3) * 1.5, col, 0.25 + 0.06 * work);
    // the connection beacon
    const bc = conn === 'bad' ? CPAL.red : conn === 'warn' ? CPAL.amber : CPAL.cyan;
    const blink = conn === 'bad' ? Math.floor(t * 5) % 2 : conn === 'warn' ? 1 : Math.floor(t * 2) % 2;
    r(hx + 3, hy - 9, 1, 4, lit('#6f7a8b'));
    r(hx + 2, hy - 11, 3, 2, blink ? bc : lit('#4b5a78'));
    if (blink)
        glow(hx + 3, hy - 10, conn === 'ok' ? 6 : 9, bc, conn === 'ok' ? 0.3 : 0.5);
}
/**
 * Under the mainboard on the Datacenter island (world px; `b` = where the board lies): its shadow
 * and standoffs, and a rune rim that breathes with this machine's CPU (the board itself is drawn
 * crisp over the world by the view: btop.js renderBoardAt).
 */
export function drawDcPlinth(b, t, cpu) {
    const k = Math.max(0, Math.min(1, cpu / 100));
    r(b.x + 6, b.y + 8, b.w, b.h, 'rgba(0,0,0,0.45)');
    r(b.x - 4, b.y - 4, b.w + 8, b.h + 8, '#141a2e');
    ctx.globalAlpha = 0.35 + 0.45 * k * (0.75 + 0.25 * Math.sin(t * 3));
    r(b.x - 4, b.y - 4, b.w + 8, 2, CPAL.violet);
    r(b.x - 4, b.y + b.h + 2, b.w + 8, 2, CPAL.violet);
    r(b.x - 4, b.y - 4, 2, b.h + 8, CPAL.cyan);
    r(b.x + b.w + 2, b.y - 4, 2, b.h + 8, CPAL.cyan);
    ctx.globalAlpha = 1;
    for (const [x, y] of [[b.x - 2, b.y - 2], [b.x + b.w + 2, b.y - 2], [b.x - 2, b.y + b.h + 2], [b.x + b.w + 2, b.y + b.h + 2]])
        glow(x, y, 10, CPAL.violet, 0.3 + 0.3 * k);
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
    r(x - 5, y0, 10, len, lit('#c08a58'));
    for (let y = y0; y < y1; y += 3)
        r(x - 5, y, 10, 1, lit('#9a6b42'));
    for (let y = y0 + 6; y < y1; y += 12) {
        r(x - 6, y, 2, 4, lit(DAY.woodD));
        r(x + 4, y, 2, 4, lit(DAY.woodD));
    }
    // moored boats: a sail skiff and a hover-barge
    const bob = Math.sin(t * 2) * 0.8;
    ellipse(x - 13, y0 + len * 0.45 + bob, 6, 3, lit('#a86a42'));
    r(x - 13, y0 + len * 0.45 - 9 + bob, 1, 9, lit(DAY.woodD));
    r(x - 12, y0 + len * 0.45 - 8 + bob, 5, 6, lit('#fff8ea'));
    r(x - 12, y0 + len * 0.45 - 5 + bob, 5, 1, lit('#e8503a'));
    r(x + 8, y0 + len * 0.6 - bob, 11, 4, lit('#3f86b8'));
    r(x + 8, y0 + len * 0.6 - bob, 11, 1, lit('#ffffff'));
    r(x + 11, y0 + len * 0.6 - 4 - bob, 5, 4, lit('#f2f4f7'));
    // lighthouse at the end of the pier
    const ly = y1 + 2;
    r(x - 5, ly - 4, 10, 4, lit(DAY.stoneD));
    for (let i = 0; i < 18; i++) {
        const w = 8 - Math.floor(i / 5);
        r(x - w / 2, ly - 4 - i, w, 1, lit(Math.floor(i / 3) % 2 ? '#ffffff' : '#e8503a'));
    }
    r(x - 4, ly - 26, 8, 4, lit('#5a6473'));
    r(x - 3, ly - 25, 6, 2, beam ? '#fff3c8' : '#c9a24a');
    r(x - 4, ly - 28, 8, 2, lit('#c9402c'));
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
    const pts = [{ x: x0, y: y0 }, { x: x1, y: y1 }], k = 1 - 10 / Math.max(11, Math.hypot(x1 - x0, y1 - y0));
    const banks = [pts[0], { x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k }]; // up to the beach
    strokePoly(banks, w + 7, lit(shade(DAY.bank, 0.82)), 'butt');
    strokePoly(banks, w + 5, lit(DAY.bank), 'butt');
    strokePoly(pts, w, lit(DAY.water));
    strokePoly(pts, Math.max(2, w - 5), lit(DAY.waterL));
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
    const { cv, g } = newPicture(w, h);
    g.drawImage(src, 0, 0, w, h);
    g.globalCompositeOperation = 'source-atop'; // the layer is transparent around the city: keep it so
    g.fillStyle = 'rgba(3,4,14,0.55)';
    g.fillRect(0, 0, w, h);
    return cv;
}
/** A layer scaled down with care, for a village seen from afar (cached by the caller). */
export function smallLayer(src, w, h) {
    const { cv, g } = newPicture(w, h);
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, w, h);
    return cv;
}
/** The layer of a village in another light (cached by the caller). As it gets dark its windows and lamps come on. */
export function lightLayer(src, light, dark, scale) {
    const { width: w, height: h } = src, { cv, g } = newPicture(w, h);
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = `rgb(${light.map((v) => Math.round(v * 255)).join(',')})`;
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(src, 0, 0); // the layer is transparent around the village: keep it so
    const on = lightsOf.get(src);
    if (!on || dark <= 0)
        return cv;
    const prev = ctx;
    ctx = g;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.globalCompositeOperation = 'lighter';
    for (const l of on.lamps) {
        g.save();
        g.translate(l.x, l.y);
        g.scale(1, 0.7);
        glow(0, 0, l.r, l.c, 0.5 * dark);
        g.restore();
    }
    for (const p of on.panes)
        if (rnd(p.x, p.y) < 0.72)
            glow(p.x + p.w / 2, p.y + p.h / 2, 11, CPAL.warm, 0.35 * dark);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = dark;
    for (const p of on.panes)
        if (rnd(p.x, p.y) < 0.72) {
            r(p.x, p.y, p.w, p.h, '#ffcf7a');
            r(p.x, p.y, p.w, Math.max(1, p.h >> 1), '#ffe7ae');
        }
    for (const p of on.bulbs) {
        r(p.x, p.y, p.w, p.h, '#fff3cf');
        glow(p.x + 1.5, p.y + 1.5, 7, '#ffe2a0', 0.8 * dark);
    }
    ctx = prev;
    return cv;
}
/** A few windows still lit in a sleeping village: now one goes out, now another comes on. */
export function drawSleepLights(city, t) {
    const panes = lightsOf.get(city)?.panes || [], sec = Math.floor(t / 3);
    for (let i = 0; i < panes.length; i++) {
        const p = panes[i];
        if (rnd(i, sec + Math.floor(rnd(i, 1) * 7)) > 0.12)
            continue;
        glow(p.x + p.w / 2, p.y + p.h / 2, 10, CPAL.warm, 0.25);
        r(p.x, p.y, p.w, p.h, '#e8b45f');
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
 * (translucent) along the coasts, wild islets. looks[k] = { color, shade, light } per country: `light` for a
 * village on its meadow (see lightOf), `shade` for the ground of a computer node ([r, g, b, a], blended in). The sea itself is drawSea (animated).
 */
export function buildTerrainLayer(terrain, looks) {
    const { cols, rows, owner } = terrain;
    const { cv, g } = newPicture(cols, rows);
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
    const border = rgbOf(LAND.border), borderD = rgbOf(LAND.borderD), fence = rgbOf(DAY.wood), shallow = rgbOf('#4fb4c8');
    const meadow = rgbOf(DAY.grass);
    const lk = looks.map((l) => ({ land: l.light ? mixRgb(meadow, rgbOf(l.color), 0.1) : mixRgb(base, rgbOf(l.color), 0.26), shade: l.shade, light: l.light }));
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
                c = mixRgb(c, L?.light ? [52, 120, 62] : [10, 34, 28], h < 0.5 ? 0.5 : 0.35);
            else if (f < 0.22)
                c = mixRgb(c, [200, 190, 140], 0.12);
            if (h < 0.12)
                c = mixRgb(c, [0, 0, 0], L?.light ? 0.05 : 0.1);
            else if (h > 0.9)
                c = mixRgb(c, [255, 255, 255], 0.06);
            const ds = toSea[n];
            if (ds === 1)
                c = beach;
            else if (ds === 2)
                c = mixRgb(dune, c, 0.35);
            if (ds > 3 && h > 0.9965 && !L?.light)
                c = (i + j) % 2 ? [62, 240, 255] : [180, 140, 255];
            // border: the next cell east / south belongs to another country (a dashed line, map style)
            if (o >= 0) {
                const e = i < cols - 1 ? owner[n + 1] : o, s2 = j < rows - 1 ? owner[n + cols] : o;
                if ((e >= 0 && e !== o) || (s2 >= 0 && s2 !== o))
                    c = ((i + j) >> 1) % 2 ? border : L?.light ? fence : borderD;
            }
            if (L?.light)
                c = c.map((v, k) => v * L.light[k]);
            else if (L?.shade)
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
