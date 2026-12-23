// The mainboard (the Datacenter = this machine as a giant motherboard seen from above): its layout
// in board units, and where it lies on the Datacenter island of the world. Pure ES module (browser
// + Node tests): the browser draws it (public/btop.js, in the world and full screen), the world
// (lib/world.mjs) ends every country's fibre on that country's optical port.

export type BoardRect = { x: number; y: number; w: number; h: number };
export type BoardPt = { x: number; y: number };
export interface Trace { pts: BoardPt[]; kind: 'cpu' | 'mem' | 'net' | 'disk' | 'gpu'; lanes: number }
export interface BoardLayout {
  BW: number; BH: number; portrait: boolean;
  title: BoardPt; io: BoardRect; nic: BoardRect; pch: BoardRect; vrm: BoardRect; cpu: BoardRect; pcie: BoardRect; m2: BoardRect;
  /** the RAM card: usage rows (one per category), swap devices, the memory slots, top RAM */
  ram: BoardRect;
  /** the network card: one row per interface */
  net: BoardRect;
  /** the legend plate (colours and lights) */
  legend: BoardRect;
  /** the drive bay: one drive per physical disk, stacked top to bottom (boardDrives); m2 = its first slot */
  bay: BoardRect;
  cmos: BoardPt & { r: number }; info: BoardRect; headers: BoardRect[]; ports: OpticalPort[]; traces: Trace[];
  /** the "full view" plate in the top right corner (landscape only: the in-world board shows it) */
  full: BoardRect;
}

/** Drives drawn at most (more disks than this share the last slot's tooltip). */
export const MAX_DRIVES = 6;
const DRIVE_GAP = 6;
/** Interfaces / swap devices / memory slots the cards have rows for. */
export const MAX_IFACES = 6;
export const MAX_SWAPS = 3;
export const MAX_DIMMS = 8;

/** What the portrait (phone) board makes room for: rows of the RAM and network cards. */
export interface BoardCounts { ifaces?: number; swaps?: number; dimms?: number; huge?: boolean }

/** RAM card row heights (board units), shared by the layout (portrait card height) and the drawing. */
export const RAM_ROWS = { head: 42, row: 27, sub: 21, swap: 34, dimm: 34, advice: 40, top: 16, tops: 5 };

/** Height of the RAM card for these counts (portrait; the landscape card is fixed). */
export function ramCardH(k: BoardCounts = {}): number {
  const R = RAM_ROWS;
  const sw = Math.min(MAX_SWAPS, k.swaps ?? 1), dm = Math.min(MAX_DIMMS, k.dimms ?? 0);
  return R.head + R.row * (6 + (k.huge ? 1 : 0)) + R.sub + Math.max(1, sw) * R.swap + (dm ? R.sub + dm * R.dimm + R.advice : 0) + R.sub + R.tops * R.top + 12;
}

/** Board layout in board units (landscape 1200 wide, portrait 420 wide), grown for the headers (and, in portrait, the drives and card rows). */
export function boardLayout(portrait: boolean, nHeaders: number, nDrives = 1, k: BoardCounts = {}): BoardLayout {
  const n = Math.max(1, nHeaders);
  const nd = Math.max(1, Math.min(MAX_DRIVES, Math.floor(nDrives) || 1));
  if (!portrait) {
    const perRow = Math.min(6, n), rows = Math.ceil(n / perRow);
    const hy = 664, hh = 46, BH = hy + rows * (hh + 12) + 14;
    const io = { x: 20, y: 70, w: 70, h: 120 }, nic = { x: 116, y: 86, w: 96, h: 96 };
    const net = { x: 20, y: 214, w: 226, h: 290 }, legend = { x: 20, y: 520, w: 166, h: 128 };
    const vrm = { x: 260, y: 58, w: 360, h: 50 }, cpu = { x: 260, y: 130, w: 360, h: 360 };
    const ram = { x: 646, y: 58, w: 292, h: 590 };
    const pch = { x: 972, y: 96, w: 176, h: 150 }, bay = { x: 948, y: 410, w: 226, h: 226 }, cmos = { x: 1000, y: 330, r: 38 }, info = { x: 1050, y: 296, w: 108, h: 100 };
    const pcie = { x: 200, y: 520, w: 430, h: 128 };
    const hw = (1160 - 40 - (perRow - 1) * 14) / perRow;
    const headers = Array.from({ length: nHeaders }, (_, i) => ({ x: 40 + (i % perRow) * (hw + 14), y: hy + Math.floor(i / perRow) * (hh + 12), w: hw, h: hh }));
    const traces: Trace[] = [];
    for (let j = 0; j < 4; j++) traces.push({ kind: 'mem', lanes: 3, pts: [{ x: 620, y: 170 + j * 80 }, { x: 646, y: 170 + j * 80 }] });
    traces.push({ kind: 'gpu', lanes: 4, pts: [{ x: 440, y: 490 }, { x: 440, y: 520 }] });
    traces.push({ kind: 'cpu', lanes: 3, pts: [{ x: 620, y: 150 }, { x: 640, y: 50 }, { x: 950, y: 50 }, { x: 972, y: 110 }] });
    traces.push({ kind: 'disk', lanes: 3, pts: [{ x: 1120, y: 246 }, { x: 1120, y: 276 }, { x: 1166, y: 276 }, { x: 1166, y: 410 }] });
    traces.push({ kind: 'net', lanes: 2, pts: [{ x: 1060, y: 96 }, { x: 1060, y: 38 }, { x: 164, y: 38 }, { x: 164, y: 86 }] });
    traces.push({ kind: 'net', lanes: 2, pts: [{ x: 116, y: 134 }, { x: 90, y: 134 }] });
    traces.push({ kind: 'net', lanes: 2, pts: [{ x: 164, y: 182 }, { x: 164, y: 214 }] });
    const m2 = driveSlots(bay, 1, 56)[0];
    return { BW: 1200, BH, portrait, title: { x: 24, y: 26 }, io, nic, pch, vrm, cpu, ram, net, legend, pcie, m2, bay, cmos, info, headers, ports: [], traces, full: { x: 1004, y: 10, w: 156, h: 30 } };
  }
  // portrait (a phone): a narrow board, 420 units wide, so its silkscreen stays readable; every
  // part a full-width card stacked top to bottom (CPU, RAM, network, GPU, drives, legend), one
  // header per row; taller than the screen (it scrolls)
  const grow = (nd - 1) * (50 + DRIVE_GAP);
  const io = { x: 12, y: 40, w: 60, h: 112 }, nic = { x: 88, y: 50, w: 70, h: 70 };
  const pch = { x: 272, y: 40, w: 134, h: 112 };
  const vrm = { x: 14, y: 182, w: 392, h: 40 }, cpu = { x: 14, y: 236, w: 392, h: 300 };
  const ram = { x: 14, y: 566, w: 392, h: ramCardH(k) };
  const nIf = Math.max(1, Math.min(MAX_IFACES, k.ifaces ?? 1));
  const net = { x: 14, y: ram.y + ram.h + 26, w: 392, h: 34 + nIf * 40 };
  const pcie = { x: 14, y: net.y + net.h + 26, w: 392, h: 100 };
  const by = pcie.y + pcie.h + 40;
  const bay = { x: 14, y: by, w: 220, h: 50 + grow }, m2 = driveSlots(bay, 1, 50)[0], cmos = { x: 266, y: by + 26, r: 24 }, info = { x: 298, y: by - 12, w: 112, h: 80 };
  const legend = { x: 14, y: by + Math.max(bay.h, 72) + 20, w: 392, h: 90 };
  const hy = legend.y + legend.h + 24, hh = 44, BH = hy + n * (hh + 10) + 16;
  const headers = Array.from({ length: nHeaders }, (_, i) => ({ x: 14, y: hy + i * (hh + 10), w: 392, h: hh }));
  const traces: Trace[] = [];
  for (let j = 0; j < 3; j++) traces.push({ kind: 'mem', lanes: 2, pts: [{ x: 250 + j * 50, y: 536 }, { x: 250 + j * 50, y: 566 }] });
  traces.push({ kind: 'gpu', lanes: 3, pts: [{ x: 60, y: 536 }, { x: 60, y: 550 }, { x: 6, y: 550 }, { x: 6, y: pcie.y + 50 }, { x: 14, y: pcie.y + 50 }] });
  traces.push({ kind: 'cpu', lanes: 2, pts: [{ x: 330, y: 222 }, { x: 330, y: 152 }] });
  traces.push({ kind: 'disk', lanes: 2, pts: [{ x: 406, y: 120 }, { x: 414, y: 128 }, { x: 414, y: by - 20 }, { x: 124, y: by - 20 }, { x: 124, y: by }] });
  traces.push({ kind: 'net', lanes: 2, pts: [{ x: 272, y: 132 }, { x: 123, y: 132 }, { x: 123, y: 120 }] });
  traces.push({ kind: 'net', lanes: 2, pts: [{ x: 88, y: 86 }, { x: 72, y: 86 }] });
  traces.push({ kind: 'net', lanes: 2, pts: [{ x: 160, y: ram.y + ram.h }, { x: 160, y: net.y }] });
  return { BW: 420, BH, portrait, title: { x: 14, y: 20 }, io, nic, pch, vrm, cpu, ram, net, legend, pcie, m2, bay, cmos, info, headers, ports: [], traces, full: { x: 0, y: 0, w: 0, h: 0 } };
}

function driveSlots(bay: BoardRect, n: number, maxH: number): BoardRect[] {
  const h = Math.min(maxH, (bay.h - (n - 1) * DRIVE_GAP) / n);
  return Array.from({ length: n }, (_, i) => ({ x: bay.x, y: bay.y + i * (h + DRIVE_GAP), w: bay.w, h }));
}

/** One slot per drive (1..MAX_DRIVES) in the board's drive bay, top to bottom. */
export function boardDrives(L: BoardLayout, nDrives: number): BoardRect[] {
  const n = Math.max(1, Math.min(MAX_DRIVES, Math.floor(nDrives) || 1));
  return driveSlots(L.bay, n, L.portrait ? 50 : 56);
}

/** Point at fraction k (0..1) along a polyline. */
export function along(pts: BoardPt[], k: number): BoardPt {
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

/** Where the mainboard lies in the world: board unit (u, v) → world (x + u * s, y + v * s). */
export interface BoardPlace { x: number; y: number; s: number; w: number; h: number; L: BoardLayout }
export const BOARD_INSET = 8; // world px between the island's land edge and the board

export type Side = 'left' | 'right' | 'top' | 'bottom';
export interface OpticalPort extends BoardPt {
  side: Side;
  normal: BoardPt;
  pitch: number;
}
const normals = {
  left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 },
};

/** Intersect each country bearing with the PCB, then fan out in angular order.
 * Keep indices in world order so hit testing and live data never need a spatial sort. */
export function opticalPorts(w: number, h: number, bearings: BoardPt[]): OpticalPort[] {
  const groups: Record<Side, { index: number; slope: number }[]> = { left: [], right: [], top: [], bottom: [] };
  bearings.forEach(({ x, y }, index) => {
    const vertical = Math.abs(x) * h >= Math.abs(y) * w;
    const side = vertical ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'top' : 'bottom');
    groups[side].push({ index, slope: vertical ? y / (Math.abs(x) || 1) : x / Math.abs(y) });
  });
  const ports: OpticalPort[] = [];
  for (const side of Object.keys(groups) as Side[]) {
    const normal = normals[side], group = groups[side];
    if (!group.length) continue;
    const span = normal.x ? h : w;
    const pitch = (span - 64) / group.length;
    group.sort((a, b) => a.slope - b.slope || a.index - b.index).forEach(({ index }, j) => {
      const offset = Math.round(32 + pitch * (j + 0.5));
      ports[index] = { side, normal, pitch, x: normal.x ? (normal.x < 0 ? 0 : w) : offset, y: normal.y ? (normal.y < 0 ? 0 : h) : offset };
    });
  }
  return ports;
}

/** Include the strain relief outside the PCB in the clickable area. */
export function portHit({ x, y, normal: n, pitch }: OpticalPort): BoardRect {
  const span = Math.min(70, pitch - 2);
  return n.x ? { x: x - (n.x < 0 ? 76 : 20), y: y - span / 2, w: 96, h: span }
    : { x: x - span / 2, y: y - (n.y < 0 ? 76 : 20), w: span, h: 96 };
}

/** Fixed landscape PCB. The separate full-screen view has a country status list. */
export function boardPlace(land: BoardRect, bearings: BoardPt[]): BoardPlace {
  const L = boardLayout(false, 0);
  L.BH = 688;
  L.ports = opticalPorts(L.BW, L.BH, bearings);
  L.headers = L.ports.map(portHit);
  if (L.ports.some(p => p.side === 'top')) L.full.y = 23;
  const aw = Math.max(1, land.w - 2 * BOARD_INSET), ah = Math.max(1, land.h - 2 * BOARD_INSET);
  const s = Math.min(aw / L.BW, ah / L.BH);
  const w = L.BW * s, h = L.BH * s;
  return { x: land.x + (land.w - w) / 2, y: land.y + (land.h - h) / 2, s, w, h, L };
}

/** Board units → world px. */
export const boardToWorld = (p: BoardPlace, r: BoardRect): BoardRect => ({ x: p.x + r.x * p.s, y: p.y + r.y * p.s, w: r.w * p.s, h: r.h * p.s });

/** Centre of the cage on the board edge, in world px. */
export function headerPort(p: BoardPlace, i: number): BoardPt {
  const port = p.L.ports[i];
  return { x: p.x + port.x * p.s, y: p.y + port.y * p.s };
}
