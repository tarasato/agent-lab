// The Datacenter view (key B, or tap the Datacenter island / an uplink mast): this machine as a giant
// motherboard seen from above (CPU socket, VRM, DIMMs, M.2, NIC, PCIe GPU, PCH), connected to every
// country by its expansion headers, drawn crisp over the world, plus btop-style lists of the
// processes the crew started and the top processes.
// Input is the `sys` sample stream (server samples /proc + /sys about once a second while a
// browser is connected). Only process names and numbers arrive here, never command lines.
import { fmtBytes } from '/lib/sysparse.mjs';
import { btopPlan } from '/lib/touch.mjs';
import type { SysSample, SysProc, LinkEnd } from '/lib/types.mjs';

export const HIST = 160; // samples kept for the graphs (~2.5 min)

/** The graphs' rolling history (createHistory / pushSample). */
export interface SysHistory {
  cpu: number[]; cores: number[][]; rx: number[]; tx: number[]; read: number[]; write: number[]; gpu: number[];
  last: SysSample | null; at: number;
}
/** Who a linked process belongs to (drawBtop info.linkOf). */
export interface LinkWho { name: string; color: string; group?: { label: string; color: string } | null }
export interface BtopInfo {
  dpr?: number;
  linkOf: (link: LinkEnd) => LinkWho | null;
  groups?: { label: string; color: string }[];
  /** The view's title (the datacenter) and the px kept free at the top right for its close button. */
  title?: string;
  closeW?: number;
  /** one expansion header per country (session) */
  countries?: BoardCountry[];
  /** the agents + process lists: null / undefined = beside the board when wide, true = shown, false = hidden */
  lists?: boolean | null;
  listsLabel?: string;
  listsHint?: string;
  /** seconds (animation clock) */
  t?: number;
  /** canvas px the tall (portrait) board is scrolled down */
  scroll?: number;
}
interface Pen { c: CanvasRenderingContext2D; fs: number; cw: number; lh: number; mono: (w?: number) => string; dpr: number }
type Series = [label: string, hist: number[], cur: number | null | undefined];
interface AgentRow { who: LinkWho; cpu: number; top: SysProc; test: boolean; n: number }

/** Rolling history of samples for the graphs. */
export function createHistory(): SysHistory {
  return { cpu: [], cores: [], rx: [], tx: [], read: [], write: [], gpu: [], last: null, at: 0 };
}
export function pushSample(h: SysHistory, d: SysSample): void {
  const push = (arr: number[], v: number) => { arr.push(v); if (arr.length > HIST) arr.shift(); };
  push(h.cpu, (d.cpu && d.cpu.total) || 0);
  const cores = (d.cpu && d.cpu.cores) || [];
  cores.forEach((v, i) => { if (!h.cores[i]) h.cores[i] = []; push(h.cores[i], v); });
  push(h.rx, d.net ? d.net.rx : 0); push(h.tx, d.net ? d.net.tx : 0);
  push(h.read, d.disk ? d.disk.read : 0); push(h.write, d.disk ? d.disk.write : 0);
  push(h.gpu, d.gpu && d.gpu[0] && d.gpu[0].busy != null ? d.gpu[0].busy : 0);
  h.last = d; h.at = Date.now();
}

const BG = '#04060c';
const DIM = '#5b6588', TXT = '#cfd6f2', HI = '#ffffff';
const COL = { cpu: '#3ef0ff', mem: '#ffc247', net: '#9b7bff', disk: '#7dff6a', proc: '#ff4fd8', gpu: '#ff9f80' };
const ROLE: Record<string, string> = { claude: '#3ef0ff', agent: '#ff4fd8', runner: '#ffc247', '': TXT };

/** btop's green → yellow → red scale for 0..100 (whole percents, from a table: no string work per call). */
export function heat(p: number): string {
  return HEAT[Math.round(Math.max(0, Math.min(100, Number(p) || 0)))];
}
function mix(a: string, b: string, k: number): string {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) * (1 - k) + ((pb >> s) & 255) * k);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}
const HEAT = Array.from({ length: 101 }, (_, v) => (v < 50 ? mix('#4fd16a', '#ffd23f', v / 50) : mix('#ffd23f', '#ff4d5e', (v - 50) / 50)));

// ------------------------------------------------------------------ the mainboard
/** A country as the mainboard shows it: one expansion header each (drawBtop info.countries). */
export interface BoardCountry { sid: string; name: string; color: string; working: number; idle: number; waiting: number; sleeping: boolean }
/** Something on the drawn mainboard a tap can act on (canvas px). */
export interface BoardHit { id: 'pch' | 'header' | 'lists'; sid?: string; x: number; y: number; w: number; h: number }
/** drawBtop() result: the tappable parts and whether the lists panel is on screen. */
export interface BoardResult { hits: BoardHit[]; lists: boolean; side: boolean; maxScroll: number }

type R = { x: number; y: number; w: number; h: number };
type Pt = { x: number; y: number };
interface Trace { pts: Pt[]; kind: 'cpu' | 'mem' | 'net' | 'disk' | 'gpu' | 'hdr'; sid?: string; color?: string; lanes: number }
interface Layout {
  BW: number; BH: number; portrait: boolean;
  title: Pt; io: R; nic: R; pch: R; vrm: R; cpu: R; dimms: R[]; swap: R; pcie: R; m2: R; cmos: Pt & { r: number }; info: R; headers: R[]; traces: Trace[];
}

const PCB = '#0b2a26', PCB_D = '#082019', PCB_L = '#11362f', SILK = '#d8f3e8', SILK_D = '#7fb8a4', COPPER = '#b8863b', GOLD = '#e0b85a';
const MAGIC = '#9b7bff', CYAN = '#3ef0ff';
/** bytes / s → 0..1 busy level on a log scale (1 KB/s … 100 MB/s). */
const busy = (bps: number) => Math.max(0, Math.min(1, Math.log10(Math.max(1, bps) / 1024) / 5));

/** Board layout in board units (landscape 1200 wide, portrait 640 wide), grown for the headers. */
function boardLayout(portrait: boolean, nHeaders: number): Layout {
  const n = Math.max(1, nHeaders);
  if (!portrait) {
    const perRow = Math.min(6, n), rows = Math.ceil(n / perRow);
    const hy = 664, hh = 46, BH = hy + rows * (hh + 12) + 14;
    const io = { x: 20, y: 70, w: 70, h: 250 }, nic = { x: 116, y: 86, w: 96, h: 96 };
    const vrm = { x: 260, y: 58, w: 360, h: 50 }, cpu = { x: 260, y: 130, w: 360, h: 360 };
    const dimms = [0, 1, 2, 3].map((i) => ({ x: 668 + i * 52, y: 76, w: 34, h: 414 })), swap = { x: 890, y: 186, w: 30, h: 304 };
    const pch = { x: 972, y: 96, w: 176, h: 150 }, m2 = { x: 952, y: 432, w: 222, h: 56 }, cmos = { x: 1000, y: 330, r: 38 }, info = { x: 1050, y: 296, w: 108, h: 100 };
    const pcie = { x: 200, y: 520, w: 720, h: 118 };
    const hw = (1160 - 40 - (perRow - 1) * 14) / perRow;
    const headers = Array.from({ length: nHeaders }, (_, i) => ({ x: 40 + (i % perRow) * (hw + 14), y: hy + Math.floor(i / perRow) * (hh + 12), w: hw, h: hh }));
    const traces: Trace[] = [];
    for (let k = 0; k < 4; k++) traces.push({ kind: 'mem', lanes: 3, pts: [{ x: 620, y: 170 + k * 80 }, { x: 640, y: 170 + k * 80 }, { x: 650 + k * 4, y: 150 + k * 80 }, { x: 668 + k * 52, y: 150 + k * 80 }] });
    traces.push({ kind: 'mem', lanes: 2, pts: [{ x: 620, y: 470 }, { x: 905, y: 470 }] });
    traces.push({ kind: 'gpu', lanes: 4, pts: [{ x: 440, y: 490 }, { x: 440, y: 520 }] });
    traces.push({ kind: 'cpu', lanes: 3, pts: [{ x: 600, y: 150 }, { x: 640, y: 112 }, { x: 940, y: 112 }, { x: 972, y: 140 }] });
    traces.push({ kind: 'disk', lanes: 3, pts: [{ x: 1120, y: 246 }, { x: 1120, y: 276 }, { x: 1166, y: 276 }, { x: 1166, y: 432 }] });
    traces.push({ kind: 'net', lanes: 2, pts: [{ x: 1060, y: 96 }, { x: 1060, y: 40 }, { x: 164, y: 40 }, { x: 164, y: 86 }] });
    traces.push({ kind: 'net', lanes: 2, pts: [{ x: 116, y: 134 }, { x: 90, y: 134 }] });
    headers.forEach((h, i) => traces.push({ kind: 'hdr', lanes: 1, sid: String(i), pts: [{ x: 1148, y: 220 }, { x: 1186, y: 258 }, { x: 1186, y: 648 - (i % 3) * 3 }, { x: h.x + h.w / 2 + 6, y: 648 - (i % 3) * 3 }, { x: h.x + h.w / 2 + 6, y: h.y }] }));
    return { BW: 1200, BH, portrait, title: { x: 24, y: 26 }, io, nic, pch, vrm, cpu, dimms, swap, pcie, m2, cmos, info, headers, traces };
  }
  // portrait (a phone): a narrow board, 420 units wide, so its silkscreen stays readable; one
  // header per row; taller than the screen when there are many countries (it scrolls)
  const hy = 744, hh = 44, BH = hy + n * (hh + 10) + 16;
  const io = { x: 12, y: 40, w: 60, h: 112 }, nic = { x: 88, y: 50, w: 70, h: 70 };
  const pch = { x: 272, y: 40, w: 134, h: 112 };
  const vrm = { x: 14, y: 182, w: 250, h: 40 }, cpu = { x: 14, y: 236, w: 250, h: 262 };
  const dimms = [0, 1, 2, 3].map((i) => ({ x: 282 + i * 28, y: 196, w: 22, h: 302 })), swap = { x: 398, y: 290, w: 12, h: 208 };
  const pcie = { x: 14, y: 540, w: 392, h: 92 };
  const m2 = { x: 14, y: 664, w: 220, h: 50 }, cmos = { x: 266, y: 690, r: 24 }, info = { x: 298, y: 652, w: 112, h: 80 };
  const headers = Array.from({ length: nHeaders }, (_, i) => ({ x: 14, y: hy + i * (hh + 10), w: 392, h: hh }));
  const traces: Trace[] = [];
  for (let k = 0; k < 4; k++) traces.push({ kind: 'mem', lanes: 2, pts: [{ x: 264, y: 270 + k * 60 }, { x: 272, y: 270 + k * 60 }, { x: 282 + k * 28, y: 262 + k * 60 }] });
  traces.push({ kind: 'gpu', lanes: 4, pts: [{ x: 140, y: 498 }, { x: 140, y: 540 }] });
  traces.push({ kind: 'cpu', lanes: 2, pts: [{ x: 250, y: 236 }, { x: 268, y: 162 }, { x: 330, y: 162 }, { x: 330, y: 152 }] });
  traces.push({ kind: 'disk', lanes: 2, pts: [{ x: 406, y: 120 }, { x: 414, y: 128 }, { x: 414, y: 648 }, { x: 124, y: 648 }, { x: 124, y: 664 }] });
  traces.push({ kind: 'net', lanes: 2, pts: [{ x: 272, y: 132 }, { x: 123, y: 132 }, { x: 123, y: 120 }] });
  traces.push({ kind: 'net', lanes: 2, pts: [{ x: 88, y: 86 }, { x: 72, y: 86 }] });
  headers.forEach((h, i) => traces.push({ kind: 'hdr', lanes: 1, sid: String(i), pts: [{ x: 406, y: 100 }, { x: 416, y: 110 }, { x: 416, y: h.y + h.h / 2 }, { x: h.x + h.w, y: h.y + h.h / 2 }] }));
  return { BW: 420, BH, portrait, title: { x: 14, y: 20 }, io, nic, pch, vrm, cpu, dimms, swap, pcie, m2, cmos, info, headers, traces };
}

/** Point at fraction k (0..1) along a polyline. */
function along(pts: Pt[], k: number): Pt {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  let d = Math.max(0, Math.min(1, k)) * total;
  for (let i = 1; i < pts.length; i++) {
    const L = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (d <= L || i === pts.length - 1) { const f = L ? Math.min(1, d / L) : 0; return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f }; }
    d -= L;
  }
  return pts[pts.length - 1];
}

/**
 * Draw the Datacenter view (B) into screen box {x, y, w, h}: this machine as a giant motherboard
 * seen from above, blended sci-fi + magic. CPU socket (one die per core, lit by its load), VRM
 * phases glowing with total CPU, RAM DIMMs filling with memory used (+ a swap bank), the M.2 drive
 * with read / write LEDs, the NIC with port LEDs, the GPU in the PCIe slot (only when reported), the
 * PCH (tap = the agents + process lists), and one expansion header per country (session) in its
 * colour: a pin per working agent. Copper traces pulse with the real numbers. Wide screens show
 * the lists beside the board; narrow ones reflow it to a tall board and open the lists on the PCH.
 * Only the numbers of the btop sample and the lab state (never command lines).
 */
export function drawBtop(c: CanvasRenderingContext2D, box: { x: number; y: number; w: number; h: number }, h: SysHistory, info: BtopInfo): BoardResult {
  const dpr = info.dpr || 1, t = info.t ?? performance.now() / 1000;
  const hits: BoardHit[] = [];
  c.save();
  c.fillStyle = BG; c.fillRect(box.x, box.y, box.w, box.h);
  const d = h.last;
  const agentRows = d ? agentSummary(d, info) : [];
  const countries = info.countries || [];
  // lists beside the board on a wide screen (unless hidden), over it on a narrow one (when asked)
  const wideCss = box.w / dpr >= 1000 && box.w > box.h * 1.25;
  const side = wideCss && box.w * 0.66 > box.h * 1.1 && info.lists !== false; // the board keeps a landscape shape
  const listsOn = side || info.lists === true;
  const listW = side ? Math.round(box.w * 0.34) : 0;
  const bb = { x: box.x, y: box.y, w: box.w - listW, h: box.h };
  const portrait = bb.h > bb.w * 1.05;
  const L = boardLayout(portrait, countries.length);
  const pad = 6 * dpr;
  // landscape: the whole board fits; portrait: it fills the width and scrolls when taller
  const sw = (bb.w - 2 * pad) / L.BW;
  const s = portrait ? sw : Math.min(sw, (bb.h - 2 * pad) / L.BH);
  const maxScroll = Math.max(0, L.BH * s + 2 * pad - bb.h);
  const scroll = Math.max(0, Math.min(maxScroll, info.scroll || 0));
  const ox = bb.x + (bb.w - L.BW * s) / 2, oy = bb.y + pad - scroll + (portrait ? 0 : Math.max(0, ((bb.h - 2 * pad) - L.BH * s) / 2));
  const toPx = (r: R) => ({ x: ox + r.x * s, y: oy + r.y * s, w: r.w * s, h: r.h * s });
  // text: board units, never under 9 CSS px
  const minU = (9 * dpr) / s;
  const U = (u: number) => Math.max(u, minU);
  const font = (u: number, w = 700) => `${w} ${U(u)}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
  c.save();
  c.beginPath(); c.rect(bb.x, bb.y, bb.w, bb.h); c.clip();
  c.translate(ox, oy); c.scale(s, s);
  drawBoard(c, L, d, h, countries, t, font, info);
  c.restore();
  if (maxScroll > 0) { // a scroll thumb on the right edge
    const th = Math.max(20 * dpr, (bb.h * bb.h) / (L.BH * s + 2 * pad));
    c.fillStyle = 'rgba(62,240,255,0.45)'; c.fillRect(bb.x + bb.w - 4 * dpr, bb.y + (bb.h - th) * (scroll / maxScroll), 3 * dpr, th);
  }
  // tappable parts (canvas px)
  const inBox = (r: { x: number; y: number; w: number; h: number }) => r.y + r.h > bb.y && r.y < bb.y + bb.h;
  if (inBox(toPx(L.pch))) hits.push({ id: 'pch', ...toPx(L.pch) });
  L.headers.forEach((r, i) => { if (countries[i] && inBox(toPx(r))) hits.push({ id: 'header', sid: countries[i].sid, ...toPx(r) }); });
  // the lists: beside the board, or over its lower part (portrait) / right half (landscape)
  if (listsOn && d) {
    const lb = side ? { x: box.x + box.w - listW, y: box.y, w: listW, h: box.h }
      : portrait ? { x: box.x, y: box.y + Math.round(box.h * 0.38), w: box.w, h: box.h - Math.round(box.h * 0.38) }
        : { x: box.x + Math.round(box.w * 0.45), y: box.y, w: box.w - Math.round(box.w * 0.45), h: box.h };
    c.fillStyle = BG; c.fillRect(lb.x, lb.y, lb.w, lb.h);
    c.fillStyle = hexA(MAGIC, 0.6); c.fillRect(lb.x, lb.y, Math.max(1, dpr), lb.h);
    const plan = btopPlan(lb.w, lb.h, dpr, agentRows.length > 0);
    const fs = Math.max(Math.round(9 * dpr), Math.min(plan.fs, Math.round(13 * dpr)));
    const mono = (w = 500) => `${w} ${fs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Menlo", monospace`;
    c.font = mono(); c.textBaseline = 'middle'; c.textAlign = 'left';
    const cw = c.measureText('0').width, lh = Math.round(fs * 1.3);
    const pen: Pen = { c, fs, cw, lh, mono, dpr };
    const p2 = Math.round(fs * 0.8);
    const X = lb.x + p2, Y = lb.y + p2 + (side ? 0 : lh), W = lb.w - 2 * p2, H = lb.h - 2 * p2 - (side ? 0 : lh);
    if (!side) { c.fillStyle = DIM; c.fillText(cut(info.listsHint || 'tap the PCH to hide', Math.floor(W / cw)), X, lb.y + p2 + lh * 0.4); hits.push({ id: 'lists', ...lb }); }
    if (agentRows.length) {
      const ah = Math.min(Math.round(H * 0.42), lh * (agentRows.length + 2));
      drawAgents(pen, X, Y + lh * 0.6, W, ah - lh * 0.6, agentRows);
      drawProcs(pen, X, Y + ah + lh * 0.6, W, H - ah - lh * 0.6, d, info);
    } else drawProcs(pen, X, Y + lh * 0.6, W, H - lh * 0.6, d, info);
  }
  c.restore();
  // parts under the lists overlay are not tappable (a tap there hides the lists)
  const ov = hits.find((x) => x.id === 'lists');
  const shown = ov ? hits.filter((x) => x.id === 'lists' || x.x + x.w <= ov.x || x.y + x.h <= ov.y || x.x >= ov.x + ov.w || x.y >= ov.y + ov.h) : hits;
  return { hits: shown, lists: listsOn, side, maxScroll };
}

function drawBoard(c: CanvasRenderingContext2D, L: Layout, d: SysSample | null, hist: SysHistory, countries: BoardCountry[], t: number, font: (u: number, w?: number) => string, info: BtopInfo): void {
  const on = !!d;
  const cpu = on ? Math.max(0, Math.min(100, (d!.cpu && d!.cpu.total) || 0)) : 0;
  const cores = on ? (d!.cpu && d!.cpu.cores) || [] : [];
  const mem: Partial<SysSample['mem']> = (on && d!.mem) || {};
  const memK = mem.total ? (mem.used || 0) / mem.total : 0;
  const net = on ? d!.net : null, disk = on ? d!.disk : null;
  const rx = net ? busy(net.rx) : 0, tx = net ? busy(net.tx) : 0, rd = disk ? busy(disk.read) : 0, wr = disk ? busy(disk.write) : 0;
  const gpu = on && d!.gpu && d!.gpu[0] ? d!.gpu[0] : null;
  const R = (x: number, y: number, w: number, h: number, col: string) => { c.fillStyle = col; c.fillRect(x, y, w, h); };
  const text = (s0: string, x: number, y: number, u: number, col: string, align: CanvasTextAlign = 'left', w = 700) => { c.font = font(u, w); c.fillStyle = col; c.textAlign = align; c.textBaseline = 'middle'; c.fillText(s0, x, y); };
  const glowAt = (x: number, y: number, rad: number, col: string, a: number) => { const g = c.createRadialGradient(x, y, 0, x, y, rad); g.addColorStop(0, hexA(col, a)); g.addColorStop(1, hexA(col, 0)); c.fillStyle = g; c.fillRect(x - rad, y - rad, rad * 2, rad * 2); };
  // the PCB: solder mask, a faint grid, mounting holes with rune rings (the magic half)
  R(0, 0, L.BW, L.BH, PCB);
  c.fillStyle = PCB_L;
  for (let x = 0; x < L.BW; x += 20) c.fillRect(x, 0, 1, L.BH);
  for (let y = 0; y < L.BH; y += 20) c.fillRect(0, y, L.BW, 1);
  c.strokeStyle = hexA(MAGIC, 0.45); c.lineWidth = 2; c.strokeRect(3, 3, L.BW - 6, L.BH - 6);
  for (const [hx, hy] of [[16, 16], [L.BW - 16, 16], [16, L.BH - 16], [L.BW - 16, L.BH - 16]]) {
    c.fillStyle = GOLD; c.beginPath(); c.arc(hx, hy, 9, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#04060c'; c.beginPath(); c.arc(hx, hy, 5, 0, Math.PI * 2); c.fill();
    c.strokeStyle = hexA(MAGIC, 0.5 + 0.3 * Math.sin(t * 2 + hx)); c.lineWidth = 1; c.beginPath(); c.arc(hx, hy, 13, 0, Math.PI * 2); c.stroke();
  }
  text((info.title || 'Datacenter — this machine').toUpperCase(), L.title.x + 14, L.title.y, 18, SILK, 'left', 800);
  // copper traces (under the parts) with pulses that follow the real numbers
  const level: Record<Trace['kind'], number> = { cpu: cpu / 100, mem: Math.max(memK * 0.6, cpu / 200), net: Math.max(rx, tx), disk: Math.max(rd, wr), gpu: gpu && gpu.busy != null ? gpu.busy / 100 : 0, hdr: 0 };
  for (const tr of L.traces) {
    const country = tr.kind === 'hdr' ? countries[Number(tr.sid)] : null;
    if (tr.kind === 'hdr' && !country) continue;
    if (tr.kind === 'gpu' && !gpu) continue;
    const col = country ? country.color : COPPER;
    const lv = country ? (country.sleeping ? 0 : Math.min(1, country.working / 3)) : level[tr.kind];
    for (let ln = 0; ln < tr.lanes; ln++) {
      const off = (ln - (tr.lanes - 1) / 2) * 5;
      c.strokeStyle = country ? hexA(col, country.sleeping ? 0.25 : 0.55) : hexA(COPPER, 0.55 + 0.3 * lv); c.lineWidth = 2;
      c.beginPath();
      tr.pts.forEach((p, i) => { const q = { x: p.x + (tr.pts.length > 1 && Math.abs(tr.pts[Math.min(i + 1, tr.pts.length - 1)].x - p.x) < 1 ? off : 0), y: p.y + off }; if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
      c.stroke();
    }
    // pulses: more and faster with the load; none when idle
    const n = lv <= 0.02 ? 0 : 1 + Math.round(lv * 4);
    const speed = 0.15 + 0.6 * lv;
    const pc = country ? col : tr.kind === 'net' ? MAGIC : tr.kind === 'disk' ? '#7dff6a' : tr.kind === 'gpu' ? '#ff9f80' : tr.kind === 'mem' ? '#ffc247' : CYAN;
    for (let i = 0; i < n; i++) {
      const p = along(tr.pts, (t * speed + i / n + (tr.sid ? Number(tr.sid) * 0.13 : 0)) % 1);
      glowAt(p.x, p.y, 10, pc, 0.55); R(p.x - 2.5, p.y - 2.5, 5, 5, '#ffffff');
    }
  }
  // rear I/O + NIC: RJ45 jacks with link / activity LEDs, the PHY chip
  const io = L.io;
  R(io.x, io.y, io.w, io.h, '#5a6070'); R(io.x + 3, io.y + 3, io.w - 6, io.h - 6, '#8a92a8');
  const jacks = Math.max(1, Math.floor((io.h - 10) / 56));
  for (let j = 0; j < Math.min(2, jacks); j++) {
    const jy = io.y + 8 + j * 56;
    R(io.x + 8, jy, io.w - 16, 46, '#1a1e2a'); R(io.x + 16, jy + 10, io.w - 32, 24, '#05070c');
    const link = !!net, act = j === 0 ? tx : rx;
    R(io.x + 10, jy + 38, 10, 6, link ? '#4fd16a' : '#1e2a20');
    const blink = act > 0.02 && Math.floor(t * (4 + 14 * act) + j) % 2 === 0;
    R(io.x + io.w - 20, jy + 38, 10, 6, blink ? '#ffc247' : '#3a2e14');
  }
  for (let j = 0; j < 3 && 8 + (2 + j) * 56 + 30 < io.h; j++) { const uy = io.y + 8 + (2 + j) * 56; R(io.x + 14, uy, io.w - 28, 22, '#2a3d8a'); R(io.x + 20, uy + 6, io.w - 40, 10, '#0c1430'); }
  chip(c, L.nic, 'NIC', '#20242e', t, net ? MAGIC : null, Math.max(rx, tx));
  const nx = L.portrait ? L.nic.x + L.nic.w + 12 : L.nic.x + L.nic.w / 2, ny = L.portrait ? L.nic.y + 20 : L.nic.y + L.nic.h + 16, na = L.portrait ? 'left' : 'center';
  text(net ? `▲ ${fmtBytes(net.tx)}/s` : 'net n/a', nx, ny, 14, '#c9b8ff', na);
  text(net ? `▼ ${fmtBytes(net.rx)}/s` : '', nx, ny + 20, 14, '#9fe8ff', na);
  // VRM: power phases (chokes) glowing with total CPU
  const v = L.vrm, phases = 8, pw = v.w / phases;
  const lit = Math.round((cpu / 100) * phases + (cpu > 1 ? 0.5 : 0));
  for (let i = 0; i < phases; i++) {
    const x = v.x + i * pw + 4, on2 = i < lit;
    R(x, v.y, pw - 8, v.h - 14, '#2a2e3a'); R(x + 3, v.y + 3, pw - 14, v.h - 20, on2 ? heat((i + 1) / phases * 100) : '#3a3e4c');
    if (on2) glowAt(x + (pw - 8) / 2, v.y + (v.h - 14) / 2, pw * 0.7, heat((i + 1) / phases * 100), 0.35 + 0.15 * Math.sin(t * 6 + i));
    R(x + 2, v.y + v.h - 10, pw - 12, 8, '#15171e');
  }
  text(`VRM · ${lit}/${phases} PHASES`, v.x, v.y - 10, 13, SILK_D);
  // CPU socket: retention frame, IHS, one die per core lit by its load; total + load avg on silkscreen
  const cp = L.cpu;
  R(cp.x - 8, cp.y - 8, cp.w + 16, cp.h + 16, '#3a3f4c'); R(cp.x, cp.y, cp.w, cp.h, '#1a1d26');
  c.strokeStyle = hexA(CYAN, 0.25 + 0.5 * cpu / 100); c.lineWidth = 3; c.strokeRect(cp.x + 10, cp.y + 10, cp.w - 20, cp.h - 20);
  glowAt(cp.x + cp.w / 2, cp.y + cp.h / 2, cp.w * 0.7, CYAN, 0.05 + 0.25 * cpu / 100);
  // rune circle etched under the dies (magic): turns with the load
  c.save(); c.translate(cp.x + cp.w / 2, cp.y + cp.h / 2); c.rotate(t * (0.05 + cpu / 400));
  c.strokeStyle = hexA(MAGIC, 0.35); c.lineWidth = 2; c.beginPath(); c.arc(0, 0, cp.w * 0.44, 0, Math.PI * 2); c.stroke();
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; R(Math.cos(a) * cp.w * 0.44 - 3, Math.sin(a) * cp.w * 0.44 - 3, 6, 6, hexA(MAGIC, 0.6)); }
  c.restore();
  const n = Math.max(1, cores.length || 1);
  const gcols = Math.ceil(Math.sqrt(n)), grows = Math.ceil(n / gcols);
  const inner = L.portrait ? { x: cp.x + 22, y: cp.y + 20, w: cp.w - 44, h: cp.h - 102 } : { x: cp.x + 34, y: cp.y + 30, w: cp.w - 68, h: cp.h - 112 };
  const cw0 = inner.w / gcols, ch0 = inner.h / grows;
  for (let i = 0; i < n; i++) {
    const v0 = cores.length ? Math.max(0, Math.min(100, cores[i])) : 0;
    const x = inner.x + (i % gcols) * cw0, y = inner.y + Math.floor(i / gcols) * ch0;
    R(x + 2, y + 2, cw0 - 4, ch0 - 4, '#0c0f16');
    R(x + 4, y + 4, cw0 - 8, ch0 - 8, cores.length ? mixHex('#1a2230', heat(v0), 0.25 + 0.75 * v0 / 100) : '#1a2230');
    if (v0 > 60) glowAt(x + cw0 / 2, y + ch0 / 2, cw0 * 0.6, heat(v0), 0.25);
    if (cw0 >= 34 && ch0 >= 26) text(String(Math.round(v0)), x + cw0 / 2, y + ch0 / 2, Math.min(18, ch0 * 0.42), v0 > 55 ? '#0b0d14' : SILK, 'center', 800);
  }
  text(`${cpu.toFixed(0)}%`, cp.x + 30, cp.y + cp.h - 56, L.portrait ? 28 : 36, heat(cpu), 'left', 800);
  text(`CPU · ${cores.length || (d && d.cores) || '?'} CORES`, cp.x + cp.w - 26, cp.y + cp.h - 58, 13, SILK, 'right');
  if (d && d.load) text(`LOAD ${d.load.map((x) => x.toFixed(2)).join(' ')}`, cp.x + cp.w - 26, cp.y + cp.h - 30, 12, SILK_D, 'right');
  if (d && d.platform !== 'linux') text(`${d.platform}: CPU + memory only`, cp.x + cp.w / 2, cp.y + cp.h + 2, 12, SILK_D, 'center');
  // RAM: four DIMMs filling chip by chip with memory used; the swap bank beside them
  const chips = 8, total = L.dimms.length * chips, litChips = Math.round(memK * total);
  L.dimms.forEach((r, i) => {
    R(r.x - 4, r.y - 6, r.w + 8, r.h + 12, '#1d2230'); R(r.x - 4, r.y - 6, r.w + 8, 6, '#c9cfe0'); R(r.x - 4, r.y + r.h, r.w + 8, 6, '#c9cfe0');
    R(r.x, r.y, r.w, r.h, '#13321f');
    for (let k = 0; k < chips; k++) {
      const idx = i * chips + k, ch = (r.h - 30) / chips;
      const y = r.y + 6 + k * ch;
      const full = idx < litChips;
      const col = memK > 0.9 ? '#ff4d5e' : memK > 0.75 ? '#ffd23f' : '#ffc247';
      R(r.x + 4, y + 2, r.w - 8, ch - 6, full ? col : '#1b1e26');
      if (full) R(r.x + 4, y + 2, r.w - 8, 2, '#fff3c8');
    }
    for (let k = 0; k < 6; k++) R(r.x + 3 + k * ((r.w - 6) / 6), r.y + r.h - 18, 3, 14, GOLD);
  });
  const d0 = L.dimms[0], dl = L.dimms[L.dimms.length - 1];
  text(`DDR · ${mem.total ? (memK * 100).toFixed(0) + '%' : 'n/a'}`, d0.x - 4, d0.y - 22, 15, '#ffc247', 'left', 800);
  if (mem.total) text(`${fmtBytes(mem.used || 0)} / ${fmtBytes(mem.total)}`, d0.x - 4, L.dimms[0].y + L.dimms[0].h + 22, 13, SILK, 'left');
  // swap bank: a short pink stick
  const sw = L.swap, swK = mem.swapTotal ? (mem.swapUsed || 0) / mem.swapTotal : 0;
  R(sw.x - 3, sw.y - 4, sw.w + 6, sw.h + 8, '#2a1d2c'); R(sw.x, sw.y, sw.w, sw.h, '#33142a');
  const sl = (sw.h - 8) * swK;
  if (sl > 0) { R(sw.x + 4, sw.y + sw.h - 4 - sl, sw.w - 8, sl, '#ff9bd9'); R(sw.x + 4, sw.y + sw.h - 4 - sl, sw.w - 8, 2, '#ffe0f4'); }
  text(L.portrait ? 'SW' : 'SWAP', sw.x + sw.w / 2, sw.y - 12, 11, '#ff9bd9', 'center');

  void dl;
  // PCIe x16: the GPU card when the machine reports one, else the empty slot
  const pc = L.pcie;
  R(pc.x + 30, pc.y + pc.h / 2 - 8, pc.w - 60, 16, '#151820'); R(pc.x + 34, pc.y + pc.h / 2 - 4, pc.w - 68, 8, '#2a2e38');
  if (gpu) {
    const gb = gpu.busy == null ? null : Math.max(0, Math.min(100, gpu.busy));
    R(pc.x, pc.y, pc.w, pc.h, '#1c1f28'); R(pc.x + 4, pc.y + 4, pc.w - 8, pc.h - 8, '#262a36');
    c.strokeStyle = hexA('#ff9f80', 0.3 + 0.6 * (gb || 0) / 100); c.lineWidth = 3; c.strokeRect(pc.x + 6, pc.y + 6, pc.w - 12, pc.h - 12);
    const fr = pc.h * (L.portrait ? 0.34 : 0.36);
    for (let f = 0; f < 2; f++) {
      const fx = pc.x + pc.w * (0.22 + f * 0.26), fy = pc.y + pc.h / 2;
      c.fillStyle = '#0c0e14'; c.beginPath(); c.arc(fx, fy, fr, 0, Math.PI * 2); c.fill();
      const a0 = t * (0.5 + 8 * (gb || 0) / 100) * (f ? -1 : 1);
      c.fillStyle = '#4d5366';
      for (let b = 0; b < 7; b++) { const a = a0 + (b / 7) * Math.PI * 2; c.beginPath(); c.moveTo(fx, fy); c.arc(fx, fy, fr * 0.9, a, a + 0.5); c.closePath(); c.fill(); }
      c.fillStyle = hexA('#ff9f80', 0.4 + 0.5 * (gb || 0) / 100); c.beginPath(); c.arc(fx, fy, fr * 0.25, 0, Math.PI * 2); c.fill();
    }
    const tx0 = pc.x + pc.w * (L.portrait ? 0.6 : 0.66);
    text(gb == null ? '—' : `${gb.toFixed(0)}%`, tx0, pc.y + pc.h * 0.3, L.portrait ? 26 : 34, gb == null ? SILK_D : heat(gb), 'left', 800);
    text(cut(gpu.name || 'GPU', 22), tx0, pc.y + pc.h * 0.62, 12, SILK);
    if (gpu.vramTotal) text(`VRAM ${fmtBytes(gpu.vramUsed || 0)}/${fmtBytes(gpu.vramTotal)}`, tx0, pc.y + pc.h * 0.8, 12, '#ff9f80');
  } else text('PCIe x16 · no GPU reported', pc.x + pc.w / 2, pc.y + pc.h / 2 - 24, 13, SILK_D, 'center');
  // M.2 drive: controller + NAND, read (green) / write (amber) activity LEDs, rates on the label
  const m = L.m2;
  R(m.x, m.y, m.w, m.h, '#1b2a3a'); R(m.x + 6, m.y + 8, 40, m.h - 16, '#0d1016');
  for (let k = 0; k < 3; k++) R(m.x + 54 + k * ((m.w - 96) / 3), m.y + 8, (m.w - 96) / 3 - 6, m.h - 16, '#14161e');
  R(m.x + m.w - 22, m.y + 10, 12, m.h - 20, GOLD);
  const ledR = disk && rd > 0.02 && Math.floor(t * (4 + 16 * rd)) % 2 === 0, ledW = disk && wr > 0.02 && Math.floor(t * (4 + 16 * wr) + 1) % 2 === 0;
  R(m.x + 12, m.y + 14, 10, 8, ledR ? '#7dff6a' : '#14301a'); R(m.x + 28, m.y + 14, 10, 8, ledW ? '#ffc247' : '#3a2e14');
  if (ledR) glowAt(m.x + 17, m.y + 18, 14, '#7dff6a', 0.5);
  if (ledW) glowAt(m.x + 33, m.y + 18, 14, '#ffc247', 0.5);
  text('M.2 NVMe', m.x + 6, m.y - 10, 12, SILK_D);
  if (disk) { text(`READ  ${fmtBytes(disk.read)}/s`, m.x + 54, m.y + m.h * 0.32, 12, '#b8ffb0'); text(`WRITE ${fmtBytes(disk.write)}/s`, m.x + 54, m.y + m.h * 0.7, 12, '#ffe0a0'); }
  else text('disk n/a', m.x + 54, m.y + m.h / 2, 12, SILK_D);
  // CMOS cell + uptime / load / clock silkscreen
  const cm = L.cmos;
  c.fillStyle = '#b8bcc8'; c.beginPath(); c.arc(cm.x, cm.y, cm.r, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#8a8e9a'; c.beginPath(); c.arc(cm.x, cm.y, cm.r * 0.8, 0, Math.PI * 2); c.fill();
  text('CR2032', cm.x, cm.y, 10, '#2a2e38', 'center', 800);
  const inf = L.info;
  text(fmtUp(d ? d.uptime : null).toUpperCase() || 'UP —', inf.x, inf.y + 12, 13, SILK);
  text(d && d.nproc ? `${d.nproc} PROCS` : '', inf.x, inf.y + 32, 12, SILK_D);
  text(mem.swapTotal ? `SWAP ${fmtBytes(mem.swapUsed || 0)}/${fmtBytes(mem.swapTotal)}` : 'NO SWAP', inf.x, inf.y + 52, 12, '#ff9bd9');
  void hist;
  // PCH: the chipset, holds the process lists (tap)
  const crew = d ? (d.procs || []).filter((p) => p.link).length : 0;
  chip(c, L.pch, 'PCH', '#1b1e28', t, crew ? '#ff4fd8' : null, Math.min(1, crew / 6));
  text(`${crew} CREW PROCS`, L.pch.x + L.pch.w / 2, L.pch.y + L.pch.h * 0.64, 12, '#ff9bea', 'center');
  text('▸ ' + (info.listsLabel || 'PROCESSES'), L.pch.x + L.pch.w / 2, L.pch.y + L.pch.h * 0.84, 12, CYAN, 'center');
  // expansion headers: one per country (session), a pin per agent working, in the country colour
  L.headers.forEach((r, i) => {
    const k = countries[i]; if (!k) return;
    const col = k.sleeping ? '#5b6588' : k.color;
    R(r.x, r.y, r.w, r.h, '#11141c'); c.strokeStyle = hexA(col, k.working ? 0.9 : 0.5); c.lineWidth = 2; c.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
    const pins = 6, pg = 13;
    for (let p = 0; p < pins; p++) {
      const px0 = r.x + 8 + p * pg, py0 = r.y + 8;
      const lit2 = !k.sleeping && p < k.working;
      R(px0, py0, 9, 9, GOLD); R(px0 + 2, py0 + 2, 5, 5, lit2 ? '#ffffff' : '#3a2e14');
      R(px0, py0 + 14, 9, 9, GOLD); R(px0 + 2, py0 + 16, 5, 5, !k.sleeping && p < k.idle ? hexA(col, 0.8) : '#3a2e14');
      if (lit2) glowAt(px0 + 4.5, py0 + 4.5, 9, col, 0.6 + 0.3 * Math.sin(t * 5 + p));
    }
    const tx0 = r.x + 8 + pins * pg + 6;
    c.save(); c.beginPath(); c.rect(tx0, r.y, r.w - (tx0 - r.x) - 4, r.h); c.clip();
    text(k.name, tx0, r.y + r.h * 0.34, 14, col, 'left', 800);
    text(k.sleeping ? 'asleep' : `${k.working} working · ${k.idle} idle${k.waiting ? ` · ${k.waiting} waiting` : ''}`, tx0, r.y + r.h * 0.74, 12, k.sleeping ? SILK_D : k.waiting ? '#ffc247' : SILK);
    c.restore();
  });
  if (!countries.length) text('no country connected yet', L.BW / 2, L.BH - 30, 13, SILK_D, 'center');
  if (!d) text('waiting for the first sample…', L.cpu.x + L.cpu.w / 2, L.cpu.y + L.cpu.h / 2, 16, SILK_D, 'center');
}

/** A square chip with pins on all four sides, its name on the package, a glow with its activity. */
function chip(c: CanvasRenderingContext2D, r: R, name: string, body: string, t: number, glowCol: string | null, act: number): void {
  c.fillStyle = '#9aa0b0';
  const n = Math.max(4, Math.floor(r.w / 12));
  for (let i = 0; i < n; i++) {
    const o = 6 + (i * (r.w - 12)) / n;
    c.fillRect(r.x + o, r.y - 5, 4, 5); c.fillRect(r.x + o, r.y + r.h, 4, 5);
    c.fillRect(r.x - 5, r.y + o * (r.h / r.w), 5, 4); c.fillRect(r.x + r.w, r.y + o * (r.h / r.w), 5, 4);
  }
  c.fillStyle = body; c.fillRect(r.x, r.y, r.w, r.h);
  if (glowCol && act > 0.02) {
    c.strokeStyle = hexA(glowCol, 0.4 + 0.5 * act * (0.7 + 0.3 * Math.sin(t * 5))); c.lineWidth = 3; c.strokeRect(r.x + 4, r.y + 4, r.w - 8, r.h - 8);
  }
  c.fillStyle = '#c8cdd8'; c.beginPath(); c.arc(r.x + 12, r.y + 12, 3, 0, Math.PI * 2); c.fill();
  c.font = `800 ${Math.max(12, r.w * 0.2)}px Consolas, "DejaVu Sans Mono", monospace`; c.fillStyle = '#c8cdd8'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(name, r.x + r.w / 2, r.y + r.h * 0.4);
}
function mixHex(a: string, b: string, k: number): string {
  const pa = parseInt(a.slice(1), 16);
  const m = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(b);
  const pb = m ? (+m[1] << 16) | (+m[2] << 8) | +m[3] : parseInt(b.slice(1), 16);
  const ch = (s0: number) => Math.round(((pa >> s0) & 255) * (1 - k) + ((pb >> s0) & 255) * k);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}
/** Rounded box with the title cut into the top border, btop style. */
function frame({ c, fs, cw, mono }: Pen, x: number, y: number, w: number, h: number, title: string, color: string, right = ''): void {
  const r = fs * 0.5;
  c.strokeStyle = color; c.lineWidth = Math.max(1, fs / 12);
  c.beginPath(); c.roundRect ? c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r) : c.rect(x + 0.5, y + 0.5, w - 1, h - 1); c.stroke();
  c.font = mono(700);
  const label = (tx: string, at: number, col: string) => {
    const tw = c.measureText(tx).width;
    c.fillStyle = BG; c.fillRect(at - cw * 0.4, y - fs * 0.6, tw + cw * 0.8, fs * 1.2);
    c.fillStyle = col; c.fillText(tx, at, y);
    return tw;
  };
  label(title, x + cw * 1.5, color);
  if (right) { c.font = mono(500); const tw = c.measureText(right).width; label(right, x + w - tw - cw * 1.5, TXT); }
  c.font = mono();
}

/**
 * Graph of 0..1 values as braille-like dot columns, newest at the right. Drawn row by row: one
 * colour and one fill per dot row (not one fillStyle + fillRect per dot).
 */
function dotGraph({ c, cw, lh }: Pen, x: number, y: number, w: number, h: number, values: number[], colorOf: (k: number) => string, up = true): void {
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
    for (let i = 0; i < ks.length; i++) if (ks[i] > j) c.rect(x + (off + i) * colW + (colW - dot) / 2, yy, dot, dot);
    c.fill();
  }
}

/** Meter: a row of small cells, filled by pct, coloured by heat (or one colour). */
function meter({ c, cw, fs }: Pen, x: number, y: number, cells: number, pct: number, color?: string | null): void {
  const f = Math.round((Math.max(0, Math.min(100, pct)) / 100) * cells);
  for (let i = 0; i < cells; i++) {
    c.fillStyle = i < f ? (color || heat(((i + 1) / cells) * 100)) : '#1a2036';
    c.fillRect(x + i * cw + cw * 0.12, y - fs * 0.34, cw * 0.76, fs * 0.68);
  }
}

function fmtUp(s: number | null): string {
  if (s == null || !Number.isFinite(s)) return '';
  const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return `up ${d ? d + 'd ' : ''}${String(hh).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Per linked agent (grouped by workflow phase): its busiest process and summed CPU. */
function agentSummary(d: SysSample, info: BtopInfo): AgentRow[] {
  const by = new Map<string, AgentRow>();
  for (const p of d.procs || []) {
    if (!p.link) continue;
    const who = info.linkOf(p.link);
    if (!who) continue;
    const k = p.link.sid + '/' + p.link.aid;
    let e = by.get(k);
    if (!e) { e = { who, cpu: 0, top: p, test: false, n: 0 }; by.set(k, e); }
    e.cpu += p.cpu; e.n++; e.test = e.test || p.test;
    if (p.cpu > e.top.cpu) e.top = p;
  }
  const rows = [...by.values()];
  // phase order: workflow groups first (as the lab lists them), then the rest by CPU
  const order = new Map<string | null | undefined, number>((info.groups || []).map((g, i) => [g.label, i]));
  rows.sort((a, b) => (order.get(a.who.group && a.who.group.label) ?? 99) - (order.get(b.who.group && b.who.group.label) ?? 99) || b.cpu - a.cpu);
  return rows;
}

function drawAgents(ctx: Pen, x: number, y: number, w: number, h: number, rows: AgentRow[]): void {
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
    c.fillStyle = g ? g.color : DIM; c.fillText(cut(g ? g.label : '—', phaseW - 1), xx, yy); xx += phaseW * cw;
    c.fillStyle = r.who.color; c.fillRect(xx, yy - ctx.fs * 0.3, cw * 0.7, ctx.fs * 0.6); xx += cw * 1.2;
    c.fillStyle = HI; c.fillText(cut(r.who.name, nameW), xx, yy); xx += (nameW + 1) * cw;
    c.fillStyle = r.test ? '#7dff6a' : TXT; c.fillText(cut(`${r.test ? '⚗ ' : ''}${r.top.name}${r.n > 1 ? ' +' + (r.n - 1) : ''}`, 14), xx, yy);
    c.fillStyle = heat(Math.min(100, r.cpu)); c.textAlign = 'right'; c.fillText(`${r.cpu.toFixed(0)}%`, x + w - cw, yy); c.textAlign = 'left';
  });
  if (rows.length > shown.length) { c.fillStyle = DIM; c.fillText(`+${rows.length - shown.length} more`, x + cw, y + lh * (shown.length + 1.1)); }
}

const cut = (s: unknown, n: number): string => (String(s).length > n ? String(s).slice(0, Math.max(1, n - 1)) + '…' : String(s));

function drawProcs(ctx: Pen, x: number, y: number, w: number, h: number, d: SysSample, info: BtopInfo): void {
  const { c, cw, lh, fs } = ctx;
  frame(ctx, x, y, w, h, '⁵proc', COL.proc, d.nproc ? `${d.nproc} processes · by cpu` : '');
  if (!(d.procs || []).length) { c.fillStyle = DIM; c.fillText(d.platform === 'linux' ? 'no processes' : 'process list: Linux only', x + cw, y + lh * 1.1); return; }
  const ccols = Math.floor(w / cw) - 2;
  const showPid = ccols >= 52;
  const pidW = showPid ? 8 : 0, cpuW = 7, barW = ccols >= 60 ? 8 : 0;
  const nameW = 16;
  const whoW = Math.max(0, ccols - pidW - nameW - cpuW - barW - 2);
  let yy = y + lh * 1.05;
  c.font = ctx.mono(700); c.fillStyle = DIM;
  let xx = x + cw;
  if (showPid) { c.fillText('Pid', xx, yy); xx += pidW * cw; }
  c.fillText('Program', xx, yy); xx += nameW * cw;
  if (whoW > 4) c.fillText('Lab', xx, yy);
  c.textAlign = 'right'; c.fillText('Cpu%', x + w - cw - barW * cw, yy); c.textAlign = 'left';
  c.font = ctx.mono();
  const fit = Math.max(1, Math.floor((h - lh * 2) / lh));
  for (const p of d.procs.slice(0, fit)) {
    yy += lh;
    xx = x + cw;
    const who = p.link ? info.linkOf(p.link) : null;
    if (who) { c.fillStyle = hexA(who.color, 0.13); c.fillRect(x + cw * 0.5, yy - lh / 2, w - cw, lh); }
    if (showPid) { c.fillStyle = DIM; c.fillText(String(p.pid), xx, yy); xx += pidW * cw; }
    c.fillStyle = ROLE[p.role] || TXT;
    c.font = ctx.mono(p.role ? 700 : 500);
    c.fillText(cut((p.test ? '⚗' : '') + p.name, nameW - 1), xx, yy); xx += nameW * cw;
    c.font = ctx.mono();
    if (whoW > 4) {
      let tag = '', col = DIM;
      if (who) { tag = (who.group ? who.group.label + ' · ' : '') + who.name; col = who.group ? who.group.color : who.color; }
      else if (p.role === 'claude') { tag = 'Claude Code'; col = ROLE.claude; }
      else if (p.role === 'agent') { tag = p.test ? 'test run' : 'tool run'; col = ROLE.agent; }
      else if (p.role === 'runner') { tag = p.test ? 'test runner' : 'dev tool'; col = ROLE.runner; }
      if (tag) { c.fillStyle = col; c.fillText(cut(tag, whoW - 1), xx, yy); }
    }
    c.fillStyle = heat(Math.min(100, p.cpu)); c.textAlign = 'right';
    c.fillText(p.cpu >= 100 ? p.cpu.toFixed(0) : p.cpu.toFixed(1), x + w - cw - barW * cw, yy); c.textAlign = 'left';
    if (barW) meter(ctx, x + w - cw - (barW - 1) * cw, yy, barW - 2, Math.min(100, p.cpu));
  }
  void fs;
}

function hexA(hex: string, a: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return `rgba(255,255,255,${a})`;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
