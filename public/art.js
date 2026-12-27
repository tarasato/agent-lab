// Original pixel art for Agent Lab, drawn with plain rectangles on a low-res canvas.
// Everything here is procedural: no external sprites or assets.
export const W = 384;
export const H = 216;
export const FLOOR_Y = 64;
export const PAL = {
    wall: '#121829', wallPanel: '#161e33', wallLine: '#0c1120', trim: '#232d4d',
    floorA: '#19203a', floorB: '#1c2442', floorLine: '#141a30',
    counter: '#2b3557', counterTop: '#3a4670', counterEdge: '#1a2140',
    metal: '#8b95b9', metalD: '#555f85', metalL: '#c7cfe8', dark: '#0b0f1c',
    cyan: '#3ef0ff', magenta: '#ff4fd8', lime: '#7dff6a', amber: '#ffc247', red: '#ff5468', violet: '#9b7bff',
    coat: '#eef2ff', coatS: '#b9c2e0', pants: '#2a3050', shoe: '#141826',
    wood: '#7a4d2b', woodD: '#5a361d', paper: '#f4f1e6',
};
export const SKINS = ['#f2c9a3', '#dca67d', '#b57b52', '#8b5a3a'];
export const HAIRS = ['#2a1f1a', '#5a3a22', '#c9a26b', '#1d2433', '#8f3b2e', '#d8d8e0', '#3b2a5a'];
export const COATS = ['#7fd6ff', '#ff9bd9', '#a4f59a', '#ffd479', '#b7a3ff', '#ff9f80', '#7ff0d0', '#f0f07f'];
let ctx = null; // set by setCtx() before any drawing
export function setCtx(c) { ctx = c; }
export function r(x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); }
function px(x, y, c) { r(x, y, 1, 1, c); }
function glow(x, y, rad, color, a = 0.25) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, hexA(color, a));
    g.addColorStop(1, hexA(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
}
export function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
export function hash(str) {
    let h = 2166136261;
    for (const ch of String(str)) {
        h ^= ch.charCodeAt(0);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}
// ---------------------------------------------------------------- room
// The room is split into a static layer (rendered once into an offscreen canvas and blitted
// every frame) and a light dynamic layer (flicker, LEDs, clock, door, stars, light rays).
let staticLayer = null;
// The world grows east and south with the crew (see lib/layout.mjs). The classic 384×216 room
// stays where it is at the top-left; each extra 128 px wall segment gets its own lamp, shelf,
// window and plant.
let world = { w: W, h: H, tier: 0 };
/** Set the world size (rebuilds the static layer on the next frame). */
export function setWorld({ w, h, tier }) { world = { w, h, tier }; staticLayer = null; }
/** x of each 128 px wall segment east of the classic room. */
export function eastSegments(w = world.w) { const out = []; for (let x0 = W; x0 < w; x0 += 128)
    out.push(x0); return out; }
/** Ceiling lamps: the classic three, then one per east segment. */
export function worldLamps(w = world.w) { return [70, 192, 314, ...eastSegments(w).map((x0) => x0 + 64)]; }
/** Deterministic pseudo-random 0..1 from integers (for textures that never change). */
function rnd(a, b = 0) {
    let h = Math.imul(a * 374761393 + b * 668265263, 1274126177) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1103515245) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function buildStatic() {
    const WW = world.w, WH = world.h;
    const cv = (typeof OffscreenCanvas !== 'undefined') ? new OffscreenCanvas(WW, WH) : Object.assign(document.createElement('canvas'), { width: WW, height: WH });
    const prev = ctx;
    ctx = cv.getContext('2d');
    // wall panels with rivets and a faint texture
    r(0, 0, WW, FLOOR_Y, PAL.wall);
    for (let x = 0; x < WW; x += 32) {
        r(x, 0, 1, FLOOR_Y, PAL.wallLine);
        r(x + 1, 0, 30, FLOOR_Y, PAL.wallPanel);
        r(x + 2, 2, 28, FLOOR_Y - 6, PAL.wall);
        for (const yy of [5, FLOOR_Y - 9]) {
            px(x + 4, yy, '#2a3557');
            px(x + 28, yy, '#2a3557');
        }
    }
    for (let i = 0; i < 260; i++) {
        const x = Math.floor(rnd(i, 1) * W), y = Math.floor(rnd(i, 2) * (FLOOR_Y - 6));
        px(x, y, rnd(i, 3) < 0.5 ? '#141b2f' : '#10162a');
    }
    for (let i = 0; i < Math.round(((WW - W) / W) * 260); i++) {
        const x = W + Math.floor(rnd(i + 5000, 1) * (WW - W)), y = Math.floor(rnd(i + 5000, 2) * (FLOOR_Y - 6));
        px(x, y, rnd(i, 3) < 0.5 ? '#141b2f' : '#10162a');
    }
    r(0, FLOOR_Y - 4, WW, 4, PAL.trim);
    r(0, FLOOR_Y - 4, WW, 1, '#2d3960');
    // ceiling lamps (housings; the light cones are dynamic)
    for (const lx of worldLamps(WW)) {
        r(lx - 8, 0, 16, 3, PAL.metalD);
        r(lx - 6, 3, 12, 1, '#fff8d8');
    }
    // pipes along the wall + valves
    r(0, 56, WW, 3, '#3b4566');
    r(0, 56, WW, 1, '#56628c');
    r(0, 58, WW, 1, '#262e48');
    for (let x = 14; x < WW; x += 46) {
        r(x, 55, 3, 5, '#56628c');
    }
    for (const vx of [96, 252]) {
        r(vx, 6, 3, 50, '#3b4566');
        r(vx, 6, 1, 50, '#56628c');
        r(vx - 2, 30, 7, 3, '#7a3040');
        px(vx + 1, 29, PAL.red);
    }
    // drooping cables from the monitor
    ctx.strokeStyle = '#0a0d18';
    ctx.lineWidth = 1;
    for (const [x0, x1, sag] of [[140, 118, 8], [244, 262, 6], [150, 175, 4]]) {
        ctx.beginPath();
        ctx.moveTo(x0, 48);
        ctx.quadraticCurveTo((x0 + x1) / 2, 48 + sag * 2, x1, 54);
        ctx.stroke();
    }
    // shelves with labelled bottles
    drawShelvesStatic(40, 14, 0);
    drawShelvesStatic(258, 14, 1);
    // whiteboard with formulas
    drawWhiteboard(346, 8);
    drawPoster(320, 14);
    // fire extinguisher + safety signs
    r(31, 40, 5, 14, '#b3202e');
    r(32, 41, 1, 12, '#e0485a');
    r(31, 38, 4, 2, PAL.dark);
    r(35, 38, 2, 1, PAL.dark);
    r(30, 54, 7, 1, PAL.metalD);
    r(29, 32, 9, 5, '#b3202e');
    px(33, 34, '#ffffff'); // extinguisher sign
    r(348, 40, 10, 9, '#11823b');
    r(352, 41, 2, 2, '#ffffff');
    r(351, 43, 4, 1, '#ffffff');
    for (let i = 0; i < 3; i++)
        px(350 + i * 2, 46, '#9be7ff'); // safety shower
    r(361, 40, 10, 9, '#11823b');
    r(364, 43, 4, 2, '#ffffff');
    px(363, 42, '#9be7ff');
    px(368, 42, '#9be7ff'); // eye wash
    r(374, 40, 8, 9, '#f2c230');
    ctx.fillStyle = PAL.dark;
    ctx.beginPath();
    ctx.moveTo(378, 41);
    ctx.lineTo(381, 47);
    ctx.lineTo(375, 47);
    ctx.closePath();
    ctx.fill();
    px(378, 44, '#f2c230'); // hazard
    // east wing: one shelf + a vertical pipe per wall segment (windows are dynamic)
    eastSegments(WW).forEach((x0, i) => {
        drawShelvesStatic(x0 + 36, 14, (i + 1) % 2);
        r(x0 + 2, 6, 3, 50, '#3b4566');
        r(x0 + 2, 6, 1, 50, '#56628c');
    });
    // floor tiles with wear + grout
    for (let y = FLOOR_Y; y < WH; y += 12)
        for (let x = 0; x < WW; x += 12) {
            r(x, y, 12, 12, ((x + y) / 12) % 2 ? PAL.floorA : PAL.floorB);
            if (rnd(x, y) < 0.35)
                px(x + 2 + Math.floor(rnd(y, x) * 8), y + 3 + Math.floor(rnd(x + 1, y) * 7), '#232b4a');
        }
    for (let y = FLOOR_Y; y < WH; y += 12)
        r(0, y, WW, 1, PAL.floorLine);
    for (let x = 0; x < WW; x += 12)
        r(x, FLOOR_Y, 1, WH - FLOOR_Y, 'rgba(10,14,28,0.35)');
    // shadow under the wall trim
    r(0, FLOOR_Y, WW, 3, 'rgba(0,0,0,0.25)');
    // hazard stripes in front of the risky stations
    hazard(238, 85, 92, 2);
    hazard(338, 106, 28, 2);
    // plants (the classic corner plant moves to the east wall once the lab grows)
    plant(30, 96);
    if (world.tier > 0) {
        plant(WW - 6, 178);
        for (const x0 of eastSegments(WW))
            plant(x0 + 122, 80);
    }
    else
        plant(378, 178);
    ctx = prev;
    return cv;
}
function hazard(x, y, w, h) {
    for (let i = 0; i < w; i++)
        r(x + i, y, 1, h, Math.floor((i + y) / 3) % 2 ? '#f2c230' : '#1a1a1a');
}
function plant(x, y) {
    r(x - 4, y - 6, 8, 6, '#7a4d2b');
    r(x - 5, y - 7, 10, 2, '#8f5d36');
    r(x - 4, y, 8, 1, 'rgba(0,0,0,0.35)');
    const leaves = [[-1, -14, 2, 8], [-5, -12, 3, 5], [3, -13, 3, 6], [-3, -17, 2, 4], [1, -16, 2, 4], [-7, -10, 3, 3], [5, -10, 3, 3]];
    leaves.forEach(([dx, dy, w, h], i) => r(x + dx, y + dy, w, h, i % 2 ? '#3f9b4c' : '#5cc56a'));
    px(x - 1, y - 15, '#8be39a');
}
function drawShelvesStatic(x, y, side) {
    const cols = [PAL.cyan, PAL.magenta, PAL.lime, PAL.amber, PAL.violet, PAL.red];
    for (let row = 0; row < 2; row++) {
        const sy = y + row * 18;
        r(x, sy + 12, 56, 2, PAL.metalD);
        r(x, sy + 12, 56, 1, '#7280a8');
        r(x, sy + 14, 56, 1, PAL.dark);
        r(x + 2, sy + 14, 1, 3, PAL.metalD);
        r(x + 53, sy + 14, 1, 3, PAL.metalD);
        for (let i = 0; i < 6; i++) {
            const c = cols[(i + row * 2 + side * 3) % 6];
            const jx = x + 3 + i * 9;
            const kind = (i + row + side) % 3; // 0 bottle, 1 jar, 2 flask
            if (kind === 0) {
                const h = 9 + ((i * 7 + row * 3) % 3);
                r(jx, sy + 12 - h, 6, h, '#1f2a44');
                r(jx + 1, sy + 12 - h + 3, 4, h - 3, hexA(c, 0.8));
                r(jx + 2, sy + 12 - h - 2, 2, 2, '#1f2a44');
                r(jx + 2, sy + 12 - h - 3, 2, 1, PAL.metalL);
                r(jx + 1, sy + 7 - Math.floor(h / 3), 4, 3, '#e9e4d4');
                px(jx + 2, sy + 8 - Math.floor(h / 3), '#555');
                px(jx + 3, sy + 8 - Math.floor(h / 3), '#555');
            }
            else if (kind === 1) {
                r(jx, sy + 5, 7, 7, '#1f2a44');
                r(jx + 1, sy + 7, 5, 5, hexA(c, 0.75));
                r(jx, sy + 4, 7, 1, PAL.metal);
                r(jx + 1, sy + 8, 5, 2, '#e9e4d4');
                px(jx + 2, sy + 9, '#555');
            }
            else {
                r(jx + 2, sy + 3, 2, 4, '#a9c4dd');
                r(jx + 1, sy + 7, 4, 1, '#a9c4dd');
                r(jx, sy + 8, 6, 4, hexA(c, 0.85));
            }
            if (i === 4 && row === 1) {
                r(jx + 1, sy + 3, 3, 3, '#f2c230');
                px(jx + 2, sy + 4, PAL.dark);
            } // hazard diamond label
            px(jx + 1, sy + 6, 'rgba(255,255,255,0.55)'); // glass highlight
        }
    }
}
function drawWhiteboard(x, y) {
    r(x - 1, y - 1, 38, 30, PAL.metalD);
    r(x, y, 36, 28, '#e8eef4');
    r(x, y + 28, 36, 2, PAL.metal);
    // benzene ring
    ctx.strokeStyle = '#2b4fb8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) {
        const a = Math.PI / 6 + (i * Math.PI) / 3;
        const px0 = x + 8 + Math.cos(a) * 5, py0 = y + 9 + Math.sin(a) * 5;
        if (i)
            ctx.lineTo(px0, py0);
        else
            ctx.moveTo(px0, py0);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + 8, y + 9, 2.5, 0, Math.PI * 2);
    ctx.stroke();
    // scribbled formulas and an arrow
    const ink = ['#c0392b', '#2b4fb8', '#1e8449'];
    for (let i = 0; i < 4; i++) {
        r(x + 16, y + 4 + i * 4, 6 + ((i * 5) % 9), 1, ink[i % 3]);
        r(x + 16 + 8 + ((i * 5) % 9), y + 4 + i * 4, 2, 1, ink[(i + 1) % 3]);
    }
    r(x + 4, y + 20, 12, 1, '#1e8449');
    px(x + 15, y + 19, '#1e8449');
    px(x + 15, y + 21, '#1e8449');
    r(x + 18, y + 20, 10, 1, '#c0392b');
    r(x + 18, y + 22, 7, 1, '#c0392b');
    // markers on the tray
    r(x + 4, y + 28, 4, 1, '#c0392b');
    r(x + 10, y + 28, 4, 1, '#2b4fb8');
}
export function drawRoom(t, info) {
    if (!staticLayer)
        staticLayer = buildStatic();
    ctx.drawImage(staticLayer, 0, 0);
    // neon strip with an occasional flicker
    const flick = 0.85 + 0.15 * Math.sin(t * 7) * (Math.sin(t * 0.7) > 0.95 ? 1 : 0.1);
    ctx.globalAlpha = flick;
    r(0, 3, world.w, 1, PAL.cyan);
    ctx.globalAlpha = 1;
    // light cones from the ceiling lamps (info.lampOn(x) → 0..1 while a new wing lights up)
    // env.lampDim (0..0.35): a nearly full context dims the lamps a little
    const env = info.env || null;
    const lampK = 1 - (env ? env.lampDim : 0);
    for (const lx of worldLamps()) {
        const on = (info.lampOn ? info.lampOn(lx) : 1) * lampK;
        if (on <= 0)
            continue;
        ctx.globalAlpha = on;
        const g = ctx.createLinearGradient(0, 4, 0, 150);
        g.addColorStop(0, 'rgba(255,248,216,0.10)');
        g.addColorStop(1, 'rgba(255,248,216,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(lx - 6, 4);
        ctx.lineTo(lx + 6, 4);
        ctx.lineTo(lx + 34, 150);
        ctx.lineTo(lx - 34, 150);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
    }
    const sky = env ? env.sky : null;
    for (const x0 of eastSegments())
        drawWindow(t, x0 + 98, 10, sky);
    // light ray from the window: warm by day, blue moonlight at night
    const night = sky ? sky.night : 1;
    ctx.globalAlpha = (0.05 + 0.02 * Math.sin(t * 0.8)) * (1 + (1 - night) * 0.8);
    ctx.fillStyle = night > 0.5 ? '#9fb3ff' : night > 0.15 ? '#ffb27a' : '#fff2c0';
    ctx.beginPath();
    ctx.moveTo(102, 30);
    ctx.lineTo(118, 30);
    ctx.lineTo(150, 110);
    ctx.lineTo(120, 110);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    glow(192, 120, 70, PAL.cyan, 0.06);
    glow(348, 96, 40, PAL.magenta, 0.05);
    drawDoor(t, info.doorOpen || 0);
    drawWindow(t, 100, 10, sky);
    drawClock(110, 42);
    if (env)
        drawPipePulses(t, env.hum);
    drawMonitor(t);
    if (info.phaseBoard)
        drawPhaseBoard(t);
    // shelf glints
    for (let i = 0; i < 3; i++) {
        const k = Math.floor(t * 0.7 + i * 2.3) % 12;
        px(44 + k * 9 + (i % 2) * 218, 20 + (i % 2) * 18, '#ffffff');
    }
}
function drawClock(x, y) {
    const d = new Date();
    r(x - 6, y - 6, 13, 13, PAL.metalD);
    r(x - 5, y - 5, 11, 11, '#e9e4d4');
    px(x, y - 4, '#555');
    px(x, y + 4, '#555');
    px(x - 4, y, '#555');
    px(x + 4, y, '#555');
    const hand = (ang, len, c) => { for (let i = 1; i <= len; i++)
        px(x + Math.round(Math.sin(ang) * i), y - Math.round(Math.cos(ang) * i), c); };
    hand(((d.getHours() % 12) + d.getMinutes() / 60) / 12 * Math.PI * 2, 2, '#1a1a1a');
    hand(d.getMinutes() / 60 * Math.PI * 2, 4, '#1a1a1a');
    hand(d.getSeconds() / 60 * Math.PI * 2, 4, PAL.red);
    px(x, y, PAL.red);
}
function drawDoor(t, open) {
    const x = 6, y = 24;
    r(x - 2, y - 2, 26, FLOOR_Y - y + 2, PAL.trim);
    r(x, y, 22, FLOOR_Y - y, '#05070d');
    const o = Math.round(open * 10);
    r(x, y, 11 - o, FLOOR_Y - y, '#2c3a63');
    r(x + 11 + o, y, 11 - o, FLOOR_Y - y, '#2c3a63');
    r(x + 2, y + 4, 7 - o, 10, '#3b4d80');
    r(x + 13 + o, y + 4, 7 - o > 0 ? 7 - o : 0, 10, '#3b4d80'); // door windows
    r(x + 10 - o, y + 16, 1, 6, PAL.metal);
    r(x + 11 + o, y + 16, 1, 6, PAL.metal);
    // exit sign + card reader
    r(x + 4, y - 8, 14, 5, '#0b3a1f');
    r(x + 5, y - 7, 12, 3, PAL.lime);
    glow(x + 11, y - 6, 14, PAL.lime, 0.12);
    r(x + 23, y + 14, 3, 5, PAL.dark);
    px(x + 24, y + 15, open ? PAL.lime : (Math.floor(t * 2) % 2 ? PAL.red : '#5a1020'));
}
// Sky colours (top, bottom) for day → dusk → night (env.sky.night 0..1).
const SKY = { day: ['#4f9cf0', '#bfe6ff'], dusk: ['#3b2a6a', '#ff9a5a'], night: ['#070b1a', '#141c3a'] };
/** Blend two #rrggbb colours (k = 0 → a, 1 → b). */
export function mixHex(a, b, k) {
    const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    const ch = (sh) => Math.round(((pa >> sh) & 255) * (1 - k) + ((pb >> sh) & 255) * k);
    return '#' + ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0');
}
function skyColor(night, row) {
    const [a, b] = night < 0.5 ? [SKY.day, SKY.dusk] : [SKY.dusk, SKY.night];
    const k = night < 0.5 ? night * 2 : (night - 0.5) * 2;
    return mixHex(mixHex(a[0], b[0], k), mixHex(a[1], b[1], k), row);
}
/** Window; sky = env.sky ({ night 0..1 }) or null for the classic starry night. */
export function drawWindow(t, x, y, sky = null) {
    const night = sky ? sky.night : 1;
    r(x, y, 20, 20, PAL.trim);
    for (let i = 0; i < 16; i++)
        r(x + 2, y + 2 + i, 16, 1, skyColor(night, i / 15));
    if (night < 0.9) {
        // the sun sinks and reddens towards dusk
        const sy = y + 4 + Math.round(night * 14), c = night < 0.4 ? '#fff4b0' : '#ffb060';
        ctx.globalAlpha = 1 - Math.max(0, night - 0.6) * 3;
        r(x + 12, sy, 3, 3, c);
        px(x + 13, sy - 1, c);
        px(x + 13, sy + 3, c);
        px(x + 11, sy + 1, c);
        px(x + 15, sy + 1, c);
        ctx.globalAlpha = 1;
        if (night < 0.4) {
            const cx = x + 2 + ((Math.floor(t * 1.5) + 3) % 16);
            r(cx, y + 12, 4, 1, '#ffffff');
            r(cx + 1, y + 11, 2, 1, '#ffffff');
        }
    }
    if (night > 0.5) {
        ctx.globalAlpha = Math.min(1, (night - 0.5) * 2);
        for (let i = 0; i < 6; i++) {
            const sx = x + 3 + ((i * 37 + Math.floor(t * 2)) % 14);
            const sy = y + 3 + ((i * 53) % 14);
            px(sx, sy, i % 2 ? '#9fb3ff' : '#ffffff');
        }
        if (sky) {
            r(x + 4, y + 4, 2, 3, '#f2f5fb');
            px(x + 6, y + 4, '#f2f5fb');
            px(x + 6, y + 6, '#f2f5fb');
        } // crescent moon
        ctx.globalAlpha = 1;
    }
    r(x + 9, y + 2, 2, 16, PAL.trim);
    r(x + 2, y + 9, 16, 2, PAL.trim);
    // glass reflection
    ctx.globalAlpha = 0.25;
    for (let i = 0; i < 5; i++)
        px(x + 4 + i, y + 7 - i, '#ffffff');
    ctx.globalAlpha = 1;
}
// Big wall monitor: CRT-style glass with scanlines. The app draws the status-line rows and the
// agent count crisp on top of MONITOR.text.
export const MONITOR = { x: 138, y: 5, w: 108, h: 44, text: { x: 141, y: 6, w: 102, h: 42 } };
function drawMonitor(t) {
    const { x, y, w, h } = MONITOR;
    r(x - 2, y - 2, w + 4, h + 4, PAL.metalD);
    r(x - 1, y - 1, w + 2, h + 2, '#1a2236');
    r(x, y, w, h, '#03140c');
    for (let yy = y; yy < y + h; yy += 2)
        r(x, yy, w, 1, 'rgba(0,0,0,0.25)'); // scanlines
    glow(x + w / 2, y + h / 2, 70, PAL.lime, 0.06);
    r(x + 2, y + h - 9, w - 4, 1, '#0b3a20'); // divider above the agent count
    // glass reflection + power LED
    ctx.globalAlpha = 0.06;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(x + 6, y);
    ctx.lineTo(x + 26, y);
    ctx.lineTo(x + 8, y + h);
    ctx.lineTo(x - 12 < x ? x : x - 12, y + h);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    px(x + w - 3, y + h + 1, Math.floor(t * 1.5) % 2 ? PAL.lime : '#1f5a2a');
}
// Second board on the first east wall segment: workflow phases with done / total (text drawn
// crisp by the app on top of PHASE_BOARD.text).
export const PHASE_BOARD = { x: 394, y: 8, w: 110, h: 40, text: { x: 397, y: 9, w: 104, h: 38 } };
function drawPhaseBoard(t) {
    const { x, y, w, h } = PHASE_BOARD;
    r(x - 2, y - 2, w + 4, h + 4, PAL.metalD);
    r(x - 1, y - 1, w + 2, h + 2, '#1a2236');
    r(x, y, w, h, '#0a0d1f');
    for (let yy = y; yy < y + h; yy += 2)
        r(x, yy, w, 1, 'rgba(0,0,0,0.25)');
    glow(x + w / 2, y + h / 2, 60, PAL.violet, 0.05);
    px(x + w - 3, y + h + 1, Math.floor(t * 1.5 + 1) % 2 ? PAL.violet : '#3a2a6a');
}
// ---------------------------------------------------------------- environment (lib/ambience.mjs)
// The status corner under the AGENT LAB sign: coolant tank (context), reactor (effort) and the
// power cabinet (5h / 7d gauges, alarm beacon, coin jar). Plus pipe pulses, haze and robots.
export const ENV_POS = { tank: { x: 166, y: 88 }, reactor: { x: 192, y: 88 }, cabinet: { x: 220, y: 88 } };
const TONE_COL = { ok: '#7dff9a', warn: '#ffe066', crit: '#ff6b6b' };
// 3×5 pixel digits for dial labels
const DIGITS = { 5: ['111', '100', '111', '001', '111'], 7: ['111', '001', '010', '010', '010'] };
function digit(x, y, d, c) { DIGITS[d].forEach((row, j) => { for (let i = 0; i < 3; i++)
    if (row[i] === '1')
        px(x + i, y + j, c); }); }
/** Light pulses travelling along the wall pipe (y 56-58), in the active phase colours. */
export function drawPipePulses(t, hum) {
    if (!hum || !hum.pulses)
        return;
    const n = Math.max(1, Math.round(hum.pulses * world.w / W));
    const span = world.w + 24;
    for (let i = 0; i < n; i++) {
        const c = hum.colors[i % hum.colors.length];
        const x = ((t * 40 * hum.speed + (i * span) / n + (i % 3) * 7) % span) - 12;
        ctx.globalAlpha = 0.55 + 0.3 * hum.level;
        r(x, 57, 5, 1, c);
        r(x + 1, 56, 3, 1, hexA(c, 0.5));
        r(x + 1, 58, 3, 1, hexA(c, 0.5));
        ctx.globalAlpha = 1;
        glow(x + 2, 57, 6 + hum.level * 4, c, 0.18 + 0.15 * hum.level);
    }
}
/** Coolant tank: level = context %, colour = tone. ctx = env.ctx. */
export function propCoolantTank(x, y, t, ctx0, fx) {
    const top = y - 22;
    r(x - 6, y - 2, 12, 2, PAL.metalD);
    r(x - 6, y - 1, 12, 1, PAL.dark); // foot
    r(x - 5, top, 10, 20, '#0d1424');
    r(x - 4, top + 1, 8, 18, '#101a2e'); // glass
    const lv = ctx0 && ctx0.level !== null ? ctx0.level : 0;
    const col = ctx0 && ctx0.tone ? TONE_COL[ctx0.tone] : '#2a3557';
    const h = Math.round(lv * 18);
    if (h > 0) {
        const wave = Math.round(Math.sin(t * 2.2));
        r(x - 4, top + 19 - h, 8, h, hexA(col, 0.75));
        r(x - 4, top + 19 - h, 8, 1, col);
        if (h > 2)
            px(x - 3 + ((Math.floor(t * 3) + wave + 8) % 8), top + 19 - h, '#ffffff');
        if (fx && Math.random() < 0.04 + lv * 0.08)
            fx.spawn('bubble', x - 2 + Math.random() * 4, top + 18, { color: col, max: 0.4 });
        glow(x, top + 19 - h / 2, 8 + lv * 6, col, 0.12 + lv * 0.12);
    }
    for (const m of [50, 80])
        r(x + 4, top + 19 - Math.round(m * 0.18), 2, 1, m === 80 ? '#ff6b6b' : '#ffe066'); // tick marks
    r(x - 6, top - 1, 12, 2, PAL.metal);
    r(x - 6, top - 1, 12, 1, PAL.metalL); // cap
    r(x - 1, top - 4, 2, 3, PAL.metalD);
    r(x - 1, top - 4, 7, 1, PAL.metalD); // pipe into the wall
    ctx.globalAlpha = 0.25;
    r(x - 3, top + 2, 1, 14, '#ffffff');
    ctx.globalAlpha = 1; // glass glint
    if (ctx0 && ctx0.tone === 'crit')
        px(x, top - 2, Math.floor(t * 3) % 2 ? '#ff6b6b' : '#5a1020');
}
const REACTOR_COL = [[0, '#2a8fa0'], [0.4, '#3ef0ff'], [0.6, '#7ff8ff'], [0.8, '#c89bff'], [1, '#ffffff']];
/** Reactor core: brightness / pulse = effort level (null = standby). */
export function propReactor(x, y, t, re, fx) {
    const lv = re && re.level !== null ? re.level : null;
    const spin = (re && re.fast ? 2.2 : 1) * (0.8 + (lv || 0) * 2.5);
    let col = '#1d4a55';
    if (lv !== null)
        for (const [k, c] of REACTOR_COL)
            if (lv >= k - 1e-9)
                col = c;
    const pulse = lv === null ? 0 : 0.5 + 0.5 * Math.sin(t * (1.5 + lv * 4) * (re.fast ? 1.6 : 1));
    if (lv !== null) {
        glow(x, y - 13, 10 + lv * 16 + pulse * 4, lv >= 0.8 ? PAL.magenta : PAL.cyan, 0.06 + lv * 0.2);
        glow(x, y - 13, 6 + lv * 6, col === '#ffffff' ? '#ffffff' : col, 0.18 + lv * 0.25 * (0.7 + 0.3 * pulse));
    }
    r(x - 9, y - 3, 18, 3, PAL.metalD);
    r(x - 9, y - 3, 18, 1, PAL.metal);
    r(x - 8, y, 16, 1, 'rgba(0,0,0,0.35)'); // base
    r(x - 6, y - 26, 12, 3, PAL.metalD);
    r(x - 6, y - 26, 12, 1, PAL.metal); // top cap
    r(x - 1, y - 28, 2, 2, PAL.metalD);
    r(x - 5, y - 23, 10, 20, '#0a1222'); // glass
    // plasma column
    const coreW = lv === null ? 2 : 2 + Math.round(lv * 2 + pulse);
    const cx = x - Math.floor(coreW / 2);
    r(cx, y - 22, coreW, 18, hexA(col === '#ffffff' ? '#e8f6ff' : col, lv === null ? 0.5 : 0.7 + 0.3 * pulse));
    if (lv !== null && lv >= 0.6)
        r(x, y - 22, 1, 18, '#ffffff');
    // containment rings scroll up the glass
    for (let i = 0; i < 3; i++) {
        const ry = y - 4 - ((Math.floor(t * spin * 6) + i * 6) % 18);
        r(x - 5, ry, 10, 1, lv === null ? '#1a2a3a' : hexA(col === '#ffffff' ? PAL.magenta : col, 0.55));
    }
    r(x - 6, y - 23, 1, 20, PAL.metalD);
    r(x + 5, y - 23, 1, 20, PAL.metalD); // frame
    ctx.globalAlpha = 0.2;
    r(x - 4, y - 21, 1, 15, '#ffffff');
    ctx.globalAlpha = 1;
    if (lv !== null && lv >= 0.8 && fx && Math.random() < 0.12 * lv)
        fx.spawn('spark', x + (Math.random() * 6 - 3), y - 24);
    // effort pips on the base: 1..5
    const pips = lv === null ? 0 : Math.round(lv * 5);
    for (let i = 0; i < 5; i++)
        px(x - 4 + i * 2, y - 2, i < pips ? col : '#26304f');
}
function dial(x, y, w, t) {
    // 7×7 face, needle from -135° (0 %) to +135° (100 %)
    r(x - 3, y - 2, 7, 5, '#e9e4d4');
    r(x - 2, y - 3, 5, 7, '#e9e4d4');
    px(x - 3, y + 2, '#9a9a8a');
    px(x + 3, y + 2, '#9a9a8a');
    if (!w) {
        px(x, y, '#555');
        return;
    }
    const jitter = w.tone === 'crit' ? Math.sin(t * 25) * 0.05 : 0;
    const a = (-135 + 270 * w.level) * (Math.PI / 180) + jitter;
    for (let i = 1; i <= 3; i++)
        px(x + Math.round(Math.sin(a) * i), y - Math.round(Math.cos(a) * i), w.tone === 'ok' ? '#1a1a1a' : w.tone === 'warn' ? '#b07a00' : '#c0202e');
    px(x, y, PAL.red);
}
/** Power cabinet: 5h (left) / 7d (right) gauges, alarm beacon, coin jar on top. */
export function propCabinet(x, y, t, lim, cost) {
    const x0 = x - 13, top = y - 14;
    r(x0 + 1, y, 26, 1, 'rgba(0,0,0,0.35)');
    r(x0, top, 26, 14, PAL.counter);
    r(x0, top, 26, 1, '#4f5d8f');
    r(x0, y - 1, 26, 1, PAL.counterEdge);
    r(x0 + 1, top + 1, 24, 12, '#222b49');
    dial(x - 6, top + 5, lim && lim.five, t);
    dial(x + 6, top + 5, lim && lim.seven, t);
    digit(x - 7, top + 9, 5, lim && lim.five ? TONE_COL[lim.five.tone] : '#3a4670');
    digit(x + 5, top + 9, 7, lim && lim.seven ? TONE_COL[lim.seven.tone] : '#3a4670');
    // beacon (top left)
    const bx = x - 8, alarm = lim ? lim.alarm : 'none';
    r(bx - 3, top - 1, 6, 1, PAL.metalD);
    let dome = '#3a3f55';
    if (alarm === 'warn') {
        dome = PAL.amber;
        glow(bx, top - 3, 9, PAL.amber, 0.25);
    }
    if (alarm === 'crit') {
        const on = Math.floor(t * 4) % 2 === 0;
        dome = on ? '#ff3b4e' : '#a01828';
        glow(bx, top - 3, on ? 16 : 9, PAL.red, on ? 0.4 : 0.2);
        // rotating sweep
        const a = t * 5;
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = PAL.red;
        ctx.beginPath();
        ctx.moveTo(bx, top - 3);
        ctx.lineTo(bx + Math.cos(a) * 22, top - 3 + Math.sin(a) * 6 - 2);
        ctx.lineTo(bx + Math.cos(a + 0.3) * 22, top - 3 + Math.sin(a + 0.3) * 6 + 2);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
    }
    r(bx - 2, top - 4, 4, 3, dome);
    r(bx - 1, top - 5, 2, 1, dome);
    px(bx - 1, top - 4, 'rgba(255,255,255,0.6)');
    // coin jar (top right): 3 coins per row, 4 rows
    drawCoinJar(x + 7, top, cost);
}
/** Glass jar standing on y (bottom), coins = cost.coins (0..12). */
export function drawCoinJar(x, y, cost) {
    const coins = cost ? cost.coins : 0;
    r(x - 4, y - 10, 8, 10, '#0d1424');
    r(x - 3, y - 9, 6, 8, '#121c33');
    for (let i = 0; i < coins; i++) {
        const row = Math.floor(i / 3), col = i % 3;
        const cy = y - 3 - row * 2;
        r(x - 3 + col * 2, cy, 2, 2, row % 2 ? '#e8b923' : '#ffd23f');
        px(x - 3 + col * 2, cy, '#fff3a0');
    }
    if (coins)
        glow(x, y - 4, 7, '#ffd23f', 0.08 + 0.12 * (coins / 12));
    r(x - 4, y - 11, 8, 1, PAL.metal);
    r(x - 3, y - 12, 6, 1, PAL.metalL); // lid
    r(x - 5, y - 10, 1, 10, '#5a6488');
    r(x + 4, y - 10, 1, 10, '#5a6488');
    ctx.globalAlpha = 0.25;
    r(x - 3, y - 9, 1, 7, '#ffffff');
    ctx.globalAlpha = 1;
}
/** Small cleaning robot (dir = ±1). */
export function drawCleaner(x, y, t, dir, fx) {
    r(x - 5, y, 10, 1, 'rgba(0,0,0,0.35)');
    r(x - 4, y - 5, 8, 5, '#d8dde8');
    r(x - 5, y - 4, 10, 3, '#d8dde8');
    r(x - 4, y - 5, 8, 1, '#f2f5fb');
    r(x - 4, y - 3, 8, 1, PAL.cyan);
    px(x + dir * 2, y - 6, Math.floor(t * 3) % 2 ? PAL.lime : '#1f5a2a'); // status light
    // spinning brush in front
    const bx = x + dir * 5, f = Math.floor(t * 12) % 2;
    px(bx, y - 1 - f, '#ffd479');
    px(bx + dir, y - f, '#ffd479');
    px(bx, y, '#b08a3a');
    if (fx && Math.random() < 0.15)
        fx.spawn('bubble', bx, y - 2, { color: '#c9f3ff' });
}
/** Haze over the floor + slight darkening (context nearly full). */
export function drawHaze(t, haze, lampDim) {
    if (lampDim > 0) {
        ctx.fillStyle = `rgba(4,6,14,${(lampDim * 0.45).toFixed(3)})`;
        ctx.fillRect(0, 0, world.w, world.h);
    }
    if (!(haze > 0))
        return;
    const g = ctx.createLinearGradient(0, FLOOR_Y + 10, 0, world.h);
    g.addColorStop(0, 'rgba(170,184,210,0)');
    g.addColorStop(1, `rgba(170,184,210,${haze.toFixed(3)})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, FLOOR_Y, world.w, world.h - FLOOR_Y);
    const n = Math.round(world.w / 64);
    for (let i = 0; i < n; i++) {
        const bx = ((i * 97 + t * (4 + (i % 3) * 2)) % (world.w + 80)) - 40;
        const by = FLOOR_Y + 30 + ((i * 53) % Math.max(1, world.h - FLOOR_Y - 40));
        glow(bx, by, 36, '#aab8d2', haze * 0.9);
    }
}
// ---------------------------------------------------------------- furniture
export const COUNTER_Y = 66; // top of the back counter
// Clutter on the back counters, placed between the stations.
const COUNTER_CLUTTER = { 58: 'papers', 93: 'pens', 124: 'mug', 241: 'notebook', 267: 'rack', 297: 'mug', 326: 'papers' };
export function drawCounter(x0, x1, t = 0) {
    r(x0, COUNTER_Y, x1 - x0, 4, PAL.counterTop);
    r(x0, COUNTER_Y, x1 - x0, 1, '#4f5d8f');
    r(x0, COUNTER_Y + 4, x1 - x0, 12, PAL.counter);
    r(x0, COUNTER_Y + 16, x1 - x0, 2, PAL.counterEdge);
    r(x0, COUNTER_Y + 18, x1 - x0, 2, 'rgba(0,0,0,0.3)'); // shadow on the floor
    for (let x = x0 + 4; x < x1 - 6; x += 18) {
        r(x, COUNTER_Y + 7, 12, 1, PAL.counterEdge);
        r(x + 5, COUNTER_Y + 9, 2, 1, PAL.metalD);
    }
    // blinking equipment LEDs on the front panel
    for (let x = x0 + 10, i = 0; x < x1 - 4; x += 23, i++) {
        const on = Math.floor(t * (1.3 + (i % 3) * 0.7) + i) % 3 !== 0;
        px(x, COUNTER_Y + 13, on ? [PAL.lime, PAL.amber, PAL.cyan][i % 3] : '#1a2140');
    }
    for (const [cx, kind] of Object.entries(COUNTER_CLUTTER)) {
        const x = Number(cx);
        if (x < x0 + 2 || x > x1 - 4)
            continue;
        clutter(x, COUNTER_Y, kind);
    }
}
function clutter(x, top, kind) {
    if (kind === 'papers') {
        r(x - 4, top - 1, 8, 1, PAL.paper);
        r(x - 3, top - 2, 7, 1, '#dcd8c8');
        px(x - 2, top - 2, '#8a8a99');
    }
    else if (kind === 'pens') {
        r(x - 1, top - 4, 3, 4, '#3a4670');
        px(x - 1, top - 6, PAL.red);
        px(x, top - 5, PAL.cyan);
        px(x + 1, top - 6, PAL.amber);
    }
    else if (kind === 'mug') {
        r(x - 1, top - 3, 3, 3, PAL.paper);
        px(x + 2, top - 2, PAL.paper);
        px(x, top - 3, '#6b3e1f');
    }
    else if (kind === 'notebook') {
        r(x - 3, top - 1, 7, 1, '#2b4fb8');
        r(x - 3, top - 2, 7, 1, '#3d66d6');
    }
    else if (kind === 'rack') {
        r(x - 3, top - 1, 7, 1, PAL.wood);
        for (let i = 0; i < 3; i++)
            r(x - 2 + i * 2, top - 5, 1, 4, ['#ff9bd9', '#7fd6ff', '#a4f59a'][i]);
    }
}
const BENCH_CLUTTER = ['papers', 'mug', 'pens', 'notebook', 'papers', 'rack', 'mug', 'notebook'];
export function drawBench(x, y, tone = 0, idx = 0, stripe = null) {
    // y = stand line of the person behind it; table top in front of their legs
    // stripe = colour of the workflow phase that owns this bay (1 px line on the apron)
    const top = y - 6;
    r(x - 19, top + 16, 38, 2, 'rgba(0,0,0,0.3)'); // floor shadow
    r(x - 20, top, 40, 3, PAL.counterTop);
    r(x - 20, top, 40, 1, '#4f5d8f');
    r(x - 20, top + 3, 40, 7, tone ? '#26304f' : PAL.counter);
    r(x - 20, top + 10, 40, 1, PAL.counterEdge);
    r(x - 18, top + 11, 2, 5, PAL.metalD);
    r(x + 16, top + 11, 2, 5, PAL.metalD);
    r(x - 6, top + 5, 12, 2, PAL.counterEdge);
    px(x, top + 6, PAL.metal);
    if (stripe)
        r(x - 19, top + 8, 38, 1, stripe);
    clutter(x + 14, top, BENCH_CLUTTER[idx % BENCH_CLUTTER.length]);
}
export function drawDesk(x, y, t, active, fx) {
    // central chemistry lab bench of the lab head (replaces the old computer console)
    const top = y - 6;
    r(x - 30, top, 60, 3, '#2f3d36'); // dark epoxy worktop
    r(x - 30, top, 60, 1, '#4c6358');
    r(x - 30, top + 3, 60, 10, '#26302c');
    r(x - 30, top + 13, 60, 1, PAL.counterEdge);
    for (let i = 0; i < 3; i++) {
        r(x - 26 + i * 19, top + 5, 15, 6, '#1d2522');
        r(x - 20 + i * 19, top + 7, 3, 1, PAL.metal);
    } // drawers
    // test-tube rack (left)
    r(x - 28, top - 2, 14, 2, PAL.wood);
    const tubeCols = [PAL.magenta, PAL.cyan, PAL.lime, PAL.amber, PAL.violet];
    for (let i = 0; i < 5; i++) {
        const lv = active ? 2 + Math.round((Math.sin(t * 3 + i) + 1) * 1.5) : 3;
        r(x - 27 + i * 3, top - 9, 2, 7, '#a9c4dd');
        r(x - 27 + i * 3, top - 2 - lv, 2, lv, tubeCols[i]);
    }
    // beaker (centre-left) with shifting colour while mixing
    const hue = active ? [PAL.cyan, PAL.lime, PAL.magenta, PAL.amber][Math.floor(t * 1.5) % 4] : PAL.cyan;
    r(x - 11, top - 9, 7, 9, '#a9c4dd');
    r(x - 10, top - 5, 5, 4, hue);
    r(x - 12, top - 9, 1, 1, '#a9c4dd');
    // Bunsen burner + Erlenmeyer flask on a tripod (right)
    r(x + 8, top - 2, 6, 2, PAL.metalD);
    r(x + 10, top - 6, 2, 4, PAL.metal);
    if (active) {
        const f = Math.floor(t * 12) % 2;
        r(x + 10, top - 8 - f, 2, 2 + f, '#5fa8ff');
        px(x + 10, top - 9 - f, PAL.amber);
        glow(x + 11, top - 9, 9, '#5fa8ff', 0.35);
    }
    r(x + 6, top - 10, 10, 1, PAL.metalD);
    r(x + 6, top - 10, 1, 8, PAL.metalD);
    r(x + 15, top - 10, 1, 8, PAL.metalD);
    const fl = active ? PAL.lime : '#4f9a5a';
    r(x + 10, top - 17, 2, 3, '#a9c4dd');
    [[-1, 4], [-2, 6], [-3, 8], [-3, 8]].forEach(([dx, w], i) => r(x + 11 + dx, top - 14 + i, w, 1, i ? fl : '#a9c4dd'));
    // round flask (far right)
    r(x + 20, top - 7, 6, 6, '#a9c4dd');
    r(x + 21, top - 5, 4, 3, active ? PAL.magenta : '#8a3d7a');
    r(x + 22, top - 10, 2, 3, '#a9c4dd');
    if (active) {
        glow(x - 7, top - 5, 10, hue, 0.3);
        if (fx && Math.random() < 0.3)
            fx.spawn('bubble', x - 8 + Math.random() * 3, top - 9, { color: hue });
        if (fx && Math.random() < 0.2)
            fx.spawn('bubble', x + 11, top - 17, { color: fl });
        if (fx && Math.random() < 0.06)
            fx.spawn('steam', x + 23, top - 11, {});
    }
}
/** Small periodic-table poster on the back wall. */
export function drawPoster(x, y) {
    r(x - 1, y - 1, 24, 18, PAL.trim);
    r(x, y, 22, 16, '#e9e4d4');
    const cols = ['#ff9f80', '#ffd479', '#a4f59a', '#7fd6ff', '#b7a3ff', '#ff9bd9'];
    for (let row = 0; row < 4; row++)
        for (let c = 0; c < 9; c++) {
            if (row === 0 && c > 0 && c < 8)
                continue;
            if (row === 1 && c > 1 && c < 6)
                continue;
            r(x + 2 + c * 2, y + 3 + row * 3, 1, 2, cols[(c + row) % cols.length]);
        }
    r(x + 2, y + 1, 10, 1, '#555');
}
// ---------------------------------------------------------------- props
// (x, y) = centre of the surface the prop stands on
export function propMicroscope(x, y, t, active) {
    r(x - 4, y - 2, 9, 2, PAL.metalD);
    r(x + 2, y - 10, 2, 8, PAL.metal);
    r(x - 3, y - 5, 7, 1, PAL.metalD);
    r(x - 1, y - 13, 3, 5, PAL.metalL);
    r(x - 1, y - 14, 3, 1, PAL.dark);
    r(x - 1, y - 8, 3, 2, PAL.metal);
    const on = active && Math.floor(t * 4) % 2 === 0;
    px(x, y - 6, on ? PAL.cyan : PAL.metalD);
    if (active)
        glow(x, y - 5, 6, PAL.cyan, 0.35);
}
export function propComputer(x, y, t, active) {
    r(x - 7, y - 11, 14, 9, PAL.dark);
    r(x - 6, y - 10, 12, 7, active ? '#0b2a33' : '#101828');
    if (active)
        for (let i = 0; i < 3; i++) {
            const w = 3 + ((Math.floor(t * 10) + i * 4) % 8);
            r(x - 5, y - 9 + i * 2, w, 1, i === 2 ? PAL.lime : PAL.cyan);
        }
    r(x - 8, y - 2, 16, 2, PAL.metal);
    r(x - 8, y - 1, 16, 1, PAL.metalD);
    if (active)
        glow(x, y - 7, 9, PAL.cyan, 0.25);
}
export function propFlask(x, y, t, active, fx) {
    const liquid = PAL.lime;
    r(x - 1, y - 14, 3, 4, '#a9c4dd');
    r(x - 2, y - 15, 5, 1, PAL.metalL);
    const rows = [[-2, 3], [-3, 5], [-4, 7], [-4, 7], [-5, 9], [-5, 9]];
    rows.forEach(([dx, w], i) => r(x + dx, y - 10 + i, w, 1, i < 1 ? '#a9c4dd' : liquid));
    r(x - 5, y - 4, 9, 1, '#a9c4dd');
    if (active) {
        // burner
        r(x - 2, y - 3, 5, 3, PAL.metalD);
        const f = Math.floor(t * 12) % 2;
        r(x - 1, y - 4 - f, 3, 1, PAL.amber);
        glow(x, y - 8, 10, liquid, 0.3);
        if (fx && Math.random() < 0.25)
            fx.spawn('bubble', x + (Math.random() * 6 - 3), y - 10, { color: liquid });
    }
    else
        r(x - 3, y - 3, 7, 3, PAL.metalD);
}
export function propCentrifuge(x, y, t, active, result, now, fx) {
    r(x - 7, y - 8, 14, 8, PAL.metalD);
    r(x - 6, y - 7, 12, 6, PAL.metal);
    r(x - 5, y - 11, 10, 3, PAL.metalL);
    const spin = active ? t * 18 : 0;
    for (let i = 0; i < 4; i++) {
        const a = spin + (i * Math.PI) / 2;
        px(x + Math.round(Math.cos(a) * 3), y - 4 + Math.round(Math.sin(a) * 2), PAL.dark);
    }
    let light = '#3a2a10';
    const age = result ? now - result.at : Infinity;
    if (result && age < 3500) {
        if (result.ok) {
            light = PAL.lime;
            glow(x + 5, y - 10, 10, PAL.lime, 0.4);
        }
        else {
            light = PAL.red;
            if (fx && Math.random() < 0.5)
                fx.spawn('smoke', x + (Math.random() * 8 - 4), y - 10, { dark: true });
        }
    }
    else if (active)
        light = Math.floor(t * 6) % 2 ? PAL.amber : '#6a4a10';
    r(x + 4, y - 12, 2, 1, light);
    if (active) {
        r(x - 8 + (Math.floor(t * 30) % 2), y - 8, 1, 8, PAL.metalD);
    }
}
export function propAntenna(x, y, t, active) {
    r(x - 1, y - 8, 2, 8, PAL.metalD);
    // dish
    r(x - 5, y - 13, 10, 2, PAL.metalL);
    r(x - 4, y - 11, 8, 2, PAL.metal);
    r(x - 3, y - 15, 6, 2, PAL.metal);
    r(x, y - 18, 1, 4, PAL.metalL);
    px(x, y - 19, PAL.red);
    if (active) {
        for (let i = 0; i < 3; i++) {
            const p = ((t * 1.4 + i / 3) % 1);
            const rad = 3 + p * 12;
            ctx.strokeStyle = hexA(PAL.cyan, 1 - p);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(x + 0.5, y - 19, rad, Math.PI * 1.15, Math.PI * 1.85);
            ctx.stroke();
        }
    }
}
export function propRocket(x, y, t, active, result, now, fx) {
    r(x - 6, y - 2, 12, 2, PAL.metalD); // pad
    const age = result && result.station === 'rocket' ? now - result.at : Infinity;
    let ry = 0;
    let tilt = 0;
    if (age < 3500 && result.ok)
        ry = Math.min(200, (age / 1000) ** 2 * 45);
    else if (age < 3500 && !result.ok)
        tilt = 2;
    else if (active)
        ry = (Math.floor(t * 20) % 2) * 0.5;
    const bx = x - 2 + tilt, by = y - 14 - ry;
    if (by < -30)
        return;
    r(bx, by + 2, 4, 9, PAL.coat);
    r(bx + 1, by, 2, 2, PAL.red);
    r(bx, by + 1, 4, 1, PAL.red);
    px(bx + 1, by + 4, PAL.cyan);
    px(bx + 2, by + 4, PAL.cyan);
    r(bx - 1, by + 9, 1, 3, PAL.red);
    r(bx + 4, by + 9, 1, 3, PAL.red);
    if (age < 3500 && result.ok) {
        const f = Math.floor(t * 20) % 2;
        r(bx + 1, by + 11, 2, 2 + f * 2, PAL.amber);
        px(bx + 1, by + 13 + f, PAL.red);
        glow(bx + 2, by + 13, 10, PAL.amber, 0.45);
        if (fx) {
            fx.spawn('spark', bx + 2, by + 13);
            if (Math.random() < 0.5)
                fx.spawn('smoke', bx + 2, by + 14, {});
        }
    }
    else if (age < 3500 && fx && Math.random() < 0.4)
        fx.spawn('smoke', bx + 2, by + 8, { dark: true });
    else if (active && fx && Math.random() < 0.15)
        fx.spawn('steam', bx + 2, by + 12, {});
}
// Pneumatic document tube (MCP tools). (x, y) = centre of the surface, h = tube height.
// active: a document capsule is loaded and whooshes up; result ok: a capsule drops back
// down with a green light; result failed: the capsule is stuck half-way, red light.
export function propTube(x, y, t, active, res, now, fx, h = 26, mail = null) {
    const top = y - 8 - h;
    // tube (glass) + rings
    r(x - 3, top, 6, h, hexA(PAL.cyan, 0.12));
    r(x - 3, top, 1, h, hexA(PAL.cyan, 0.55));
    r(x + 2, top, 1, h, hexA(PAL.cyan, 0.35));
    for (let yy = top + 6; yy < y - 9; yy += 10)
        r(x - 4, yy, 8, 1, PAL.metalD);
    r(x - 4, top, 8, 2, PAL.metal);
    // receiver box
    r(x - 6, y - 9, 12, 9, PAL.metalD);
    r(x - 5, y - 8, 10, 7, PAL.metal);
    r(x - 4, y - 5, 8, 3, PAL.dark);
    const age = res && res.station === 'tube' ? now - res.at : Infinity;
    const capsule = (cy, doc = false) => {
        r(x - 1, cy - 5, 3, 5, '#d9a441');
        r(x - 1, cy - 5, 3, 1, '#8a6420');
        r(x - 1, cy - 1, 3, 1, '#8a6420');
        if (doc)
            px(x, cy - 6, PAL.paper);
    };
    let light = '#4a3a12';
    if (mail) {
        drawMailCapsule(x, y, t, top, mail, fx);
        return;
    }
    if (age < 2600 && res.ok) {
        // reply arrives: capsule falls and bounces into the receiver
        const p = Math.min(1, age / 600);
        const cy = top + 6 + (y - 3 - (top + 6)) * p * p;
        capsule(cy - (p === 1 ? Math.abs(Math.sin(age / 90)) * Math.max(0, 2 - age / 400) : 0));
        light = PAL.lime;
        glow(x + 4, y - 7, 8, PAL.lime, 0.4);
    }
    else if (age < 2600) {
        // stuck half-way
        const shake = Math.floor(t * 20) % 2;
        capsule(top + h / 2 + shake);
        light = Math.floor(t * 6) % 2 ? PAL.red : '#5a1020';
        glow(x, top + h / 2, 8, PAL.red, 0.35);
        if (fx && Math.random() < 0.15)
            fx.spawn('smoke', x, top + h / 2 - 3, { dark: true });
    }
    else if (active) {
        const p = (t / 1.2) % 1;
        if (p < 0.35)
            capsule(y - 3 + Math.round((0.35 - p) * 4), true);
        else {
            const q = (p - 0.35) / 0.65;
            const cy = y - 3 - (y - 3 - top) * q * q;
            capsule(cy, true);
            for (let i = 1; i <= 3; i++)
                r(x - 1, cy + i * 3, 3, 1, hexA(PAL.cyan, 0.5 - i * 0.12));
        }
        light = Math.floor(t * 5) % 2 ? PAL.amber : '#6a4a10';
        glow(x, top + 4, 8, PAL.cyan, 0.25);
    }
    else
        capsule(y - 3);
    r(x + 3, y - 8, 2, 1, light);
}
// A message from the owner arriving through the tube: a bigger capsule with a source icon.
// mail = { age (ms since it arrived), source: 'telegram' | 'terminal' | 'channel', opened }
function drawMailCapsule(x, y, t, top, mail, fx) {
    const big = (cy) => {
        r(x - 2, cy - 7, 5, 7, '#e3b04b');
        r(x - 2, cy - 7, 5, 1, '#8a6420');
        r(x - 2, cy - 1, 5, 1, '#8a6420');
        sourceIcon(x - 1, cy - 5, mail.source);
    };
    let light;
    if (mail.age < 900) {
        const p = mail.age / 900;
        big(top + 8 + (y - 2 - (top + 8)) * p * p);
        for (let i = 1; i <= 3; i++)
            r(x - 1, top + 8 + (y - 2 - (top + 8)) * p * p - 7 - i * 3, 3, 1, hexA(PAL.cyan, 0.5 - i * 0.12));
        light = PAL.cyan;
    }
    else if (!mail.opened) {
        big(y - 2 - (mail.age < 1300 ? Math.round(Math.abs(Math.sin(mail.age / 70)) * 2) : 0));
        light = Math.floor(t * 4) % 2 ? PAL.cyan : '#0e3a44';
        if (mail.age < 1600) {
            glow(x, y - 6, 14, PAL.cyan, 0.45);
            if (fx && Math.random() < 0.4)
                fx.spawn('spark', x + (Math.random() * 8 - 4), y - 10);
        }
    }
    else {
        // opened: two empty halves in the tray
        r(x - 4, y - 3, 3, 2, '#e3b04b');
        r(x + 2, y - 3, 3, 2, '#e3b04b');
        light = PAL.lime;
    }
    r(x + 3, y - 8, 2, 1, light);
}
/** 3x3 source icon: Telegram paper plane, terminal prompt, or a generic channel dot. */
export function sourceIcon(x, y, source) {
    if (source === 'telegram') {
        px(x, y + 1, '#5fc8ff');
        px(x + 1, y + 1, '#ffffff');
        px(x + 2, y, '#ffffff');
        px(x + 2, y + 1, '#5fc8ff');
        px(x + 1, y + 2, '#5fc8ff');
    }
    else if (source === 'terminal') {
        r(x, y, 3, 3, PAL.dark);
        px(x, y, PAL.lime);
        px(x + 1, y + 1, PAL.lime);
        px(x, y + 2, PAL.lime);
    }
    else {
        r(x, y, 3, 3, PAL.violet);
        px(x + 1, y + 1, '#ffffff');
    }
}
function line(x0, y0, x1, y1, c, w = 1) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++)
        r(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, w, w, c);
}
export function propCoffeeMachine(x, y, t, active, fx) {
    r(x - 6, y - 16, 12, 16, '#3b2c2c');
    r(x - 5, y - 15, 10, 4, '#1a1414');
    px(x - 3, y - 13, PAL.red);
    px(x + 2, y - 13, PAL.lime);
    r(x - 2, y - 8, 4, 2, PAL.metalD);
    r(x - 2, y - 4, 4, 4, PAL.paper);
    if (active && fx && Math.random() < 0.1)
        fx.spawn('steam', x, y - 6, {});
}
export function propRecycleBin(x, y, t, active, fx) {
    r(x - 6, y - 12, 12, 12, '#1d4a35');
    r(x - 7, y - 13, 14, 2, '#2a6a4a');
    // arrows
    const a = active ? t * 4 : 0;
    for (let i = 0; i < 3; i++) {
        const an = a + (i * Math.PI * 2) / 3;
        r(x + Math.round(Math.cos(an) * 3) - 1, y - 7 + Math.round(Math.sin(an) * 3) - 1, 2, 2, PAL.lime);
    }
    if (active) {
        glow(x, y - 7, 10, PAL.lime, 0.25);
        if (fx && Math.random() < 0.2)
            fx.spawn('paper', x - 20 + Math.random() * 10, y - 4, { tx: x });
    }
}
export function propMug(x, y, fx) {
    r(x, y, 3, 3, PAL.paper);
    px(x + 3, y + 1, PAL.paper);
    if (fx && Math.random() < 0.04)
        fx.spawn('steam', x + 1, y - 1, {});
}
// Coffee corner: rug + sofa (drawn behind the sitters) and a low table (drawn in front).
export function drawLoungeBack(x, y, t) {
    // rug
    r(x - 30, y - 6, 60, 18, '#2a1d3d');
    r(x - 28, y - 4, 56, 14, '#33244b');
    for (let i = 0; i < 6; i++)
        px(x - 24 + i * 10, y + 4, hexA(PAL.magenta, 0.5));
    glow(x, y - 10, 34, PAL.amber, 0.08);
    // sofa backrest + cushions + arms
    r(x - 24, y - 20, 48, 11, '#5b2f73');
    r(x - 24, y - 20, 48, 2, '#7a4597');
    for (let i = 0; i < 3; i++)
        r(x - 22 + i * 15, y - 18, 13, 8, '#663683');
    r(x - 24, y - 9, 48, 4, '#7a4597');
    r(x - 24, y - 5, 48, 3, '#40204f');
    r(x - 28, y - 14, 5, 12, '#4d2763');
    r(x + 23, y - 14, 5, 12, '#4d2763');
    r(x - 28, y - 14, 5, 2, '#7a4597');
    r(x + 23, y - 14, 5, 2, '#7a4597');
    // small neon cup sign on the backrest
    const on = 0.7 + 0.3 * Math.sin(t * 3);
    ctx.globalAlpha = on;
    r(x - 3, y - 26, 6, 4, PAL.amber);
    r(x + 3, y - 25, 1, 2, PAL.amber);
    r(x - 2, y - 28, 1, 1, PAL.amber);
    r(x + 1, y - 29, 1, 1, PAL.amber);
    ctx.globalAlpha = 1;
    glow(x, y - 25, 10, PAL.amber, 0.25);
}
export function drawLoungeFront(x, y, t, fx) {
    r(x - 10, y + 4, 20, 3, PAL.wood);
    r(x - 9, y + 7, 2, 3, PAL.woodD);
    r(x + 7, y + 7, 2, 3, PAL.woodD);
    r(x - 6, y + 1, 3, 3, PAL.paper);
    r(x + 3, y + 1, 3, 3, PAL.paper);
    px(x + 6, y + 2, PAL.paper);
    if (fx && Math.random() < 0.05)
        fx.spawn('steam', x - 5, y, {});
    // plant
    r(x + 30, y - 4, 6, 6, PAL.woodD);
    for (let i = 0; i < 5; i++)
        r(x + 29 + i * 2, y - 10 + (i % 2) * 2, 2, 6 - (i % 2) * 2, i % 2 ? '#3f9b4c' : '#5cc56a');
}
export function propPortal(x, y, t) {
    for (let i = 0; i < 6; i++) {
        const a = t * 4 + i;
        px(x + Math.round(Math.cos(a) * 6), y + Math.round(Math.sin(a) * 9), i % 2 ? PAL.magenta : PAL.violet);
    }
    glow(x, y, 14, PAL.magenta, 0.3);
}
// Server rack against the west wall: a tiny btop screen on top (CPU history) and one rack unit
// per process the crew started (lit in the agent's / phase's colour, blinking with its CPU).
// (x, y) = left edge, floor line. info: { on, cpu, hist: [0..100], units: [{ color, level }], io }
export const RACK = { x: 3, y: 150, w: 16, h: 44 };
export function propServerRack(x, y, t, info) {
    const { w, h } = RACK;
    const top = y - h;
    r(x + 1, y, w, 2, 'rgba(0,0,0,0.35)'); // shadow
    r(x, top, w, h, '#1a2140');
    r(x, top, w, 1, '#3a4670');
    r(x, top, 1, h, '#2b3557');
    r(x + w - 1, top, 1, h, '#0c1120');
    // btop screen
    const sx = x + 2, sy = top + 2, sw = w - 4, sh = 9;
    r(sx - 1, sy - 1, sw + 2, sh + 2, '#0b0f1c');
    r(sx, sy, sw, sh, info.on ? '#03140c' : '#05070d');
    if (info.on) {
        const hist = info.hist.slice(-sw);
        hist.forEach((v, i) => {
            const hh = Math.max(1, Math.round((Math.min(100, v) / 100) * (sh - 1)));
            const col = v > 75 ? PAL.red : v > 45 ? PAL.amber : PAL.lime;
            r(sx + sw - hist.length + i, sy + sh - hh, 1, hh, hexA(col, 0.35)); // dim fill
            px(sx + sw - hist.length + i, sy + sh - hh, col); // bright trace
        });
        if (Math.floor(t * 2) % 2)
            px(sx + sw - 1, sy, PAL.cyan);
    }
    // rack units
    const units = info.units || [];
    for (let i = 0; i < 6; i++) {
        const uy = top + 14 + i * 5;
        r(x + 2, uy, w - 4, 4, '#232d4d');
        r(x + 2, uy, w - 4, 1, '#2d3960');
        for (let k = 0; k < 3; k++)
            px(x + 7 + k * 2, uy + 2, '#141a30'); // vents
        const u = units[i];
        if (u) {
            const blink = Math.sin(t * (4 + u.level * 18) + i * 1.7) > -0.2;
            r(x + 3, uy + 1, 2, 2, blink ? u.color : hexA(u.color, 0.35));
            const bars = Math.max(1, Math.round(u.level * 3));
            for (let k = 0; k < bars; k++)
                px(x + 7 + k * 2, uy + 2, u.color);
            glow(x + 4, uy + 2, 6, u.color, 0.18 + 0.2 * u.level);
        }
        else if (info.on) {
            const io = Math.sin(t * 9 + i * 2.3) > 0.6 - info.io ? PAL.lime : '#1f5a2a';
            px(x + 3, uy + 2, io);
        }
    }
    // power / load LEDs at the bottom
    const ly = y - 4;
    px(x + 3, ly, info.on ? PAL.lime : '#1f5a2a');
    const load = info.on ? Math.round((Math.min(100, info.cpu) / 100) * 4) : 0;
    for (let k = 0; k < 4; k++)
        px(x + 6 + k * 2, ly, k < load ? (k >= 3 ? PAL.red : k >= 2 ? PAL.amber : PAL.lime) : '#141a30');
}
export const PROPS = {
    microscope: (x, y, t, a) => propMicroscope(x, y, t, a),
    computer: (x, y, t, a) => propComputer(x, y, t, a),
    flask: (x, y, t, a, res, now, fx) => propFlask(x, y, t, a, fx),
    centrifuge: (x, y, t, a, res, now, fx) => propCentrifuge(x, y, t, a, res && res.station === 'centrifuge' ? res : null, now, fx),
    antenna: (x, y, t, a) => propAntenna(x, y, t, a),
    rocket: (x, y, t, a, res, now, fx) => propRocket(x, y, t, a, res, now, fx),
    tube: (x, y, t, a, res, now, fx, h, mail) => propTube(x, y, t, a, res, now, fx, h, mail),
};
// ---------------------------------------------------------------- people
// (x, y) = feet centre.
// pose: stand | walk | work | raise | sip | sit | sweep | point | read
// hairStyle: short | spiky | bob | pony | bun | curly | silver (the lab head's thick silver hair)
// goggles: 'eyes' (worn) | 'up' (pushed up on the hair) | null
// hat: 'wizard' (pointed hat with a star band) | 'hood' | null · visor: a holo visor over the eyes (sub-agents)
export const HAIR_STYLES = ['short', 'spiky', 'bob', 'pony', 'bun', 'curly'];
const SILVER = { base: '#cfd5e2', light: '#f2f5fb', dark: '#9aa3ba', deep: '#7c859e' };
export function drawPerson(x, y, o) {
    const { t = 0, facing = 'front', coat = PAL.coat, skin = SKINS[0], hair = HAIRS[0], head = false, alpha = 1, phase = 0, clipboard = false } = o;
    let { pose = 'stand' } = o;
    const hairStyle = o.hairStyle || (head ? 'silver' : 'short');
    const goggles = o.goggles === undefined ? (head ? 'eyes' : null) : o.goggles;
    x = Math.round(x);
    y = Math.round(y);
    ctx.globalAlpha = alpha;
    let uy = 0; // upper-body offset (walk bob / breathing)
    if (pose === 'sit') {
        r(x - 3, y - 5, 2, 4, PAL.pants);
        r(x + 1, y - 5, 2, 4, PAL.pants);
        r(x - 4, y - 1, 3, 1, PAL.shoe);
        r(x + 1, y - 1, 3, 1, PAL.shoe);
        r(x - 4, y - 8, 9, 3, PAL.pants);
        y -= 4;
        pose = 'sip';
    }
    else {
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(x - 5, y - 1, 11, 2);
        let lh = 5, rh = 5;
        if (pose === 'walk') {
            // 4-frame walk cycle: contact, passing (body up), other contact, passing
            const f = Math.floor(((phase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / (Math.PI / 2));
            if (f === 0)
                rh = 4;
            else if (f === 2)
                lh = 4;
            else
                uy = -1;
        }
        r(x - 3, y - 6, 2, lh, PAL.pants);
        r(x + 1, y - 6, 2, rh, PAL.pants);
        r(x - 3, y - 6 + lh, 3, 1, PAL.shoe);
        r(x + 1, y - 6 + rh, 3, 1, PAL.shoe);
    }
    if (pose !== 'walk')
        uy = Math.sin(t * 2.1 + phase) > 0.75 ? -1 : 0; // breathing
    const Y = y + uy;
    // coat: body, hem, side shading, lapels, pockets, badge
    const coatS = shade(coat);
    r(x - 4, Y - 14, 9, 9, coat);
    r(x - 4, Y - 6, 3, 1 - uy, coat);
    r(x + 2, Y - 6, 3, 1 - uy, coat);
    r(x - 4, Y - 14, 1, 9, coatS);
    r(x + 4, Y - 14, 1, 9, coatS);
    if (facing === 'front') {
        r(x, Y - 13, 1, 8, coatS);
        r(x - 1, Y - 14, 3, 2, head ? '#35507e' : PAL.pants);
        px(x - 1, Y - 13, coatS);
        px(x + 1, Y - 13, coatS); // lapels
        if (head)
            px(x, Y - 12, PAL.red);
        r(x - 3, Y - 8, 2, 1, coatS);
        r(x + 2, Y - 8, 2, 1, coatS); // lower pockets
        r(x - 3, Y - 11, 2, 1, coatS);
        px(x - 3, Y - 12, head ? PAL.cyan : PAL.red); // breast pocket + pen
        r(x + 2, Y - 12, 2, 2, '#f4f1e6');
        px(x + 2, Y - 13, head ? PAL.cyan : PAL.amber); // ID badge
    }
    else {
        r(x - 3, Y - 13, 7, 1, coatS); // back seam / collar
    }
    // arms
    const swing = pose === 'walk' ? (Math.floor(phase / (Math.PI / 2)) % 4 === 0 ? 1 : Math.floor(phase / (Math.PI / 2)) % 4 === 2 ? -1 : 0) : 0;
    if (pose === 'raise') {
        r(x - 6, Y - 13, 2, 6, coatS);
        r(x - 6, Y - 7, 2, 1, skin);
        r(x + 5, Y - 21, 2, 8, coatS);
        r(x + 5, Y - 23, 2, 2, skin);
        px(x + 7, Y - 23, skin);
    }
    else if (pose === 'sip') {
        r(x - 6, Y - 13, 2, 6, coatS);
        r(x - 6, Y - 7, 2, 1, skin);
        r(x + 4, Y - 13, 2, 3, coatS);
        r(x + 2, Y - 15, 3, 2, coatS);
        r(x + 1, Y - 16, 2, 1, skin);
        r(x + 1, Y - 18, 3, 3, PAL.paper);
        px(x + 4, Y - 17, PAL.paper);
        px(x + 2, Y - 18, '#6b3e1f');
    }
    else if (pose === 'work') {
        // typing / handling: hands alternate quickly, fingers flicker
        const a = Math.floor(t * 12 + phase * 3) % 2;
        r(x - 6, Y - 13, 2, 4, coatS);
        r(x - 5, Y - 9 + a, 2, 2, skin);
        px(x - 5 + a, Y - 7 + a, shade(skin));
        r(x + 5, Y - 13, 2, 4, coatS);
        r(x + 4, Y - 9 + (1 - a), 2, 2, skin);
        px(x + 5 - a, Y - 7 + (1 - a), shade(skin));
    }
    else if (pose === 'sweep') {
        const s = Math.round(Math.sin(t * 8) * 2);
        r(x - 6, Y - 13, 2, 5, coatS);
        r(x + 5, Y - 13, 2, 5, coatS);
        line(x + 6, Y - 10, x + 8 + s, y, PAL.wood, 1);
        r(x + 6 + s, y - 1, 5, 2, PAL.amber);
    }
    else if (pose === 'read') {
        r(x - 6, Y - 13, 2, 4, coatS);
        r(x + 5, Y - 13, 2, 4, coatS);
        r(x - 5, Y - 11, 11, 6, PAL.paper);
        r(x - 6, Y - 11, 1, 6, '#c9b98a');
        r(x + 6, Y - 11, 1, 6, '#c9b98a');
        for (let i = 0; i < 3; i++)
            r(x - 3, Y - 10 + i * 2, 4 + ((i * 3) % 4), 1, '#8a8a99');
        r(x - 5, Y - 9, 1, 2, skin);
        r(x + 5, Y - 9, 1, 2, skin);
    }
    else if (pose === 'point') {
        r(x - 6, Y - 13, 2, 6, coatS);
        r(x - 6, Y - 7, 2, 1, skin);
        r(x + 5, Y - 13, 4, 2, coatS);
        r(x + 9, Y - 13, 2, 2, skin);
    }
    else {
        r(x - 6, Y - 13 + swing, 2, 6, coatS);
        r(x - 6, Y - 7 + swing, 2, 1, skin);
        r(x + 5, Y - 13 - swing, 2, 6, coatS);
        r(x + 5, Y - 7 - swing, 2, 1, skin);
    }
    if ((head || clipboard) && (pose === 'stand' || pose === 'walk' || pose === 'point')) {
        r(x - 8, Y - 12 + swing, 4, 5, PAL.wood);
        r(x - 7, Y - 11 + swing, 2, 3, PAL.paper);
        px(x - 7, Y - 13 + swing, PAL.metal);
    }
    // head
    r(x - 3, Y - 21, 7, 7, skin);
    px(x - 3, Y - 14, shade(skin));
    px(x + 3, Y - 14, shade(skin)); // jaw shading
    if (facing === 'front') {
        const blink = (t * 1.3 + phase) % 7 < 0.12;
        if (goggles !== 'eyes') {
            if (!blink) {
                px(x - 1, Y - 18, PAL.dark);
                px(x + 2, Y - 18, PAL.dark);
            }
            else {
                px(x - 1, Y - 18, shade(skin));
                px(x + 2, Y - 18, shade(skin));
            }
        }
        px(x, Y - 16, shade(skin));
        r(x, Y - 15, 2, 1, '#a35a4a'); // mouth
        drawHair(x, Y, hair, hairStyle, 'front');
        if (o.visor)
            drawVisor(x, Y - 19, t, o.visor);
        else if (goggles === 'eyes')
            drawGoggles(x, Y - 19, blink, t);
        else if (goggles === 'up' && !o.hat)
            drawGoggles(x, Y - 23, true, t, true);
    }
    else {
        drawHair(x, Y, hair, hairStyle, 'back');
        if (o.visor)
            r(x - 4, Y - 18, 9, 1, '#2a2f3d');
        else if (goggles && !o.hat) {
            r(x - 4, Y - (goggles === 'up' ? 22 : 18), 9, 1, '#2a2f3d');
        } // strap around the back
    }
    if (o.hat)
        drawHat(x, Y, o.hat, o.hatColor || '#5a3e8a', t, facing);
    ctx.globalAlpha = 1;
}
/** Holo visor (sub-agents): a band of light across the eyes with a scan glint. */
function drawVisor(x, gy, t, color) {
    const c = typeof color === 'string' ? color : '#3ef0ff';
    r(x - 4, gy, 9, 2, '#1d2433');
    r(x - 3, gy, 7, 1, hexA(c, 0.85));
    r(x - 3, gy + 1, 7, 1, hexA(c, 0.45));
    px(x - 3 + (Math.floor(t * 4) % 7), gy, '#ffffff');
}
/** Pointed wizard hat with a glowing star band, or a hood (the head: lab coat + magic). */
function drawHat(x, Y, kind, color, t, facing) {
    const d = shade(color);
    if (kind === 'hood') {
        r(x - 4, Y - 24, 9, 3, color);
        r(x - 5, Y - 22, 2, 8, color);
        r(x + 4, Y - 22, 2, 8, color);
        r(x - 3, Y - 25, 7, 1, d);
        px(x + 1, Y - 26, d);
        return;
    }
    // brim, cone (leaning back a little), band with a twinkling star
    r(x - 6, Y - 22, 13, 1, d);
    r(x - 5, Y - 23, 11, 1, color);
    for (let i = 0; i < 8; i++) {
        const w = Math.max(1, 7 - i);
        r(x - 3 + Math.floor(i / 3), Y - 24 - i, w, 1, i % 3 === 2 ? d : color);
    }
    r(x - 4, Y - 24, 9, 1, '#ffc247');
    if (facing !== 'back')
        px(x, Y - 27, Math.floor(t * 3) % 2 ? '#ffffff' : '#ffe066');
    px(x + 1, Y - 32, '#ffe066');
}
function drawGoggles(x, gy, eyesClosed, t, up = false) {
    // wrap-around chemical safety goggles: dark frame, clear cyan lens, strap to the sides
    r(x - 5, gy + 1, 1, 1, '#2a2f3d');
    r(x + 5, gy + 1, 1, 1, '#2a2f3d');
    r(x - 4, gy, 9, 3, '#2f3a4f');
    r(x - 3, gy + (up ? 0 : 0), 7, 2, up ? 'rgba(150,235,255,0.75)' : 'rgba(150,235,255,0.55)');
    if (!up) {
        if (!eyesClosed) {
            px(x - 1, gy + 1, PAL.dark);
            px(x + 2, gy + 1, PAL.dark);
        }
        px(x, gy + 2, '#2f3a4f');
    }
    px(x - 3 + (Math.floor(t * 0.5) % 6), gy, 'rgba(255,255,255,0.9)'); // moving glint
}
function drawHair(x, Y, hair, style, side) {
    if (style === 'silver') {
        const S = SILVER;
        // thick, voluminous silver hair
        r(x - 2, Y - 26, 5, 1, S.base);
        r(x - 4, Y - 25, 9, 1, S.base);
        r(x - 5, Y - 24, 11, 3, S.base);
        r(x - 5, Y - 21, 2, side === 'back' ? 7 : 4, S.dark);
        r(x + 4, Y - 21, 2, side === 'back' ? 7 : 4, S.dark);
        if (side === 'back')
            r(x - 3, Y - 21, 7, 6, S.base);
        else {
            r(x - 3, Y - 21, 3, 1, S.base);
            r(x + 1, Y - 21, 2, 1, S.base);
            px(x - 3, Y - 20, S.dark);
        } // fringe
        r(x - 3, Y - 25, 3, 1, S.light);
        px(x + 2, Y - 24, S.light);
        px(x - 4, Y - 23, S.light);
        px(x + 4, Y - 23, S.deep);
        px(x - 1, Y - 22, S.deep);
        return;
    }
    const d = shade(hair);
    if (side === 'back') {
        r(x - 3, Y - 22, 7, 6, hair);
        if (style === 'pony')
            r(x, Y - 16, 1, 4, hair);
        if (style === 'bun')
            r(x - 1, Y - 24, 3, 2, hair);
        if (style === 'bob' || style === 'curly') {
            r(x - 4, Y - 21, 1, 5, hair);
            r(x + 4, Y - 21, 1, 5, hair);
        }
        return;
    }
    r(x - 3, Y - 22, 7, 2, hair);
    r(x - 3, Y - 20, 1, 2, hair);
    r(x + 3, Y - 20, 1, 2, hair);
    switch (style) {
        case 'spiky':
            for (let i = -3; i <= 3; i += 2)
                px(x + i, Y - 23, hair);
            break;
        case 'bob':
            r(x - 4, Y - 21, 1, 6, hair);
            r(x + 4, Y - 21, 1, 6, hair);
            r(x - 3, Y - 20, 1, 4, hair);
            r(x + 3, Y - 20, 1, 4, hair);
            break;
        case 'pony':
            r(x + 4, Y - 21, 1, 2, hair);
            r(x + 5, Y - 19, 1, 4, hair);
            break;
        case 'bun':
            r(x - 1, Y - 25, 3, 3, hair);
            px(x, Y - 25, d);
            break;
        case 'curly':
            for (let i = -4; i <= 4; i += 2) {
                px(x + i, Y - 23, hair);
            }
            r(x - 4, Y - 21, 1, 3, hair);
            r(x + 4, Y - 21, 1, 3, hair);
            px(x - 4, Y - 18, d);
            px(x + 4, Y - 18, d);
            break;
        default: break;
    }
    px(x - 1, Y - 22, d);
    px(x + 1, Y - 21, d);
}
function shade(hex) {
    const n = parseInt(hex.slice(1), 16);
    const f = (v) => Math.max(0, Math.round(v * 0.75));
    return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}
// ---------------------------------------------------------------- particles
export class Particles {
    constructor() { this.list = []; }
    spawn(kind, x, y, o = {}) {
        if (this.list.length > 400)
            return;
        const p = { kind, x, y, vx: 0, vy: 0, life: 0, max: 1, color: '#fff', size: 1, ...o };
        if (kind === 'bubble') {
            p.vy = -10 - Math.random() * 8;
            p.vx = (Math.random() - 0.5) * 3;
            p.max = o.max || 0.9;
            p.color = o.color || PAL.lime;
        }
        if (kind === 'smoke') {
            p.vy = -8 - Math.random() * 6;
            p.vx = (Math.random() - 0.5) * 6;
            p.max = 1.6;
            p.size = 2;
            p.color = o.dark ? '#151515' : '#9aa3bd';
        }
        if (kind === 'steam') {
            p.vy = -6;
            p.vx = (Math.random() - 0.5) * 2;
            p.max = 1.4;
            p.color = '#c9d2ee';
        }
        if (kind === 'spark') {
            p.vy = 20 + Math.random() * 20;
            p.vx = (Math.random() - 0.5) * 16;
            p.max = 0.5;
            p.color = Math.random() < 0.5 ? PAL.amber : PAL.red;
        }
        if (kind === 'paper') {
            p.vy = -14;
            p.vx = ((o.tx || x) - x) / 0.9;
            p.max = 0.9;
            p.color = PAL.paper;
            p.size = 2;
        }
        if (kind === 'confetti') {
            p.vy = -20 - Math.random() * 20;
            p.vx = (Math.random() - 0.5) * 30;
            p.max = 1.2;
            p.color = [PAL.cyan, PAL.magenta, PAL.lime, PAL.amber][Math.floor(Math.random() * 4)];
        }
        if (kind === 'ember') {
            p.vx = (Math.random() - 0.5) * 8;
            p.max = 0.7 + Math.random() * 0.6;
        }
        this.list.push(p);
    }
    step(dt) {
        for (const p of this.list) {
            p.life += dt;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            if (p.kind === 'paper' || p.kind === 'confetti')
                p.vy += 40 * dt;
            if (p.kind === 'smoke') {
                p.size = 2 + p.life * 2;
            }
        }
        this.list = this.list.filter((p) => p.life < p.max);
    }
    draw() {
        for (const p of this.list) {
            const a = 1 - p.life / p.max;
            ctx.globalAlpha = Math.max(0, a * (p.kind === 'smoke' ? 0.8 : 1));
            const s = Math.round(p.size);
            if (p.kind === 'bubble') {
                ctx.strokeStyle = p.color;
                ctx.lineWidth = 1;
                ctx.strokeRect(Math.round(p.x), Math.round(p.y), 2, 2);
            }
            else
                r(p.x - s / 2, p.y - s / 2, s, s, p.color);
        }
        ctx.globalAlpha = 1;
    }
}
