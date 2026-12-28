// One country of the world: a floating sci-fi + magic city where the head and its sub-agents live and work.
// Pure ES module (no DOM, no Node): the browser loads it as /lib/city.mjs and the tests import it.
//
// - districts: one building per kind of activity (same stations as the lab)
// - quarters: one per workflow run (phases = streets), one per same-type spawn burst, one commons
// - a walk grid (8 px cells) with A* paths, a camera (pan / zoom / pinch / follow) and hit-testing
import { isWorkflow, runsFor } from './runs.mjs';
import type { Run } from './runs.mjs';
import { groupAgents, groupColor } from './groups.mjs';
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
/** A civic amenity of the city plan (market, temple, garden on the rows; power plant on the plaza). */
export interface Amenity extends Rect { id: string; body: Rect; door: Point }
/** A road of the city plan: a smoothed polyline `w` px wide (cum = arc length at each point). */
export interface Road { kind: 'ring' | 'avenue'; pts: Point[]; w: number; cum: number[]; len: number }
/** The river: a polyline `w` px wide from the west coast, along the corridor, then south to the sea. */
export interface River { pts: Point[]; w: number; mouthW: Point; mouthS: Point }
export interface Bridge { x: number; y: number; ang: number }
export interface Roundabout { x: number; y: number; r: number }
/** The outline of a lot (varied block shapes: chamfered, rounded, trapezoid, notched, oval). */
export interface Lot { id: string; pts: Point[] }
/** A* search buffers, reused across walks (findPath). */
export interface AStarBuffers { n: number; gs: Float64Array; prev: Int32Array; seen: Uint32Array; closed: Uint32Array; gen: number }
/**
 * The walk grid: walk[j * cols + i] === 1 = walkable. cost (when present) is the step cost of a
 * walkable cell: 1 = road / plaza / bridge / lane, 2 = front yard, 3 = open ground, so agents
 * keep to the roads.
 */
export interface Grid { cell: number; cols: number; rows: number; walk: Uint8Array; cost?: Uint8Array; astar?: AStarBuffers }
/** buildCity() result. */
export interface City {
  w: number; h: number;
  land: Rect;
  /** The core (districts + amenity rows), local px. */
  core: Rect;
  seed: number;
  buildings: Building[];
  repoBlocks: RepoBlock[];
  repoById: Record<string, RepoBlock>;
  byId: Record<string, Building>;
  quarters: CityQuarter[];
  houses: Record<string, House>;
  parks: Rect[];
  plaza: Rect;
  /** The golem yard between the town and the plaza, once the session had a background job. */
  yard: Rect | null;
  landmarks: Landmark[];
  amenities: Amenity[];
  roads: Road[];
  river: River | null;
  bridges: Bridge[];
  roundabouts: Roundabout[];
  lots: Lot[];
  /** Fields outside the walls and the landing pad north of the wall (in the margin band). */
  fields: Rect[];
  pad: Rect;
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
export const CORE_COLS = 4, CORE_ROWS = 3;  // repo districts per row south of the core; rows of the core
export const EDGE = 28;                    // free band inside the wall (the ring road runs there)
export const EDGE_E = 56;                  // east side: the ring road west of the river
export const ROW_GAP = 48;                 // between the north and the middle row
export const RIVER_GAP = 88;               // between the middle and the south row: the river corridor
export const JITTER_Y = 8;                 // a lot moves up / down by one walk cell in its row (cell-aligned)
export const CORE_W = 752;
export const CORE_H = EDGE + 3 * BLOCK_H + ROW_GAP + RIVER_GAP + 36; // 488
export const HOUSE_STEP = 24, HOUSE_BAND = 32, LANE = 16, QUARTER_HEAD = 16;
export const QUARTER_W = 304;             // the quarters column east of the core (keeps the city landscape)
export const SPOT_DX = 14, SPOT_DY = 12;
export const ASPECT = 16 / 9;
export const REPO_BLOCKS_MAX = 6;          // repo districts per country (the home repo is the core)
export const REPO_ROW = BLOCK_H + 40;      // one row of repo districts south of the core
export const PLAZA_H = 64;                // civic plaza on the south coast: the landmarks stand here
export const GOLEM_ROW = 130;             // the golem yard north of the plaza, when there is one
export const RIVER_W = 10;
/** Landmarks on the plaza: what tapping them does (btop view, the guide, the side panel, fly here). */
export const LANDMARKS: { id: string; act: string; dx: number | null; w: number; h: number }[] = [
  { id: 'uplink', act: 'btop', dx: 44, w: 64, h: 62 },     // the uplink mast: this country's ley-line to the shared Datacenter
  { id: 'board', act: 'guide', dx: 150, w: 40, h: 34 },
  { id: 'obelisk', act: 'panel', dx: 214, w: 14, h: 40 },
  { id: 'flag', act: 'fly', dx: null, w: 26, h: 48 }, // at the harbour (middle of the south coast)
];
/** Amenities of every city: lot size (the body is the top part, like a district's). */
export const AMENITIES: Record<string, { w: number; h: number; body: number }> = {
  temple: { w: 64, h: BLOCK_H, body: BLOCK_H - YARD },
  garden: { w: 88, h: BLOCK_H, body: 0 },     // open ground: only its pond is not walkable
  market: { w: 96, h: BLOCK_H, body: 40 },    // stalls under awnings, an open square in front
  power: { w: 64, h: 44, body: 8 },            // on the plaza: only its foot blocks the way
};

/**
 * Districts. `stations` = lab stations that send an agent here. col / row = the classic 4×3 grid
 * (reference only: each country's seeded plan places the districts, see planRows / buildCity).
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
 * The world supplies visible runs after folding. Standalone callers get all known runs.
 * Only script-authored phase names and agent types are used as labels.
 */
export function cityQuarters(session: Pick<Session, 'agents'> | null | undefined, runs?: Run[]): Quarter[] {
  const agents: Record<string, Agent> = (session && session.agents) || {};
  const startOf = (ids: string[]) => Math.min(...ids.map((id) => (agents[id] ? agents[id].startedAt : Infinity)));
  const out: (Quarter & { at: number })[] = [];
  const inGroup = new Set<string>();
  // Include only visible workflow streets. Archived residents still have houses.
  for (const run of runs ?? (session ? runsFor(session) : [])) {
    out.push({ key: 'wf:' + run.id, kind: 'workflow', at: run.start, label: '',
      streets: run.phases.map(p => ({ key: run.id + '/' + p.name, label: p.name,
        color: groupColor(p.name), members: p.agents.map(a => a.id) })) });
  }
  const ordinary = { agents: Object.fromEntries(Object.entries(agents).filter(([, a]) => !isWorkflow(a))) };
  for (const g of groupAgents(ordinary)) {
    if (!g.label) continue;
    out.push({ key: 'sq:' + g.key, kind: 'squad', label: g.label + ' squad', at: startOf(g.members), streets: [g] });
    for (const id of g.members) inGroup.add(id);
  }
  const rest = Object.values(ordinary.agents).filter((a) => a.id !== 'main' && a.kind !== 'head' && !inGroup.has(a.id))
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

// ------------------------------------------------------------ city layout (a seeded city plan)
//
// Every country gets its own plan, deterministic for its seed (the country key):
// - the districts are placed by a small planning heuristic: the citadel at the heart of the
//   middle row between the gate and the guild hall; skyport and observatory on the open north
//   edge; the tavern by the market near the harbour plaza; scholars (library) by the observatory,
//   the crafts (forge, alchemy) side by side; noisy crowds (proving grounds) at the edge. Out of a
//   few dozen seeded candidates the best-scoring one wins;
// - lots sit in three rows with seeded gaps and a small vertical jitter (nothing lines up in a
//   grid), each with its own outline (chamfered, rounded, trapezoid, notched, oval);
// - a river comes in through the west wall, meanders along the corridor between the middle and
//   the south row, turns south along the east edge and runs under the plaza to the sea;
// - roads grow like a real town: a loose ring road inside the wall, then avenues from the
//   citadel to every door, each one A* over a noisy cost field that prefers the roads already
//   built (they merge into trunks), with roundabouts where avenues branch off and bridges where
//   they cross the river;
// - the walk grid makes roads cheap and open ground dear, so agents walk on the roads.

/** Small seeded PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** FNV-1a of a string (the plan seed). */
export function citySeed(key: unknown): number {
  let h = 2166136261;
  for (const ch of String(key ?? '')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function noise2(seed: number, x: number, y: number): number {
  const lat = (ix: number, iy: number) => { let h = (Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ seed) >>> 0; h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = lat(ix, iy), b = lat(ix + 1, iy), c = lat(ix, iy + 1), d = lat(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

type RowItem = { id: string; kind: 'district' | 'amenity'; w: number };
const NORTH_SOUTH = ['observatory', 'teleport', 'skyport', 'tavern', 'library', 'forge', 'alchemy', 'colosseum'];

/** Score of a north / south row assignment (the planning heuristic; higher is better). */
function planScore(north: string[], south: string[]): number {
  const at = (id: string) => { let i = north.indexOf(id); if (i >= 0) return { row: 0, i, n: north.length }; i = south.indexOf(id); return { row: 2, i, n: south.length }; };
  const end = (id: string) => { const p = at(id); return p.i === 0 || p.i === p.n - 1; };
  const mid = (id: string) => { const p = at(id); return Math.abs(p.i - (p.n - 1) / 2) <= 1; };
  const near = (a: string, b: string) => { const p = at(a), q = at(b); return p.row === q.row && Math.abs(p.i - q.i) === 1; };
  let s = 0;
  if (at('skyport').row === 0) s += 3; if (end('skyport')) s += 2;      // airships need the open edge
  if (at('observatory').row === 0) s += 2;                               // dark sky on the high ground
  if (near('library', 'observatory')) s += 1.5;                          // the scholars' quarter
  if (near('forge', 'alchemy')) s += 1.5;                                // the crafts side by side
  if (at('tavern').row === 2) s += 2; if (near('tavern', 'market')) s += 2; // by the market, near the harbour
  if (end('colosseum')) s += 1;                                          // crowds at the edge
  if (mid('temple')) s += 1; if (mid('market')) s += 1;
  if (at('teleport').row === 0) s += 0.5;
  return s;
}

/** Districts in rows (north, middle, south) for a seed: the best of a few dozen seeded candidates. */
export function planRows(seed: number): RowItem[][] {
  const R = rng(seed ^ 0x51ed);
  const D = (id: string): RowItem => ({ id, kind: 'district', w: id === 'citadel' ? 2 * BLOCK_W + ROAD : BLOCK_W });
  const Am = (id: string): RowItem => ({ id, kind: 'amenity', w: AMENITIES[id].w });
  let best: { s: number; n: string[]; so: string[] } | null = null;
  for (let k = 0; k < 48; k++) {
    const a = NORTH_SOUTH.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    const n = a.slice(0, 4), so = a.slice(4);
    n.splice(Math.floor(R() * 5), 0, 'temple');
    so.splice(Math.floor(R() * 5), 0, 'market');
    const s = planScore(n, so) + R() * 1.5;
    if (!best || s > best.s) best = { s, n, so };
  }
  const mid = R() < 0.5 ? ['gate', 'citadel', 'guild'] : ['guild', 'citadel', 'gate'];
  if (R() < 0.5) mid.unshift('garden'); else mid.push('garden');
  const item = (id: string) => (AMENITIES[id] ? Am(id) : D(id));
  return [best!.n.map(item), mid.map(item), best!.so.map(item)];
}

/** x positions of a row's items: seeded gaps (at least ROAD + 4) between the lots, EDGE at both ends. */
function layRow(items: RowItem[], R: () => number): number[] {
  const inner = CORE_W - EDGE - EDGE_E;
  const used = items.reduce((a, it) => a + it.w, 0);
  const minGap = ROAD + 4;
  const extra = Math.max(0, inner - used - (items.length - 1) * minGap);
  const wts = Array.from({ length: items.length + 1 }, () => 0.2 + R());
  const tot = wts.reduce((a, b) => a + b, 0);
  const share = wts.map((v) => Math.floor((v / tot) * extra));
  const xs: number[] = [];
  let x = MARGIN + EDGE + share[0];
  items.forEach((it, i) => { xs.push(x); x += it.w + minGap + share[i + 1]; });
  return xs;
}

/** Lot outline for a block (world px): the shape varies per lot, the body stays a rectangle. */
function lotShape(id: string, r: Rect, R: () => number): Point[] {
  const { x, y, w, h } = r;
  const v = id === 'citadel' ? 'oval' : ['chamfer', 'round', 'trap', 'notch', 'chamfer', 'round'][Math.floor(R() * 6)];
  if (v === 'oval') {
    const pts: Point[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      const k = 2 / Math.pow(Math.pow(Math.abs(c), 4) + Math.pow(Math.abs(s), 4), 0.25) / 2; // squircle
      pts.push({ x: x + w / 2 + (w / 2 + 6) * c * k, y: y + h / 2 + (h / 2 + 4) * s * k });
    }
    return pts;
  }
  if (v === 'round') {
    const rad = 10 + Math.floor(R() * 10), pts: Point[] = [];
    const corner = (cx: number, cy: number, a0: number) => { for (let i = 0; i <= 4; i++) { const a = a0 + (i / 4) * (Math.PI / 2); pts.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad }); } };
    corner(x + w - rad, y + rad, -Math.PI / 2); corner(x + w - rad, y + h - rad, 0); corner(x + rad, y + h - rad, Math.PI / 2); corner(x + rad, y + rad, Math.PI);
    return pts;
  }
  if (v === 'trap') {
    const a = 6 + Math.floor(R() * 10), b = 6 + Math.floor(R() * 10), wide = R() < 0.5;
    return wide ? [{ x: x + a, y }, { x: x + w - b, y }, { x: x + w + 3, y: y + h }, { x: x - 3, y: y + h }]
      : [{ x: x - 3, y }, { x: x + w + 3, y }, { x: x + w - b, y: y + h }, { x: x + a, y: y + h }];
  }
  if (v === 'notch') {
    const nw = 18 + Math.floor(R() * 14), nh = 10 + Math.floor(R() * 10), left = R() < 0.5;
    return left ? [{ x: x + nw, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y: y + nh }, { x: x + nw, y: y + nh }]
      : [{ x, y }, { x: x + w - nw, y }, { x: x + w - nw, y: y + nh }, { x: x + w, y: y + nh }, { x: x + w, y: y + h }, { x, y: y + h }];
  }
  const c1 = 8 + Math.floor(R() * 12), c2 = 6 + Math.floor(R() * 14);
  return [{ x: x + c1, y }, { x: x + w - c2, y }, { x: x + w, y: y + c2 }, { x: x + w, y: y + h - c1 }, { x: x + w - c1, y: y + h }, { x: x + c2, y: y + h }, { x, y: y + h - c2 }, { x, y: y + c1 }];
}

/**
 * Build the city: a seeded plan (see above) for the core, a row of repo districts south of it
 * (one per repo the crew works in besides the home repo, labelled `name · branch`), quarters in a
 * column east of the core (one street = rows of houses with a lane in front), the civic plaza
 * with the landmarks on the south coast, parks on land nobody uses, fields and a landing pad
 * outside the walls. Returns world size, buildings, repo blocks, quarters, houses by agent id,
 * landmarks, amenities, roads, river, bridges, roundabouts, lots and the walk grid.
 */
export function buildCity(quarters: Quarter[] = [], { repos = [], seed = '', yard: golems = false }: { repos?: RepoRef[]; seed?: string | number; yard?: boolean } = {}): City {
  const S = typeof seed === 'number' ? seed >>> 0 : citySeed(seed);
  const rows = planRows(S);
  const R = rng(S ^ 0xc17e);
  const rowY = [MARGIN + EDGE, MARGIN + EDGE + BLOCK_H + ROW_GAP, MARGIN + EDGE + 2 * BLOCK_H + ROW_GAP + RIVER_GAP];
  const buildings: Building[] = [];
  const amenities: Amenity[] = [];
  const lots: Lot[] = [];
  const rowOf: Record<string, number> = {};
  rows.forEach((items, ri) => {
    const xs = layRow(items, R);
    items.forEach((it, i) => {
      const y = rowY[ri] + Math.round(R() * 2 - 1) * JITTER_Y;
      const rect = { x: xs[i], y, w: it.w, h: BLOCK_H };
      rowOf[it.id] = ri;
      lots.push({ id: it.id, pts: lotShape(it.id, rect, R) });
      if (it.kind === 'amenity') {
        const A0 = AMENITIES[it.id];
        const body = it.id === 'garden' ? { x: rect.x + it.w / 2 - 14, y: rect.y + 24, w: 28, h: 16 } : { x: rect.x, y: rect.y, w: it.w, h: A0.body };
        amenities.push({ id: it.id, ...rect, body, door: { x: rect.x + it.w / 2, y: rect.y + (it.id === 'garden' ? 56 : A0.body + 4) } });
        return;
      }
      const d = DISTRICTS.find((q) => q.id === it.id)!;
      const b = { ...rect, id: d.id, stations: d.stations.slice() } as Building;
      b.body = { x: b.x, y: b.y, w: b.w, h: b.h - YARD };
      if (d.id === 'citadel') b.body = { x: b.x + (b.w - 96) / 2, y: b.y, w: 96, h: b.h - YARD }; // open plaza around the tower
      b.door = { x: b.x + b.w / 2, y: b.y + b.h - YARD + 4 };
      buildings.push(b);
    });
  });
  // keep the DISTRICTS order (the guide and the tests list them that way)
  buildings.sort((a, b) => DISTRICT_IDS.indexOf(a.id) - DISTRICT_IDS.indexOf(b.id));
  const byId: Record<string, Building> = Object.fromEntries(buildings.map((b) => [b.id, b]));
  // repo row(s): CORE_COLS lots per row under the core, each moved a little inside its slot
  const slot = (CORE_W - EDGE - EDGE_E) / CORE_COLS;
  const repoBlocks = repoDistricts(repos).map((r, i): RepoBlock => {
    const k = citySeed(S + ':repo:' + i);
    const x = Math.round(MARGIN + EDGE + (i % CORE_COLS) * slot + ((k & 255) / 255) * (slot - BLOCK_W - 4));
    const y = MARGIN + CORE_H + Math.floor(i / CORE_COLS) * REPO_ROW + ((k >>> 8) & 1) * CELL;
    const b = { x, y, w: BLOCK_W, h: BLOCK_H, id: 'repo:' + r.key, kind: 'repo', repo: r.key, name: String(r.name || ''), branch: String(r.branch || ''), stations: [] } as unknown as RepoBlock;
    b.label = b.branch ? `${b.name} · ${b.branch}` : b.name;
    b.body = { x: b.x + 14, y: b.y, w: b.w - 28, h: b.h - YARD };
    b.door = { x: b.x + b.w / 2, y: b.y + b.h - YARD + 4 };
    byId[b.id] = b;
    lots.push({ id: b.id, pts: lotShape('repo', b, rng(k)) });
    return b;
  });
  const repoById: Record<string, RepoBlock> = Object.fromEntries(repoBlocks.map((b) => [b.repo, b]));
  const townH = CORE_H + Math.ceil(repoBlocks.length / CORE_COLS) * REPO_ROW, coreH = townH + (golems ? GOLEM_ROW : 0);
  const yard = golems ? { x: MARGIN + 50, y: MARGIN + townH + 14, w: CORE_W - 126, h: GOLEM_ROW - 42 } : null;
  const qx = MARGIN + CORE_W, qw = QUARTER_W;
  let y = MARGIN + ROAD;
  const qs: CityQuarter[] = [];
  const houses: Record<string, House> = {};
  for (const q of quarters) {
    const Q: CityQuarter = { key: q.key, kind: q.kind, label: q.label, x: qx, y, w: qw, h: 0, streets: [] };
    let cy = y + QUARTER_HEAD;
    for (const s of q.streets) {
      const nrows = Math.max(1, Math.ceil(s.members.length / HOUSES_PER_ROW));
      const St: CityStreet = { key: s.key, label: s.label, color: s.color, x: qx, y: cy, rows: nrows, lanes: [], houses: [] };
      for (let r = 0; r < nrows; r++) St.lanes.push(cy + r * (HOUSE_BAND + LANE) + HOUSE_BAND);
      s.members.forEach((aid, m) => {
        const r = Math.floor(m / HOUSES_PER_ROW), c = m % HOUSES_PER_ROW;
        const hx = qx + 8 + c * HOUSE_STEP, hy = cy + r * (HOUSE_BAND + LANE);
        const h: House = { aid, street: s.key, color: s.color, x: hx, y: hy, w: 20, h: HOUSE_BAND, door: { x: hx + 10, y: hy + HOUSE_BAND + 8 } };
        St.houses.push(h); houses[aid] = h;
      });
      cy += nrows * (HOUSE_BAND + LANE);
      Q.streets.push(St);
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
  const core = { x: MARGIN, y: MARGIN, w: CORE_W, h: CORE_H };
  const plaza = { x: MARGIN, y: MARGIN + landH - PLAZA_H, w: CORE_W, h: PLAZA_H };
  const parks: Rect[] = [];
  if (qs.length && y < MARGIN + landH - ROAD) parks.push({ x: qx, y, w: qw, h: MARGIN + landH - ROAD - y });
  // empty slots of the last repo row are small parks
  for (let i = repoBlocks.length; i % CORE_COLS; i++) {
    const px = Math.round(MARGIN + EDGE + (i % CORE_COLS) * slot) + 8, py = MARGIN + CORE_H + Math.floor(i / CORE_COLS) * REPO_ROW + 8;
    parks.push({ x: px, y: py, w: Math.round(slot) - 24, h: BLOCK_H - 16 });
  }
  if (plaza.y - (MARGIN + coreH) >= 16) parks.push({ x: MARGIN + ROAD, y: MARGIN + coreH, w: CORE_W - 2 * ROAD - 24, h: plaza.y - (MARGIN + coreH) - 4 });
  const harbour = { x: land.x + land.w / 2, y: land.y + land.h };
  const landmarks = LANDMARKS.map((m) => {
    const cx = m.dx === null ? harbour.x : MARGIN + m.dx + m.w / 2;
    const base = plaza.y + PLAZA_H - 10; // feet of the landmark
    return { id: m.id, act: m.act, x: cx - m.w / 2, y: base - m.h, w: m.w, h: m.h, base: { x: cx, y: base }, foot: { x: cx - m.w / 2, y: base - 8, w: m.w, h: 8 } };
  });
  // the power plant: on the plaza east of the harbour, clear of the river
  const pw = AMENITIES.power;
  const px0 = Math.max(harbour.x + 32, MARGIN + 300), px1 = MARGIN + CORE_W - 40 - pw.w;
  if (px1 >= px0) {
    const px = Math.round(px0 + (px1 - px0) * 0.5);
    const base = plaza.y + PLAZA_H - 10;
    amenities.push({ id: 'power', x: px, y: base - pw.h, w: pw.w, h: pw.h, body: { x: px, y: base - 8, w: pw.w, h: 8 }, door: { x: px + pw.w / 2, y: base + 4 } });
  }
  // the landing pad north of the town and the farms (the margin band is always land)
  const padX = Math.round(MARGIN + EDGE + ((S >>> 5) % 1000) / 1000 * (CORE_W - 2 * EDGE - 56));
  const pad = { x: padX, y: 3, w: 56, h: MARGIN - 13 };
  // farms in a few seeded clusters on the meadow (not a fence of plots around the town): two
  // patches north of the town, one on each flank
  const fields: Rect[] = [];
  const fit = (f: Rect) => f.x >= 1 && f.x + f.w <= w - 1 && f.y >= 1 && f.y + f.h <= h - 1 && !(f.x + f.w > pad.x - 6 && f.x < pad.x + pad.w + 6 && f.y < pad.y + pad.h + 4);
  for (const [lo, hi, k] of [[0.06, 0.42, 'a'], [0.55, 0.9, 'b']] as [number, number, string][]) {
    let fx = Math.round(w * (lo + (hi - lo) * ((citySeed(S + 'fc' + k) % 1000) / 1000)));
    for (let i = 0; i < 4; i++) {
      const fw = 28 + (citySeed(S + 'fw' + k + i) & 15);
      const f = { x: fx, y: 1 + (citySeed(S + 'fy' + k + i) % 5), w: fw, h: MARGIN - 13 - (citySeed(S + 'fh' + k + i) % 4) };
      if (fit(f)) fields.push(f);
      fx += fw + 4;
    }
  }
  for (const [side, k] of [[0, 'w'], [1, 'e']] as [number, string][]) {
    let fy = Math.round(MARGIN + 40 + (h - 2 * MARGIN - 160) * ((citySeed(S + 'gc' + k) % 1000) / 1000));
    for (let i = 0; i < 3; i++) {
      const fh = 24 + (citySeed(S + 'gh' + k + i) & 15), fw = MARGIN - 13 - (citySeed(S + 'gv' + k + i) % 4);
      const f = { x: side ? w - MARGIN + 6 + (citySeed(S + 'gx' + k + i) % 6) : 1 + (citySeed(S + 'gx' + k + i) % 6), y: fy, w: fw, h: fh };
      if (fit(f)) fields.push(f);
      fy += fh + 4;
    }
  }
  const city = {
    w, h, land, core, seed: S, buildings, repoBlocks, repoById, byId, quarters: qs, houses, parks, plaza, yard, landmarks, amenities, lots, fields, pad,
    harbour, gate: byId.gate, portal: { x: byId.guild.door.x, y: byId.guild.door.y + 8 }, roads: [], river: null, bridges: [], roundabouts: [],
  } as unknown as City;
  const plan = cityPlan(city, rowOf);
  city.river = plan.river; city.roads = plan.roads; city.bridges = plan.bridges; city.roundabouts = plan.roundabouts;
  city.grid = buildGrid(city);
  return city;
}

// ------------------------------------------------------------ river + roads (cached per plan)

const PLAN_CACHE = new Map<string, { river: River; roads: Road[]; bridges: Bridge[]; roundabouts: Roundabout[] }>();
const PG = 16; // planning grid (world px per cell)

function segDist(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2)) : 0;
  return Math.hypot(px - a.x - t * dx, py - a.y - t * dy);
}
/** Chaikin corner cutting (endpoints kept). */
function chaikin(pts: Point[], iters = 2, closed = false): Point[] {
  let p = pts;
  for (let k = 0; k < iters; k++) {
    if (p.length < 3) return p;
    const out: Point[] = closed ? [] : [p[0]];
    const n = p.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = p[i], b = p[(i + 1) % n];
      out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    if (!closed) out.push(p[n - 1]);
    p = out;
  }
  return p;
}
/** Drop points that lie on the straight line between their neighbours. */
function simplify(pts: Point[]): Point[] {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
    if (Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) > 1e-6) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}
function withLength(kind: Road['kind'], pts: Point[], w: number): Road {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  return { kind, pts, w, cum, len: cum[cum.length - 1] };
}
/** Point at arc length d along a road (wraps around). */
export function roadPoint(r: Road, d: number): Point & { ang: number } {
  if (!r.len) return { ...r.pts[0], ang: 0 };
  d = ((d % r.len) + r.len) % r.len;
  let i = 1; while (i < r.cum.length - 1 && r.cum[i] < d) i++;
  const a = r.pts[i - 1], b = r.pts[i], seg = Math.max(1e-6, r.cum[i] - r.cum[i - 1]), u = (d - r.cum[i - 1]) / seg;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, ang: Math.atan2(b.y - a.y, b.x - a.x) };
}


/** The river (analytic: guaranteed clear of every lot and the spots in front of it). */
function planRiver(city: City, S: number): River {
  const mid = [...city.buildings, ...city.amenities].filter((b) => b.h === BLOCK_H && b.y < MARGIN + EDGE + 2 * BLOCK_H + ROW_GAP);
  const south = [...city.buildings, ...city.amenities].filter((b) => b.h === BLOCK_H && b.y >= MARGIN + EDGE + 2 * BLOCK_H + ROW_GAP);
  const midRow = mid.filter((b) => b.y > MARGIN + EDGE + BLOCK_H);
  const eastX = MARGIN + CORE_W - 14;
  const pts: Point[] = [];
  const ph = ((S >>> 3) % 628) / 100;
  for (let x = 0; x <= eastX - 8; x += 8) {
    let top = MARGIN + EDGE + 2 * BLOCK_H + ROW_GAP - JITTER_Y + 24, bot = MARGIN + EDGE + 2 * BLOCK_H + ROW_GAP + RIVER_GAP + JITTER_Y - 8;
    for (const b of midRow) if (x + 12 > b.x && x - 12 < b.x + b.w) top = Math.max(top, b.y + b.h + 24);
    for (const b of south) if (x + 12 > b.x && x - 12 < b.x + b.w) bot = Math.min(bot, b.y - 8);
    const lo = top + RIVER_W / 2 + 6, hi = bot - RIVER_W / 2 - 6;
    const c = (lo + hi) / 2, amp = Math.max(0, (hi - lo) / 2);
    const yv = c + amp * 0.85 * Math.sin(x / 47 + ph) * (0.6 + 0.4 * noise2(S, x / 90, 3.1));
    pts.push({ x, y: Math.max(lo, Math.min(hi, yv)) });
  }
  const yc = pts[pts.length - 1].y;
  // the bend south (radius 8), then down the east edge, under the plaza, out through the south wall
  for (let i = 1; i <= 4; i++) { const a = (i / 4) * (Math.PI / 2); pts.push({ x: eastX - 8 + Math.sin(a) * 8, y: yc + (1 - Math.cos(a)) * 8 }); }
  for (let yy = yc + 16; yy <= city.h; yy += 8) pts.push({ x: eastX, y: yy });
  if (pts[pts.length - 1].y < city.h) pts.push({ x: eastX, y: city.h });
  return { pts, w: RIVER_W, mouthW: pts[0], mouthS: pts[pts.length - 1] };
}

function cityPlan(city: City, rowOf: Record<string, number>) {
  const S = city.seed;
  const qEntry = city.quarters.length ? { x: MARGIN + CORE_W - 4, y: city.quarters[0].y + QUARTER_HEAD + HOUSE_BAND + 8 } : null;
  const key = [S, city.repoBlocks.length, city.land.h, city.harbour.x, qEntry ? qEntry.y : -1, city.amenities.length, !!city.yard].join('|');
  const hit = PLAN_CACHE.get(key);
  if (hit) return hit;
  void rowOf;
  const river = planRiver(city, S);
  // planning grid over the core, the repo rows and the plaza (the quarters column has its own lanes)
  const cols = Math.ceil((MARGIN + CORE_W) / PG), rows = Math.ceil(city.h / PG);
  const N = cols * rows;
  const cost = new Float32Array(N);
  const isRiver = new Uint8Array(N), noRound = new Uint8Array(N), road = new Uint8Array(N);
  const L = city.land;
  const lots = [...city.buildings, ...city.repoBlocks, ...city.amenities.filter((a) => a.id !== 'power')];
  // the cost field, stamped rect by rect (no per-cell search over every lot / river segment)
  const yard = new Uint8Array(N);
  const each = (x0: number, y0: number, x1: number, y1: number, fn: (n: number) => void) => {
    const i0 = Math.max(0, Math.floor(x0 / PG - 0.5) + 1), i1 = Math.min(cols - 1, Math.ceil(x1 / PG - 0.5) - 1);
    const j0 = Math.max(0, Math.floor(y0 / PG - 0.5) + 1), j1 = Math.min(rows - 1, Math.ceil(y1 / PG - 0.5) - 1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(j * cols + i); // cell centres strictly inside (x0, x1) × (y0, y1)
  };
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x = (i + 0.5) * PG, y = (j + 0.5) * PG;
    cost[j * cols + i] = x < L.x + 6 || y < L.y + 6 || x > L.x + CORE_W - 4 || y > L.y + L.h - 6 ? Infinity : 1 + 2.4 * noise2(S ^ 0x7a11, x / 70, y / 70);
  }
  for (const b of lots) {
    const bd = b.body;
    each(b.x, bd.y + bd.h, b.x + b.w, b.y + b.h, (n) => { yard[n] = 1; }); // front yard: only to reach the door
    each(b.x - 6, b.y - 6, b.x + b.w + 6, b.y + b.h + 30, (n) => { noRound[n] = 1; });
  }
  for (let n = 0; n < N; n++) if (yard[n]) cost[n] += 5;
  for (const b of lots) { const bd = b.body; each(bd.x - 10, bd.y - 10, bd.x + bd.w + 10, bd.y + bd.h + 6, (n) => { cost[n] = Infinity; }); }
  for (const m of city.landmarks) each(m.foot.x - 10, m.y - 4, m.foot.x + m.foot.w + 10, m.foot.y + m.foot.h + 6, (n) => { cost[n] = Infinity; });
  for (const a of city.amenities) if (a.id === 'power') each(a.x - 8, a.y, a.x + a.w + 8, a.y + a.h + 4, (n) => { cost[n] = Infinity; });
  // the ring road goes around the yard; there is room beside it, because roads are smoothed and cut their corners
  if (city.yard) { const y = city.yard; each(y.x - 14, y.y - 16, y.x + y.w + 14, y.y + y.h + 10, (n) => { cost[n] = Infinity; }); }
  each(-1, city.plaza.y, cols * PG + 1, rows * PG + 1, (n) => { if (Number.isFinite(cost[n]) && cost[n] > 0.8) cost[n] = 0.8; noRound[n] = 1; }); // the paved plaza
  // distance to the river, stamped segment by segment
  const rdist = new Float32Array(N).fill(Infinity);
  for (let k = 1; k < river.pts.length; k++) {
    const a0 = river.pts[k - 1], b0 = river.pts[k];
    each(Math.min(a0.x, b0.x) - 23, Math.min(a0.y, b0.y) - 23, Math.max(a0.x, b0.x) + 23, Math.max(a0.y, b0.y) + 23, (n) => {
      const d = segDist(((n % cols) + 0.5) * PG, (Math.floor(n / cols) + 0.5) * PG, a0, b0);
      if (d < rdist[n]) rdist[n] = d;
    });
  }
  for (let n = 0; n < N; n++) {
    const rd = rdist[n];
    if (rd < 10) { isRiver[n] = 1; cost[n] += 14; noRound[n] = 1; } else if (rd < 22) { cost[n] += 4; if (rd < 18) noRound[n] = 1; }
  }
  const cellOfP = (p: Point) => Math.max(0, Math.min(cols - 1, Math.floor(p.x / PG))) + Math.max(0, Math.min(rows - 1, Math.floor(p.y / PG))) * cols;
  const ctr = (n: number): Point => ({ x: ((n % cols) + 0.5) * PG, y: (Math.floor(n / cols) + 0.5) * PG });
  const gs = new Float64Array(N), prev = new Int32Array(N), closed = new Uint8Array(N);
  // a typed binary heap (no allocation per push): f values and cell indices
  const hf = new Float64Array(N * 8 + 8), hn = new Int32Array(N * 8 + 8);
  let hs = 0;
  const hpush = (n: number, f: number) => { let i = hs++; while (i > 0) { const p = (i - 1) >> 1; if (hf[p] <= f) break; hf[i] = hf[p]; hn[i] = hn[p]; i = p; } hf[i] = f; hn[i] = n; };
  const hpop = (): number => {
    const top = hn[0]; const f = hf[--hs], n = hn[hs];
    let i = 0;
    for (;;) { const l = 2 * i + 1, r = l + 1; let m = -1; if (l < hs) m = l; if (r < hs && hf[r] < hf[l]) m = r; if (m < 0 || hf[m] >= f) break; hf[i] = hf[m]; hn[i] = hn[m]; i = m; }
    hf[i] = f; hn[i] = n;
    return top;
  };
  const astar = (s: number, e: number): number[] => {
    gs.fill(Infinity); closed.fill(0);
    const ei = e % cols, ej = Math.floor(e / cols);
    const hh = (k: number) => { const dx = Math.abs((k % cols) - ei), dy = Math.abs(Math.floor(k / cols) - ej); return 0.3 * (Math.max(dx, dy) + 0.414 * Math.min(dx, dy)); };
    hs = 0;
    gs[s] = 0; prev[s] = -1; hpush(s, hh(s));
    while (hs) {
      const k = hpop();
      if (closed[k]) continue;
      if (k === e) break;
      closed[k] = 1;
      const i = k % cols, j = Math.floor(k / cols);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const nk = nj * cols + ni;
        const cc = nk === e ? Math.min(cost[nk], 6) : cost[nk];
        if (!Number.isFinite(cc) || closed[nk]) continue;
        if (di && dj && (!Number.isFinite(cost[j * cols + ni]) || !Number.isFinite(cost[nj * cols + i]))) continue; // no corner cutting
        const step = (road[nk] ? 0.3 : cc) * (di && dj ? 1.414 : 1);
        const ng = gs[k] + step;
        if (ng < gs[nk]) { gs[nk] = ng; prev[nk] = k; if (hs < hf.length) hpush(nk, ng + hh(nk)); }
      }
    }
    if (!Number.isFinite(gs[e])) return [];
    const out: number[] = [];
    for (let k = e; k !== -1; k = prev[k]) out.unshift(k);
    return out;
  };
  /** Smoothing cuts a quarter off each leg at a corner: beside the golem yard the legs are short, so that it stays outside. */
  const besideYard = (pts: Point[]): Point[] => {
    if (!city.yard) return pts;
    const from = city.yard.y - 60;
    return pts.flatMap((p, i) => {
      const q = pts[i + 1], n = q && Math.max(p.y, q.y) > from ? Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 48) : 1;
      return Array.from({ length: n }, (_, k) => (k ? { x: p.x + (q.x - p.x) * k / n, y: p.y + (q.y - p.y) * k / n } : p));
    });
  };
  const roads: Road[] = [];
  const junctions: Point[] = [];
  // ring road: a loose loop just inside the wall, through seeded waypoints on the edges
  const nudge = (p: Point): number => { // nearest passable planning cell
    const c = cellOfP(p);
    if (Number.isFinite(cost[c])) return c;
    const ci = c % cols, cj = Math.floor(c / cols);
    for (let rad = 1; rad < 6; rad++) for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
      const i = ci + di, j = cj + dj;
      if (Math.max(Math.abs(di), Math.abs(dj)) === rad && i >= 0 && j >= 0 && i < cols && j < rows && Number.isFinite(cost[j * cols + i])) return j * cols + i;
    }
    return -1;
  };
  const x0 = L.x + 14, x1 = L.x + CORE_W - 40, y0 = L.y + 10, y1 = city.plaza.y + 8;
  const R = rng(S ^ 0x2468);
  const along = (a: number, b: number, k: number, n: number) => a + ((b - a) * (k + 0.25 + 0.5 * R())) / n;
  const wp: Point[] = [{ x: x0, y: y0 }];
  for (let k = 0; k < 3; k++) wp.push({ x: along(x0, x1, k, 3), y: y0 + R() * 6 });
  wp.push({ x: x1, y: y0 });
  for (let k = 0; k < 2; k++) wp.push({ x: x1 - R() * 8, y: along(y0, y1, k, 2) });
  wp.push({ x: x1, y: y1 });
  for (let k = 2; k >= 0; k--) wp.push({ x: along(x0, x1, k, 3), y: y1 });
  wp.push({ x: x0, y: y1 });
  for (let k = 1; k >= 0; k--) wp.push({ x: x0 + R() * 8, y: along(y0, y1, k, 2) });
  const ringCells: number[] = [];
  const wc = wp.map(nudge).filter((c) => c >= 0);
  for (let k = 0; k < wc.length; k++) {
    const p = astar(wc[k], wc[(k + 1) % wc.length]);
    if (!p.length) continue;
    for (const n of (ringCells.length ? p.slice(1) : p)) ringCells.push(n);
  }
  if (ringCells.length > 3) {
    for (const n of ringCells) road[n] = 1;
    const pts = chaikin(besideYard(simplify(ringCells.map(ctr))), 3, true);
    pts.push(pts[0]);
    roads.push(withLength('ring', pts, 13));
  }
  // avenues: from the citadel to every door, nearest first (later ones merge into the trunks)
  const hub = { x: city.byId.citadel.door.x, y: city.byId.citadel.door.y + 4 };
  road[cellOfP(hub)] = 1;
  const targets: Point[] = [
    ...city.buildings.filter((b) => b.id !== 'citadel').map((b) => b.door),
    ...city.repoBlocks.map((b) => b.door),
    ...city.amenities.map((a) => (a.id === 'power' ? { x: a.door.x, y: city.plaza.y + 4 } : a.door)),
    { x: city.harbour.x, y: city.plaza.y + 4 },
    { x: city.landmarks[0].base.x, y: city.plaza.y + 4 },
  ];
  if (qEntry) targets.push(qEntry);
  targets.sort((a, b) => Math.hypot(a.x - hub.x, a.y - hub.y) - Math.hypot(b.x - hub.x, b.y - hub.y));
  for (const t of targets) {
    const e = cellOfP(t);
    const p = astar(cellOfP(hub), e);
    if (!p.length) continue;
    let j = 0;
    for (let i = 0; i < p.length; i++) if (road[p[i]]) j = i;
    const seg = p.slice(j);
    if (j > 0 && seg.length > 1) junctions.push(ctr(p[j]));
    for (const n of seg) road[n] = 1;
    const pts = seg.map(ctr);
    pts.push({ x: t.x, y: t.y });
    roads.push(withLength('avenue', chaikin(besideYard(simplify(pts)), 2), 10));
  }
  // roundabouts where an avenue branches off (clear ground around, not too close to each other)
  const roundabouts: Roundabout[] = [];
  for (const q of junctions) {
    const n = cellOfP(q), i = n % cols, j = Math.floor(n / cols);
    let ok = true;
    for (const [di, dj] of [[0, 0]]) { const k = (j + dj) * cols + i + di; if (!(k >= 0 && k < N) || noRound[k] || !Number.isFinite(cost[k])) { ok = false; break; } }
    if (!ok || roundabouts.some((r) => Math.hypot(r.x - q.x, r.y - q.y) < 72)) continue;
    roundabouts.push({ x: q.x, y: q.y, r: 11 });
    if (roundabouts.length >= 4) break;
  }
  // bridges: where a road crosses the river
  const bridges: Bridge[] = [];
  for (const rd of roads) {
    for (let i = 1; i < rd.pts.length; i++) {
      const a = rd.pts[i - 1], b = rd.pts[i];
      for (let k = 1; k < river.pts.length; k++) {
        const c = river.pts[k - 1], d = river.pts[k];
        const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
        if (Math.abs(den) < 1e-9) continue;
        const u = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den, v = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den;
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        const x = a.x + u * (b.x - a.x), y = a.y + u * (b.y - a.y);
        if (y > city.plaza.y - 4) continue; // the plaza is one wide bridge already
        if (bridges.some((q) => Math.hypot(q.x - x, q.y - y) < 14)) continue;
        bridges.push({ x, y, ang: Math.atan2(b.y - a.y, b.x - a.x) });
      }
    }
  }
  const plan = { river, roads, bridges, roundabouts };
  if (PLAN_CACHE.size > 96) PLAN_CACHE.delete(PLAN_CACHE.keys().next().value as string);
  PLAN_CACHE.set(key, plan);
  return plan;
}

/** Cells whose centre lies within `rad` of a polyline get `v` (or pass the test `put`). */
function stampPoly(cols: number, rows: number, pts: Point[], rad: number, put: (n: number) => void) {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - rad) / CELL)), i1 = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x) + rad) / CELL));
    const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - rad) / CELL)), j1 = Math.min(rows - 1, Math.floor((Math.max(a.y, b.y) + rad) / CELL));
    for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) if (segDist((ii + 0.5) * CELL, (j + 0.5) * CELL, a, b) <= rad) put(j * cols + ii);
  }
}

function buildGrid(city: Omit<City, 'grid'>): Grid {
  const cols = Math.ceil(city.w / CELL), rows = Math.ceil(city.h / CELL);
  const cost = new Uint8Array(cols * rows);
  const fill = (r: Rect, v: number) => {
    const c0 = Math.max(0, Math.floor(r.x / CELL)), c1 = Math.min(cols, Math.ceil((r.x + r.w) / CELL));
    const r0 = Math.max(0, Math.floor(r.y / CELL)), r1 = Math.min(rows, Math.ceil((r.y + r.h) / CELL));
    for (let j = r0; j < r1; j++) for (let i = c0; i < c1; i++) cost[j * cols + i] = v;
  };
  fill(city.land, 3);
  for (const b of [...city.buildings, ...(city.repoBlocks || [])]) fill({ x: b.x, y: b.body.y + b.body.h, w: b.w, h: b.y + b.h - b.body.y - b.body.h }, 2);
  // the river is water (land cells only: it also runs through the margin outside the wall)
  if (city.river) stampPoly(cols, rows, city.river.pts, city.river.w / 2, (n) => { if (cost[n]) cost[n] = 0; });
  // roads (over the river they are bridges), the plaza (one wide bridge), quarter lanes
  for (const r of city.roads || []) stampPoly(cols, rows, r.pts, r.w / 2 + 1, (n) => { const i = n % cols, j = Math.floor(n / cols); const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL; const L = city.land; if (x > L.x && y > L.y && x < L.x + L.w && y < L.y + L.h) cost[n] = 1; });
  fill(city.plaza, 1);
  for (const q of city.quarters) for (const s of q.streets) for (const ly of s.lanes) fill({ x: q.x, y: ly, w: q.w, h: LANE }, 1);
  for (const b of city.buildings) fill(b.body, 0);
  for (const b of city.repoBlocks || []) fill(b.body, 0);
  for (const a of city.amenities || []) fill(a.body, 0);
  for (const m of city.landmarks || []) fill(m.foot, 0);
  if (city.yard) fill(city.yard, 0); // nobody walks into the hammers
  for (const q of city.quarters) for (const s of q.streets) for (const hs of s.houses) fill({ x: hs.x, y: hs.y, w: hs.w, h: hs.h }, 0);
  for (const r of city.roundabouts || []) fill({ x: r.x - 3, y: r.y - 3, w: 6, h: 6 }, 0); // the fountain in the middle
  const walk = new Uint8Array(cols * rows);
  for (let n = 0; n < walk.length; n++) walk[n] = cost[n] ? 1 : 0;
  return { cell: CELL, cols, rows, walk, cost };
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

/** Summed cell cost along the segment a→b, without a (same walk as lineClear). */
function lineCost(g: Grid, a: Cell, b: Cell): number {
  const cost = g.cost!;
  let x0 = a.i, y0 = a.j, sum = 0;
  const dx = Math.abs(b.i - a.i), dy = Math.abs(b.j - a.j), sx = Math.sign(b.i - a.i), sy = Math.sign(b.j - a.j);
  let nx = 0, ny = 0;
  while (nx < dx || ny < dy) {
    const t = (0.5 + nx) * dy - (0.5 + ny) * dx;
    if (t === 0) { x0 += sx; y0 += sy; nx++; ny++; } else if (t < 0) { x0 += sx; nx++; } else { y0 += sy; ny++; }
    sum += cost[y0 * g.cols + x0];
  }
  return sum;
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
 * Walking path from `from` to `to` (world px): A* over the 4-connected grid (each step costs the
 * cell's cost: roads are cheap, open ground dear, so agents keep to the roads), then string-pulled
 * (a waypoint is dropped when the straight line skipping it stays on walkable cells and costs no
 * more than the cells it replaces, so the pulled walk does not leave the road).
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
  const cost = g.cost;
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
      const ng = gs[k] + (cost ? cost[nk] : 1);
      if (ng < gOf(nk)) { gs[nk] = ng; prev[nk] = k; seen[nk] = gen; open.push(nk, ng + h(nk) * 1.001); }
    }
  }
  if (!found) return [end];
  const cells: Cell[] = [];
  for (let k = ek; k !== -1; k = prev[k]) cells.unshift({ i: k % C, j: Math.floor(k / C) });
  const keep = [cells[0]];
  let a = 0;
  // prefix sums of the path's cell costs: a shortcut must not cost more than the cells it skips
  const pc = new Float64Array(cells.length);
  for (let k = 0; k < cells.length; k++) pc[k] = (k ? pc[k - 1] : 0) + (cost ? cost[cells[k].j * C + cells[k].i] : 1);
  const ok = (x: number, y: number) => lineClear(g, cells[x], cells[y]) && (!cost || lineCost(g, cells[x], cells[y]) <= pc[y] - pc[x] + 1e-9);
  for (let k = 2; k < cells.length; k++) if (!ok(a, k)) { keep.push(cells[k - 1]); a = k - 1; }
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
// ------------------------------------------------------------ the city's footprint (no rectangle)

/** How far a quarter lane runs (from the quarter's west edge): to the last house of its row, plus a turn. */
export function laneLength(q: Rect, st: Pick<CityStreet, 'houses' | 'y'>, row: number): number {
  let mx = q.x + 40;
  for (const h of st.houses) if (Math.round((h.y - st.y) / (HOUSE_BAND + LANE)) === row) mx = Math.max(mx, h.x + h.w);
  return Math.min(q.w, mx - q.x + 14);
}

/** cityFootprint() result: mask[j * cols + i] = 0 open land, 1 built-up, 2 the ragged edge of the built-up area. */
export interface Footprint { cell: number; cols: number; rows: number; mask: Uint8Array }
export const FOOT_CELL = 4;
function footNoise(seed: number, x: number, y: number): number {
  const L = (ix: number, iy: number) => { let h = (Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ seed) >>> 0; h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = L(ix, iy), b = L(ix + 1, iy), c = L(ix, iy + 1), d = L(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
/**
 * Where the city is built up (paved): around every lot, district, quarter, the plaza and along every
 * road, each grown by a seeded, noisy margin, so the city's outline is organic (no wall, no
 * rectangle); everything else is the country's own land (meadow, forest) showing through. Pure +
 * deterministic (same plan = same outline): the static layer paints it, tests check it.
 */
export function cityFootprint(city: Pick<City, 'w' | 'h' | 'seed' | 'buildings' | 'repoBlocks' | 'amenities' | 'quarters' | 'plaza' | 'roads' | 'landmarks'> & { yard?: Rect | null }, cell = FOOT_CELL): Footprint {
  const cols = Math.ceil(city.w / cell), rows = Math.ceil(city.h / cell);
  const mask = new Uint8Array(cols * rows);
  const seed = (city.seed || 0) ^ 0x51f0;
  const grow = (x: number, y: number) => 4 + 14 * footNoise(seed, x / 36, y / 36);
  const rects: Rect[] = [...(city.buildings || []), ...(city.repoBlocks || []), ...(city.amenities || []), ...(city.landmarks || [])];
  // quarters: their houses and lanes (as long as the row of houses), not the whole column
  for (const q of city.quarters || []) {
    rects.push({ x: q.x, y: q.y, w: Math.min(q.w, 140), h: QUARTER_HEAD });
    for (const st of q.streets) { for (const h of st.houses) rects.push(h); st.lanes.forEach((ly, r) => rects.push({ x: q.x, y: ly, w: laneLength(q, st, r), h: LANE })); }
  }
  if (city.yard) rects.push(city.yard);
  if (city.plaza) rects.push({ x: city.plaza.x + 20, y: city.plaza.y + 6, w: city.plaza.w - 40, h: city.plaza.h - 12 }); // its paving has round ends
  for (const r of rects) {
    const i0 = Math.max(0, Math.floor((r.x - 20) / cell)), i1 = Math.min(cols - 1, Math.floor((r.x + r.w + 20) / cell));
    const j0 = Math.max(0, Math.floor((r.y - 20) / cell)), j1 = Math.min(rows - 1, Math.floor((r.y + r.h + 20) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = (i + 0.5) * cell, y = (j + 0.5) * cell;
      const dx = x < r.x ? r.x - x : x > r.x + r.w ? x - r.x - r.w : 0, dy = y < r.y ? r.y - y : y > r.y + r.h ? y - r.y - r.h : 0;
      // rounded corners: the margin is measured as a distance, so corners come out round
      if (Math.hypot(dx, dy) <= grow(x, y)) mask[j * cols + i] = 1;
    }
  }
  for (const rd of city.roads || []) {
    for (let k = 0; k + 1 < rd.pts.length; k++) {
      const a = rd.pts[k], b = rd.pts[k + 1], len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let d = 0; d <= len; d += cell) {
        const x = a.x + ((b.x - a.x) * d) / Math.max(1, len), y = a.y + ((b.y - a.y) * d) / Math.max(1, len);
        const rad = rd.w / 2 + 2 + 6 * footNoise(seed ^ 0x77, x / 30, y / 30);
        const n = Math.ceil(rad / cell);
        const ci = Math.floor(x / cell), cj = Math.floor(y / cell);
        for (let j = cj - n; j <= cj + n; j++) for (let i = ci - n; i <= ci + n; i++) {
          if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
          if (Math.hypot((i + 0.5) * cell - x, (j + 0.5) * cell - y) <= rad) mask[j * cols + i] = 1;
        }
      }
    }
  }
  // the ragged edge: built-up cells next to open land
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const n = j * cols + i; if (!mask[n]) continue;
    if ((i > 0 && !mask[n - 1]) || (i < cols - 1 && !mask[n + 1]) || (j > 0 && !mask[n - cols]) || (j < rows - 1 && !mask[n + cols])) mask[n] = 2;
  }
  return { cell, cols, rows, mask };
}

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
 * controls and landmarks, then buildings / quarter signs. The blocks of a computer node rank with its
 * agents: they lie side by side. `slop` widens agent boxes (mouse: a pixel
 * or two); `touchPx` gives every box the touch slop above. Within a rank the box nearest the point
 * wins (a box hit dead-on beats one reached through its slop), then the one in front.
 * Returns the entity or null.
 */
export function hitTest<E extends HitBox>(entities: Iterable<E>, wx: number, wy: number, { slop = 0, touchPx = 0 }: { slop?: number; touchPx?: number } = {}): E | null {
  const rank: Record<string, number> = { agent: 3, block: 3, overflow: 3, messenger: 3, control: 2, house: 2, landmark: 2, flag: 2, building: 1, amenity: 1, repo: 1, quarter: 1, run: 1, job: 1 };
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
