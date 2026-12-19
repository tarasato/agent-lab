// The datacenter view (key B, or tap the datacenter on any plaza): this machine as a datacenter,
// one big element per metric (CPU hall, RAM tank, GPU crystal, disk drums, network mast), drawn crisp
// over the world, plus btop-style lists of the processes the crew started and the top processes.
// Input is the `sys` sample stream (server samples /proc + /sys about once a second while a
// browser is connected). Only process names and numbers arrive here, never command lines.
import { fmtBytes } from '/lib/sysparse.mjs';
import { btopPlan } from '/lib/touch.mjs';
export const HIST = 160; // samples kept for the graphs (~2.5 min)
/** Rolling history of samples for the graphs. */
export function createHistory() {
    return { cpu: [], cores: [], rx: [], tx: [], read: [], write: [], gpu: [], last: null, at: 0 };
}
export function pushSample(h, d) {
    const push = (arr, v) => { arr.push(v); if (arr.length > HIST)
        arr.shift(); };
    push(h.cpu, (d.cpu && d.cpu.total) || 0);
    const cores = (d.cpu && d.cpu.cores) || [];
    cores.forEach((v, i) => { if (!h.cores[i])
        h.cores[i] = []; push(h.cores[i], v); });
    push(h.rx, d.net ? d.net.rx : 0);
    push(h.tx, d.net ? d.net.tx : 0);
    push(h.read, d.disk ? d.disk.read : 0);
    push(h.write, d.disk ? d.disk.write : 0);
    push(h.gpu, d.gpu && d.gpu[0] && d.gpu[0].busy != null ? d.gpu[0].busy : 0);
    h.last = d;
    h.at = Date.now();
}
const BG = '#04060c';
const DIM = '#5b6588', TXT = '#cfd6f2', HI = '#ffffff';
const COL = { cpu: '#3ef0ff', mem: '#ffc247', net: '#9b7bff', disk: '#7dff6a', proc: '#ff4fd8', gpu: '#ff9f80' };
const ROLE = { claude: '#3ef0ff', agent: '#ff4fd8', runner: '#ffc247', '': TXT };
/** btop's green → yellow → red scale for 0..100 (whole percents, from a table: no string work per call). */
export function heat(p) {
    return HEAT[Math.round(Math.max(0, Math.min(100, Number(p) || 0)))];
}
function mix(a, b, k) {
    const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    const ch = (s) => Math.round(((pa >> s) & 255) * (1 - k) + ((pb >> s) & 255) * k);
    return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}
const HEAT = Array.from({ length: 101 }, (_, v) => (v < 50 ? mix('#4fd16a', '#ffd23f', v / 50) : mix('#ffd23f', '#ff4d5e', (v - 50) / 50)));
/**
 * Draw the datacenter view (B) into screen box {x, y, w, h}: this machine as a datacenter, one big
 * element per metric so it reads at a glance: the CPU hall (one rack column per core + the total and
 * its history), the RAM tank (+ swap), the GPU crystal (only when the machine reports a GPU), the
 * disk drums and the network mast (rates + graphs), then the processes the crew started and the top
 * processes. Only the numbers of the btop sample (names and CPU % for processes, never command lines).
 * info: { dpr, linkOf(link) → { name, color, group? } | null, groups, title, closeW (px kept free at
 * the top right for the close button) }
 */
export function drawBtop(c, box, h, info) {
    const dpr = info.dpr || 1;
    c.save();
    c.fillStyle = BG;
    c.fillRect(box.x, box.y, box.w, box.h);
    const d = h.last;
    const agentRows = d ? agentSummary(d, info) : [];
    const plan = btopPlan(box.w, box.h, dpr, agentRows.length > 0);
    const fs = plan.fs;
    const mono = (w = 500) => `${w} ${fs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Menlo", monospace`;
    c.font = mono();
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    const cw = c.measureText('0').width, lh = Math.round(fs * 1.25);
    const ctx = { c, fs, cw, lh, mono, dpr };
    const pad = Math.round(fs * 0.5);
    const X = box.x + pad, Y = box.y + pad, W = box.w - 2 * pad, H = box.h - 2 * pad;
    // title bar (the close button sits at its right end)
    const titleH = Math.round(lh * 2.1);
    c.font = mono(800);
    c.fillStyle = COL.cpu;
    c.fillText(info.title || 'Datacenter — this machine', X + cw, Y + titleH / 2);
    if (d) {
        const tw = c.measureText(info.title || 'Datacenter — this machine').width;
        const right = [d.load ? `load ${d.load.map((v) => v.toFixed(2)).join(' ')}` : '', fmtUp(d.uptime), d.cores ? `${d.cores} cores` : ''].filter(Boolean).join(' · ');
        c.font = mono();
        c.fillStyle = DIM;
        c.fillText(cut(right, Math.max(4, Math.floor((W - tw - (info.closeW || 0)) / cw) - 4)), X + tw + cw * 3, Y + titleH / 2);
    }
    c.font = mono();
    if (!d) {
        c.fillStyle = DIM;
        c.fillText('waiting for the first sample…', X + cw, Y + titleH + lh);
        c.restore();
        return;
    }
    const top = Y + titleH, avail = H - titleH;
    const gap = Math.round(pad * 0.8);
    const hasGpu = (d.gpu || []).length > 0;
    if (plan.narrow) {
        // phone / portrait: CPU hall, a 2 × 2 yard (RAM, GPU or disk, disk / net), then the lists
        const cpuH = Math.round(avail * (plan.tall ? 0.25 : 0.4));
        drawCpuHall(ctx, X, top, W, cpuH - gap, h, d);
        const yardH = Math.round(avail * (plan.tall ? 0.4 : 0.6));
        const yy = top + cpuH, half = (W - gap) / 2, rowH = (yardH - gap) / 2 - gap;
        drawRamTank(ctx, X, yy, half, rowH, d);
        if (hasGpu)
            drawGpuCrystal(ctx, X + half + gap, yy, half, rowH, h, d);
        else
            drawIoPart(ctx, X + half + gap, yy, half, rowH, 'disk', h, d);
        if (hasGpu)
            drawIoPart(ctx, X, yy + rowH + gap, half, rowH, 'disk', h, d);
        drawIoPart(ctx, hasGpu ? X + half + gap : X, yy + rowH + gap, hasGpu ? half : W, rowH, 'net', h, d);
        const ly = yy + yardH, lH = Y + H - ly;
        if (lH > lh * 3) {
            if (agentRows.length && lH > lh * 7) {
                const ah = Math.min(Math.round(lH * 0.4), lh * (agentRows.length + 2));
                drawAgents(ctx, X, ly, W, ah - gap, agentRows);
                drawProcs(ctx, X, ly + ah, W, lH - ah, d, info);
            }
            else
                drawProcs(ctx, X, ly, W, lH, d, info);
        }
    }
    else {
        // landscape: the CPU hall across the top, the RAM tank / GPU / disk / network in a row, the lists below
        const cpuH = Math.round(avail * 0.38);
        drawCpuHall(ctx, X, top, W, cpuH - gap, h, d);
        const rowY = top + cpuH, rowH = Math.round(avail * 0.32) - gap;
        const parts = hasGpu ? 4 : 3;
        const pw = (W - gap * (parts - 1)) / parts;
        let px = X;
        drawRamTank(ctx, px, rowY, pw, rowH, d);
        px += pw + gap;
        if (hasGpu) {
            drawGpuCrystal(ctx, px, rowY, pw, rowH, h, d);
            px += pw + gap;
        }
        drawIoPart(ctx, px, rowY, pw, rowH, 'disk', h, d);
        px += pw + gap;
        drawIoPart(ctx, px, rowY, pw, rowH, 'net', h, d);
        const ly = rowY + rowH + gap, lH = Y + H - ly;
        if (agentRows.length) {
            const aw = Math.round(W * 0.42);
            drawAgents(ctx, X, ly, aw - gap, lH, agentRows);
            drawProcs(ctx, X + aw, ly, W - aw, lH, d, info);
        }
        else
            drawProcs(ctx, X, ly, W, lH, d, info);
    }
    c.restore();
}
/**
 * Big number with a small caption under it (the datacenter parts read at a glance). `y` is the top
 * of the number; returns the y under the caption, where the next line can go.
 */
function bigNumber({ c, fs }, x, y, text, color, size, caption = '', capColor = DIM) {
    c.font = `800 ${Math.round(size)}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
    c.fillStyle = color;
    c.fillText(text, x, y + size * 0.5);
    let yy = y + size * 0.95;
    if (caption) {
        c.font = `500 ${fs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
        c.fillStyle = capColor;
        c.fillText(caption, x, yy + fs * 0.6);
        yy += fs * 1.3;
    }
    c.font = `500 ${fs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
    return yy + fs * 0.4;
}
/** The CPU hall: one rack column per core (LED segments, % under each), the total big, its history. */
function drawCpuHall(ctx, x, y, w, h, hist, d) {
    // each part stays inside its own frame (short phone panes never spill into the next one)
    const c = ctx.c;
    c.save();
    c.beginPath();
    c.rect(x - 1, y - ctx.lh, w + 2, h + ctx.lh);
    c.clip();
    drawCpuHallBody(ctx, x, y, w, h, hist, d);
    c.restore();
}
function drawCpuHallBody(ctx, x, y, w, h, hist, d) {
    const { c, cw, lh, fs } = ctx;
    frame(ctx, x, y, w, h, '¹ CPU hall', COL.cpu, d.platform !== 'linux' ? `${d.platform}: CPU + memory only` : '');
    const tot = (d.cpu && d.cpu.total) || 0;
    const inner = { x: x + cw, y: y + lh * 0.9, w: w - 2 * cw, h: h - lh * 1.3 };
    // left: the total, big, over its history graph
    const lw = Math.max(cw * 12, Math.round(inner.w * 0.24));
    const big = Math.min(inner.h * 0.42, lw / 3.2);
    const gy = bigNumber(ctx, inner.x, inner.y, `${tot.toFixed(0)}%`, heat(tot), big, 'total') + fs * 0.4;
    if (inner.y + inner.h - gy > lh)
        dotGraph(ctx, inner.x, gy, lw - cw, inner.y + inner.h - gy, hist.cpu.map((v) => v / 100), (k) => heat(k * 100));
    // right: the racks
    const cores = (d.cpu && d.cpu.cores) || [];
    const rx = inner.x + lw + cw, rw = inner.x + inner.w - rx;
    if (!cores.length || rw < cw * 4)
        return;
    const rows = cores.length > 32 ? 2 : 1;
    const perRow = Math.ceil(cores.length / rows);
    const colW = rw / perRow;
    const rackH = (inner.h - (rows - 1) * lh * 0.4) / rows;
    const labels = colW >= cw * 3.2;
    cores.forEach((v, i) => {
        const row = Math.floor(i / perRow), col = i % perRow;
        const cx = rx + col * colW, cy = inner.y + row * (rackH + lh * 0.4);
        const bw = Math.max(2, colW * 0.72), bx = cx + (colW - bw) / 2;
        const barH = rackH - (labels ? lh * 1.1 : 2);
        // the rack cabinet with LED segments climbing with the load
        c.fillStyle = '#0d1226';
        c.fillRect(bx - 1, cy, bw + 2, barH);
        const segs = Math.max(4, Math.floor(barH / Math.max(3, fs * 0.45)));
        const sh = barH / segs, lit = Math.round((Math.max(0, Math.min(100, v)) / 100) * segs);
        for (let s = 0; s < segs; s++) {
            c.fillStyle = s < lit ? heat(((s + 1) / segs) * 100) : '#1a2036';
            c.fillRect(bx, cy + barH - (s + 1) * sh + 1, bw, Math.max(1, sh - 1.5));
        }
        if (labels) {
            c.fillStyle = heat(v);
            c.textAlign = 'center';
            c.fillText(colW >= cw * 4.5 ? `${Math.round(v)}%` : String(Math.round(v)), cx + colW / 2, cy + barH + lh * 0.55);
            c.textAlign = 'left';
        }
    });
}
/** The RAM tank: liquid level = memory used, big %, used / total, a small swap tank beside it. */
function drawRamTank(ctx, x, y, w, h, d) {
    // each part stays inside its own frame (short phone panes never spill into the next one)
    const c = ctx.c;
    c.save();
    c.beginPath();
    c.rect(x - 1, y - ctx.lh, w + 2, h + ctx.lh);
    c.clip();
    drawRamTankBody(ctx, x, y, w, h, d);
    c.restore();
}
function drawRamTankBody(ctx, x, y, w, h, d) {
    const { c, cw, lh, fs } = ctx;
    const m = d.mem || {};
    frame(ctx, x, y, w, h, '² RAM tank', COL.mem, m.total ? fmtBytes(m.total) : '');
    if (!m.total) {
        c.fillStyle = DIM;
        c.fillText('n/a', x + cw, y + lh * 1.2);
        return;
    }
    const pct = (m.used / m.total) * 100;
    const ih = h - lh * 1.6, tw = Math.min(w * 0.34, ih * 0.7), tx = x + cw * 1.5, ty = y + lh * 1.1;
    // the tank
    c.fillStyle = '#2a3050';
    c.fillRect(tx, ty, tw, ih);
    c.fillStyle = '#0e1430';
    c.fillRect(tx + 3, ty + 3, tw - 6, ih - 6);
    const lv = (ih - 6) * Math.max(0, Math.min(1, pct / 100));
    c.fillStyle = pct > 90 ? '#ff4d5e' : pct > 75 ? '#ffd23f' : COL.mem;
    c.fillRect(tx + 3, ty + ih - 3 - lv, tw - 6, lv);
    c.fillStyle = '#fff3c8';
    c.fillRect(tx + 3, ty + ih - 3 - lv, tw - 6, Math.max(1, fs * 0.12));
    for (let k = 1; k < 4; k++) {
        c.fillStyle = '#8a92c0';
        c.fillRect(tx + tw - 8, ty + (ih * k) / 4, 5, 1);
    }
    // swap: a narrow tank beside it
    let sx = tx + tw + cw;
    if (m.swapTotal) {
        const sp = (m.swapUsed / m.swapTotal) * 100, sw = Math.max(6, tw * 0.22);
        c.fillStyle = '#2a3050';
        c.fillRect(sx, ty + ih * 0.4, sw, ih * 0.6);
        const sl = (ih * 0.6 - 4) * Math.max(0, Math.min(1, sp / 100));
        c.fillStyle = '#ff9bd9';
        c.fillRect(sx + 2, ty + ih - 2 - sl, sw - 4, sl);
        sx += sw + cw;
    }
    // the numbers, big
    const nx = sx + cw * 0.5, nw = x + w - nx - cw;
    const big = Math.min(ih * 0.36, nw / 3.3);
    if (nw > cw * 6) {
        const ny = bigNumber(ctx, nx, ty, `${pct.toFixed(0)}%`, pct > 90 ? '#ff4d5e' : COL.mem, big, 'used') + lh * 0.3;
        const lines = [[`${fmtBytes(m.used)} / ${fmtBytes(m.total)}`, TXT], [`avail ${fmtBytes(m.avail)}`, '#7ff0e0']];
        if (m.swapTotal)
            lines.push([`swap ${fmtBytes(m.swapUsed)}/${fmtBytes(m.swapTotal)}`, '#ff9bd9']);
        lines.forEach(([tx, col], i) => { if (ny + lh * i < y + h - lh * 0.5) {
            c.fillStyle = col;
            c.fillText(cut(tx, Math.floor(nw / cw)), nx, ny + lh * i);
        } });
    }
}
/** The GPU crystal: glows with GPU busy (big %), VRAM as a bar, its history. */
function drawGpuCrystal(ctx, x, y, w, h, hist, d) {
    // each part stays inside its own frame (short phone panes never spill into the next one)
    const c = ctx.c;
    c.save();
    c.beginPath();
    c.rect(x - 1, y - ctx.lh, w + 2, h + ctx.lh);
    c.clip();
    drawGpuCrystalBody(ctx, x, y, w, h, hist, d);
    c.restore();
}
function drawGpuCrystalBody(ctx, x, y, w, h, hist, d) {
    const { c, cw, lh } = ctx;
    const g = d.gpu[0];
    frame(ctx, x, y, w, h, '³ GPU crystal', COL.gpu, g.name);
    const busy = g.busy == null ? null : Math.max(0, Math.min(100, g.busy));
    const ih = h - lh * 1.6, cx = x + cw * 1.5 + ih * 0.3, cy = y + lh * 1.1 + ih * 0.45, r0 = Math.min(ih * 0.42, w * 0.18);
    // the crystal: a glowing diamond, brighter with load
    const k = busy == null ? 0 : busy / 100;
    const gr = c.createRadialGradient(cx, cy, 0, cx, cy, r0 * 1.8);
    gr.addColorStop(0, hexA(COL.gpu, 0.15 + 0.5 * k));
    gr.addColorStop(1, hexA(COL.gpu, 0));
    c.fillStyle = gr;
    c.fillRect(cx - r0 * 1.8, cy - r0 * 1.8, r0 * 3.6, r0 * 3.6);
    c.fillStyle = k > 0.05 ? COL.gpu : '#5a4060';
    c.beginPath();
    c.moveTo(cx, cy - r0);
    c.lineTo(cx + r0 * 0.6, cy);
    c.lineTo(cx, cy + r0);
    c.lineTo(cx - r0 * 0.6, cy);
    c.closePath();
    c.fill();
    c.fillStyle = 'rgba(255,255,255,0.45)';
    c.beginPath();
    c.moveTo(cx, cy - r0);
    c.lineTo(cx + r0 * 0.25, cy - r0 * 0.1);
    c.lineTo(cx, cy + r0 * 0.2);
    c.closePath();
    c.fill();
    const nx = cx + r0 + cw * 1.5, nw = x + w - nx - cw;
    const big = Math.min(ih * 0.34, nw / 3.3);
    if (nw > cw * 6) {
        const ny = bigNumber(ctx, nx, y + lh * 1.1, busy == null ? '—' : `${busy.toFixed(0)}%`, busy == null ? DIM : heat(busy), big, 'busy') + lh * 0.3;
        if (g.vramTotal && ny < y + h - lh * 0.5) {
            const vy = ny, vp = ((g.vramUsed || 0) / g.vramTotal) * 100;
            c.fillStyle = TXT;
            c.fillText(cut(`VRAM ${fmtBytes(g.vramUsed || 0)}/${fmtBytes(g.vramTotal)}`, Math.floor(nw / cw)), nx, vy);
            if (vy + lh < y + h - lh * 0.5)
                meter(ctx, nx, vy + lh, Math.max(4, Math.floor(nw / cw) - 1), vp, COL.gpu);
        }
        const gy = y + h - lh * 1.6;
        if (gy > ny + lh * 2.4)
            dotGraph(ctx, nx, gy, nw, lh * 1.2, hist.gpu.map((v) => v / 100), (q) => heat(q * 100));
    }
}
/** The disk drums (read / write) or the network mast (up / down): big rates + graphs. */
function drawIoPart(ctx, x, y, w, h, kind, hist, d) {
    // each part stays inside its own frame (short phone panes never spill into the next one)
    const c = ctx.c;
    c.save();
    c.beginPath();
    c.rect(x - 1, y - ctx.lh, w + 2, h + ctx.lh);
    c.clip();
    drawIoPartBody(ctx, x, y, w, h, kind, hist, d);
    c.restore();
}
function drawIoPartBody(ctx, x, y, w, h, kind, hist, d) {
    const { c, cw, lh } = ctx;
    const disk = kind === 'disk';
    const color = disk ? COL.disk : COL.net;
    frame(ctx, x, y, w, h, disk ? '⁴ Disk drums' : '⁵ Network mast', color);
    const src = disk ? d.disk : d.net;
    if (!src) {
        c.fillStyle = DIM;
        c.fillText('n/a on this system', x + cw, y + lh * 1.2);
        return;
    }
    const series = disk
        ? [['read', hist.read, d.disk.read, mix(color, '#ffffff', 0.35)], ['write', hist.write, d.disk.write, color]]
        : [['▲ up', hist.tx, d.net.tx, '#c9b8ff'], ['▼ down', hist.rx, d.net.rx, '#9fe8ff']];
    const ih = h - lh * 1.4, half = ih / 2;
    // the drum / mast emblem on the left
    const ew = Math.min(w * 0.16, half * 1.2), ex = x + cw * 1.2;
    if (ew > cw * 2) {
        if (disk)
            for (let k = 0; k < 2; k++) {
                const dy = y + lh * 1.1 + k * half + half * 0.2, dh = half * 0.6;
                c.fillStyle = '#2a3050';
                c.fillRect(ex, dy, ew, dh);
                c.fillStyle = '#4d5893';
                c.beginPath();
                c.ellipse(ex + ew / 2, dy, ew / 2, dh * 0.18, 0, 0, Math.PI * 2);
                c.fill();
                c.fillStyle = series[k][3];
                c.fillRect(ex + ew * 0.15, dy + dh * 0.45, ew * 0.7 * Math.min(1, series[k][2] / Math.max(1024, ...series[k][1])), Math.max(2, dh * 0.15));
            }
        else {
            const mx = ex + ew / 2;
            c.fillStyle = '#8a92c0';
            c.fillRect(mx - 1, y + lh * 1.2, 3, ih - lh * 0.3);
            c.fillStyle = '#c9cfe0';
            c.beginPath();
            c.ellipse(mx - ew * 0.2, y + lh * 1.6, ew * 0.4, ew * 0.3, 0, 0, Math.PI * 2);
            c.fill();
        }
    }
    const nx = ex + (ew > cw * 2 ? ew + cw : 0), nw = x + w - nx - cw;
    const big = Math.min(half * 0.5, nw / 7);
    series.forEach(([label, arr, cur, col], i) => {
        const top = y + lh * 1.0 + i * half;
        bigNumber(ctx, nx, top + lh * 0.3, `${fmtBytes(cur || 0)}/s`, col, big, label);
        const mx = Math.max(1024, ...arr);
        const gx = nx + Math.min(nw * 0.55, c.measureText('0').width * 0 + big * 4.6);
        if (x + w - cw - gx > cw * 4)
            dotGraph(ctx, gx, top + 2, x + w - cw - gx, half - 4, arr.map((v) => v / mx), () => col, i === 0);
    });
}
/** Rounded box with the title cut into the top border, btop style. */
function frame({ c, fs, cw, mono }, x, y, w, h, title, color, right = '') {
    const r = fs * 0.5;
    c.strokeStyle = color;
    c.lineWidth = Math.max(1, fs / 12);
    c.beginPath();
    c.roundRect ? c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r) : c.rect(x + 0.5, y + 0.5, w - 1, h - 1);
    c.stroke();
    c.font = mono(700);
    const label = (tx, at, col) => {
        const tw = c.measureText(tx).width;
        c.fillStyle = BG;
        c.fillRect(at - cw * 0.4, y - fs * 0.6, tw + cw * 0.8, fs * 1.2);
        c.fillStyle = col;
        c.fillText(tx, at, y);
        return tw;
    };
    label(title, x + cw * 1.5, color);
    if (right) {
        c.font = mono(500);
        const tw = c.measureText(right).width;
        label(right, x + w - tw - cw * 1.5, TXT);
    }
    c.font = mono();
}
/**
 * Graph of 0..1 values as braille-like dot columns, newest at the right. Drawn row by row: one
 * colour and one fill per dot row (not one fillStyle + fillRect per dot).
 */
function dotGraph({ c, cw, lh }, x, y, w, h, values, colorOf, up = true) {
    const colW = cw / 2, n = Math.floor(w / colW);
    const rowsDots = Math.max(1, Math.floor(h / (lh / 4)));
    const dot = Math.max(1, Math.min(colW, lh / 4) * 0.62);
    const vals = values.slice(-n);
    const off = n - vals.length;
    const ks = vals.map((v) => Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * rowsDots));
    const top = Math.max(0, ...ks);
    const rowH = h / rowsDots;
    for (let j = 0; j < top; j++) {
        const yy = up ? y + h - (j + 1) * rowH + (rowH - dot) / 2 : y + j * rowH + (rowH - dot) / 2;
        c.fillStyle = colorOf((j + 1) / rowsDots);
        c.beginPath();
        for (let i = 0; i < ks.length; i++)
            if (ks[i] > j)
                c.rect(x + (off + i) * colW + (colW - dot) / 2, yy, dot, dot);
        c.fill();
    }
}
/** Meter: a row of small cells, filled by pct, coloured by heat (or one colour). */
function meter({ c, cw, fs }, x, y, cells, pct, color) {
    const f = Math.round((Math.max(0, Math.min(100, pct)) / 100) * cells);
    for (let i = 0; i < cells; i++) {
        c.fillStyle = i < f ? (color || heat(((i + 1) / cells) * 100)) : '#1a2036';
        c.fillRect(x + i * cw + cw * 0.12, y - fs * 0.34, cw * 0.76, fs * 0.68);
    }
}
function fmtUp(s) {
    if (s == null || !Number.isFinite(s))
        return '';
    const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return `up ${d ? d + 'd ' : ''}${String(hh).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
/** Per linked agent (grouped by workflow phase): its busiest process and summed CPU. */
function agentSummary(d, info) {
    const by = new Map();
    for (const p of d.procs || []) {
        if (!p.link)
            continue;
        const who = info.linkOf(p.link);
        if (!who)
            continue;
        const k = p.link.sid + '/' + p.link.aid;
        let e = by.get(k);
        if (!e) {
            e = { who, cpu: 0, top: p, test: false, n: 0 };
            by.set(k, e);
        }
        e.cpu += p.cpu;
        e.n++;
        e.test = e.test || p.test;
        if (p.cpu > e.top.cpu)
            e.top = p;
    }
    const rows = [...by.values()];
    // phase order: workflow groups first (as the lab lists them), then the rest by CPU
    const order = new Map((info.groups || []).map((g, i) => [g.label, i]));
    rows.sort((a, b) => (order.get(a.who.group && a.who.group.label) ?? 99) - (order.get(b.who.group && b.who.group.label) ?? 99) || b.cpu - a.cpu);
    return rows;
}
function drawAgents(ctx, x, y, w, h, rows) {
    const { c, cw, lh } = ctx;
    frame(ctx, x, y, w, h, 'agents', '#7ff0e0', 'processes started by the lab crew');
    const fit = Math.max(1, Math.floor((h - lh * 1.2) / lh));
    const shown = rows.slice(0, rows.length > fit ? fit - 1 : fit);
    const ccols = Math.floor(w / cw) - 2;
    const phaseW = 10, nameW = Math.max(8, Math.min(26, ccols - phaseW - 22));
    shown.forEach((r, i) => {
        const yy = y + lh * (i + 1.1);
        let xx = x + cw;
        const g = r.who.group;
        c.fillStyle = g ? g.color : DIM;
        c.fillText(cut(g ? g.label : '—', phaseW - 1), xx, yy);
        xx += phaseW * cw;
        c.fillStyle = r.who.color;
        c.fillRect(xx, yy - ctx.fs * 0.3, cw * 0.7, ctx.fs * 0.6);
        xx += cw * 1.2;
        c.fillStyle = HI;
        c.fillText(cut(r.who.name, nameW), xx, yy);
        xx += (nameW + 1) * cw;
        c.fillStyle = r.test ? '#7dff6a' : TXT;
        c.fillText(cut(`${r.test ? '⚗ ' : ''}${r.top.name}${r.n > 1 ? ' +' + (r.n - 1) : ''}`, 14), xx, yy);
        c.fillStyle = heat(Math.min(100, r.cpu));
        c.textAlign = 'right';
        c.fillText(`${r.cpu.toFixed(0)}%`, x + w - cw, yy);
        c.textAlign = 'left';
    });
    if (rows.length > shown.length) {
        c.fillStyle = DIM;
        c.fillText(`+${rows.length - shown.length} more`, x + cw, y + lh * (shown.length + 1.1));
    }
}
const cut = (s, n) => (String(s).length > n ? String(s).slice(0, Math.max(1, n - 1)) + '…' : String(s));
function drawProcs(ctx, x, y, w, h, d, info) {
    const { c, cw, lh, fs } = ctx;
    frame(ctx, x, y, w, h, '⁵proc', COL.proc, d.nproc ? `${d.nproc} processes · by cpu` : '');
    if (!(d.procs || []).length) {
        c.fillStyle = DIM;
        c.fillText(d.platform === 'linux' ? 'no processes' : 'process list: Linux only', x + cw, y + lh * 1.1);
        return;
    }
    const ccols = Math.floor(w / cw) - 2;
    const showPid = ccols >= 52;
    const pidW = showPid ? 8 : 0, cpuW = 7, barW = ccols >= 60 ? 8 : 0;
    const nameW = 16;
    const whoW = Math.max(0, ccols - pidW - nameW - cpuW - barW - 2);
    let yy = y + lh * 1.05;
    c.font = ctx.mono(700);
    c.fillStyle = DIM;
    let xx = x + cw;
    if (showPid) {
        c.fillText('Pid', xx, yy);
        xx += pidW * cw;
    }
    c.fillText('Program', xx, yy);
    xx += nameW * cw;
    if (whoW > 4)
        c.fillText('Lab', xx, yy);
    c.textAlign = 'right';
    c.fillText('Cpu%', x + w - cw - barW * cw, yy);
    c.textAlign = 'left';
    c.font = ctx.mono();
    const fit = Math.max(1, Math.floor((h - lh * 2) / lh));
    for (const p of d.procs.slice(0, fit)) {
        yy += lh;
        xx = x + cw;
        const who = p.link ? info.linkOf(p.link) : null;
        if (who) {
            c.fillStyle = hexA(who.color, 0.13);
            c.fillRect(x + cw * 0.5, yy - lh / 2, w - cw, lh);
        }
        if (showPid) {
            c.fillStyle = DIM;
            c.fillText(String(p.pid), xx, yy);
            xx += pidW * cw;
        }
        c.fillStyle = ROLE[p.role] || TXT;
        c.font = ctx.mono(p.role ? 700 : 500);
        c.fillText(cut((p.test ? '⚗' : '') + p.name, nameW - 1), xx, yy);
        xx += nameW * cw;
        c.font = ctx.mono();
        if (whoW > 4) {
            let tag = '', col = DIM;
            if (who) {
                tag = (who.group ? who.group.label + ' · ' : '') + who.name;
                col = who.group ? who.group.color : who.color;
            }
            else if (p.role === 'claude') {
                tag = 'Claude Code';
                col = ROLE.claude;
            }
            else if (p.role === 'agent') {
                tag = p.test ? 'test run' : 'tool run';
                col = ROLE.agent;
            }
            else if (p.role === 'runner') {
                tag = p.test ? 'test runner' : 'dev tool';
                col = ROLE.runner;
            }
            if (tag) {
                c.fillStyle = col;
                c.fillText(cut(tag, whoW - 1), xx, yy);
            }
        }
        c.fillStyle = heat(Math.min(100, p.cpu));
        c.textAlign = 'right';
        c.fillText(p.cpu >= 100 ? p.cpu.toFixed(0) : p.cpu.toFixed(1), x + w - cw - barW * cw, yy);
        c.textAlign = 'left';
        if (barW)
            meter(ctx, x + w - cw - (barW - 1) * cw, yy, barW - 2, Math.min(100, p.cpu));
    }
    void fs;
}
function hexA(hex, a) {
    if (!/^#[0-9a-f]{6}$/i.test(hex))
        return `rgba(255,255,255,${a})`;
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
