// The Datacenter view (key B, or tap the Datacenter island / an uplink mast): this machine as a giant
// motherboard seen from above (CPU socket, VRM, DIMMs, M.2, NIC, PCIe GPU, PCH), connected to every
// country by a port in its rim, drawn crisp over the world, plus btop-style lists of the
// processes the crew started and the top processes.
// Input is the `sys` sample stream (server samples /proc + /sys about once a second while a
// browser is connected). Only process names and numbers arrive here, never command lines.
import { fmtBytes } from '/lib/sysparse.mjs';
import { btopPlan } from '/lib/touch.mjs';
import { boardLayout, boardDrives, along, MAX_DRIVES, MAX_IFACES, MAX_SWAPS, MAX_DIMMS, RAM_ROWS } from '/lib/board.mjs';
export const HIST = 160; // samples kept for the graphs (~2.5 min)
/** Rolling history of samples for the graphs. */
export function createHistory() {
    return { cpu: [], cores: [], rx: [], tx: [], read: [], write: [], gpu: [], gpus: [], last: null, at: 0 };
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
    (d.gpu || []).forEach((g, i) => {
        if (!h.gpus[i])
            h.gpus[i] = { busy: [], vram: [] };
        push(h.gpus[i].busy, g.busy ?? 0);
        push(h.gpus[i].vram, g.vramTotal ? ((g.vramUsed || 0) / g.vramTotal) * 100 : 0);
    });
    if (h.gpus.length > (d.gpu || []).length)
        h.gpus.length = (d.gpu || []).length;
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
const ALL = { st: true, dy: true, lite: false, show: () => true };
const PCB = '#0b2a26', PCB_L = '#11362f', SILK = '#d8f3e8', SILK_D = '#7fb8a4', COPPER = '#b8863b', GOLD = '#e0b85a';
const MAGIC = '#9b7bff', CYAN = '#3ef0ff';
/** bytes / s → 0..1 busy level on a log scale (1 KB/s … 100 MB/s). */
const busy = (bps) => Math.max(0, Math.min(1, Math.log10(Math.max(1, bps) / 1024) / 5));
/**
 * The disks a sample shows, one drive each: the server's per-disk list, or (an older server) one
 * drive for all disks together. [] = no disk data (not Linux / no sample).
 */
export function sysDisks(d) {
    if (!d || !d.disk)
        return [];
    if (d.disk.disks && d.disk.disks.length)
        return d.disk.disks;
    return [{ name: '', kind: 'nvme', model: null, mount: '', size: null, read: d.disk.read || 0, write: d.disk.write || 0, rops: 0, wops: 0 }];
}
/** What the portrait board makes room for (rows of the RAM and network cards). */
export function boardCounts(d) {
    const m = d && d.mem;
    return { ifaces: sysIfaces(d).length, swaps: m && m.swaps ? m.swaps.length : 1, dimms: d && d.dimms ? d.dimms.length : 0, huge: !!(m && m.parts && m.parts.huge > 0) };
}
/** Drive slots the board draws for a sample (1..MAX_DRIVES). */
const driveCount = (d) => Math.max(1, Math.min(MAX_DRIVES, sysDisks(d).length));
const KIND_LABEL = { nvme: 'M.2 NVMe', sata: 'SATA', mmc: 'eMMC', virtio: 'virtio' };
/** operations / s, short: 950, 5.1k, 12k */
const fmtOps = (n) => (n < 1000 ? String(Math.round(n)) : n < 10000 ? (n / 1000).toFixed(1) + 'k' : Math.round(n / 1000) + 'k');
/**
 * An activity LED: off while the disk moves under 1 KB/s, else it flickers faster and stays lit
 * longer the more bytes go through (log scale, ~3 Hz at a few KB/s → 25 Hz and nearly solid at 100 MB/s).
 */
export function diskLed(bps, t, phase = 0) {
    const lv = busy(bps);
    if (lv <= 0)
        return false;
    const k = (t * (3 + 22 * lv) + phase) % 1;
    return k < 0.3 + 0.6 * lv;
}
/**
 * Draw the Datacenter view (B) into screen box {x, y, w, h}: this machine as a giant motherboard
 * seen from above, blended sci-fi + magic. CPU socket (one die per core, lit by its load), VRM
 * phases glowing with total CPU, RAM DIMMs filling with memory used (+ a swap bank), the M.2 drive
 * with read / write LEDs, the NIC with port LEDs, the GPU in the PCIe slot (only when reported), the
 * PCH (tap = the agents + process lists), and a country list with live agent counts.
 * Copper traces pulse with the real numbers. Wide screens show
 * the lists beside the board; narrow ones reflow it to a tall board and open the lists on the PCH.
 * Only the numbers of the btop sample and the lab state (never command lines). The same board is
 * drawn on the Datacenter island of the world (renderBoardAt).
 */
export function drawBtop(c, box, h, info) {
    const dpr = info.dpr || 1, t = info.t ?? performance.now() / 1000;
    const hits = [];
    c.save();
    c.fillStyle = BG;
    c.fillRect(box.x, box.y, box.w, box.h);
    const d = h.last;
    const countries = info.countries || [];
    // lists beside the board on a wide screen (unless hidden), over it on a narrow one (when asked)
    const wideCss = box.w / dpr >= 1000 && box.w > box.h * 1.25;
    const side = wideCss && box.w * 0.66 > box.h * 1.1 && info.lists !== false; // the board keeps a landscape shape
    const listsOn = side || info.lists === true;
    const listW = side ? Math.round(box.w * 0.34) : 0;
    const bb = { x: box.x, y: box.y, w: box.w - listW, h: box.h };
    const portrait = bb.h > bb.w * 1.05;
    const L = boardLayout(portrait, countries.length, driveCount(d), boardCounts(d));
    const pad = 6 * dpr;
    // landscape: the whole board fits; portrait: it fills the width and scrolls when taller
    const sw = (bb.w - 2 * pad) / L.BW;
    const s = portrait ? sw : Math.min(sw, (bb.h - 2 * pad) / L.BH);
    const maxScroll = Math.max(0, L.BH * s + 2 * pad - bb.h);
    const scroll = Math.max(0, Math.min(maxScroll, info.scroll || 0));
    const ox = bb.x + (bb.w - L.BW * s) / 2, oy = bb.y + pad - scroll + (portrait ? 0 : Math.max(0, ((bb.h - 2 * pad) - L.BH * s) / 2));
    const toPx = (r) => ({ x: ox + r.x * s, y: oy + r.y * s, w: r.w * s, h: r.h * s });
    // text: board units, never under 9 CSS px
    const minU = (9 * dpr) / s;
    const U = (u) => Math.max(u, minU);
    const font = (u, w = 700) => `${w} ${U(u)}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
    c.save();
    c.beginPath();
    c.rect(bb.x, bb.y, bb.w, bb.h);
    c.clip();
    c.translate(ox, oy);
    c.scale(s, s);
    drawBoard(c, L, h, countries, t, font, info, ALL);
    c.restore();
    if (maxScroll > 0) { // a scroll thumb on the right edge
        const th = Math.max(20 * dpr, (bb.h * bb.h) / (L.BH * s + 2 * pad));
        c.fillStyle = 'rgba(62,240,255,0.45)';
        c.fillRect(bb.x + bb.w - 4 * dpr, bb.y + (bb.h - th) * (scroll / maxScroll), 3 * dpr, th);
    }
    // tappable parts (canvas px)
    const inBox = (r) => r.y + r.h > bb.y && r.y < bb.y + bb.h;
    if (inBox(toPx(L.pch)))
        hits.push({ id: 'pch', ...toPx(L.pch) });
    if (d && d.gpu && d.gpu.length && inBox(toPx(L.pcie)))
        hits.push({ id: 'gpu', ...toPx(L.pcie) });
    L.headers.forEach((r, i) => { if (countries[i] && inBox(toPx(r)))
        hits.push({ id: 'header', sid: countries[i].sid, ...toPx(r) }); });
    // the lists: beside the board, or over its lower part (portrait) / right half (landscape)
    if (listsOn && d) {
        const lb = side ? { x: box.x + box.w - listW, y: box.y, w: listW, h: box.h }
            : portrait ? { x: box.x, y: box.y + Math.round(box.h * 0.38), w: box.w, h: box.h - Math.round(box.h * 0.38) }
                : { x: box.x + Math.round(box.w * 0.45), y: box.y, w: box.w - Math.round(box.w * 0.45), h: box.h };
        drawBoardLists(c, lb, h, info, side ? null : (info.listsHint || 'tap the PCH to hide'));
        if (!side)
            hits.push({ id: 'lists', ...lb });
    }
    // nvtop (tap the GPU card): over the lists beside the board, else over the board's right half /
    // lower part; its own ✕ closes it
    if (info.nvtop) {
        const nb = side ? { x: box.x + box.w - listW, y: box.y, w: listW, h: box.h }
            : portrait ? { x: box.x, y: box.y + Math.round(box.h * 0.3), w: box.w, h: box.h - Math.round(box.h * 0.3) }
                : { x: box.x + Math.round(box.w * 0.42), y: box.y, w: box.w - Math.round(box.w * 0.42), h: box.h };
        const xs = Math.round(26 * dpr), head = xs + Math.round(8 * dpr);
        c.fillStyle = BG;
        c.fillRect(nb.x, nb.y, nb.w, nb.h);
        c.strokeStyle = hexA(COL.gpu, 0.8);
        c.lineWidth = Math.max(1, 1.5 * dpr);
        c.strokeRect(nb.x + 0.5, nb.y + 0.5, nb.w - 1, nb.h - 1);
        c.font = `800 ${Math.round(12 * dpr)}px Consolas, "DejaVu Sans Mono", monospace`;
        c.textAlign = 'left';
        c.textBaseline = 'middle';
        c.fillStyle = COL.gpu;
        c.fillText(info.nvtopLabel || 'GPU · nvtop', nb.x + 10 * dpr, nb.y + head / 2);
        drawNvtop(c, { x: nb.x + 1, y: nb.y + head, w: nb.w - 2, h: nb.h - head - 1 }, h, dpr);
        const cx = nb.x + nb.w - xs / 2 - 6 * dpr, cy = nb.y + 4 * dpr + xs / 2;
        c.fillStyle = 'rgba(20,24,40,0.95)';
        c.beginPath();
        c.arc(cx, cy, xs / 2, 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = COL.gpu;
        c.stroke();
        c.font = `800 ${Math.round(xs * 0.5)}px Consolas, "DejaVu Sans Mono", monospace`;
        c.textAlign = 'center';
        c.fillStyle = '#ffffff';
        c.fillText('✕', cx, cy + dpr * 0.5);
        for (let i = hits.length - 1; i >= 0; i--) {
            const x = hits[i];
            if (x.x < nb.x + nb.w && x.x + x.w > nb.x && x.y < nb.y + nb.h && x.y + x.h > nb.y)
                hits.splice(i, 1);
        }
        hits.push({ id: 'nvclose', x: cx - xs / 2, y: cy - xs / 2, w: xs, h: xs }, { id: 'nvtop', ...nb });
    }
    c.restore();
    // parts under the lists overlay are not tappable (a tap there hides the lists)
    const ov = hits.find((x) => x.id === 'lists');
    const shown = ov ? hits.filter((x) => x.id === 'lists' || x.x + x.w <= ov.x || x.y + x.h <= ov.y || x.x >= ov.x + ov.w || x.y >= ov.y + ov.h) : hits;
    return { hits: shown, lists: listsOn, side, maxScroll };
}
/**
 * The agents + process lists (btop style) in screen box lb: the full-screen view puts them beside
 * or over the board, the world opens them in a small panel when the PCH is tapped. `hint` = a dim
 * first line (how to hide them), or null.
 */
export function drawBoardLists(c, lb, h, info, hint) {
    const d = h.last;
    if (!d)
        return;
    const dpr = info.dpr || 1;
    const agentRows = agentSummary(d, info);
    c.save();
    c.fillStyle = BG;
    c.fillRect(lb.x, lb.y, lb.w, lb.h);
    c.fillStyle = hexA(MAGIC, 0.6);
    c.fillRect(lb.x, lb.y, Math.max(1, dpr), lb.h);
    const plan = btopPlan(lb.w, lb.h, dpr, agentRows.length > 0);
    const fs = Math.max(Math.round(9 * dpr), Math.min(plan.fs, Math.round(13 * dpr)));
    const mono = (w = 500) => `${w} ${fs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Menlo", monospace`;
    c.font = mono();
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    const cw = c.measureText('0').width, lh = Math.round(fs * 1.3);
    const pen = { c, fs, cw, lh, mono, dpr };
    const p2 = Math.round(fs * 0.8);
    const top = hint == null ? 0 : lh;
    const X = lb.x + p2, Y = lb.y + p2 + top, W = lb.w - 2 * p2, H = lb.h - 2 * p2 - top;
    if (hint != null) {
        c.fillStyle = DIM;
        c.fillText(cut(hint, Math.floor(W / cw)), X, lb.y + p2 + lh * 0.4);
    }
    if (agentRows.length) {
        const ah = Math.min(Math.round(H * 0.42), lh * (agentRows.length + 2));
        drawAgents(pen, X, Y + lh * 0.6, W, ah - lh * 0.6, agentRows);
        drawProcs(pen, X, Y + ah + lh * 0.6, W, H - ah - lh * 0.6, d, info);
    }
    else
        drawProcs(pen, X, Y + lh * 0.6, W, H - lh * 0.6, d, info);
    c.restore();
}
// ------------------------------------------------------------------ nvtop (tap the GPU card)
const fmtPct = (v) => (v == null ? '—' : `${Math.round(v)}%`);
const fmtMhz = (cur, max) => (cur == null ? '—' : max != null && max !== cur ? `${cur}/${max}MHz` : `${cur}MHz`);
/**
 * The nvtop view in screen box lb: per GPU a header (name, driver), its meters (GPU %, memory
 * controller %, VRAM, GTT), sensors (temperature, power, fan), clocks and encode / decode, the
 * utilisation history (GPU % above, VRAM % below), then the processes using the GPU(s): pid,
 * program, VRAM, GPU % and media (encode / decode) % — like nvtop. Only numbers and process names.
 */
export function drawNvtop(c, lb, h, dpr, hint = null) {
    const d = h.last;
    c.save();
    c.fillStyle = BG;
    c.fillRect(lb.x, lb.y, lb.w, lb.h);
    const fs = Math.max(Math.round(9 * dpr), Math.min(Math.round(13 * dpr), Math.floor(lb.w / 58), Math.floor(lb.h / 24)));
    const mono = (w = 500) => `${w} ${fs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Menlo", monospace`;
    c.font = mono();
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    const cw = c.measureText('0').width, lh = Math.round(fs * 1.3);
    const pen = { c, fs, cw, lh, mono, dpr };
    const p2 = Math.round(fs * 0.8);
    const top = hint == null ? 0 : lh;
    const X = lb.x + p2, W = lb.w - 2 * p2;
    let Y = lb.y + p2 + top + lh * 0.6;
    const bottom = lb.y + lb.h - p2;
    if (hint != null) {
        c.fillStyle = DIM;
        c.fillText(cut(hint, Math.floor(W / cw)), X, lb.y + p2 + lh * 0.4);
    }
    const gpus = (d && d.gpu) || [];
    if (!gpus.length) {
        frame(pen, X, Y, W, Math.min(bottom - Y, lh * 4), 'nvtop', COL.gpu);
        c.fillStyle = DIM;
        c.fillText(cut(d ? 'no GPU reported (AMD sysfs / fdinfo · NVIDIA nvidia-smi)' : 'waiting for the first sample…', Math.floor(W / cw) - 2), X + cw, Y + lh * 1.2);
        c.restore();
        return;
    }
    const cols = Math.floor(W / cw) - 2;
    const procs = gpus.flatMap((g, gi) => g.procs.map((p) => ({ ...p, gi })));
    // room: each GPU gets its stat lines + a history graph; the process table keeps at least 4 rows
    const statLines = 4;
    const procH = Math.max(lh * 6, Math.min(lh * (procs.length + 3), (bottom - Y) * 0.42));
    const perGpu = (bottom - Y - procH - lh * 0.6) / gpus.length;
    gpus.forEach((g, gi) => {
        const fh = Math.max(lh * (statLines + 2.5), Math.min(perGpu - lh * 0.6, lh * (statLines + 10)));
        const right = [g.vendor ? g.vendor.toUpperCase() : '', g.name].filter(Boolean).join(' · ');
        frame(pen, X, Y, W, fh, `GPU${gi} ${cut(g.model || g.name, Math.max(8, cols - right.length - 12))}`, COL.gpu, right);
        let yy = Y + lh * 1.1;
        const x0 = X + cw;
        const half = Math.floor(cols / 2);
        const meterRow = (label, pct, extra, x, width, color) => {
            c.fillStyle = DIM;
            c.fillText(label, x, yy);
            const cells = Math.max(4, Math.min(20, width - label.length - extra.length - 3));
            meter(pen, x + (label.length + 1) * cw, yy, cells, pct ?? 0, color);
            c.fillStyle = pct == null ? DIM : HI;
            c.fillText(extra, x + (label.length + 2 + cells) * cw, yy);
        };
        const vramPct = g.vramTotal ? ((g.vramUsed || 0) / g.vramTotal) * 100 : null;
        meterRow('GPU', g.busy, fmtPct(g.busy), x0, half);
        meterRow('MEM', vramPct, g.vramTotal ? `${fmtBytes(g.vramUsed || 0)}/${fmtBytes(g.vramTotal)}` : '—', x0 + half * cw, cols - half, '#ffc247');
        yy += lh;
        const sens = [
            `TEMP ${g.temp == null ? '—' : g.temp.toFixed(0) + '°C'}${g.tempHot != null ? ` hot ${g.tempHot.toFixed(0)}°C` : ''}${g.tempMem != null ? ` mem ${g.tempMem.toFixed(0)}°C` : ''}`,
            `POW ${g.power == null ? '—' : g.power.toFixed(0) + (g.powerCap ? `/${g.powerCap.toFixed(0)}` : '') + 'W'}`,
            `FAN ${g.fan != null ? g.fan + 'RPM' : ''}${g.fanPct != null ? `${g.fan != null ? ' ' : ''}${g.fanPct}%` : g.fan == null ? '—' : ''}`,
        ];
        c.fillStyle = g.temp != null && g.temp >= 85 ? '#ff4d5e' : TXT;
        c.fillText(cut(sens.join('  '), cols), x0, yy);
        yy += lh;
        const clk = [`GFX ${fmtMhz(g.sclk, g.sclkMax)}`, `MEM ${fmtMhz(g.mclk, g.mclkMax)}`,
            g.encShared ? `ENC/DEC ${fmtPct(g.enc)}` : `ENC ${fmtPct(g.enc)} DEC ${fmtPct(g.dec)}`,
            g.memBusy != null ? `MEMCTL ${fmtPct(g.memBusy)}` : '', g.gttTotal ? `GTT ${fmtBytes(g.gttUsed || 0)}/${fmtBytes(g.gttTotal)}` : ''].filter(Boolean);
        c.fillStyle = TXT;
        c.fillText(cut(clk.join('  '), cols), x0, yy);
        yy += lh * 0.7;
        // history: GPU % up from the middle line, VRAM % down from it (btop's net style)
        const gh = h.gpus[gi];
        const gTop = yy, gH = Y + fh - lh * 0.5 - gTop;
        if (gh && gH > lh) {
            const gw = W - 2 * cw;
            dotGraph(pen, x0, gTop, gw, gH / 2, gh.busy.map((v) => v / 100), (k) => heat(k * 100));
            dotGraph(pen, x0, gTop + gH / 2, gw, gH / 2, gh.vram.map((v) => v / 100), () => '#ffc247', false);
            c.font = mono(700);
            c.fillStyle = COL.gpu;
            c.fillText(`gpu ${fmtPct(g.busy)}`, x0, gTop + fs * 0.6);
            c.fillStyle = '#ffc247';
            c.fillText(`vram ${fmtPct(vramPct)}`, x0, gTop + gH - fs * 0.6);
            c.font = mono();
        }
        Y += fh + lh * 0.6;
    });
    // the processes using the GPU(s)
    const ph = bottom - Y;
    frame(pen, X, Y, W, ph, 'processes', COL.proc, `${procs.length} using the GPU`);
    let yy = Y + lh * 1.05;
    const multi = gpus.length > 1;
    const pidW = 8, gpuW = multi ? 4 : 0, memW = 8, pctW = 6, medW = cols >= 52 ? 7 : 0;
    const nameW = Math.max(6, cols - pidW - gpuW - memW - pctW - medW - 1);
    const head = (xx, s0, right = false) => { c.textAlign = right ? 'right' : 'left'; c.fillText(s0, xx, yy); c.textAlign = 'left'; };
    c.font = mono(700);
    c.fillStyle = DIM;
    let xx = X + cw;
    head(xx, 'Pid');
    xx += pidW * cw;
    if (multi) {
        head(xx, 'Gpu');
        xx += gpuW * cw;
    }
    head(xx, 'Program');
    const xr = X + W - cw;
    if (medW)
        head(xr, 'Enc/D', true);
    head(xr - medW * cw, 'Gpu%', true);
    head(xr - (medW + pctW) * cw, 'Vram', true);
    c.font = mono();
    if (!procs.length) {
        yy += lh;
        c.fillStyle = DIM;
        c.fillText(cut(d && d.platform === 'linux' ? 'no process with an open GPU this user can see' : d && d.platform === 'win32' ? 'per-process GPU use: n/a on Windows (nvidia-smi lists compute apps only)' : 'process list: Linux only', cols), X + cw, yy);
    }
    const room = Math.max(1, Math.floor((ph - lh * 1.6) / lh));
    const sorted = procs.slice().sort((a, b) => (b.gpu ?? -1) - (a.gpu ?? -1) || (b.vram ?? -1) - (a.vram ?? -1) || a.pid - b.pid);
    const fit = sorted.length > room ? Math.max(1, room - 1) : room;
    for (const p of sorted.slice(0, fit)) {
        yy += lh;
        xx = X + cw;
        c.fillStyle = DIM;
        c.fillText(String(p.pid), xx, yy);
        xx += pidW * cw;
        if (multi) {
            c.fillText(String(p.gi), xx, yy);
            xx += gpuW * cw;
        }
        c.fillStyle = HI;
        c.fillText(cut(p.name, nameW - 1), xx, yy);
        c.textAlign = 'right';
        if (medW) {
            c.fillStyle = p.media ? '#9b7bff' : DIM;
            c.fillText(p.media == null ? '—' : p.media.toFixed(0) + '%', xr, yy);
        }
        c.fillStyle = p.gpu == null ? DIM : heat(Math.min(100, p.gpu));
        c.fillText(p.gpu == null ? '—' : (p.gpu >= 100 ? '100' : p.gpu.toFixed(1)), xr - medW * cw, yy);
        c.fillStyle = '#ffc247';
        c.fillText(p.vram == null ? '—' : fmtBytes(p.vram), xr - (medW + pctW) * cw, yy);
        c.textAlign = 'left';
    }
    if (sorted.length > fit) {
        c.fillStyle = DIM;
        c.fillText(`+${sorted.length - fit} more`, X + cw, yy + lh);
    }
    c.restore();
}
export const createBoardCache = () => ({ cv: null, key: '', builds: 0 });
const CACHE_MAX_PX = 2400; // the cached static layer is at most this wide; closer than that it is drawn directly
/**
 * The landscape mainboard drawn anywhere at board unit (u, v) → canvas (x + u * s, y + v * s): the
 * Datacenter island of the world draws it crisp in display px. The static layer comes from a cached
 * bitmap (rebuilt when the layout, title or zoom step change) and only
 * the dynamic parts are drawn every frame. Text smaller than minPx is left out (level of detail:
 * zoomed out the board is its parts and lights, zoomed in every number is there). `opts.full`
 * labels the "full view" plate (top right); `opts.hot` outlines a part (boardParts id).
 */
export function renderBoardAt(c, at, L, h, info, opts = {}) {
    const t = info.t ?? performance.now() / 1000, dpr = info.dpr || 1;
    const countries = info.countries || [];
    const minPx = opts.minPx ?? 6 * dpr;
    const font = (u, w = 700) => `${w} ${u}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
    const lite = !!opts.lite;
    const cache = opts.cache;
    c.save();
    if (cache && L.BW * at.s <= CACHE_MAX_PX) {
        // the zoom step: a power of two at or above the drawn scale (never blurry), capped by the width
        const sc = Math.min(CACHE_MAX_PX / L.BW, Math.pow(2, Math.ceil(Math.log2(Math.max(1 / 16, at.s)))));
        const key = `${L.BW}x${L.BH}|${sc}|${sysDisks(h.last).slice(0, MAX_DRIVES).map((k) => k.kind).join('+')}`;
        if (!cache.cv || cache.key !== key) {
            const w = Math.ceil(L.BW * sc), hh = Math.ceil(L.BH * sc);
            const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, hh) : Object.assign(document.createElement('canvas'), { width: w, height: hh });
            const g = cv.getContext('2d');
            g.scale(sc, sc);
            drawBoard(g, L, h, countries, t, font, info, { st: true, dy: false, lite, show: (u) => u * sc >= minPx }, opts.full);
            cache.cv = cv;
            cache.key = key;
            cache.builds++;
        }
        c.drawImage(cache.cv, at.x, at.y, L.BW * at.s, L.BH * at.s);
        c.translate(at.x, at.y);
        c.scale(at.s, at.s);
    }
    else {
        c.translate(at.x, at.y);
        c.scale(at.s, at.s);
        drawBoard(c, L, h, countries, t, font, info, { st: true, dy: false, lite, show: (u) => u * at.s >= minPx }, opts.full);
    }
    drawBoard(c, L, h, countries, t, font, info, { st: false, dy: true, lite, show: (u) => u * at.s >= minPx }, opts.full);
    if (opts.hot) {
        const part = boardParts(L, countries, driveCount(h.last)).find((p) => boardPartKey(p) === opts.hot);
        if (part) {
            c.strokeStyle = '#ffffff';
            c.lineWidth = Math.max(2, 2 * dpr / at.s);
            c.strokeRect(part.x - 4, part.y - 4, part.w + 8, part.h + 8);
        }
    }
    c.restore();
}
/** A part's hit / hot key: 'header:<sid>', 'm2:<drive>' or the id. */
export const boardPartKey = (p) => (p.id === 'header' || p.id === 'm2' ? `${p.id}:${p.sid ?? ''}` : p.id);
/** The board's tappable parts, the topmost first (headers, the PCH and the full-view plate before the rest). */
export function boardParts(L, countries, nDrives = 1) {
    const out = [];
    if (L.full.w)
        out.push({ id: 'full', ...L.full });
    L.headers.forEach((r, i) => { if (countries[i])
        out.push({ id: 'header', sid: countries[i].sid, ...r }); });
    out.push({ id: 'pch', ...L.pch }, { id: 'vrm', ...L.vrm }, { id: 'cpu', ...L.cpu }, { id: 'ram', ...L.ram }, { id: 'net', ...L.net }, { id: 'legend', ...L.legend }, { id: 'gpu', ...L.pcie }, ...boardDrives(L, nDrives).map((r, i) => ({ id: 'm2', sid: String(i), ...r })), { id: 'nic', x: L.io.x, y: L.io.y, w: L.nic.x + L.nic.w - L.io.x, h: L.io.h }, { id: 'sys', x: L.cmos.x - L.cmos.r, y: Math.min(L.cmos.y - L.cmos.r, L.info.y), w: L.info.x + L.info.w - (L.cmos.x - L.cmos.r), h: Math.max(L.cmos.r * 2, L.info.h) });
    return out;
}
/** What a part of the board stands for, with its live numbers (tooltip / long-press). Only the sample's numbers. */
export function boardPartTip(id, d, k, drive = 0) {
    if (id === 'header')
        return k ? `${k.name} — ${k.sleeping ? 'asleep' : `${k.working} working · ${k.idle} idle${k.waiting ? ` · ${k.waiting} waiting` : ''}`}` : '';
    if (id === 'full')
        return 'Datacenter full view (B)';
    if (!d)
        return 'waiting for the first sample…';
    const mem = d.mem || {};
    if (id === 'legend')
        return 'Legend · load colours, RAM categories, disk / network lights';
    if (id === 'cpu') {
        const hw = d.cpuHw;
        return `CPU${hw && hw.model ? ` · ${hw.model}` : ''} · ${(d.cpu && d.cpu.cores && d.cpu.cores.length) || d.cores || '?'} threads · ${((d.cpu && d.cpu.total) || 0).toFixed(0)}%${hw && hw.temp != null ? ` · ${hw.temp.toFixed(0)}°C` : ''}${d.load ? ` · load ${d.load.map((x) => x.toFixed(2)).join(' ')}` : ''}`;
    }
    if (id === 'net') {
        const f = sysIfaces(d);
        return f.length ? 'Network · ' + f.map((x) => `${x.name} ${x.up ? `▲ ${fmtBytes(x.tx)}/s ▼ ${fmtBytes(x.rx)}/s` : 'no link'}`).join(' · ') : 'Network · n/a';
    }
    if (id === 'vrm')
        return `VRM · power phases lit with total CPU (${((d.cpu && d.cpu.total) || 0).toFixed(0)}%)`;
    if (id === 'ram') {
        if (!mem.total)
            return 'RAM · n/a';
        const p = mem.parts, T = mem.total;
        const rows = p ? ' · ' + RAM_CATS.map((k) => `${k.label} ${fmtBytes(p[k.k])}`).join(' · ') : '';
        const adv = dimmAdvice(d.dimms);
        return `RAM · ${fmtBytes(mem.used || 0)} / ${fmtBytes(T)} (${(((mem.used || 0) / T) * 100).toFixed(0)}%)${rows}${mem.swapTotal ? ` · swap ${fmtBytes(mem.swapUsed || 0)} / ${fmtBytes(mem.swapTotal)}` : ''}${adv ? ' · ' + adv : ''}`;
    }
    if (id === 'gpu') {
        const g = d.gpu && d.gpu[0];
        return g ? `GPU · ${g.model || g.name || 'GPU'} · ${g.busy == null ? '—' : g.busy.toFixed(0) + '%'}${g.vramTotal ? ` · VRAM ${fmtBytes(g.vramUsed || 0)}/${fmtBytes(g.vramTotal)}` : ''}${g.temp != null ? ` · ${g.temp.toFixed(0)}°C` : ''}${g.power != null ? ` · ${g.power.toFixed(0)}W` : ''}${(d.gpu || []).length > 1 ? ` · +${d.gpu.length - 1} GPU` : ''}` : 'PCIe x16 · no GPU reported';
    }
    if (id === 'm2') {
        const ds = sysDisks(d), i = Math.max(0, Math.min(ds.length - 1, drive)), dk = ds[i];
        if (!dk)
            return 'Drive · disk n/a';
        const more = i === MAX_DRIVES - 1 && ds.length > MAX_DRIVES ? ` · +${ds.length - MAX_DRIVES} more disks` : '';
        const ops = (n) => (n ? ` (${fmtOps(n)} IOPS)` : '');
        if (!dk.name)
            return `Disks · read ${fmtBytes(dk.read)}/s · write ${fmtBytes(dk.write)}/s`;
        return `${KIND_LABEL[dk.kind]} · ${dk.model || dk.name} (${dk.name})${dk.size ? ` · ${fmtBytes(dk.size)}` : ''} · ${dk.mount || 'not mounted'} · read ${fmtBytes(dk.read)}/s${ops(dk.rops)} · write ${fmtBytes(dk.write)}/s${ops(dk.wops)}${more}`;
    }
    if (id === 'nic')
        return d.net ? `NIC · ▲ ${fmtBytes(d.net.tx)}/s · ▼ ${fmtBytes(d.net.rx)}/s` : 'NIC · net n/a';
    if (id === 'sys')
        return [fmtUp(d.uptime), d.nproc ? `${d.nproc} processes` : ''].filter(Boolean).join(' · ') || 'CMOS';
    if (id === 'pch') {
        const crew = (d.procs || []).filter((p) => p.link).length;
        return `PCH · ${crew} crew processes · tap for the process list`;
    }
    return '';
}
export function portLight(k, t, reduced) {
    if (k.sleeping)
        return '#243b44';
    if (!k.working)
        return '#66ef91';
    return reduced || t % 0.625 < 0.16 ? '#eaffac' : '#187d4e';
}
function drawBoard(c, L, hist, countries, t, font, info, P, fullLabel) {
    const ST = P.st, DY = P.dy, lite = P.lite;
    const d = hist.last;
    const on = !!d;
    const cpu = on ? Math.max(0, Math.min(100, (d.cpu && d.cpu.total) || 0)) : 0;
    const cores = on ? (d.cpu && d.cpu.cores) || [] : [];
    const mem = (on && d.mem) || {};
    const memK = mem.total ? (mem.used || 0) / mem.total : 0;
    const net = on ? d.net : null, disk = on ? d.disk : null;
    const rx = net ? busy(net.rx) : 0, tx = net ? busy(net.tx) : 0, rd = disk ? busy(disk.read) : 0, wr = disk ? busy(disk.write) : 0;
    const gpu = on && d.gpu && d.gpu[0] ? d.gpu[0] : null;
    const R = (x, y, w, h, col) => { c.fillStyle = col; c.fillRect(x, y, w, h); };
    const text = (s0, x, y, u, col, align = 'left', w = 700) => { if (!s0 || !P.show(u))
        return; c.font = font(u, w); c.fillStyle = col; c.textAlign = align; c.textBaseline = 'middle'; c.fillText(s0, x, y); };
    // cut to the room, measured in the font actually used (the full view enlarges small text)
    const fitW = (s0, u, w, wt = 700) => {
        if (!s0)
            return '';
        c.font = font(u, wt);
        const fw = c.measureText(s0).width;
        return fw <= w ? s0 : cut(s0, Math.max(3, Math.floor((s0.length * w) / fw)));
    };
    const glowAt = (x, y, rad, col, a) => { if (lite)
        return; const g = c.createRadialGradient(x, y, 0, x, y, rad); g.addColorStop(0, hexA(col, a)); g.addColorStop(1, hexA(col, 0)); c.fillStyle = g; c.fillRect(x - rad, y - rad, rad * 2, rad * 2); };
    // the PCB: solder mask, a faint grid, mounting holes with rune rings (the magic half)
    const holes = [[16, 16], [L.BW - 16, 16], [16, L.BH - 16], [L.BW - 16, L.BH - 16]];
    if (ST) {
        R(0, 0, L.BW, L.BH, PCB);
        c.fillStyle = PCB_L;
        for (let x = 0; x < L.BW; x += 20)
            c.fillRect(x, 0, 1, L.BH);
        for (let y = 0; y < L.BH; y += 20)
            c.fillRect(0, y, L.BW, 1);
        c.strokeStyle = hexA(MAGIC, 0.45);
        c.lineWidth = 2;
        c.strokeRect(3, 3, L.BW - 6, L.BH - 6);
        for (const [hx, hy] of holes) {
            c.fillStyle = GOLD;
            c.beginPath();
            c.arc(hx, hy, 9, 0, Math.PI * 2);
            c.fill();
            c.fillStyle = '#04060c';
            c.beginPath();
            c.arc(hx, hy, 5, 0, Math.PI * 2);
            c.fill();
        }
    }
    if (DY && !lite)
        for (const [hx, hy] of holes) {
            c.strokeStyle = hexA(MAGIC, 0.5 + 0.3 * Math.sin(t * 2 + hx));
            c.lineWidth = 1;
            c.beginPath();
            c.arc(hx, hy, 13, 0, Math.PI * 2);
            c.stroke();
        }
    // copper traces (under the parts) with pulses that follow the real numbers
    const level = { cpu: cpu / 100, mem: Math.max(memK * 0.6, cpu / 200), net: Math.max(rx, tx), disk: Math.max(rd, wr), gpu: gpu && gpu.busy != null ? gpu.busy / 100 : 0 };
    for (const tr of L.traces) {
        const lv = level[tr.kind];
        // the copper: static at its base shade (the GPU's lanes only when a GPU is reported), brighter with the load
        const base = tr.kind === 'gpu' ? DY && !!gpu : ST;
        const extra = DY && tr.kind !== 'gpu' && lv > 0.02 ? 0.3 * lv : 0;
        if (base || extra)
            for (let ln = 0; ln < tr.lanes; ln++) {
                const off = (ln - (tr.lanes - 1) / 2) * 5;
                c.strokeStyle = hexA(COPPER, base ? 0.55 + (tr.kind === 'gpu' ? 0.3 * lv : 0) : extra);
                c.lineWidth = 2;
                c.beginPath();
                tr.pts.forEach((p, i) => { const q = { x: p.x + (tr.pts.length > 1 && Math.abs(tr.pts[Math.min(i + 1, tr.pts.length - 1)].x - p.x) < 1 ? off : 0), y: p.y + off }; if (i)
                    c.lineTo(q.x, q.y);
                else
                    c.moveTo(q.x, q.y); });
                c.stroke();
            }
        if (!DY || lite || (tr.kind === 'gpu' && !gpu))
            continue;
        // pulses: more and faster with the load; none when idle
        const n = lv <= 0.02 ? 0 : 1 + Math.round(lv * 4);
        const speed = 0.15 + 0.6 * lv;
        const pc = tr.kind === 'net' ? MAGIC : tr.kind === 'disk' ? '#7dff6a' : tr.kind === 'gpu' ? '#ff9f80' : tr.kind === 'mem' ? '#ffc247' : CYAN;
        for (let i = 0; i < n; i++) {
            const p = along(tr.pts, (t * speed + i / n) % 1);
            glowAt(p.x, p.y, 10, pc, 0.55);
            R(p.x - 2.5, p.y - 2.5, 5, 5, '#ffffff');
        }
    }
    if (DY) {
        const north = L.ports.some(p => p.side === 'top');
        if (north && P.show(18))
            R(30, 23, 295, 25, PCB);
        text((info.title || 'Datacenter — this machine').toUpperCase(), L.title.x + 14, north ? 36 : L.title.y, 18, SILK, 'left', 800);
        if (fullLabel && L.full.w && P.show(13)) {
            const f = L.full;
            R(f.x, f.y, f.w, f.h, '#11141c');
            c.strokeStyle = hexA(CYAN, 0.8);
            c.lineWidth = 2;
            c.strokeRect(f.x + 1, f.y + 1, f.w - 2, f.h - 2);
            text('▣ ' + fullLabel, f.x + f.w / 2, f.y + f.h / 2, 13, CYAN, 'center', 800);
        }
    }
    // rear I/O + NIC: RJ45 jacks with link / activity LEDs, the PHY chip
    const io = L.io;
    const jacks = Math.min(2, Math.max(1, Math.floor((io.h - 10) / 56)));
    if (ST) {
        R(io.x, io.y, io.w, io.h, '#5a6070');
        R(io.x + 3, io.y + 3, io.w - 6, io.h - 6, '#8a92a8');
        for (let j = 0; j < jacks; j++) {
            const jy = io.y + 8 + j * 56;
            R(io.x + 8, jy, io.w - 16, 46, '#1a1e2a');
            R(io.x + 16, jy + 10, io.w - 32, 24, '#05070c');
        }
        for (let j = 0; j < 3 && 8 + (2 + j) * 56 + 30 < io.h; j++) {
            const uy = io.y + 8 + (2 + j) * 56;
            R(io.x + 14, uy, io.w - 28, 22, '#2a3d8a');
            R(io.x + 20, uy + 6, io.w - 40, 10, '#0c1430');
        }
        chip(c, L.nic, 'NIC', '#20242e', P);
    }
    if (DY) {
        for (let j = 0; j < jacks; j++) {
            const jy = io.y + 8 + j * 56;
            const link = !!net, act = j === 0 ? tx : rx;
            R(io.x + 10, jy + 38, 10, 6, link ? '#4fd16a' : '#1e2a20');
            const blink = act > 0.02 && Math.floor(t * (4 + 14 * act) + j) % 2 === 0;
            R(io.x + io.w - 20, jy + 38, 10, 6, blink ? '#ffc247' : '#3a2e14');
        }
        chipGlow(c, L.nic, t, net ? MAGIC : null, Math.max(rx, tx));
        // landscape: the network card below says it per interface; the phone board shows the total by the NIC
        if (L.portrait) {
            const nx = L.nic.x + L.nic.w + 12, ny = L.nic.y + 20;
            text(fitW(net ? `▲ ${fmtBytes(net.tx)}/s` : 'net n/a', 14, L.pch.x - nx - 6), nx, ny, 14, '#c9b8ff');
            text(fitW(net ? `▼ ${fmtBytes(net.rx)}/s` : '', 14, L.pch.x - nx - 6), nx, ny + 20, 14, '#9fe8ff');
        }
    }
    drawNetCard(c, L, d, t, P, text, fitW, R);
    drawLegend(c, L, P, text, fitW, R);
    // VRM: power phases (chokes) glowing with total CPU
    const v = L.vrm, phases = 8, pw = v.w / phases;
    const lit = Math.round((cpu / 100) * phases + (cpu > 1 ? 0.5 : 0));
    for (let i = 0; i < phases; i++) {
        const x = v.x + i * pw + 4, on2 = i < lit;
        if (ST) {
            R(x, v.y, pw - 8, v.h - 14, '#2a2e3a');
            R(x + 3, v.y + 3, pw - 14, v.h - 20, '#3a3e4c');
            R(x + 2, v.y + v.h - 10, pw - 12, 8, '#15171e');
        }
        if (DY && on2) {
            R(x + 3, v.y + 3, pw - 14, v.h - 20, heat((i + 1) / phases * 100));
            glowAt(x + (pw - 8) / 2, v.y + (v.h - 14) / 2, pw * 0.7, heat((i + 1) / phases * 100), 0.35 + 0.15 * Math.sin(t * 6 + i));
        }
    }
    if (DY)
        text(`VRM · ${lit}/${phases} PHASES`, v.x, v.y - 10, 13, SILK_D);
    // CPU socket: retention frame, IHS, one die per core lit by its load (core number, %, clock);
    // total, temperature, model, average clock and load avg on the silkscreen
    const cp = L.cpu;
    const hw = d && d.cpuHw ? d.cpuHw : null;
    if (ST) {
        R(cp.x - 8, cp.y - 8, cp.w + 16, cp.h + 16, '#3a3f4c');
        R(cp.x, cp.y, cp.w, cp.h, '#1a1d26');
    }
    if (DY) {
        c.strokeStyle = hexA(CYAN, 0.25 + 0.5 * cpu / 100);
        c.lineWidth = 3;
        c.strokeRect(cp.x + 10, cp.y + 10, cp.w - 20, cp.h - 20);
        glowAt(cp.x + cp.w / 2, cp.y + cp.h / 2, cp.w * 0.7, CYAN, 0.05 + 0.25 * cpu / 100);
        // rune circle etched under the dies (magic): turns with the load
        c.save();
        c.translate(cp.x + cp.w / 2, cp.y + cp.h / 2);
        c.rotate(lite ? 0 : t * (0.05 + cpu / 400));
        c.strokeStyle = hexA(MAGIC, 0.35);
        c.lineWidth = 2;
        c.beginPath();
        c.arc(0, 0, Math.min(cp.w, cp.h) * 0.44, 0, Math.PI * 2);
        c.stroke();
        for (let i = 0; i < 12; i++) {
            const a = (i / 12) * Math.PI * 2, rr = Math.min(cp.w, cp.h) * 0.44;
            R(Math.cos(a) * rr - 3, Math.sin(a) * rr - 3, 6, 6, hexA(MAGIC, 0.6));
        }
        c.restore();
        const n = Math.max(1, cores.length || 1);
        const inner = L.portrait ? { x: cp.x + 20, y: cp.y + 18, w: cp.w - 40, h: cp.h - 104 } : { x: cp.x + 30, y: cp.y + 28, w: cp.w - 60, h: cp.h - 116 };
        // the grid: dies about 1.3 : 1, as few empty places as possible (12 cores → 4 × 3, not 5 + 5 + 2)
        let gcols = 1, best = Infinity;
        for (let cc = 1; cc <= n; cc++) {
            const rr = Math.ceil(n / cc), score = Math.abs(Math.log((inner.w / cc) / (inner.h / rr) / 1.3)) + (cc * rr - n) / n;
            if (score < best) {
                best = score;
                gcols = cc;
            }
        }
        const grows = Math.ceil(n / gcols);
        const cw0 = inner.w / gcols, ch0 = inner.h / grows;
        const freq = hw && hw.freq && hw.freq.length === cores.length ? hw.freq : null;
        for (let i = 0; i < n; i++) {
            const v0 = cores.length ? Math.max(0, Math.min(100, cores[i])) : 0;
            const x = inner.x + (i % gcols) * cw0, y = inner.y + Math.floor(i / gcols) * ch0;
            R(x + 2, y + 2, cw0 - 4, ch0 - 4, '#0c0f16');
            R(x + 4, y + 4, cw0 - 8, ch0 - 8, cores.length ? mixHex('#1a2230', heat(v0), 0.25 + 0.75 * v0 / 100) : '#1a2230');
            if (v0 > 60)
                glowAt(x + cw0 / 2, y + ch0 / 2, cw0 * 0.6, heat(v0), 0.25);
            if (cw0 < 34 || ch0 < 26 || !cores.length)
                continue;
            const ink = v0 >= 35 ? '#0b0d14' : '#ffffff', sub = v0 >= 35 ? '#1b2030' : SILK;
            const big = ch0 >= 56;
            if (big)
                text(`C${i}`, x + 9, y + 13, 10, sub, 'left', 700);
            text(`${Math.round(v0)}%`, x + cw0 / 2, y + ch0 / 2 + (big ? 1 : 0), Math.min(20, ch0 * 0.36), ink, 'center', 800);
            if (big && freq && freq[i])
                text(`${(freq[i] / 1000).toFixed(2)} GHz`, x + cw0 / 2, y + ch0 - 13, 10, sub, 'center', 700);
        }
        const by0 = cp.y + cp.h - (L.portrait ? 80 : 84);
        text(`${cpu.toFixed(0)}%`, cp.x + 26, by0 + 24, L.portrait ? 30 : 36, heat(cpu), 'left', 800);
        if (hw && hw.temp != null)
            text(`${hw.temp.toFixed(0)}°C`, cp.x + 26, by0 + 60, 16, hw.temp >= 90 ? '#ff4d5e' : hw.temp >= 75 ? '#ffd23f' : '#9fe8ff', 'left', 800);
        const rx0 = cp.x + cp.w - 22, tw0 = cp.w - 150;
        const avg = freq ? freq.reduce((a, b) => a + b, 0) / freq.length : 0;
        text(fitW(hw && hw.model ? hw.model.replace(/\s+(CPU\s+)?Processor$/i, '').replace(/\(R\)|\(TM\)/g, '') : 'CPU', 12, tw0), rx0, by0 + 12, 12, SILK, 'right');
        text(fitW(`${cores.length || (d && d.cores) || '?'} THREADS${avg ? ` · AVG ${(avg / 1000).toFixed(2)} GHz` : ''}`, 12, tw0), rx0, by0 + 34, 12, SILK, 'right');
        if (d && d.load)
            text(fitW(`LOAD ${d.load.map((x) => x.toFixed(2)).join(' ')}`, 12, tw0), rx0, by0 + 56, 12, SILK_D, 'right');
        if (d && d.platform !== 'linux' && !d.net && !d.disk)
            text(`${d.platform}: CPU + memory only`, cp.x + cp.w / 2, cp.y + cp.h + 2, 12, SILK_D, 'center');
        else if (d && d.platform === 'win32')
            text('win32 · no CPU temperature / load average (need admin)', cp.x + cp.w / 2, cp.y + cp.h + 2, 12, SILK_D, 'center');
    }
    // RAM card: zoomed out, the memory sticks filling with memory used; close up (and in the full
    // view) one labelled row per category, the swap devices, the real memory slots and the top RAM list
    drawRamCard(c, L, d, t, P, text, fitW, R, (u) => parseFloat(font(u).split(' ')[1]) || u);
    // PCIe x16: the GPU card when the machine reports one, else the empty slot
    const pc = L.pcie;
    if (ST) {
        R(pc.x + 30, pc.y + pc.h / 2 - 8, pc.w - 60, 16, '#151820');
        R(pc.x + 34, pc.y + pc.h / 2 - 4, pc.w - 68, 8, '#2a2e38');
    }
    if (DY && gpu) {
        const gb = gpu.busy == null ? null : Math.max(0, Math.min(100, gpu.busy));
        R(pc.x, pc.y, pc.w, pc.h, '#1c1f28');
        R(pc.x + 4, pc.y + 4, pc.w - 8, pc.h - 8, '#262a36');
        c.strokeStyle = hexA('#ff9f80', 0.3 + 0.6 * (gb || 0) / 100);
        c.lineWidth = 3;
        c.strokeRect(pc.x + 6, pc.y + 6, pc.w - 12, pc.h - 12);
        // two fans on the left, spinning with GPU busy (the fan RPM when the card reports it)
        const fr = Math.min(pc.h * 0.33, pc.w * 0.075), spin = gpu.fanPct != null ? gpu.fanPct / 100 : (gb || 0) / 100;
        const fans = pc.w >= 600 ? 2 : 1;
        for (let f = 0; f < fans; f++) {
            const fx = pc.x + 14 + fr + f * (2 * fr + 8), fy = pc.y + pc.h / 2;
            c.fillStyle = '#0c0e14';
            c.beginPath();
            c.arc(fx, fy, fr, 0, Math.PI * 2);
            c.fill();
            const a0 = lite ? 0 : t * (0.5 + 8 * spin) * (f ? -1 : 1);
            c.fillStyle = '#4d5366';
            for (let b = 0; b < 7; b++) {
                const a = a0 + (b / 7) * Math.PI * 2;
                c.beginPath();
                c.moveTo(fx, fy);
                c.arc(fx, fy, fr * 0.9, a, a + 0.5);
                c.closePath();
                c.fill();
            }
            c.fillStyle = hexA('#ff9f80', 0.4 + 0.5 * (gb || 0) / 100);
            c.beginPath();
            c.arc(fx, fy, fr * 0.25, 0, Math.PI * 2);
            c.fill();
        }
        // big %, the name, VRAM + temperature / power
        const gw = Math.min(pc.w * 0.3, 190), gx = pc.x + pc.w - gw - 12;
        const tx0 = pc.x + 14 + fans * (2 * fr + 8) + 14, small = L.portrait ? 10 : 12, tw = gx - tx0 - 8;
        text(gb == null ? '—' : `${gb.toFixed(0)}%`, tx0, pc.y + pc.h * 0.27, L.portrait ? 24 : 34, gb == null ? SILK_D : heat(gb), 'left', 800);
        text(fitW(gpu.model || gpu.name || 'GPU', small, tw), tx0, pc.y + pc.h * 0.54, small, SILK);
        if (gpu.vramTotal)
            text(fitW(`VRAM ${fmtBytes(gpu.vramUsed || 0)}/${fmtBytes(gpu.vramTotal)}`, small, tw), tx0, pc.y + pc.h * 0.72, small, '#ffc247');
        const tp = [gpu.temp != null ? `${gpu.temp.toFixed(0)}°C` : '', gpu.power != null ? `${gpu.power.toFixed(0)}W` : ''].filter(Boolean).join(' · ');
        if (tp)
            text(fitW(tp, small, tw), tx0, pc.y + pc.h * 0.88, small, gpu.temp != null && gpu.temp >= 85 ? '#ff4d5e' : '#ff9f80');
        // mini history: GPU % (orange) and VRAM % (amber), newest at the right
        const gh = hist.gpus[0];
        const gy = pc.y + 12, ghh = pc.h - 36;
        R(gx, gy, gw, ghh, '#10131b');
        c.strokeStyle = hexA(SILK_D, 0.25);
        c.lineWidth = 1;
        for (let k = 1; k < 4; k++) {
            c.beginPath();
            c.moveTo(gx, gy + (ghh * k) / 4);
            c.lineTo(gx + gw, gy + (ghh * k) / 4);
            c.stroke();
        }
        if (gh) {
            const line = (vals, col, fill) => {
                const n = Math.max(2, Math.min(vals.length, 60)), v = vals.slice(-n);
                if (v.length < 2)
                    return;
                const X = (i) => gx + gw - ((v.length - 1 - i) / (n - 1)) * gw, Y = (x) => gy + ghh - (Math.max(0, Math.min(100, x)) / 100) * ghh;
                c.beginPath();
                v.forEach((x, i) => (i ? c.lineTo(X(i), Y(x)) : c.moveTo(X(i), Y(x))));
                if (fill) {
                    c.lineTo(X(v.length - 1), gy + ghh);
                    c.lineTo(X(0), gy + ghh);
                    c.closePath();
                    c.fillStyle = hexA(col, 0.25);
                    c.fill();
                }
                else {
                    c.strokeStyle = col;
                    c.lineWidth = 2;
                    c.stroke();
                }
            };
            line(gh.vram, '#ffc247', true);
            line(gh.busy, '#ff9f80', false);
        }
        text('GPU%', gx + 4, gy + 9, 9, '#ff9f80');
        text('VRAM%', gx + 34, gy + 9, 9, '#ffc247');
        text('▸ NVTOP', gx + gw, pc.y + pc.h - 13, small, CYAN, 'right');
    }
    else if (DY)
        text('PCIe x16 · no GPU reported', pc.x + pc.w / 2, pc.y + pc.h / 2 - 24, 13, SILK_D, 'center');
    // the drive bay: one drive per physical disk (an M.2 stick for NVMe, a SATA drive for sd*), each
    // with its own read (green) / write (amber) activity LEDs and its model, mount and rates on the label
    const disks = sysDisks(d);
    boardDrives(L, Math.max(1, disks.length)).forEach((m, i) => {
        const dk = disks[i] || null;
        const sata = !!dk && dk.kind === 'sata';
        if (ST) {
            if (sata) {
                // a 2.5" / 3.5" drive seen from above: metal case, label, SATA data + power connectors
                R(m.x, m.y, m.w, m.h, '#4a505c');
                R(m.x + 2, m.y + 2, m.w - 4, m.h - 4, '#2c3039');
                R(m.x + 26, m.y + 4, m.w - 46, m.h - 8, '#161a22');
                R(m.x + m.w - 12, m.y + m.h * 0.12, 8, m.h * 0.26, GOLD);
                R(m.x + m.w - 12, m.y + m.h * 0.46, 8, m.h * 0.42, GOLD);
                for (const yy of [m.y + 6, m.y + m.h - 6]) {
                    c.fillStyle = '#8a8e9a';
                    c.beginPath();
                    c.arc(m.x + 8, yy, 2.5, 0, Math.PI * 2);
                    c.fill();
                }
            }
            else {
                // an M.2 stick: controller, NAND packages, gold fingers with the key notch
                R(m.x, m.y, m.w, m.h, '#1b2a3a');
                R(m.x + 4, m.y + 4, 20, m.h - 8, '#0d1016');
                const nx = m.x + 28, nw = m.w - 50;
                for (let k = 0; k < 3; k++)
                    R(nx + (k * nw) / 3, m.y + 4, nw / 3 - 4, m.h - 8, '#14161e');
                R(m.x + m.w - 16, m.y + 5, 10, m.h - 10, GOLD);
                R(m.x + m.w - 16, m.y + m.h * 0.62, 10, 3, '#1b2a3a');
                c.fillStyle = GOLD;
                c.beginPath();
                c.arc(m.x + 2, m.y + m.h / 2, 3, 0, Math.PI * 2);
                c.fill();
            }
        }
        if (!DY)
            return;
        const lr = !!dk && diskLed(dk.read, t, i * 0.37), lw = !!dk && diskLed(dk.write, t, i * 0.37 + 0.5);
        const ly = m.h >= 30 ? [m.y + m.h * 0.3 - 4, m.y + m.h * 0.66 - 4] : [m.y + m.h / 2 - 4, m.y + m.h / 2 - 4];
        const lx = m.h >= 30 ? [m.x + 9, m.x + 9] : [m.x + 5, m.x + 15];
        R(lx[0], ly[0], 9, 8, lr ? '#7dff6a' : '#14301a');
        R(lx[1], ly[1], 9, 8, lw ? '#ffc247' : '#3a2e14');
        if (lr)
            glowAt(lx[0] + 4.5, ly[0] + 4, 13, '#7dff6a', 0.3 + 0.4 * busy(dk.read));
        if (lw)
            glowAt(lx[1] + 4.5, ly[1] + 4, 13, '#ffc247', 0.3 + 0.4 * busy(dk.write));
        const tx0 = m.x + 30, tw = m.w - 50;
        if (!dk) {
            text('disk n/a', tx0, m.y + m.h / 2, 11, SILK_D);
            return;
        }
        const fit = (s0, u) => fitW(s0, u, tw);
        const head = dk.name ? dk.model || dk.name : 'ALL DISKS';
        const where = dk.name ? [dk.name, dk.size ? fmtBytes(dk.size) : '', dk.mount || 'not mounted'].filter(Boolean).join(' · ') : '';
        const rate = (lbl, bps, ops) => `${lbl} ${fmtBytes(bps)}/s${ops ? ' ' + fmtOps(ops) : ''}`;
        if (m.h >= 44) {
            const u = 10;
            text(fit(head, u), tx0, m.y + m.h * 0.2, u, SILK);
            text(fit(where, 9), tx0, m.y + m.h * 0.48, 9, SILK_D);
            text(fitW(rate('R', dk.read, dk.rops), u, tw / 2 - 2), tx0, m.y + m.h * 0.78, u, '#b8ffb0');
            text(fitW(rate('W', dk.write, dk.wops), u, tw / 2), tx0 + tw / 2, m.y + m.h * 0.78, u, '#ffe0a0');
        }
        else {
            const u = Math.max(6, Math.min(10, m.h / 3));
            text(fit(dk.name ? `${head} · ${dk.mount || dk.name}` : head, u), tx0, m.y + m.h * 0.3, u, SILK);
            text(fitW(rate('R', dk.read, dk.rops), u, tw / 2 - 2), tx0, m.y + m.h * 0.72, u, '#b8ffb0');
            text(fitW(rate('W', dk.write, dk.wops), u, tw / 2), tx0 + tw / 2, m.y + m.h * 0.72, u, '#ffe0a0');
        }
    });
    // CMOS cell + uptime / load / clock silkscreen
    const cm = L.cmos;
    if (ST) {
        c.fillStyle = '#b8bcc8';
        c.beginPath();
        c.arc(cm.x, cm.y, cm.r, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = '#8a8e9a';
        c.beginPath();
        c.arc(cm.x, cm.y, cm.r * 0.8, 0, Math.PI * 2);
        c.fill();
        text('CR2032', cm.x, cm.y, 10, '#2a2e38', 'center', 800);
    }
    const inf = L.info;
    if (DY) {
        text(fmtUp(d ? d.uptime : null).toUpperCase() || 'UP —', inf.x, inf.y + 12, 13, SILK);
        text(d && d.nproc ? `${d.nproc} PROCS` : '', inf.x, inf.y + 32, 12, SILK_D);
        text(mem.swapTotal ? `SWAP ${fmtBytes(mem.swapUsed || 0)}/${fmtBytes(mem.swapTotal)}` : 'NO SWAP', inf.x, inf.y + 52, 12, '#ff9bd9');
    }
    // PCH: the chipset, holds the process lists (tap)
    if (ST)
        chip(c, L.pch, 'PCH', '#1b1e28', P);
    if (DY) {
        const crew = d ? (d.procs || []).filter((p) => p.link).length : 0;
        chipGlow(c, L.pch, t, crew ? '#ff4fd8' : null, Math.min(1, crew / 6));
        text(`${crew} CREW PROCS`, L.pch.x + L.pch.w / 2, L.pch.y + L.pch.h * 0.64, 12, '#ff9bea', 'center');
        text('▸ ' + (info.listsLabel || 'PROCESSES'), L.pch.x + L.pch.w / 2, L.pch.y + L.pch.h * 0.84, 12, CYAN, 'center');
    }
    // The map has physical ports. The standalone view lists the live counts instead.
    if (DY)
        L.headers.forEach((r, i) => {
            const k = countries[i];
            if (!k)
                return;
            const col = k.sleeping ? '#8793aa' : k.color;
            const led = portLight(k, t, !!info.reduced);
            const port = L.ports[i];
            if (!port) {
                R(r.x, r.y, r.w, r.h, '#101c27');
                R(r.x, r.y, 4, r.h, col);
                R(r.x + 12, r.y + 10, 9, 9, led);
                text(fitW(k.name, 14, r.w - 34), r.x + 28, r.y + r.h * 0.34, 14, col, 'left', 800);
                const status = k.sleeping ? 'asleep' : `${k.working} working · ${k.idle} idle${k.waiting ? ` · ${k.waiting} waiting` : ''}`;
                text(fitW(status, 12, r.w - 20), r.x + 12, r.y + r.h * 0.74, 12, k.sleeping ? SILK_D : k.waiting ? '#ffc247' : SILK);
                return;
            }
            // Local +x points out to sea. Draw outside the bitmap cache so the boot is never clipped.
            const { x, y, normal: n, pitch } = port;
            c.save();
            c.translate(x, y);
            c.rotate(Math.atan2(n.y, n.x));
            const lamp = () => { R(-16, 6, 14, 13, PORT_INK); R(-14, 8, 10, 9, led); if (!k.sleeping)
                glowAt(-9, 12, 17, led, 0.6); };
            if (k.ley)
                crystalPort(c, R, glowAt, lamp, k, info.reduced ? 0 : t);
            else
                opticalPort(R, lamp, k.color);
            c.restore();
            if (!P.show(13))
                return;
            const side = !!n.x;
            // Put the names in separate slots, including when two ports flank the centre.
            const dense = pitch < 176;
            const dir = !dense && x > L.BW / 2 ? -1 : 1;
            const limit = side ? (pitch < 74 ? 63 : 90) : Math.min(120, dense ? pitch - 65 : pitch / 2 - 44);
            const label = fitW(k.name, 15, Math.max(32, limit), 800), w = c.measureText(label).width + 10;
            const cx = side ? x + n.x * (w / 2 + (pitch < 74 ? 29 : 3)) : x + dir * (32 + w / 2);
            const cy = side ? y - (pitch < 74 ? 26 : 36) : y + n.y * 22;
            R(cx - w / 2, cy - 10, w, 20, '#071525');
            text(label, cx, cy, 15, k.sleeping ? '#b6c4d5' : col, 'center', 800);
        });
    if (DY && !countries.length)
        text('no country connected yet', L.BW / 2, L.BH - 30, 13, SILK_D, 'center');
    if (DY && !d)
        text('waiting for the first sample…', L.cpu.x + L.cpu.w / 2, L.cpu.y + L.cpu.h / 2, 16, SILK_D, 'center');
}
const PORT_INK = '#030d1c';
/** The port of a computer node with the plug of its fibre in it. */
function opticalPort(R, lamp, color) {
    const steel = '#8297ae', shine = '#e4f4ff';
    // Stamped steel cage, folded rails, recessed black mouth and link window.
    R(-19, -25, 44, 50, PORT_INK);
    R(-17, -23, 40, 46, steel);
    R(-17, -23, 39, 4, shine);
    R(-17, -19, 5, 38, '#b8ccdd');
    R(-17, 19, 40, 4, '#405776');
    for (const dy of [-16, -8, 0])
        R(-13, dy, 7, 4, '#3e5367');
    R(-4, -20, 28, 40, '#425773');
    R(-1, -17, 26, 34, PORT_INK);
    lamp();
    // Ceramic ferrule, keyed LC shell, spring latch and ribbed strain relief.
    R(4, -9, 20, 18, '#9aaabd');
    R(4, -9, 20, 6, shine);
    R(12, -14, 34, 28, PORT_INK);
    R(15, -12, 28, 24, color);
    R(15, -12, 28, 4, '#ffffff99');
    R(15, 7, 28, 5, '#00000066');
    R(18, -5, 23, 10, PORT_INK);
    R(20, -3, 23, 5, shine);
    R(27, -6, 8, 4, steel);
    R(43, -12, 16, 24, PORT_INK);
    R(59, -9, 13, 18, PORT_INK);
    for (let j = 0; j < 4; j++) {
        const a = 46 + j * 6, b = 10 - j;
        R(a, -b, 5, b * 2, color);
        R(a, -b, 5, 3, '#ffffff80');
        R(a, b - 3, 5, 3, '#00000066');
    }
}
/** The port of a city: the crystal in which its ley-line ends, set in gold. It breathes while agents work, and is dull while the city sleeps. */
function crystalPort(c, R, glowAt, lamp, k, t) {
    const shard = (from, half, to, col) => {
        c.fillStyle = col;
        c.beginPath();
        c.moveTo(from, 0);
        c.lineTo(14, -half);
        c.lineTo(to, 0);
        c.lineTo(14, half);
        c.fill();
    };
    R(-19, -25, 38, 50, PORT_INK);
    R(-17, -23, 34, 46, '#b8862e');
    R(-17, -23, 34, 3, '#ffe9b0');
    R(-17, 20, 34, 3, '#6b4a12');
    R(-13, -19, 30, 38, '#1c0636');
    lamp();
    if (!k.sleeping)
        glowAt(22, 0, k.working ? 62 : 40, k.color, k.working ? 0.55 + 0.2 * Math.sin(t * 4) : 0.4);
    shard(-8, 19, 60, PORT_INK);
    shard(-4, 16, 55, k.sleeping ? '#5d6b80' : k.color);
    shard(2, 9, 44, k.sleeping ? '#8593a8' : '#ffffff80');
    shard(7, 4, 30, k.sleeping ? '#a9b5c6' : '#ffffff');
    for (const y of [-21, 13]) {
        R(5, y, 14, 8, PORT_INK);
        R(6, y + 1, 12, 6, '#ffd479');
    } // the claws
}
/** The RAM categories, in the order the rows show them (parseMemParts keys), with their colours. */
export const RAM_CATS = [
    { k: 'apps', label: 'Apps', col: '#ffc247', note: 'memory of running programs' },
    { k: 'shared', label: 'Shared · tmpfs', col: '#ff7ad9', note: 'tmpfs (/tmp) + shared memory' },
    { k: 'kernel', label: 'Kernel', col: '#ff6b5e', note: 'unreclaimable slab, stacks, page tables' },
    { k: 'buffers', label: 'Buffers', col: '#9fd8ff', note: 'block device buffers' },
    { k: 'cache', label: 'Cache', col: '#4f9dff', note: 'file cache, given back when needed' },
    { k: 'free', label: 'Free', col: '#4fd16a', note: 'not used at all' },
];
const HUGE_COL = '#c9a0ff', SWAP_COL = '#ff9bd9';
/** "P0 CHANNEL A" + "DIMM 0" → "CH A · DIMM 0" (the bank as the board prints it, shortened). */
export function dimmSlotName(x) {
    const bank = x.bank ? x.bank.replace(/^P\d+\s+/i, '').replace(/^CHANNEL\s*/i, 'CH ') : '';
    return bank ? `${bank} · ${x.locator}` : x.locator;
}
/** "Team Group Inc" → "Team Group" (company suffixes off, to leave room for the part number). */
const shortMaker = (m) => (m || '').replace(/[,.]?\s+(Inc\.?|Co\.?,?\s*Ltd\.?|Corp(oration)?\.?|Ltd\.?|LLC|GmbH)$/i, '').trim();
/**
 * A short advisory when the memory runs slower than its sticks are rated for, from the slots' own
 * numbers only: "running 3600 of 5200 MT/s · uneven 3-stick setup (CH A 2 · CH B 1) · mixed
 * 5200/5600 kits". null = nothing to say (no data, or running at the rated speed).
 */
export function dimmAdvice(dimms) {
    const pop = (dimms || []).filter((x) => x.size != null);
    const conf = pop.map((x) => x.conf).filter((x) => x != null);
    const rated = pop.map((x) => x.speed).filter((x) => x != null);
    if (!conf.length || !rated.length)
        return null;
    const run = Math.max(...conf), lo = Math.min(...rated), hi = Math.max(...rated);
    if (run >= lo)
        return null;
    const out = [`running ${run} of ${lo} MT/s`];
    const banks = new Map();
    for (const x of dimms || [])
        if (x.bank)
            banks.set(x.bank, (banks.get(x.bank) || 0) + (x.size != null ? 1 : 0));
    const counts = [...banks.values()];
    if (counts.length > 1 && Math.min(...counts) !== Math.max(...counts)) {
        out.push(`uneven ${pop.length}-stick setup (${[...banks].map(([b, k]) => `${dimmSlotName({ bank: b, locator: '' }).replace(/ · $/, '')} ${k}`).join(' · ')})`);
    }
    else if (pop.length % 2)
        out.push(`${pop.length} sticks (odd)`);
    if (hi !== lo)
        out.push(`mixed ${[...new Set(rated)].sort((a, b) => a - b).join('/')} sticks`);
    return out.join(' · ');
}
/** Words of s0 in lines that fit w (measured by fit; the last line cut). */
function wrapFit(fit, s0, u, w, maxLines) {
    const words = s0.split(' '), out = [];
    let cur = '';
    for (const wd of words) {
        const next = cur ? cur + ' ' + wd : wd;
        if (fit(next, u, w) === next || !cur)
            cur = next;
        else {
            out.push(cur);
            cur = wd;
        }
    }
    if (cur)
        out.push(cur);
    if (out.length > maxLines) {
        const keep = out.slice(0, maxLines);
        keep[maxLines - 1] = out.slice(maxLines - 1).join(' ');
        return keep.map((l) => fit(l, u, w));
    }
    return out.map((l) => fit(l, u, w));
}
/** A bar in DIMM-chip style: gold fingers at the left, a row of chips filled up to k (0..1) in col. */
function chipBar(R, x, y, w, h, k, col) {
    R(x, y, w, h, '#0f2a1d');
    R(x, y, 4, h, GOLD);
    const n = Math.max(4, Math.floor((w - 8) / 13)), cw = (w - 8) / n;
    const lit = Math.max(0, Math.min(1, k)) * n;
    for (let i = 0; i < n; i++) {
        const cx = x + 7 + i * cw, f = Math.max(0, Math.min(1, lit - i));
        R(cx, y + 2, cw - 3, h - 4, '#1b1e26');
        if (f > 0) {
            R(cx, y + 2, (cw - 3) * f, h - 4, col);
            R(cx, y + 2, (cw - 3) * f, Math.min(2, h / 4), 'rgba(255,255,255,0.45)');
        }
    }
}
/** A part's card: dark plate, outline in its colour, rune dots in the corners (static layer). */
function cardPlate(c, R, r, col) {
    R(r.x, r.y, r.w, r.h, '#0c1317');
    c.strokeStyle = hexA(col, 0.6);
    c.lineWidth = 2;
    c.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
    for (const [x, y] of [[r.x + 5, r.y + 5], [r.x + r.w - 9, r.y + 5], [r.x + 5, r.y + r.h - 9], [r.x + r.w - 9, r.y + r.h - 9]])
        R(x, y, 4, 4, hexA(MAGIC, 0.8));
}
/** The RAM card (see drawBoard). Close up = the rows (text of 11 units readable), else the sticks. */
function drawRamCard(c, L, d, t, P, text, fit, R, drawn = (u) => u) {
    const rc = L.ram;
    if (P.st)
        cardPlate(c, R, rc, '#ffc247');
    if (!P.dy)
        return;
    const mem = (d && d.mem) || {};
    const total = mem.total || 0, memK = total ? (mem.used || 0) / total : 0;
    const slots = d && d.dimms && d.dimms.length ? d.dimms.slice(0, MAX_DIMMS) : null;
    if (!P.show(11)) {
        // far: the memory sticks (the real slots when known, empty ones as empty sockets), filling chip by chip
        const ns = slots ? slots.length : 4, pop = slots ? slots.filter((x) => x.size != null).length : 4;
        const gap = 14, sw = Math.min(46, (rc.w - 40 - (ns - 1) * gap) / ns), x0 = rc.x + (rc.w - ns * sw - (ns - 1) * gap) / 2;
        const y0 = rc.y + 60, h0 = rc.h - 120, chips = 10;
        const litChips = Math.round(memK * pop * chips);
        let k = 0;
        for (let i = 0; i < ns; i++) {
            const x = x0 + i * (sw + gap), empty = !!slots && slots[i].size == null;
            R(x - 4, y0 - 6, sw + 8, h0 + 12, '#1d2230');
            R(x - 4, y0 - 6, sw + 8, 6, '#c9cfe0');
            R(x - 4, y0 + h0, sw + 8, 6, '#c9cfe0');
            if (empty) {
                R(x + sw / 2 - 3, y0, 6, h0, '#0b0e14');
                continue;
            }
            R(x, y0, sw, h0, '#13321f');
            for (let j = 0; j < chips; j++) {
                const ch = (h0 - 30) / chips, y = y0 + 6 + j * ch, full = k++ < litChips;
                R(x + 4, y + 2, sw - 8, ch - 6, full ? (memK > 0.9 ? '#ff4d5e' : memK > 0.75 ? '#ffd23f' : '#ffc247') : '#1b1e26');
            }
            for (let g = 0; g < 5; g++)
                R(x + 4 + g * ((sw - 8) / 5), y0 + h0 - 18, 3, 14, GOLD);
        }
        text(`DDR · ${total ? (memK * 100).toFixed(0) + '%' : 'n/a'}`, rc.x + rc.w / 2, rc.y + 30, 26, '#ffc247', 'center', 800);
        return;
    }
    const RR = RAM_ROWS, x0 = rc.x + 12, w0 = rc.w - 24, bottom = rc.y + rc.h - 6;
    let y = rc.y + 6;
    text('RAM', x0, y + 10, 15, '#ffc247', 'left', 800);
    if (!total) {
        text('waiting for the first sample…', x0, y + 40, 11, SILK_D);
        return;
    }
    text(fit(`${fmtBytes(mem.used || 0)} / ${fmtBytes(total)} used · ${fmtBytes(mem.avail || 0)} free to use`, 11, w0 - 44), x0 + w0, y + 10, 11, SILK, 'right');
    const parts = mem.parts || null;
    // the whole stick: every category side by side, in proportion
    const sy = y + 20, shh = 12;
    R(x0, sy, w0, shh, '#1b1e26');
    if (parts) {
        let xx = x0;
        for (const cat of [...RAM_CATS, { k: 'huge', col: HUGE_COL }]) {
            const ww = (parts[cat.k] / total) * w0;
            R(xx, sy, ww, shh, cat.col);
            xx += ww;
        }
    }
    else
        R(x0, sy, w0 * memK, shh, '#ffc247');
    y += RR.head;
    const pctS = (v) => { const p = (v / total) * 100; return (p > 0 && p < 10 ? p.toFixed(1) : p.toFixed(0)) + '%'; };
    const row = (label, v, col, k, extra = '') => {
        if (y + RR.row > bottom)
            return;
        text(fit(label + extra, 12, w0 * 0.55), x0, y + 7, 12, col, 'left', 800);
        text(`${fmtBytes(v)}  ${pctS(v)}`, x0 + w0, y + 7, 12, HI, 'right', 800);
        chipBar(R, x0, y + 14, w0, 10, k, col);
        y += RR.row;
    };
    if (parts) {
        for (const cat of RAM_CATS)
            row(cat.label, parts[cat.k], cat.col, parts[cat.k] / total);
        if (parts.huge > 0)
            row('Huge pages', parts.huge, HUGE_COL, parts.huge / total, ` · ${fmtBytes(parts.huge - parts.hugeFree)} used`);
    }
    else {
        row('Used', mem.used || 0, '#ffc247', memK);
        row('Available', mem.avail || 0, '#4fd16a', (mem.avail || 0) / total);
    }
    // swap: each device; zram with what it holds and the RAM that costs
    const swaps = (mem.swaps || []).slice(0, MAX_SWAPS);
    if (y + RR.sub <= bottom) {
        text(fit(mem.swapTotal ? `SWAP · ${fmtBytes(mem.swapUsed || 0)} / ${fmtBytes(mem.swapTotal)}` : 'SWAP · none', 12, w0), x0, y + 12, 12, SWAP_COL, 'left', 800);
        y += RR.sub;
    }
    for (const sw of swaps) {
        if (y + RR.swap > bottom)
            break;
        const z = sw.zram;
        text(fit(sw.name + (z && z.algo ? ` · ${z.algo}` : sw.kind === 'file' ? ' · file' : ''), 11, w0 * 0.5), x0, y + 6, 11, SILK, 'left', 800);
        text(`${fmtBytes(sw.used)} / ${fmtBytes(sw.size)}  ${sw.size ? Math.round((sw.used / sw.size) * 100) : 0}%`, x0 + w0, y + 6, 11, HI, 'right');
        chipBar(R, x0, y + 12, w0, 8, sw.size ? sw.used / sw.size : 0, SWAP_COL);
        const note = z ? `holds ${fmtBytes(z.orig)} in ${fmtBytes(z.mem)} of RAM${z.compr > 0 ? ` (${(z.orig / z.compr).toFixed(1)}× packed)` : ''}` : sw.kind === 'file' && d && d.platform === 'win32' ? 'Windows page file' : `${sw.kind} · priority ${sw.prio}`;
        text(fit(note, 10, w0), x0, y + 28, 10, SILK_D);
        y += RR.swap;
    }
    // the memory slots: one stick per populated slot, empty sockets
    if (slots && y + RR.sub <= bottom) {
        const pop = slots.filter((x) => x.size != null), types = [...new Set(pop.map((x) => x.type).filter(Boolean))].join('/');
        text(fit(`SLOTS · ${pop.length} of ${slots.length} used · ${fmtBytes(pop.reduce((a, x) => a + (x.size || 0), 0))}${types ? ' ' + types : ''}`, 12, w0), x0, y + 12, 12, '#7fe0b0', 'left', 800);
        y += RR.sub;
        for (const x of slots) {
            if (y + RR.dimm > bottom)
                break;
            const sh = RR.dimm - 5, sy0 = y + 1;
            R(x0 - 4, sy0 + 4, 4, sh - 8, '#c9cfe0');
            R(x0 + w0, sy0 + 4, 4, sh - 8, '#c9cfe0'); // the latches
            if (x.size == null) {
                R(x0, sy0, w0, sh, '#080b10');
                c.strokeStyle = '#3a4256';
                c.lineWidth = 1.5;
                c.setLineDash([5, 4]);
                c.strokeRect(x0 + 1, sy0 + 1, w0 - 2, sh - 2);
                c.setLineDash([]);
                text(dimmSlotName(x), x0 + 10, sy0 + sh / 2, 11, DIM, 'left', 800);
                text('empty socket', x0 + w0 - 10, sy0 + sh / 2, 11, DIM, 'right');
            }
            else if (drawn(10) > 11.5) {
                // small screen (the text is enlarged to stay readable): one line per stick
                R(x0, sy0, w0, sh, '#123524');
                R(x0, sy0 + sh - 2, w0, 2, GOLD);
                const spd = x.speed != null && x.conf != null && x.conf !== x.speed ? ` · ${x.speed}→${x.conf}` : x.speed != null ? ` · ${x.speed}` : '';
                text(fit(`${dimmSlotName(x)} · ${fmtBytes(x.size)}${spd}`, 11, w0 - 12), x0 + 6, sy0 + sh / 2 - 1, 11, HI, 'left', 800);
            }
            else {
                R(x0, sy0, w0, sh, '#123524');
                R(x0, sy0 + sh - 2, w0, 2, GOLD);
                R(x0 + w0 * 0.42, sy0 + sh - 2, 4, 2, '#123524');
                text(fit(dimmSlotName(x), 11, w0 * 0.55), x0 + 8, sy0 + 8, 11, HI, 'left', 800);
                text(`${fmtBytes(x.size)}${x.type ? ' ' + x.type : ''}`, x0 + w0 - 8, sy0 + 8, 11, '#ffe9a8', 'right', 800);
                const spd = x.speed != null ? (x.conf != null && x.conf !== x.speed ? `${x.speed}→${x.conf}` : String(x.speed)) + ' MT/s' : x.conf != null ? `${x.conf} MT/s` : '';
                const base = [x.part || '', spd, x.rank != null ? `${x.rank}R` : '', x.volt != null ? `${x.volt}V` : ''].filter(Boolean).join(' · ');
                const withMaker = x.maker ? `${base} · ${shortMaker(x.maker)}` : base;
                const info = fit(withMaker, 10, w0 - 16) === withMaker ? withMaker : fit(base, 10, w0 - 16); // the maker goes first when there is no room
                text(info, x0 + 8, sy0 + 19, 10, x.conf != null && x.speed != null && x.conf < x.speed ? '#ffd9a0' : SILK_D);
            }
            y += RR.dimm;
        }
        const adv = dimmAdvice(slots);
        if (adv && y + RR.advice <= bottom + 2) {
            const ls = wrapFit(fit, '⚠ ' + adv, 10, w0, 3);
            ls.forEach((l, i) => text(l, x0, y + 7 + i * 12, 10, '#ffd23f', 'left', 700));
            y += RR.advice;
        }
    }
    // the processes holding the most RAM
    const top = (d && d.memTop) || [];
    if (top.length && y + RR.sub + RR.top <= bottom) {
        text('TOP RAM', x0, y + 12, 12, '#ffc247', 'left', 800);
        y += RR.sub;
        const max = top[0].rss || 1;
        for (const p of top.slice(0, RR.tops)) {
            if (y + RR.top > bottom)
                break;
            R(x0, y + RR.top - 4, w0 * (p.rss / max), 2, hexA('#ffc247', 0.55));
            text(fit(p.name, 11, w0 * 0.65), x0, y + 6, 11, TXT, 'left', 700);
            text(fmtBytes(p.rss), x0 + w0, y + 6, 11, '#ffc247', 'right', 800);
            y += RR.top;
        }
    }
}
/** 1000 → "1 Gb/s", 2500 → "2.5 Gb/s", 100 → "100 Mb/s". */
const fmtLink = (mbps) => (mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)} Gb/s` : `${mbps} Mb/s`);
const IF_KIND = { eth: 'Ethernet', wifi: 'Wi-Fi', virtual: 'virtual' };
/** The interfaces a sample shows: the server's list, or (an older server) one row for all. */
export function sysIfaces(d) {
    if (!d || !d.net)
        return [];
    if (d.net.ifaces)
        return d.net.ifaces.slice(0, MAX_IFACES);
    return [{ name: 'all', kind: 'eth', up: true, speed: null, signal: null, rx: d.net.rx, tx: d.net.tx }];
}
/** The network card: one row per interface (name, kind, link speed / Wi-Fi signal, up / down rates, LEDs). */
function drawNetCard(c, L, d, t, P, text, fit, R) {
    const nc = L.net;
    if (P.st)
        cardPlate(c, R, nc, MAGIC);
    if (!P.dy)
        return;
    const x0 = nc.x + 12, w0 = nc.w - 24;
    const net = d ? d.net : null;
    text('NETWORK', x0, nc.y + 15, 13, '#c9b8ff', 'left', 800);
    if (net)
        text(fit(`▲ ${fmtBytes(net.tx)}/s ▼ ${fmtBytes(net.rx)}/s`, 11, w0 - 70), x0 + w0, nc.y + 15, 11, SILK, 'right');
    const ifs = sysIfaces(d);
    if (!ifs.length) {
        text(d ? 'net n/a' : 'waiting…', x0, nc.y + 44, 11, SILK_D);
        return;
    }
    const rh = Math.min(42, (nc.h - 34) / ifs.length);
    ifs.forEach((f, i) => {
        const y = nc.y + 30 + i * rh;
        R(x0 - 4, y, w0 + 8, rh - 4, i % 2 ? '#101a20' : '#0e161b');
        const act = diskLed(f.rx + f.tx, t, i * 0.31);
        R(x0, y + 6, 8, 8, f.up ? '#4fd16a' : '#2a2e38');
        R(x0, y + 18, 8, 8, act ? '#ffc247' : '#3a2e14');
        const status = !f.up ? 'no link' : f.speed ? fmtLink(f.speed) : f.kind === 'wifi' ? (f.signal != null ? `${f.signal} dBm` : 'connected') : 'up';
        text(fit(`${f.name} · ${IF_KIND[f.kind]}`, 12, w0 * 0.64), x0 + 14, y + 10, 12, f.up ? HI : DIM, 'left', 800);
        text(status, x0 + w0, y + 10, 11, f.up ? '#7dff6a' : DIM, 'right', 700);
        if (rh >= 34) {
            text(fit(`▲ ${fmtBytes(f.tx)}/s`, 11, w0 / 2 - 16), x0 + 14, y + 26, 11, '#c9b8ff');
            text(fit(`▼ ${fmtBytes(f.rx)}/s`, 11, w0 / 2), x0 + 14 + w0 / 2, y + 26, 11, '#9fe8ff');
        }
    });
}
/** The legend plate: what the colours and lights mean. */
function drawLegend(c, L, P, text, fit, R) {
    const lg = L.legend;
    if (P.st)
        cardPlate(c, R, lg, SILK_D);
    if (!P.dy || !P.show(10))
        return;
    const x0 = lg.x + 10, w0 = lg.w - 20, wide = lg.w > 300;
    text('LEGEND', x0, lg.y + 12, 11, SILK, 'left', 800);
    // load: the heat scale
    const hy = lg.y + 22, hw0 = wide ? w0 * 0.45 : w0;
    for (let i = 0; i < 20; i++)
        R(x0 + (i * hw0) / 20, hy, hw0 / 20 + 0.5, 7, heat((i / 19) * 100));
    text(fit('load 0 → 100 %', 10, hw0), x0, hy + 16, 10, SILK_D);
    // RAM categories
    const cats = [...RAM_CATS.map((k) => [k.label.split(' ')[0], k.col]), ['Swap', SWAP_COL]];
    const cx0 = wide ? x0 + w0 * 0.5 : x0, cy0 = wide ? lg.y + 12 : hy + 30, cols = wide ? 2 : 2, cwid = (wide ? w0 * 0.5 : w0) / cols;
    cats.forEach(([name, col], i) => {
        const xx = cx0 + (i % cols) * cwid, yy = cy0 + Math.floor(i / cols) * 13;
        R(xx, yy - 4, 8, 8, col);
        text(fit(name, 10, cwid - 12), xx + 12, yy, 10, TXT);
    });
    const ly = wide ? hy + 34 : cy0 + Math.ceil(cats.length / cols) * 13 + 2;
    R(x0, ly - 4, 8, 8, '#7dff6a');
    text('read', x0 + 12, ly, 10, TXT);
    R(x0 + 50, ly - 4, 8, 8, '#ffc247');
    text(fit('write', 10, w0 - 62), x0 + 62, ly, 10, TXT);
    text(fit('▲ up ▼ down · pulses = live', 10, wide ? w0 * 0.48 : w0), x0, ly + 14, 10, '#c9b8ff');
    void c;
}
/** A square chip with pins on all four sides, its name on the package (static layer). */
function chip(c, r, name, body, P) {
    c.fillStyle = '#9aa0b0';
    const n = Math.max(4, Math.floor(r.w / 12));
    for (let i = 0; i < n; i++) {
        const o = 6 + (i * (r.w - 12)) / n;
        c.fillRect(r.x + o, r.y - 5, 4, 5);
        c.fillRect(r.x + o, r.y + r.h, 4, 5);
        c.fillRect(r.x - 5, r.y + o * (r.h / r.w), 5, 4);
        c.fillRect(r.x + r.w, r.y + o * (r.h / r.w), 5, 4);
    }
    c.fillStyle = body;
    c.fillRect(r.x, r.y, r.w, r.h);
    c.fillStyle = '#c8cdd8';
    c.beginPath();
    c.arc(r.x + 12, r.y + 12, 3, 0, Math.PI * 2);
    c.fill();
    const u = Math.max(12, r.w * 0.2);
    if (!P.show(u))
        return;
    c.font = `800 ${u}px Consolas, "DejaVu Sans Mono", monospace`;
    c.fillStyle = '#c8cdd8';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(name, r.x + r.w / 2, r.y + r.h * 0.4);
}
/** A chip's activity glow (dynamic layer). */
function chipGlow(c, r, t, glowCol, act) {
    if (!glowCol || act <= 0.02)
        return;
    c.strokeStyle = hexA(glowCol, 0.4 + 0.5 * act * (0.7 + 0.3 * Math.sin(t * 5)));
    c.lineWidth = 3;
    c.strokeRect(r.x + 4, r.y + 4, r.w - 8, r.h - 8);
}
function mixHex(a, b, k) {
    const pa = parseInt(a.slice(1), 16);
    const m = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(b);
    const pb = m ? (+m[1] << 16) | (+m[2] << 8) | +m[3] : parseInt(b.slice(1), 16);
    const ch = (s0) => Math.round(((pa >> s0) & 255) * (1 - k) + ((pb >> s0) & 255) * k);
    return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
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
        c.fillText(d.platform === 'linux' ? 'no processes' : d.platform === 'win32' ? 'starting the Windows sampler…' : 'process list: Linux only', x + cw, y + lh * 1.1);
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
