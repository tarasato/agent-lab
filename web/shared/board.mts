// The mainboard (the Datacenter = this machine as a giant motherboard seen from above): its layout
// in board units, and where it lies on the Datacenter island of the world. Pure ES module (browser
// + Node tests): the browser draws it (public/btop.js, in the world and full screen), the world
// (lib/world.mjs) ends every country's ley-line on that country's expansion header.

export type BoardRect = { x: number; y: number; w: number; h: number };
export type BoardPt = { x: number; y: number };
export interface Trace { pts: BoardPt[]; kind: 'cpu' | 'mem' | 'net' | 'disk' | 'gpu' | 'hdr'; sid?: string; color?: string; lanes: number }
export interface BoardLayout {
  BW: number; BH: number; portrait: boolean;
  title: BoardPt; io: BoardRect; nic: BoardRect; pch: BoardRect; vrm: BoardRect; cpu: BoardRect; dimms: BoardRect[]; swap: BoardRect; pcie: BoardRect; m2: BoardRect;
  /** the drive bay: one drive per physical disk, stacked top to bottom (boardDrives); m2 = its first slot */
  bay: BoardRect;
  cmos: BoardPt & { r: number }; info: BoardRect; headers: BoardRect[]; traces: Trace[];
  /** the "full view" plate in the top right corner (landscape only: the in-world board shows it) */
  full: BoardRect;
}

/** Drives drawn at most (more disks than this share the last slot's tooltip). */
export const MAX_DRIVES = 6;
const DRIVE_GAP = 6;

/** Board layout in board units (landscape 1200 wide, portrait 420 wide), grown for the headers (and, in portrait, the drives). */
export function boardLayout(portrait: boolean, nHeaders: number, nDrives = 1): BoardLayout {
  const n = Math.max(1, nHeaders);
  const nd = Math.max(1, Math.min(MAX_DRIVES, Math.floor(nDrives) || 1));
  if (!portrait) {
    const perRow = Math.min(6, n), rows = Math.ceil(n / perRow);
    const hy = 664, hh = 46, BH = hy + rows * (hh + 12) + 14;
    const io = { x: 20, y: 70, w: 70, h: 250 }, nic = { x: 116, y: 86, w: 96, h: 96 };
    const vrm = { x: 260, y: 58, w: 360, h: 50 }, cpu = { x: 260, y: 130, w: 360, h: 360 };
    const dimms = [0, 1, 2, 3].map((i) => ({ x: 668 + i * 52, y: 76, w: 34, h: 414 })), swap = { x: 890, y: 186, w: 30, h: 304 };
    const pch = { x: 972, y: 96, w: 176, h: 150 }, bay = { x: 948, y: 410, w: 226, h: 226 }, cmos = { x: 1000, y: 330, r: 38 }, info = { x: 1050, y: 296, w: 108, h: 100 };
    const pcie = { x: 200, y: 520, w: 720, h: 118 };
    const hw = (1160 - 40 - (perRow - 1) * 14) / perRow;
    const headers = Array.from({ length: nHeaders }, (_, i) => ({ x: 40 + (i % perRow) * (hw + 14), y: hy + Math.floor(i / perRow) * (hh + 12), w: hw, h: hh }));
    const traces: Trace[] = [];
    for (let k = 0; k < 4; k++) traces.push({ kind: 'mem', lanes: 3, pts: [{ x: 620, y: 170 + k * 80 }, { x: 640, y: 170 + k * 80 }, { x: 650 + k * 4, y: 150 + k * 80 }, { x: 668 + k * 52, y: 150 + k * 80 }] });
    traces.push({ kind: 'mem', lanes: 2, pts: [{ x: 620, y: 470 }, { x: 905, y: 470 }] });
    traces.push({ kind: 'gpu', lanes: 4, pts: [{ x: 440, y: 490 }, { x: 440, y: 520 }] });
    traces.push({ kind: 'cpu', lanes: 3, pts: [{ x: 600, y: 150 }, { x: 640, y: 112 }, { x: 940, y: 112 }, { x: 972, y: 140 }] });
    traces.push({ kind: 'disk', lanes: 3, pts: [{ x: 1120, y: 246 }, { x: 1120, y: 276 }, { x: 1166, y: 276 }, { x: 1166, y: 410 }] });
    traces.push({ kind: 'net', lanes: 2, pts: [{ x: 1060, y: 96 }, { x: 1060, y: 40 }, { x: 164, y: 40 }, { x: 164, y: 86 }] });
    traces.push({ kind: 'net', lanes: 2, pts: [{ x: 116, y: 134 }, { x: 90, y: 134 }] });
    headers.forEach((h, i) => traces.push({ kind: 'hdr', lanes: 1, sid: String(i), pts: [{ x: 1148, y: 220 }, { x: 1186, y: 258 }, { x: 1186, y: 648 - (i % 3) * 3 }, { x: h.x + h.w / 2 + 6, y: 648 - (i % 3) * 3 }, { x: h.x + h.w / 2 + 6, y: h.y }] }));
    const m2 = driveSlots(bay, 1, 56)[0];
    return { BW: 1200, BH, portrait, title: { x: 24, y: 26 }, io, nic, pch, vrm, cpu, dimms, swap, pcie, m2, bay, cmos, info, headers, traces, full: { x: 1004, y: 10, w: 156, h: 30 } };
  }
  // portrait (a phone): a narrow board, 420 units wide, so its silkscreen stays readable; one
  // header per row; taller than the screen when there are many countries (it scrolls)
  const grow = (nd - 1) * (50 + DRIVE_GAP);
  const hy = 744 + grow, hh = 44, BH = hy + n * (hh + 10) + 16;
  const io = { x: 12, y: 40, w: 60, h: 112 }, nic = { x: 88, y: 50, w: 70, h: 70 };
  const pch = { x: 272, y: 40, w: 134, h: 112 };
  const vrm = { x: 14, y: 182, w: 250, h: 40 }, cpu = { x: 14, y: 236, w: 250, h: 262 };
  const dimms = [0, 1, 2, 3].map((i) => ({ x: 282 + i * 28, y: 196, w: 22, h: 302 })), swap = { x: 398, y: 290, w: 12, h: 208 };
  const pcie = { x: 14, y: 540, w: 392, h: 92 };
  const bay = { x: 14, y: 664, w: 220, h: 50 + grow }, m2 = driveSlots(bay, 1, 50)[0], cmos = { x: 266, y: 690, r: 24 }, info = { x: 298, y: 652, w: 112, h: 80 };
  const headers = Array.from({ length: nHeaders }, (_, i) => ({ x: 14, y: hy + i * (hh + 10), w: 392, h: hh }));
  const traces: Trace[] = [];
  for (let k = 0; k < 4; k++) traces.push({ kind: 'mem', lanes: 2, pts: [{ x: 264, y: 270 + k * 60 }, { x: 272, y: 270 + k * 60 }, { x: 282 + k * 28, y: 262 + k * 60 }] });
  traces.push({ kind: 'gpu', lanes: 4, pts: [{ x: 140, y: 498 }, { x: 140, y: 540 }] });
  traces.push({ kind: 'cpu', lanes: 2, pts: [{ x: 250, y: 236 }, { x: 268, y: 162 }, { x: 330, y: 162 }, { x: 330, y: 152 }] });
  traces.push({ kind: 'disk', lanes: 2, pts: [{ x: 406, y: 120 }, { x: 414, y: 128 }, { x: 414, y: 648 }, { x: 124, y: 648 }, { x: 124, y: 664 }] });
  traces.push({ kind: 'net', lanes: 2, pts: [{ x: 272, y: 132 }, { x: 123, y: 132 }, { x: 123, y: 120 }] });
  traces.push({ kind: 'net', lanes: 2, pts: [{ x: 88, y: 86 }, { x: 72, y: 86 }] });
  headers.forEach((h, i) => traces.push({ kind: 'hdr', lanes: 1, sid: String(i), pts: [{ x: 406, y: 100 }, { x: 416, y: 110 }, { x: 416, y: h.y + h.h / 2 }, { x: h.x + h.w, y: h.y + h.h / 2 }] }));
  return { BW: 420, BH, portrait, title: { x: 14, y: 20 }, io, nic, pch, vrm, cpu, dimms, swap, pcie, m2, bay, cmos, info, headers, traces, full: { x: 0, y: 0, w: 0, h: 0 } };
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

/**
 * The landscape mainboard laid on the Datacenter island: fitted into its land (keeping its shape,
 * centred), one expansion header per country in world order.
 */
export function boardPlace(land: BoardRect, nHeaders: number): BoardPlace {
  const L = boardLayout(false, nHeaders);
  const aw = Math.max(1, land.w - 2 * BOARD_INSET), ah = Math.max(1, land.h - 2 * BOARD_INSET);
  const s = Math.min(aw / L.BW, ah / L.BH);
  const w = L.BW * s, h = L.BH * s;
  return { x: land.x + (land.w - w) / 2, y: land.y + (land.h - h) / 2, s, w, h, L };
}

/** Board units → world px. */
export const boardToWorld = (p: BoardPlace, r: BoardRect): BoardRect => ({ x: p.x + r.x * p.s, y: p.y + r.y * p.s, w: r.w * p.s, h: r.h * p.s });

/** Where country i's ley-line plugs in: the middle of the top edge of its expansion header (world px). */
export function headerPort(p: BoardPlace, i: number): BoardPt {
  const h = p.L.headers[i];
  if (!h) return { x: p.x + p.w / 2, y: p.y + p.h / 2 };
  return { x: p.x + (h.x + h.w / 2) * p.s, y: p.y + h.y * p.s };
}
