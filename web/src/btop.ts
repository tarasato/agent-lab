// "btop" view: a btop-style system monitor drawn crisp on the big lab screen (key B).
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

/**
 * Draw the monitor into screen box {x, y, w, h}.
 * info: { dpr, linkOf(link) → { name, color, group?: { label, color } } | null, groups: [{label,color,members}] }
 */
export function drawBtop(c: CanvasRenderingContext2D, box: { x: number; y: number; w: number; h: number }, h: SysHistory, info: BtopInfo): void {
  const dpr = info.dpr || 1;
  c.save();
  c.fillStyle = BG; c.fillRect(box.x, box.y, box.w, box.h);
  // pick a font so the screen holds ~100 columns (~56 in portrait, never unreadably small)
  const d = h.last;
  const agentRows = d ? agentSummary(d, info) : [];
  const plan = btopPlan(box.w, box.h, dpr, agentRows.length > 0);
  const fs = plan.fs;
  const mono = (w = 500) => `${w} ${fs}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Menlo", monospace`;
  c.font = mono(); c.textBaseline = 'middle'; c.textAlign = 'left';
  const cw = c.measureText('0').width, lh = Math.round(fs * 1.25);
  const ctx: Pen = { c, fs, cw, lh, mono, dpr };
  const pad = Math.round(fs * 0.5);
  const X = box.x + pad, Y = box.y + pad, W = box.w - 2 * pad, H = box.h - 2 * pad;
  if (!d) {
    c.fillStyle = DIM; c.fillText('btop · waiting for the first sample…', X + cw, Y + lh);
    c.restore(); return;
  }
  const cpuH = Math.round(H * plan.cpuShare);
  drawCpu(ctx, X, Y, W, cpuH, h, d);
  const by = Y + cpuH + Math.round(pad * 0.6), bh = Y + H - by;
  if (plan.narrow) {
    // phone / portrait: every pane stacked, full width
    const gap = pad * 0.6;
    let yy = by;
    const stack = plan.stack as [string, number][];
    stack.forEach(([pane, share], i) => {
      const ph = i === stack.length - 1 ? Y + H - yy : Math.round(bh * share) - gap;
      if (pane === 'mem') drawMem(ctx, X, yy, W, ph, h, d);
      else if (pane === 'net') drawIo(ctx, X, yy, W, ph, 'net', COL.net, [['▲ up', h.tx, d.net && d.net.tx], ['▼ down', h.rx, d.net && d.net.rx]], d.net);
      else if (pane === 'disk') drawIo(ctx, X, yy, W, ph, 'disk', COL.disk, [['R read', h.read, d.disk && d.disk.read], ['W write', h.write, d.disk && d.disk.write]], d.disk);
      else if (pane === 'agents') drawAgents(ctx, X, yy, W, ph, agentRows);
      else drawProcs(ctx, X, yy, W, ph, d, info);
      yy += ph + gap;
    });
  } else {
    const lw = Math.round(W * 0.4);
    const memH = Math.round(bh * 0.44), netH = Math.round((bh - memH) / 2);
    drawMem(ctx, X, by, lw, memH - pad * 0.3, h, d);
    drawIo(ctx, X, by + memH, lw, netH - pad * 0.3, 'net', COL.net, [['▲ up', h.tx, d.net && d.net.tx], ['▼ down', h.rx, d.net && d.net.rx]], d.net);
    drawIo(ctx, X, by + memH + netH, lw, bh - memH - netH, 'disk', COL.disk, [['R read', h.read, d.disk && d.disk.read], ['W write', h.write, d.disk && d.disk.write]], d.disk);
    const rx = X + lw + pad * 0.6, rw = W - lw - pad * 0.6;
    let ph = 0;
    if (agentRows.length) {
      ph = Math.min(Math.round(bh * 0.42), lh * (agentRows.length + 2) + pad);
      drawAgents(ctx, rx, by, rw, ph - pad * 0.3, agentRows);
    }
    drawProcs(ctx, rx, by + ph, rw, bh - ph, d, info);
  }
  c.restore();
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

function drawCpu(ctx: Pen, x: number, y: number, w: number, h: number, hist: SysHistory, d: SysSample): void {
  const { c, cw, lh, fs } = ctx;
  const load = d.load ? `load ${d.load.map((v) => v.toFixed(2)).join(' ')}` : '';
  frame(ctx, x, y, w, h, '¹cpu', COL.cpu, [load, fmtUp(d.uptime)].filter(Boolean).join(' · '));
  const cores = (d.cpu && d.cpu.cores) || [];
  const inner = { x: x + cw, y: y + lh * 0.8, w: w - 2 * cw, h: h - lh * 1.4 };
  // per-core list on the right: "C0 ▮▮▮▮▮▯▯ 45%" in as many columns as fit the height
  const rowsFit = Math.max(1, Math.floor((inner.h - lh) / lh));
  const meterCells = 6, colChars = 4 + meterCells + 5;
  // as many core columns as the height needs, but never wider than the box (short phone panes)
  const ncol = Math.max(1, Math.min(Math.ceil(cores.length / rowsFit), Math.floor((inner.w * 0.55) / (colChars * cw))));
  const coresW = Math.min(inner.w * 0.55, ncol * colChars * cw);
  const gx = inner.x, gw = inner.w - coresW - cw;
  // total line + graph on the left
  const tot = (d.cpu && d.cpu.total) || 0;
  c.font = ctx.mono(700); c.fillStyle = HI; c.fillText('CPU', gx, inner.y + lh * 0.2);
  meter(ctx, gx + cw * 4, inner.y + lh * 0.2, Math.max(4, Math.floor(gw / cw) - 12), tot);
  c.fillStyle = heat(tot); c.textAlign = 'right'; c.fillText(`${tot.toFixed(0)}%`, gx + gw, inner.y + lh * 0.2); c.textAlign = 'left';
  c.font = ctx.mono();
  dotGraph(ctx, gx, inner.y + lh * 0.9, gw, inner.h - lh * 0.9, hist.cpu.map((v) => v / 100), (k) => heat(k * 100));
  // cores
  const cx0 = inner.x + inner.w - coresW;
  cores.forEach((v, i) => {
    const col = Math.floor(i / rowsFit), row = i % rowsFit;
    if (col >= ncol) return;
    const xx = cx0 + col * colChars * cw, yy = inner.y + lh * (row + 0.2);
    c.fillStyle = DIM; c.fillText(`C${i}`.padEnd(4), xx, yy);
    meter(ctx, xx + cw * 3.5, yy, meterCells, v);
    c.fillStyle = heat(v); c.textAlign = 'right'; c.fillText(`${Math.round(v)}%`, xx + cw * (colChars - 1), yy); c.textAlign = 'left';
  });
  if (d.platform !== 'linux') { c.fillStyle = DIM; c.fillText(`${d.platform}: CPU + memory only (no /proc)`, inner.x, y + h - lh * 0.6); }
  void fs;
}

function drawMem(ctx: Pen, x: number, y: number, w: number, h: number, hist: SysHistory, d: SysSample): void {
  const { c, cw, lh } = ctx;
  frame(ctx, x, y, w, h, '²mem', COL.mem, d.mem ? fmtBytes(d.mem.total) : '');
  const rows: [label: string, pct: number, val: string, color: string | null][] = [];
  const m: Partial<SysSample['mem']> = d.mem || {};
  if (m.total) rows.push(['Used', (m.used! / m.total) * 100, `${fmtBytes(m.used!)}`, COL.mem]);
  if (m.total) rows.push(['Avail', (m.avail! / m.total) * 100, `${fmtBytes(m.avail!)}`, '#7ff0e0']);
  if (m.swapTotal) rows.push(['Swap', (m.swapUsed! / m.swapTotal) * 100, `${fmtBytes(m.swapUsed!)}/${fmtBytes(m.swapTotal)}`, '#ff9bd9']);
  for (const g of d.gpu || []) {
    if (g.busy != null) rows.push([`GPU ${g.name.replace('card', '')}`, g.busy, `${g.busy}% busy`, null]);
    if (g.vramTotal) rows.push(['VRAM', ((g.vramUsed || 0) / g.vramTotal) * 100, `${fmtBytes(g.vramUsed || 0)}/${fmtBytes(g.vramTotal)}`, COL.gpu]);
  }
  if (!(d.gpu || []).length && d.platform === 'linux') rows.push(['GPU', 0, 'n/a', DIM]);
  const fit = Math.max(1, Math.floor((h - lh * 1.2) / lh));
  const labelW = 6, valW = 16;
  const cells = Math.max(4, Math.floor(w / cw) - labelW - valW - 3);
  rows.slice(0, fit).forEach(([label, pct, val, color], i) => {
    const yy = y + lh * (i + 1.1);
    c.fillStyle = TXT; c.fillText(label, x + cw, yy);
    meter(ctx, x + cw * (labelW + 1), yy, cells, pct, color);
    c.fillStyle = color === DIM ? DIM : HI; c.textAlign = 'right'; c.fillText(val, x + w - cw, yy); c.textAlign = 'left';
  });
}

function drawIo(ctx: Pen, x: number, y: number, w: number, h: number, title: string, color: string, series: Series[], avail: unknown): void {
  const { c, cw, lh } = ctx;
  frame(ctx, x, y, w, h, title === 'net' ? '³net' : '⁴disk', color);
  if (!avail) { c.fillStyle = DIM; c.fillText('n/a on this system', x + cw, y + lh * 1.1); return; }
  const maxOf = (arr: number[]) => Math.max(1024, ...arr);
  if (h < lh * 4.2) {
    // short box (phone): one line per series, the graph fills the rest of it
    const half = (h - lh * 0.6) / 2;
    series.forEach(([label, arr, cur], i) => {
      const yy = y + lh * 0.45 + half * (i + 0.5);
      c.fillStyle = TXT; c.fillText(label.slice(0, 1), x + cw, yy);
      c.fillStyle = HI; c.fillText(`${fmtBytes(cur || 0)}/s`, x + cw * 3, yy);
      const mx = maxOf(arr);
      dotGraph(ctx, x + cw * 12, yy - half / 2, w - cw * 13, half, arr.map((v) => v / mx), () => color);
    });
    return;
  }
  const inner = { x: x + cw, y: y + lh * 0.6, w: w - 2 * cw, h: h - lh * 0.9 };
  const half = inner.h / 2;
  series.forEach(([label, arr, cur], i) => {
    const top = inner.y + i * half;
    const mx = maxOf(arr);
    dotGraph(ctx, inner.x + cw * 14, top, inner.w - cw * 14, half - 2, arr.map((v) => v / mx), () => (i ? color : mix(color, '#ffffff', 0.35)), i === 0);
    c.fillStyle = TXT; c.fillText(label, inner.x, top + half / 2 - lh * 0.25);
    c.fillStyle = HI; c.fillText(`${fmtBytes(cur || 0)}/s`, inner.x, top + half / 2 + lh * 0.55);
  });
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
