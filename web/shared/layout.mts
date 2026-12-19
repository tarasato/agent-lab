// World tiers, bench layout and walking routes for a lab that grows with the crew.
// Pure ES module (no DOM, no Node): the browser loads it as /lib/layout.mjs and the tests import it.
//
// Every tier is 16:9 and keeps the original 384×216 room anchored at the top-left, so lower
// tiers are always a prefix of higher ones (same benches, same indices, same paths).

export interface Pt { x: number; y: number }
export interface Box { x0: number; x1: number; y0: number; y1: number }
export interface LRect { x: number; y: number; w: number; h: number }
export interface Tier { w: number; h: number; bays: number; rows: number }
export interface Slot { x: number; y: number; bay: number; row: number; col: number; idx: number }
export interface Seat { x: number; y: number; sofa: number }
export interface Bay { id: string; idx: number; x0: number; x1: number; slotIdx: number[] }
export interface Blocked { lane: number; x0: number; x1: number }
export interface Layout {
  w: number; h: number; tier: number;
  slots: Slot[]; lanes: number[]; corridors: number[]; blocked: Blocked[];
  seats: Seat[]; sofas: Pt[]; bays: Bay[]; door: Pt; entry: Pt;
}
export interface NavEdge { to: number; vertical: boolean }
export interface Nav { lanes: number[]; corridors: number[]; blocked: Blocked[]; nodes: Pt[]; adj: NavEdge[][] }
export interface LabelPolicy { tag: 'full' | 'short' | 'none'; type: boolean; bubbles: 'all' | 'important'; fs: number; clipPx: number }

export const ROW0_Y = 152, ROW_PITCH = 48;                                       // legacy rows 152 / 200
export const BAY_X: [number, number][] = [[52, 116], [268, 332], [420, 484], [548, 612], [676, 740]]; // bays A..E, 2 bench columns each
export const TIERS: Tier[] = [
  { w: 384, h: 216, bays: 2, rows: 2 }, // T0 = the classic room → 8 benches
  { w: 512, h: 288, bays: 3, rows: 3 }, // T1 → 18
  { w: 640, h: 360, bays: 4, rows: 5 }, // T2 → 40
  { w: 768, h: 432, bays: 5, rows: 6 }, // T3 → 60
];
export const MAX_TIER = TIERS.length - 1;
export const SHRINK_AFTER_MS = 30000;
export const DOOR = { x: 17, y: 68 };
export const ENTRY = { x: 26, y: 84 };

const BAY_IDS = 'ABCDE';
const LEGACY_CORRIDORS = [26, 150, 236, 360];
const EAST_CORRIDORS: [number, number][] = [[388, 2], [516, 3], [644, 4]]; // [x, bay that must exist]
// Sofa rows sit between two walking lanes (lanes 176 / 224 / 272 / 320 / 368), so nobody walks
// through a sofa on the way to somewhere else.
const SOFA_Y = [198, 250, 298, 346];
const SEAT_DX = [0, -14, 14]; // seat 0 of sofa 0 is the head's

const clampTier = (t: unknown): number => Math.max(0, Math.min(MAX_TIER, Math.floor(Number(t) || 0)));

/** Bench / sofa footprints (logical px), used for tests and debugging. */
export const benchBox = (s: Pt): Box => ({ x0: s.x - 20, x1: s.x + 20, y0: s.y - 6, y1: s.y + 12 });
export const sofaBox = (s: Pt): Box => ({ x0: s.x - 30, x1: s.x + 39, y0: s.y - 20, y1: s.y + 12 });

export function buildLayout(tier: unknown): Layout {
  const t = clampTier(tier);
  const T = TIERS[t];
  const slots: Slot[] = [];
  for (let k = 0; k <= t; k++) {
    const { bays, rows } = TIERS[k];
    const prev = k ? TIERS[k - 1] : { bays: 0, rows: 0 };
    for (let row = 0; row < rows; row++) {
      for (let bay = 0; bay < bays; bay++) {
        if (row < prev.rows && bay < prev.bays) continue; // already there in the lower tier
        for (let col = 0; col < 2; col++) slots.push({ x: BAY_X[bay][col], y: ROW0_Y + ROW_PITCH * row, bay, row, col, idx: slots.length });
      }
    }
  }
  const lanes = [100];
  for (let row = 1; row < T.rows; row++) lanes.push(ROW0_Y + ROW_PITCH * row - 24);
  const corridors = [...LEGACY_CORRIDORS];
  if (t > 0) for (const [x, bay] of EAST_CORRIDORS) if (bay < T.bays) corridors.push(x);
  // T1+: keep people off the rocket pad (346-358) and the recycling bin (365-379) on lane 100
  const blocked: Blocked[] = t > 0 ? [{ lane: 100, x0: 342, x1: 382 }] : [];
  const sofas = SOFA_Y.slice(0, t + 1).map((y) => ({ x: 192, y }));
  const seats: Seat[] = [];
  sofas.forEach((s, i) => { for (const dx of SEAT_DX) seats.push({ x: s.x + dx, y: s.y, sofa: i }); });
  const bays: Bay[] = [];
  for (let b = 0; b < T.bays; b++) bays.push({ id: BAY_IDS[b], idx: b, x0: BAY_X[b][0], x1: BAY_X[b][1], slotIdx: slots.filter((s) => s.bay === b).map((s) => s.idx) });
  return { w: T.w, h: T.h, tier: t, slots, lanes, corridors, blocked, seats, sofas, bays, door: { ...DOOR }, entry: { ...ENTRY } };
}

export const capacity = (tier: number): number => buildLayout(tier).slots.length;
const CAPS = TIERS.map((_, i) => capacity(i));

/** Smallest tier whose benches fit `demand` researchers (or the largest tier). */
export function tierFor(demand: number): number {
  for (let t = 0; t <= MAX_TIER; t++) if (CAPS[t] >= demand) return t;
  return MAX_TIER;
}

/**
 * Hysteresis: grow at once when demand exceeds the benches; shrink one tier only after demand
 * and the highest used bench have both fit the smaller tier for SHRINK_AFTER_MS (nobody is re-homed).
 * lowSince[t] = since when the crew has fit tier t (null = it does not). Pass the returned array
 * back in on the next call. Returns { tier, lowSinceMs }.
 */
export function nextTier(cur: number, demand: number, maxUsedSlotIdx: number, lowSince: (number | null)[] | null | undefined, nowMs: number): { tier: number; lowSinceMs: (number | null)[] } {
  cur = clampTier(cur);
  if (demand > CAPS[cur] && cur < MAX_TIER) return { tier: Math.max(cur + 1, tierFor(demand)), lowSinceMs: TIERS.map((): number | null => null) };
  const since = TIERS.map((_, t): number | null => {
    if (t >= cur || demand > CAPS[t] || maxUsedSlotIdx >= CAPS[t]) return null;
    const prev = Array.isArray(lowSince) ? lowSince[t] : null;
    return prev == null ? nowMs : prev;
  });
  if (cur > 0 && since[cur - 1] != null && nowMs - since[cur - 1]! >= SHRINK_AFTER_MS) return { tier: cur - 1, lowSinceMs: since };
  return { tier: cur, lowSinceMs: since };
}

// ------------------------------------------------------------ routing

/** The walking lane for a point: the last lane at or above it (or the first lane). */
export function laneOf(y: number, lanes: number[]): number {
  let r = lanes[0];
  for (const l of lanes) if (l <= y) r = l;
  return r;
}

function segBlocked(blocked: Blocked[], lane: number, xa: number, xb: number): boolean {
  const lo = Math.min(xa, xb), hi = Math.max(xa, xb);
  return blocked.some((b) => b.lane === lane && hi > b.x0 && lo < b.x1);
}

/** Lane graph: nodes at lane × corridor crossings, edges along lanes and corridors. */
export function buildNav(layout: Pick<Layout, 'lanes' | 'corridors' | 'blocked'>): Nav {
  const { lanes, corridors, blocked } = layout;
  const C = corridors.length;
  const nodes: Pt[] = [];
  for (const y of lanes) for (const x of corridors) nodes.push({ x, y });
  const adj = nodes.map((): NavEdge[] => []);
  const link = (a: number, b: number, vertical: boolean) => { adj[a].push({ to: b, vertical }); adj[b].push({ to: a, vertical }); };
  lanes.forEach((y, i) => {
    for (let j = 0; j + 1 < C; j++) if (!segBlocked(blocked, y, corridors[j], corridors[j + 1])) link(i * C + j, i * C + j + 1, false);
    if (i + 1 < lanes.length) for (let j = 0; j < C; j++) link(i * C + j, (i + 1) * C + j, true);
  });
  return { lanes, corridors, blocked, nodes, adj };
}

/** Lane a point walks on; a point whose lane spot is blocked uses the lane below it. */
function laneFor(nav: Nav, x: number, y: number): number {
  const i = nav.lanes.indexOf(laneOf(y, nav.lanes));
  const inside = nav.blocked.some((b) => b.lane === nav.lanes[i] && x > b.x0 && x < b.x1);
  return inside && i + 1 < nav.lanes.length ? nav.lanes[i + 1] : nav.lanes[i];
}

const EPS = 1e-6;
const less = (a: number[], b: number[]): boolean => (Math.abs(a[0] - b[0]) > EPS ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2]);

/**
 * Waypoints from `from` to `to`. Same lane: straight along it (or straight there when close / both
 * up by the counters). Otherwise: down/up to the lane, then the shortest corridor path (ties: the
 * corridor nearest the middle, then the westmost — exactly the classic rule), then into `to`.
 */
export function route(nav: Nav, from: Pt, to: Pt): Pt[] {
  const fx = from.x, fy = from.y, tx = to.x, ty = to.y;
  const end = { x: tx, y: ty };
  const lf = laneFor(nav, fx, fy), lt = laneFor(nav, tx, ty);
  if (lf === lt) {
    if (Math.abs(fx - tx) < 4 || (fy <= 120 && ty <= 120)) return [end];
    if (!segBlocked(nav.blocked, lf, fx, tx)) return [{ x: fx, y: lf }, { x: tx, y: lf }, end];
  }
  const { nodes, adj, corridors, blocked } = nav;
  const C = corridors.length;
  const mid = (fx + tx) / 2;
  const N = nodes.length, S = N, E = N + 1;
  const cost: (number[] | null)[] = new Array(N + 2).fill(null);
  const prev: number[] = new Array(N + 2).fill(-1);
  const done: boolean[] = new Array(N + 2).fill(false);
  cost[S] = [0, 0, 0];
  const li = nav.lanes.indexOf(lf), lj = nav.lanes.indexOf(lt);
  type Edge = { to: number; len: number; vertical: boolean };
  const edges = (u: number): Edge[] => {
    if (u === S) return corridors.map((x, j) => (segBlocked(blocked, lf, fx, x) ? null : { to: li * C + j, len: Math.abs(fx - x), vertical: false })).filter(Boolean) as Edge[];
    const out = adj[u].map((e) => ({ to: e.to, len: Math.abs(nodes[e.to].x - nodes[u].x) + Math.abs(nodes[e.to].y - nodes[u].y), vertical: e.vertical }));
    if (Math.floor(u / C) === lj && !segBlocked(blocked, lt, nodes[u].x, tx)) out.push({ to: E, len: Math.abs(nodes[u].x - tx), vertical: false });
    return out;
  };
  for (;;) {
    let u = -1;
    for (let i = 0; i < N + 2; i++) if (!done[i] && cost[i] && (u < 0 || less(cost[i]!, cost[u]!))) u = i;
    if (u < 0 || u === E) break;
    done[u] = true;
    for (const e of edges(u)) {
      const x = u === S ? 0 : nodes[u].x;
      const cu = cost[u]!;
      const c = [cu[0] + e.len, cu[1] + (e.vertical ? Math.abs(x - mid) : 0), cu[2] + (e.vertical ? x : 0)];
      if (!cost[e.to] || less(c, cost[e.to]!)) { cost[e.to] = c; prev[e.to] = u; }
    }
  }
  const startPt = { x: fx, y: lf }, endPt = { x: tx, y: lt };
  if (!cost[E]) {
    // no graph path (should not happen): the classic single-corridor walk
    const cx = corridors.reduce((b, c) => (Math.abs(c - mid) < Math.abs(b - mid) ? c : b), corridors[0]);
    return [startPt, { x: cx, y: lf }, { x: cx, y: lt }, endPt, end];
  }
  const chain: Pt[] = [];
  for (let u = prev[E]; u !== S && u >= 0; u = prev[u]) chain.unshift({ x: nodes[u].x, y: nodes[u].y });
  // drop graph nodes that sit strictly inside a straight run (keeps the classic waypoint list)
  const pts = [startPt, ...chain, endPt];
  const out = [startPt];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
    const between = (a.x === b.x && b.x === c.x && (b.y - a.y) * (c.y - b.y) > 0) || (a.y === b.y && b.y === c.y && (b.x - a.x) * (c.x - b.x) > 0);
    if (!between) out.push(b);
  }
  out.push(endPt, end);
  return out;
}

// ------------------------------------------------------------ door, meetings, camera

/** Spot n of a queue that lines up leftwards from `base` and wraps to a new line (never piles up). */
export function queueSpot(base: Pt, n: number, { step = 13, minX = 24, wrapDy = 10 }: { step?: number; minX?: number; wrapDy?: number } = {}): Pt {
  const perLine = Math.max(1, Math.floor((base.x - minX) / step) + 1);
  const line = Math.floor(n / perLine), pos = n % perLine;
  return { x: base.x - pos * step, y: base.y + line * wrapDy };
}

/** Smallest queue index not in `taken` (a spot freed by someone in front is reused, never doubled up). */
export function freeSpot(taken: Iterable<number>): number {
  const s = new Set(taken);
  let i = 0;
  while (s.has(i)) i++;
  return i;
}

/** Door gate: release at most one queued key per gap (FIFO). Does not mutate `queue`. */
export function releaseFromQueue<K>(queue: K[], lastReleaseMs: number, nowMs: number, gapMs: number): { release: K[]; rest: K[]; lastReleaseMs: number } {
  if (!queue.length || nowMs - lastReleaseMs < gapMs) return { release: [], rest: queue.slice(), lastReleaseMs };
  return { release: [queue[0]], rest: queue.slice(1), lastReleaseMs: nowMs };
}

export const easeInOutCubic = (p: number): number => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

/** Camera width at nowMs while zooming from fromW to toW (started at t0, lasting ms). */
export function cameraAt(fromW: number, toW: number, t0: number, nowMs: number, ms: number): number {
  const p = ms > 0 ? Math.max(0, Math.min(1, (nowMs - t0) / ms)) : 1;
  return fromW + (toW - fromW) * easeInOutCubic(p);
}

/**
 * Overlay detail for a crowded / zoomed-out lab.
 * n = researchers on screen, k = screen px per world px, pitchPx = bench pitch on screen.
 * tag: 'full' | 'short' (clip to 0.9 × bench pitch) | 'none' (waiting / failed agents keep theirs)
 * type: show the agentType line (only with full tags, and only when there is room) · bubbles: 'all' | 'important' (waiting, failed, meetings, head)
 */
export function labelPolicy({ n = 0, k = 1, dpr = 1, pitchPx }: { n?: number; k?: number; dpr?: number; pitchPx?: number } = {}): LabelPolicy {
  const fs = Math.max(Math.round(10 * dpr), Math.round(k * 3.7));
  const pitch = pitchPx ?? 64 * k;
  const tag: LabelPolicy['tag'] = pitch < fs * 4 ? 'none' : n > 8 || pitch < fs * 5 ? 'short' : 'full';
  return { tag, type: k * 48 >= fs * 3 && tag === 'full', bubbles: n > 12 ? 'important' : 'all', fs, clipPx: 0.9 * pitch };
}

const overlaps = (a: LRect, b: LRect, pad: number): boolean => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

/**
 * Greedy overlay placement (screen px). Tries `rect`, then rect lifted by `step` (up to `lifts`
 * times); the first spot that overlaps nothing in `placed` is added to `placed` and its dy (≤ 0)
 * is returned. Nothing fits: null (skip the label), or 0 when `keep` (always drawn, e.g. warnings).
 */
export function placeLabel(placed: LRect[], rect: LRect, { lifts = 0, step = rect.h, pad = 1, keep = false }: { lifts?: number; step?: number; pad?: number; keep?: boolean | null } = {}): number | null {
  for (let i = 0; i <= lifts; i++) {
    const r = { x: rect.x, y: rect.y - i * step, w: rect.w, h: rect.h };
    if (!placed.some((p) => overlaps(p, r, pad))) { placed.push(r); return i ? -i * step : 0; }
  }
  if (!keep) return null;
  placed.push({ ...rect });
  return 0;
}

/**
 * Bay plaque text that fits maxW: "LABEL · 3/12", else the label is cut ("IMPLE… 3/12"),
 * else just the count. The count is what the plaque is for, so it goes last.
 */
export function plaqueText(label: string, count: string, measure: (text: string) => number, maxW: number): string {
  const full = `${label} · ${count}`;
  if (measure(full) <= maxW) return full;
  const room = maxW - measure(` ${count}`);
  let n = label.length - 1;
  while (n > 0 && measure(label.slice(0, n) + '…') > room) n--;
  return n >= 2 ? `${label.slice(0, n)}… ${count}` : count;
}

/**
 * Pick a bench. Without a group: the lowest free index (the classic behaviour). With a group:
 * its bay (groupBays: group → bay index), else a bay no other group uses (most free benches),
 * filled in index order, spilling into the next bay with free benches. Returns -1 when full.
 * usedSlots: Set of slot indices, or Map slot index → group key (lets spill count as "used by").
 */
export function assignSlot(layout: Pick<Layout, 'slots' | 'bays'>, usedSlots: Set<number> | Map<number, string | null | undefined>, group: string | null = null, groupBays: Map<string, number> | null = null): number {
  const free = (i: number) => !usedSlots.has(i);
  if (!group) { for (const s of layout.slots) if (free(s.idx)) return s.idx; return -1; }
  const bays = layout.bays;
  const nFree = (b: number) => bays[b].slotIdx.filter(free).length;
  let b = groupBays && groupBays.has(group) ? groupBays.get(group)! : -1;
  if (!(b >= 0 && b < bays.length)) {
    const taken = new Set<number>();
    if (groupBays) for (const [g, v] of groupBays) if (g !== group) taken.add(v);
    if (usedSlots instanceof Map) for (const [i, g] of usedSlots) if (g && g !== group && layout.slots[i]) taken.add(layout.slots[i].bay);
    const pick = (ok: (i: number) => boolean) => { let best = -1; for (let i = 0; i < bays.length; i++) if (ok(i) && nFree(i) > 0 && (best < 0 || nFree(i) > nFree(best))) best = i; return best; };
    b = pick((i) => !taken.has(i));
    if (b < 0) b = pick(() => true);
    if (b < 0) return -1;
  }
  for (let k = 0; k < bays.length; k++) {
    const i = bays[(b + k) % bays.length].slotIdx.find(free);
    if (i !== undefined) return i;
  }
  return -1;
}
