// One country of the world: a floating sci-fi + magic city where the head and its sub-agents live and work.
// Pure ES module (no DOM, no Node): the browser loads it as /lib/city.mjs and the tests import it.
//
// - districts: one building per kind of activity (same stations as the lab)
// - quarters: one per workflow run (phases = streets), one per same-type spawn burst, one commons
// - a walk grid (8 px cells) with A* paths, a camera (pan / zoom / pinch / follow) and hit-testing
import { groupAgents } from './groups.mjs';
import type { Agent, Session } from './types.mjs';

// ------------------------------------------------------------ model types
export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }
/** Camera: top-left of the view in world px and its width (height = w / aspect). */
export interface Cam { x: number; y: number; w: number }
/** A walk-grid cell. */
export interface Cell { i: number; j: number }
export type QuarterKind = 'workflow' | 'squad' | 'commons';
export interface Street { key: string; label: string; color: string; members: string[] }
/** cityQuarters() item. */
export interface Quarter { key: string; kind: QuarterKind; label: string; streets: Street[] }
/** A repo the city gets a district for (sessionRepos() rows fit). */
export interface RepoRef { key: string; name?: string; branch?: string; home?: boolean }
export interface Building extends Rect { id: string; stations: string[]; body: Rect; door: Point }
export interface RepoBlock extends Building { kind: 'repo'; repo: string; name: string; branch: string; label: string }
export interface House extends Rect { aid: string; street: string; color: string; door: Point }
export interface CityStreet { key: string; label: string; color: string; x: number; y: number; rows: number; lanes: number[]; houses: House[] }
export interface CityQuarter extends Rect { key: string; kind: QuarterKind; label: string; streets: CityStreet[] }
export interface Landmark extends Rect { id: string; act: string; base: Point; foot: Rect }
/** A* search buffers, reused across walks (findPath). */
export interface AStarBuffers { n: number; gs: Float64Array; prev: Int32Array; seen: Uint32Array; closed: Uint32Array; gen: number }
/** The walk grid: walk[j * cols + i] === 1 = walkable. */
export interface Grid { cell: number; cols: number; rows: number; walk: Uint8Array; astar?: AStarBuffers }
/** buildCity() result. */
export interface City {
  w: number; h: number;
  land: Rect;
  buildings: Building[];
  repoBlocks: RepoBlock[];
  repoById: Record<string, RepoBlock>;
  byId: Record<string, Building>;
  quarters: CityQuarter[];
  houses: Record<string, House>;
  parks: Rect[];
  plaza: Rect;
  landmarks: Landmark[];
  harbour: Point;
  gate: Building;
  portal: Point;
  grid: Grid;
}
/** Something on the map hitTest() can pick. */
export interface HitBox extends Rect { kind: string }
interface District { id: string; stations: string[]; col: number; row: number; span?: number }

export const CELL = 8;                    // walk-grid cell (world px)
export const BLOCK_W = 112, BLOCK_H = 96; // one district block
export const ROAD = 24;                   // road width between blocks
export const YARD = 32;                   // walkable front yard at the bottom of each block
export const MARGIN = 32;                 // void around the floating island
export const CORE_COLS = 4, CORE_ROWS = 3;
export const CORE_W = ROAD + CORE_COLS * (BLOCK_W + ROAD); // 568
export const CORE_H = ROAD + CORE_ROWS * (BLOCK_H + ROAD); // 384
export const HOUSE_STEP = 24, HOUSE_BAND = 32, LANE = 16, QUARTER_HEAD = 16;
export const QUARTER_W = 304;             // the quarters column east of the core (keeps the city landscape)
export const SPOT_DX = 14, SPOT_DY = 12;
export const ASPECT = 16 / 9;
export const REPO_BLOCKS_MAX = 6;          // repo districts per country (the home repo is the core)
export const REPO_ROW = BLOCK_H + ROAD;    // one row of repo districts south of the core
export const PLAZA_H = 48;                // civic plaza on the south coast: the landmarks stand here
/** Landmarks on the plaza: what tapping them does (btop view, the guide, the side panel, fly here). */
export const LANDMARKS: { id: string; act: string; dx: number | null; w: number; h: number }[] = [
  { id: 'rack', act: 'btop', dx: ROAD + 24, w: 18, h: 46 },
  { id: 'board', act: 'guide', dx: ROAD + 120, w: 40, h: 34 },
  { id: 'obelisk', act: 'panel', dx: ROAD + 200, w: 14, h: 40 },
  { id: 'flag', act: 'fly', dx: null, w: 26, h: 48 }, // at the harbour (middle of the south coast)
];

/**
 * Districts (col / row in the 4×3 core grid). `stations` = lab stations that send an agent here.
 * Stations that are not a place: 'waiting' (stay where you are, beacon), 'talk' (the head walks
 * to its partner; a sub-agent stays at home), 'console' for sub-agents (their own house).
 */
export const DISTRICTS: District[] = [
  { id: 'observatory', stations: ['antenna'], col: 0, row: 0 },
  { id: 'teleport', stations: ['tube'], col: 1, row: 0 },
  { id: 'skyport', stations: ['rocket'], col: 2, row: 0 },
  { id: 'tavern', stations: ['coffee'], col: 3, row: 0 },
  { id: 'gate', stations: [], col: 0, row: 1 },                        // new owner messages arrive here
  { id: 'citadel', stations: ['console', 'recycle'], col: 1, row: 1, span: 2 }, // the head's tower + recycling well
  { id: 'guild', stations: ['summon'], col: 3, row: 1 },              // sub-agents are summoned / report back here
  { id: 'library', stations: ['microscope'], col: 0, row: 2 },
  { id: 'forge', stations: ['computer'], col: 1, row: 2 },
  { id: 'alchemy', stations: ['flask'], col: 2, row: 2 },
  { id: 'colosseum', stations: ['centrifuge'], col: 3, row: 2 },
];
export const DISTRICT_IDS = DISTRICTS.map((d) => d.id);
const BY_STATION: Record<string, string> = {};
for (const d of DISTRICTS) for (const s of d.stations) BY_STATION[s] = d.id;

/**
 * Where an agent goes for a station: a district id, 'home' (a sub-agent's own house) or null
 * (stay where you are: waiting for approval, or the head walking to a talk partner).
 */
export function districtFor(station: string, { head = false }: { head?: boolean } = {}): string | null {
  if (station === 'waiting') return null;
  if (station === 'talk') return head ? null : 'home';
  if (station === 'console' && !head) return 'home';
  if (station === 'recycle' && !head) return 'home';
  return BY_STATION[station] || (head ? 'citadel' : 'home');
}

// ------------------------------------------------------------ quarters (workflow-aware)

const COMMONS_COLOR = '#8fa0d8';

/**
 * Quarters of the city for one session, in order of appearance:
 * - one per workflow run (batch): its phases (Build / Review / Fix …) are the streets, in start order
 * - one per labelled burst of same-type spawns (e.g. 3+ Explore agents launched together)
 * - 'commons' for every other sub-agent (plain spawns, mixed-type bursts)
 * Done agents keep their (dark) house while the session still lists them: a street shows done / total.
 * Only script-authored phase names and agent types are used as labels.
 */
export function cityQuarters(session: Pick<Session, 'agents'> | null | undefined): Quarter[] {
  const agents: Record<string, Agent> = (session && session.agents) || {};
  const startOf = (ids: string[]) => Math.min(...ids.map((id) => (agents[id] ? agents[id].startedAt : Infinity)));
  const out: (Quarter & { at: number })[] = [];
  const byKey = new Map<string, Quarter & { at: number }>();
  const inGroup = new Set<string>();
  let wf = 0;
  for (const g of groupAgents(session)) {
    if (!g.label) continue;
    const first: Partial<Agent> = agents[g.members[0]] || {};
    const workflow = !!first.phase;
    const qk = workflow ? 'wf:' + (first.batch || '') : 'sq:' + g.key;
    let q = byKey.get(qk);
    if (!q) {
      q = { key: qk, kind: (workflow ? 'workflow' : 'squad') as QuarterKind, label: workflow ? `Workflow ${++wf}` : `${g.label} squad`, streets: [], at: startOf(g.members) };
      byKey.set(qk, q); out.push(q);
    }
    q.streets.push({ key: g.key, label: g.label, color: g.color, members: g.members.slice() });
    for (const id of g.members) inGroup.add(id);
  }
  const rest = Object.values(agents).filter((a) => a.id !== 'main' && a.kind !== 'head' && !inGroup.has(a.id))
    .sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
  if (rest.length) out.push({ key: 'commons', kind: 'commons', label: 'Commons', streets: [{ key: 'commons', label: '', color: COMMONS_COLOR, members: rest.map((a) => a.id) }], at: rest[0].startedAt });
  // workflow numbers follow the order the runs started
  out.sort((a, b) => a.at - b.at);
  let n = 0;
  for (const q of out) if (q.kind === 'workflow') q.label = `Workflow ${++n}`;
  return out.map(({ at, ...q }) => q);
}

/** Houses per row of a quarter street. */
export const HOUSES_PER_ROW = Math.floor((QUARTER_W - 16) / HOUSE_STEP); // 12

/** Layout signature: the city is rebuilt only when this changes (rows per street, not every agent). */
export function citySignature(quarters: Quarter[] | null | undefined): string {
  return (quarters || []).map((q) => q.key + ':' + q.streets.map((s) => s.key + '=' + Math.max(1, Math.ceil(s.members.length / HOUSES_PER_ROW))).join(',')).join('|');
}

/**
 * Membership signature: which agent lives in which street, in order. The houses (`city.houses`)
 * belong to agent ids, so the city must be rebuilt whenever this changes, even when every street
 * keeps the same number of members (one agent pruned while another is spawned; another session).
 */
export function cityMembers(quarters: Quarter[] | null | undefined): string {
  return (quarters || []).map((q) => q.key + ':' + q.streets.map((s) => s.key + '=' + s.members.join(',')).join(';')).join('|');
}

// ------------------------------------------------------------ city layout

function blockRect(col: number, row: number, span = 1): Rect {
  return { x: MARGIN + ROAD + col * (BLOCK_W + ROAD), y: MARGIN + ROAD + row * (BLOCK_H + ROAD), w: span * BLOCK_W + (span - 1) * ROAD, h: BLOCK_H };
}

/** Spot i of a district: rows in the front yard, then rows on the road in front (never inside a building). */
export function spotAt(b: Rect, i: number): Point {
  const cols = Math.max(1, Math.floor((b.w - 12) / SPOT_DX));
  const rows = 4; // 2 in the yard + 2 on the road
  const wrap = Math.floor(i / (cols * rows));
  const k = i % (cols * rows);
  const row = Math.floor(k / cols), col = k % cols;
  const x0 = b.x + (b.w - (cols - 1) * SPOT_DX) / 2;
  return { x: x0 + col * SPOT_DX + (wrap % 3) * 4, y: b.y + b.h - YARD + 11 + row * SPOT_DY + (wrap % 2) * 3 };
}

/** Repo districts for a list of repos [{key, name, branch, home}]: every repo but home, at most REPO_BLOCKS_MAX. */
export function repoDistricts<R extends RepoRef>(repos: R[] | null | undefined): R[] {
  return (repos || []).filter((r) => r && r.key && !r.home).slice(0, REPO_BLOCKS_MAX);
}

/**
 * Build the city: districts in the core, a row of repo districts south of it (one per repo the
 * crew works in besides the home repo, labelled `name · branch`), quarters in a column east of
 * the core (one street = rows of houses with a lane in front), the civic plaza with the landmarks
 * on the south coast, parks on land nobody uses. Returns world size, buildings, repo blocks,
 * quarters, houses by agent id, landmarks, parks and the walk grid.
 */
export function buildCity(quarters: Quarter[] = [], { repos = [] }: { repos?: RepoRef[] } = {}): City {
  const buildings = DISTRICTS.map((d): Building => {
    const b = { ...blockRect(d.col, d.row, d.span || 1), id: d.id, stations: d.stations.slice() } as Building;
    b.body = { x: b.x, y: b.y, w: b.w, h: b.h - YARD };
    if (d.id === 'citadel') b.body = { x: b.x + (b.w - 96) / 2, y: b.y, w: 96, h: b.h - YARD }; // open plaza around the tower
    b.door = { x: b.x + b.w / 2, y: b.y + b.h - YARD + 4 };
    return b;
  });
  const byId: Record<string, Building> = Object.fromEntries(buildings.map((b) => [b.id, b]));
  // repo row(s): CORE_COLS blocks per row, under the core
  const repoBlocks = repoDistricts(repos).map((r, i): RepoBlock => {
    const b = { ...blockRect(i % CORE_COLS, CORE_ROWS + Math.floor(i / CORE_COLS)), id: 'repo:' + r.key, kind: 'repo', repo: r.key, name: String(r.name || ''), branch: String(r.branch || ''), stations: [] } as unknown as RepoBlock;
    b.label = b.branch ? `${b.name} · ${b.branch}` : b.name;
    b.body = { x: b.x + 14, y: b.y, w: b.w - 28, h: b.h - YARD };
    b.door = { x: b.x + b.w / 2, y: b.y + b.h - YARD + 4 };
    byId[b.id] = b;
    return b;
  });
  const repoById: Record<string, RepoBlock> = Object.fromEntries(repoBlocks.map((b) => [b.repo, b]));
  const coreH = CORE_H + Math.ceil(repoBlocks.length / CORE_COLS) * REPO_ROW;
  const qx = MARGIN + CORE_W, qw = QUARTER_W;
  let y = MARGIN + ROAD;
  const qs: CityQuarter[] = [];
  const houses: Record<string, House> = {};
  for (const q of quarters) {
    const Q: CityQuarter = { key: q.key, kind: q.kind, label: q.label, x: qx, y, w: qw, h: 0, streets: [] };
    let cy = y + QUARTER_HEAD;
    for (const s of q.streets) {
      const rows = Math.max(1, Math.ceil(s.members.length / HOUSES_PER_ROW));
      const S: CityStreet = { key: s.key, label: s.label, color: s.color, x: qx, y: cy, rows, lanes: [], houses: [] };
      for (let r = 0; r < rows; r++) S.lanes.push(cy + r * (HOUSE_BAND + LANE) + HOUSE_BAND);
      s.members.forEach((aid, m) => {
        const r = Math.floor(m / HOUSES_PER_ROW), c = m % HOUSES_PER_ROW;
        const hx = qx + 8 + c * HOUSE_STEP, hy = cy + r * (HOUSE_BAND + LANE);
        const h: House = { aid, street: s.key, color: s.color, x: hx, y: hy, w: 20, h: HOUSE_BAND, door: { x: hx + 10, y: hy + HOUSE_BAND + 8 } };
        S.houses.push(h); houses[aid] = h;
      });
      cy += rows * (HOUSE_BAND + LANE);
      Q.streets.push(S);
    }
    Q.h = cy - y + 8;
    qs.push(Q);
    y += Q.h + ROAD;
  }
  const eastW = qs.length ? QUARTER_W + ROAD : 0;
  const landH = Math.max(coreH + PLAZA_H, y - MARGIN);
  const w = CORE_W + eastW + 2 * MARGIN;
  const h = landH + 2 * MARGIN;
  const land = { x: MARGIN, y: MARGIN, w: CORE_W + eastW, h: landH };
  const plaza = { x: MARGIN, y: MARGIN + landH - PLAZA_H, w: CORE_W, h: PLAZA_H };
  const parks: Rect[] = [];
  if (qs.length && y < MARGIN + landH - ROAD) parks.push({ x: qx, y, w: qw, h: MARGIN + landH - ROAD - y });
  if (plaza.y - (MARGIN + coreH) >= 16) parks.push({ x: MARGIN + ROAD, y: MARGIN + coreH, w: CORE_W - 2 * ROAD, h: plaza.y - (MARGIN + coreH) - 4 });
  const harbour = { x: land.x + land.w / 2, y: land.y + land.h };
  const landmarks = LANDMARKS.map((m) => {
    const cx = m.dx === null ? harbour.x : MARGIN + m.dx + m.w / 2;
    const base = plaza.y + PLAZA_H - 10; // feet of the landmark
    return { id: m.id, act: m.act, x: cx - m.w / 2, y: base - m.h, w: m.w, h: m.h, base: { x: cx, y: base }, foot: { x: cx - m.w / 2, y: base - 8, w: m.w, h: 8 } };
  });
  const city = { w, h, land, buildings, repoBlocks, repoById, byId, quarters: qs, houses, parks, plaza, landmarks, harbour, gate: byId.gate, portal: { x: byId.guild.door.x, y: byId.guild.door.y + 8 } } as Omit<City, 'grid'> as City;
  city.grid = buildGrid(city);
  return city;
}

function buildGrid(city: Omit<City, 'grid'>): Grid {
  const cols = Math.ceil(city.w / CELL), rows = Math.ceil(city.h / CELL);
  const walk = new Uint8Array(cols * rows);
  const fill = (r: Rect, v: number) => {
    const c0 = Math.max(0, Math.floor(r.x / CELL)), c1 = Math.min(cols, Math.ceil((r.x + r.w) / CELL));
    const r0 = Math.max(0, Math.floor(r.y / CELL)), r1 = Math.min(rows, Math.ceil((r.y + r.h) / CELL));
    for (let j = r0; j < r1; j++) for (let i = c0; i < c1; i++) walk[j * cols + i] = v;
  };
  fill(city.land, 1);
  for (const b of city.buildings) fill(b.body, 0);
  for (const b of city.repoBlocks || []) fill(b.body, 0);
  for (const m of city.landmarks || []) fill(m.foot, 0);
  for (const q of city.quarters) for (const s of q.streets) for (const hs of s.houses) fill({ x: hs.x, y: hs.y, w: hs.w, h: hs.h }, 0);
  return { cell: CELL, cols, rows, walk };
}

// ------------------------------------------------------------ walking (A* on the grid)

export const walkable = (g: Grid, i: number, j: number): boolean => i >= 0 && j >= 0 && i < g.cols && j < g.rows && g.walk[j * g.cols + i] === 1;
const cellOf = (g: Grid, p: Point): Cell => ({ i: Math.floor(p.x / g.cell), j: Math.floor(p.y / g.cell) });

/** Nearest walkable cell (breadth-first, by rings). */
export function nearestWalkable(g: Grid, c: Cell): Cell {
  if (walkable(g, c.i, c.j)) return c;
  for (let rad = 1; rad < 40; rad++) {
    for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== rad) continue;
      if (walkable(g, c.i + di, c.j + dj)) return { i: c.i + di, j: c.j + dj };
    }
  }
  return c;
}

/** Every cell on the segment a→b (cell centres) is walkable (supercover walk). */
export function lineClear(g: Grid, a: Cell, b: Cell): boolean {
  let x0 = a.i, y0 = a.j;
  const dx = Math.abs(b.i - a.i), dy = Math.abs(b.j - a.j), sx = Math.sign(b.i - a.i), sy = Math.sign(b.j - a.j);
  let nx = 0, ny = 0;
  if (!walkable(g, x0, y0)) return false;
  while (nx < dx || ny < dy) {
    const t = (0.5 + nx) * dy - (0.5 + ny) * dx;
    if (t === 0) { // exactly through a corner: both side cells must be free
      if (!walkable(g, x0 + sx, y0) || !walkable(g, x0, y0 + sy)) return false;
      x0 += sx; y0 += sy; nx++; ny++;
    } else if (t < 0) { x0 += sx; nx++; } else { y0 += sy; ny++; }
    if (!walkable(g, x0, y0)) return false;
  }
  return true;
}

class Heap {
  declare a: [number, number][];
  constructor() { this.a = []; }
  push(n: number, f: number) { const a = this.a; a.push([f, n]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop(): number {
    const a = this.a; const top = a[0]; const last = a.pop()!;
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
    return top[1];
  }
  get size() { return this.a.length; }
}

/**
 * Walking path from `from` to `to` (world px): A* over the 4-connected grid, then string-pulled
 * (a waypoint is dropped when the straight line skipping it stays on walkable cells).
 * Returns waypoints ending exactly at `to` ([] when already there). Unreachable: straight to `to`.
 */
export function findPath(g: Grid, from: Point, to: Point): Point[] {
  if (Math.hypot(from.x - to.x, from.y - to.y) < 1) return [];
  const s = nearestWalkable(g, cellOf(g, from)), e = nearestWalkable(g, cellOf(g, to));
  const C = g.cols, N = g.cols * g.rows;
  const sk = s.j * C + s.i, ek = e.j * C + e.i;
  const end = { x: to.x, y: to.y };
  if (sk === ek) return [end];
  // search buffers live on the grid and are reused (a generation stamp marks the live entries),
  // so a crowd re-routing does not allocate three whole-grid arrays per walk
  const B = g.astar && g.astar.n === N ? g.astar : (g.astar = { n: N, gs: new Float64Array(N), prev: new Int32Array(N), seen: new Uint32Array(N), closed: new Uint32Array(N), gen: 0 });
  if (++B.gen === 0xffffffff) { B.seen.fill(0); B.closed.fill(0); B.gen = 1; }
  const { gs, prev, seen, closed, gen } = B;
  const gOf = (k: number) => (seen[k] === gen ? gs[k] : Infinity);
  const h = (k: number) => Math.abs((k % C) - e.i) + Math.abs(Math.floor(k / C) - e.j);
  const open = new Heap();
  gs[sk] = 0; prev[sk] = -1; seen[sk] = gen; open.push(sk, h(sk));
  let found = false;
  while (open.size) {
    const k = open.pop();
    if (closed[k] === gen) continue;
    if (k === ek) { found = true; break; }
    closed[k] = gen;
    const i = k % C, j = Math.floor(k / C);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj;
      if (!walkable(g, ni, nj)) continue;
      const nk = nj * C + ni;
      if (closed[nk] === gen) continue;
      const ng = gs[k] + 1;
      if (ng < gOf(nk)) { gs[nk] = ng; prev[nk] = k; seen[nk] = gen; open.push(nk, ng + h(nk) * 1.001); }
    }
  }
  if (!found) return [end];
  const cells: Cell[] = [];
  for (let k = ek; k !== -1; k = prev[k]) cells.unshift({ i: k % C, j: Math.floor(k / C) });
  const keep = [cells[0]];
  let a = 0;
  for (let k = 2; k < cells.length; k++) if (!lineClear(g, cells[a], cells[k])) { keep.push(cells[k - 1]); a = k - 1; }
  keep.push(cells[cells.length - 1]);
  const pts = keep.slice(1, -1).map((c) => ({ x: (c.i + 0.5) * g.cell, y: (c.j + 0.5) * g.cell }));
  // last leg: from the last waypoint (or the start) straight to the exact target
  return [...pts, end];
}

/**
 * Waypoints shifted onto an agent's own side of the road (`lane` px right, lane/2 down), so a
 * crowd does not walk in single file. A waypoint keeps its exact place when the shifted point
 * would be off walkable ground or a leg to / from it would cut a corner of a building or house.
 * The last point (the destination) is never shifted.
 */
export function laneWaypoints(g: Grid, from: Point, pts: Point[], lane: number): Point[] {
  if (!lane || pts.length < 2) return pts.slice();
  const cell = (p: Point) => cellOf(g, p);
  const out: Point[] = [];
  let prev = from;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i < pts.length - 1) {
      const q = { x: p.x + lane, y: p.y + lane / 2 };
      const cq = cell(q);
      if (walkable(g, cq.i, cq.j) && lineClear(g, cell(prev), cq) && lineClear(g, cq, cell(pts[i + 1]))) { out.push(q); prev = q; continue; }
    }
    out.push(p); prev = p;
  }
  return out;
}

/** Every leg of a walk (from `from` along the waypoints) stays on walkable cells. */
export function pathClear(g: Grid, from: Point, pts: Point[]): boolean {
  let prev = from;
  for (const p of pts) { if (!lineClear(g, cellOf(g, prev), cellOf(g, p))) return false; prev = p; }
  return true;
}

/** Length of a walk (world px), from `from` along the waypoints. */
export function pathLength(from: Point, pts: Point[]): number {
  let d = 0, p = from;
  for (const q of pts) { d += Math.hypot(q.x - p.x, q.y - p.y); p = q; }
  return d;
}

// ------------------------------------------------------------ camera
// cam = { x, y, w }: top-left of the view in world px and its width; the height is w / aspect.

export const camH = (cam: Cam, aspect = ASPECT): number => cam.w / aspect;

/**
 * Smallest view (with `pad`) that shows `rect`, centred on it, width clamped to [minW, maxW].
 * `top` (0..0.6): fraction of the view height covered by on-screen UI at the top (the herald
 * board, the toolbar); `rect` is fitted and centred in the part below it.
 */
export function camFit(rect: Rect, { aspect = ASPECT, pad = 24, minW = 160, maxW = Infinity, top = 0 }: { aspect?: number; pad?: number; minW?: number; maxW?: number; top?: number } = {}): Cam {
  const f = 1 - Math.max(0, Math.min(0.6, top));
  const w = Math.max(minW, Math.min(maxW, Math.max(rect.w + 2 * pad, ((rect.h + 2 * pad) * aspect) / f)));
  const h = w / aspect;
  return { x: rect.x + rect.w / 2 - w / 2, y: rect.y + rect.h / 2 - h * (1 - f) - (h * f) / 2, w };
}

/**
 * Keep the view inside the world (centred when the world is smaller than the view). With `top`
 * (as in camFit) the view may also go that far above the world, so the top row of the city can
 * be brought out from under the UI.
 */
export function camClamp(cam: Cam, world: { w: number; h: number }, { aspect = ASPECT, minW = 160, maxW = Infinity, top = 0 }: { aspect?: number; minW?: number; maxW?: number; top?: number } = {}): Cam {
  const w = Math.max(minW, Math.min(maxW, cam.w));
  const h = w / aspect;
  const t = Math.max(0, Math.min(0.6, top)) * h; // world px the view may reach above the world
  const cx = cam.x + cam.w / 2, cy = cam.y + cam.w / aspect / 2; // zooming keeps the centre
  let x = cx - w / 2, y = cy - h / 2;
  x = w >= world.w ? (world.w - w) / 2 : Math.max(0, Math.min(world.w - w, x));
  y = h >= world.h + t ? (world.h - t - h) / 2 : Math.max(t ? -t : 0, Math.min(world.h - h, y));
  return { x, y, w };
}

/** Zoom by `factor` (> 1 = in) keeping the world point under view fraction (fx, fy) in place. */
export function camZoomAt(cam: Cam, factor: number, fx = 0.5, fy = 0.5, aspect = ASPECT): Cam {
  const h = cam.w / aspect;
  const px = cam.x + fx * cam.w, py = cam.y + fy * h;
  const w = cam.w / factor;
  return { x: px - fx * w, y: py - fy * (w / aspect), w };
}

/** Screen px (inside a view `viewW` px wide) → world px. */
export function screenToWorld(cam: Cam, sx: number, sy: number, viewW: number): Point {
  const k = viewW / cam.w;
  return { x: cam.x + sx / k, y: cam.y + sy / k };
}
export function worldToScreen(cam: Cam, wx: number, wy: number, viewW: number): Point {
  const k = viewW / cam.w;
  return { x: (wx - cam.x) * k, y: (wy - cam.y) * k };
}

/**
 * Two-finger pinch: the world points under the fingers at the start (cam0, a0/b0 in screen px)
 * stay under the fingers now (a1/b1): zoom by the change in finger distance, pan with the midpoint.
 */
export function camPinch(cam0: Cam, a0: Point, b0: Point, a1: Point, b1: Point, viewW: number): Cam {
  const d0 = Math.max(1, Math.hypot(a0.x - b0.x, a0.y - b0.y)), d1 = Math.max(1, Math.hypot(a1.x - b1.x, a1.y - b1.y));
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 }, m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  const P = screenToWorld(cam0, m0.x, m0.y, viewW);
  const w = (cam0.w * d0) / d1;
  const k = viewW / w;
  return { x: P.x - m1.x / k, y: P.y - m1.y / k, w };
}

/** Ease the camera towards `target` (exponential, frame-rate independent). */
export function camLerp(cam: Cam, target: Cam, dt: number, rate = 4): Cam {
  const a = 1 - Math.exp(-rate * Math.max(0, dt));
  return { x: cam.x + (target.x - cam.x) * a, y: cam.y + (target.y - cam.y) * a, w: cam.w + (target.w - cam.w) * a };
}

/** A view of width `w` centred on world point p. */
export const camCenter = (p: Point, w: number, aspect = ASPECT): Cam => ({ x: p.x - w / 2, y: p.y - w / aspect / 2, w });

/** Does world rect r touch the view (with margin m)? Used to skip drawing what is off-screen. */
/** Largest side (px) of a country's offscreen static layer; bigger cities are drawn scaled down. */
export const STATIC_MAX = 2048;

/**
 * Canvas size for a country's static layer: the city size, uniformly scaled down so neither side
 * exceeds `max` (never scaled up). `s` is the drawing scale (layer px per world px).
 */
export function staticSize(w: number, h: number, max = STATIC_MAX): { w: number; h: number; s: number } {
  const s = Math.min(1, max / Math.max(1, w, h));
  return { w: Math.max(1, Math.min(max, Math.round(w * s))), h: Math.max(1, Math.min(max, Math.round(h * s))), s };
}

export function inView(cam: Cam, r: Rect, m = 0, aspect = ASPECT): boolean {
  const h = cam.w / aspect;
  return r.x + r.w >= cam.x - m && r.x <= cam.x + cam.w + m && r.y + r.h >= cam.y - m && r.y <= cam.y + h + m;
}

// ------------------------------------------------------------ hit-testing

/** Sprite box of a person standing at (x, y) (feet centre), world px, a little larger for tapping. */
export const personBox = (x: number, y: number): Rect => ({ x: x - 7, y: y - 28, w: 14, h: 30 });

/**
 * Touch slop per axis for a box: a fingertip needs about 44 CSS px, so a box smaller than that on
 * screen grows to it. `touchPx` = 22 CSS px in world px (22 · dpr / scale); slop = max(0, touchPx −
 * half the box size), so big boxes get none and small ones stay tappable when zoomed out.
 */
export function touchSlop(e: { w: number; h: number }, touchPx: number): { sx: number; sy: number } {
  if (!(touchPx > 0)) return { sx: 0, sy: 0 };
  return { sx: Math.max(0, touchPx - e.w / 2), sy: Math.max(0, touchPx - e.h / 2) };
}

/**
 * The thing under world point (wx, wy): agents first (the one in front = largest y), then houses,
 * controls and landmarks, then buildings / quarter signs. `slop` widens agent boxes (mouse: a pixel
 * or two); `touchPx` gives every box the touch slop above. Within a rank the box nearest the point
 * wins (a box hit dead-on beats one reached through its slop), then the one in front.
 * Returns the entity or null.
 */
export function hitTest<E extends HitBox>(entities: Iterable<E>, wx: number, wy: number, { slop = 0, touchPx = 0 }: { slop?: number; touchPx?: number } = {}): E | null {
  const rank: Record<string, number> = { agent: 3, messenger: 3, control: 2, house: 2, landmark: 2, flag: 2, building: 1, repo: 1, quarter: 1 };
  let best: E | null = null, bestD = 0;
  for (const e of entities) {
    const a = e.kind === 'agent' ? slop : 0;
    const t = touchSlop(e, touchPx);
    const sx = Math.max(a, t.sx), sy = Math.max(a, t.sy);
    if (wx < e.x - sx || wx > e.x + e.w + sx || wy < e.y - sy || wy > e.y + e.h + sy) continue;
    const d = Math.hypot(Math.max(0, e.x - wx, wx - e.x - e.w), Math.max(0, e.y - wy, wy - e.y - e.h));
    const r = rank[e.kind] || 0, br = best ? rank[best.kind] || 0 : -1;
    if (!best || r > br || (r === br && (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && e.y + e.h > best.y + best.h)))) { best = e; bestD = d; }
  }
  return best;
}

/** Bounding box of points (with pad), or null. */
export function boundsOf(points: Point[], pad = 0): Rect | null {
  if (!points.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
}
