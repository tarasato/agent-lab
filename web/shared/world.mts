// World of countries: one country (a city) per session, packed into one map with sea between
// them. Pure ES module (browser + Node tests): no DOM, no Node imports.
import { runsFor, splitRuns } from './runs.mjs';
import { PHASE_COLORS } from './groups.mjs';
import { cityQuarters, citySignature, buildCity, findPath, pathClear } from './city.mjs';
import { sessionRepos, REPOS_MAX } from './state.mjs';
import { boardPlace, headerPort } from './board.mjs';
import type { BoardPlace, Side } from './board.mjs';
import type { City, Grid, Point, Quarter, Rect } from './city.mjs';
import type { Agent, LabState, RepoRow, Session } from './types.mjs';

// ------------------------------------------------------------------ model types
export type FlagPattern = 'h' | 'v' | 'd';
export interface Flag { pattern: FlagPattern; bands: string[]; rune: string }
/** countries() item: one session as a country. */
export interface Country {
  sid: string;
  key: string;
  name: string;
  color: string;
  flag: Flag;
  sleeping: boolean;
  quarters: Quarter[];
  runs?: ReturnType<typeof splitRuns>;
  repos: RepoRow[];
  homeRepo: string;
  /** it had something running in the background: its village has a golem yard */
  yard?: boolean;
}
/** What buildWorld() needs of a city: its size and (optionally) its land. */
export interface CityShape { w: number; h: number; land?: Rect; landmarks?: { id: string; base: Point; h?: number }[] }
/**
 * The one shared Datacenter: its own island in the sea at the exact centre of the world, the
 * countries packed around it (radialPack). `land` = where its coast may reach (world px),
 * `core` = the centre of the board.
 */
export interface DcSite { x: number; y: number; w: number; h: number; land: Rect; core: Point }
/** The line from an island to its port on the board, shared by its drawing, the signals on it and the minimap.
 * `ley`: the ley-line of a city, which crosses the sky. Else the fibre of a computer node, which lies in the sea. */
export interface DcLink { sid: string; from: Point; to: Point; pts: Point[]; side: Side; header: number; ley: boolean }
/** A country placed on the world map (buildWorld). */
export type WorldCountry<C = Country, K extends CityShape = City> = C & { city: K; x: number; y: number; w: number; h: number; harbour: Point };
/** buildWorld() result. */
export interface World<C = Country, K extends CityShape = City> {
  w: number;
  h: number;
  countries: WorldCountry<C, K>[];
  bySid: Record<string, WorldCountry<C, K>>;
  /** The shared Datacenter island (null in an empty world). */
  dc: DcSite | null;
  signature: string;
}
/** buildTerrain() result: owner[j * cols + i] = country index, SEA_CELL, ISLET_CELL or DC_CELL. */
export interface Terrain { cell: number; cols: number; rows: number; owner: Int16Array }

export const SLEEP_MS = 10 * 60 * 1000;   // no activity this long (and nobody working) = asleep
export const SEA = 144;                     // between two cities (and around the world): their land + the sea
export const WORLD_ASPECT = 16 / 9;
export const DC_W = 768, DC_H = 528;        // the Datacenter island's lot (its coast stays inside; the mainboard lies on its land)
export const DC_INSET = 64;                 // lot edge → the island's inner land
export const COUNTRY_COLORS = [...PHASE_COLORS, '#ff7a45', '#3d8bff', '#e8e2c8']; // + coral, azure, parchment
export const FLAG_PATTERNS: FlagPattern[] = ['h', 'v', 'd']; // 3 bands: horizontal, vertical, diagonal
export const RUNES = ['ᚠ', 'ᚢ', 'ᚦ', 'ᚨ', 'ᚱ', 'ᚲ', 'ᚷ', 'ᚹ', 'ᚺ', 'ᚾ', 'ᛁ', 'ᛃ', 'ᛇ', 'ᛈ', 'ᛉ', 'ᛊ', 'ᛏ', 'ᛒ', 'ᛖ', 'ᛗ', 'ᛚ', 'ᛜ', 'ᛞ', 'ᛟ'];
const FLAG_DARK = '#0b1020';

export function hash(str: unknown): number {
  let h = 2166136261;
  for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/**
 * At work, even if it says nothing: its call is still open (a long test run), or it is thinking
 * (the last sign of it is less than ten minutes old).
 */
export function atWork(a: Pick<Agent, 'status' | 'toolAt' | 'result' | 'lastAt'>, now: number): boolean {
  return a.status === 'working' && ((a.toolAt ?? 0) > (a.result?.at ?? 0) || now - a.lastAt < SLEEP_MS);
}

/** Asleep: ended or quiet for SLEEP_MS, and no agent is working. */
export function isSleeping(s: Pick<Session, 'agents' | 'ended' | 'lastAt'> | null | undefined, now = Date.now()): boolean {
  if (!s) return true;
  const working = Object.values(s.agents || {}).some((a) => a.status === 'working' || a.status === 'waiting');
  if (working) return false;
  return !!s.ended || now - (s.lastAt || 0) > SLEEP_MS;
}

/** What the viewer chose for the islands: the sessions whose island is hidden, and the country keys that stay when they are closed. */
export interface Choice { hidden?: { has(sid: string): boolean }; kept?: { has(key: string): boolean } }
export const countryKey = (s: Pick<Session, 'id' | 'country'>): string => s.country?.key || s.id;

/**
 * The sessions that have a country: those that did some work and are open. A closed one stays for SLEEP_MS,
 * for good when its country is a favourite, and only until another session works in the same folder.
 */
export function onMap(state: Pick<LabState, 'sessions'> | null | undefined, now = Date.now(), { hidden, kept }: Choice = {}): Session[] {
  const all = Object.values<Session>(state?.sessions || {}).filter((s) => s.hasActivity && (!s.ended || now - (s.lastAt || 0) <= SLEEP_MS || kept?.has(countryKey(s))));
  const first = new Map<string, Session>();
  const before = (a: Session, b: Session) => Number(!a.ended) - Number(!b.ended) || (a.lastAt || 0) - (b.lastAt || 0) || (a.id < b.id ? -1 : 1);
  for (const s of all) { const k = countryKey(s), was = first.get(k); if (!was || before(was, s) < 0) first.set(k, s); }
  return all.filter((s) => (!s.ended || first.get(countryKey(s)) === s) && !hidden?.has(s.id));
}

/** Flag from the country key: 3-band pattern, band colours, rune glyph. */
export function flagFor(key: string, color: string): Flag {
  const h = hash('flag:' + key);
  const pattern = FLAG_PATTERNS[h % FLAG_PATTERNS.length];
  let second = COUNTRY_COLORS[(h >>> 3) % COUNTRY_COLORS.length];
  if (second === color) second = COUNTRY_COLORS[(COUNTRY_COLORS.indexOf(second) + 1) % COUNTRY_COLORS.length];
  const bands = (h >>> 7) % 2 ? [color, FLAG_DARK, second] : [FLAG_DARK, color, second];
  return { pattern, bands, rune: RUNES[(h >>> 11) % RUNES.length] };
}

/**
 * Countries in stable order (session startedAt, then id):
 * [{sid, key, name, color, flag, sleeping, quarters, repos, homeRepo}].
 * Colour = hash(country key) over COUNTRY_COLORS, moved on when it equals one of the two
 * countries before it (neighbours on the map stay distinct).
 */
export function countries(state: Pick<LabState, 'sessions'> | null | undefined, now = Date.now(), choice: Choice = {}): Country[] {
  const list = onMap(state, now, choice).sort((a, b) => (a.startedAt - b.startedAt) || (a.id < b.id ? -1 : 1));
  const out: Country[] = [];
  for (const s of list) {
    const key = (s.country && s.country.key) || s.id;
    const name = (s.country && s.country.name) || shortName(s.label) || s.id.slice(0, 8);
    const near = out.slice(-2).map((c) => c.color);
    let ci = hash(key) % COUNTRY_COLORS.length;
    for (let t = 0; t < COUNTRY_COLORS.length && near.includes(COUNTRY_COLORS[ci]); t++) ci = (ci + 1) % COUNTRY_COLORS.length;
    const color = COUNTRY_COLORS[ci];
    const runs = splitRuns(runsFor(s), now);
    out.push({
      sid: s.id, key, name, color, flag: flagFor(key, color),
      sleeping: isSleeping(s, now),
      quarters: cityQuarters(s, runs.visible), runs,
      repos: sessionRepos(s, REPOS_MAX, 'first').list,
      homeRepo: s.homeRepo || '',
      yard: !!s.background?.length,
    });
  }
  return out;
}

function shortName(label: string | null | undefined): string {
  const s = String(label || '').trim();
  return s.length > 32 ? s.slice(0, 31) + '…' : s;
}

/** Rebuild signature: the world is rebuilt only when a country's city layout or its repo list changes. */
export function worldSignature(list: Pick<Country, 'sid' | 'quarters' | 'repos' | 'yard'>[] | null | undefined): string {
  return (list || []).map((c) => c.sid + '#' + citySignature(c.quarters) + '#' + (c.repos || []).map((r) => r.key + '=' + (r.name || '') + '·' + (r.branch || '') + (r.home ? '^' : '')).join(',') + (c.yard ? '#yard' : '')).join('||');
}

/**
 * Shelf-pack rectangles [{w, h}] (in order) into rows, choosing the row width whose total
 * (with `sea` between and around them) is closest to `aspect`. Rows are centred.
 * Returns {w, h, pos: [{x, y}]}.
 */
export function shelfPack(sizes: { w: number; h: number }[], { sea = SEA, aspect = WORLD_ASPECT }: { sea?: number; aspect?: number } = {}): { w: number; h: number; pos: Point[] } {
  if (!sizes.length) return { w: 2 * sea, h: 2 * sea, pos: [] };
  const widest = Math.max(...sizes.map((s) => s.w));
  const total = sizes.reduce((a, s) => a + s.w + sea, -sea);
  // candidate row widths: every prefix width of the list (each row break) between widest and total
  const cands = new Set([widest, total]);
  for (let i = 0; i < sizes.length; i++) {
    let acc = -sea;
    for (let j = i; j < sizes.length; j++) { acc += sizes[j].w + sea; if (acc >= widest) cands.add(acc); }
  }
  type Row = { items: number[]; w: number; h: number };
  let best: { score: number; rows: Row[]; W: number; H: number } | null = null;
  for (const maxW of cands) {
    const rows: Row[] = [];
    let row: Row | null = null;
    for (let i = 0; i < sizes.length; i++) {
      const s = sizes[i];
      if (!row || row.w + sea + s.w > maxW) { row = { items: [], w: -sea, h: 0 }; rows.push(row); }
      row.items.push(i); row.w += sea + s.w; row.h = Math.max(row.h, s.h);
    }
    const W = Math.max(...rows.map((r) => r.w)) + 2 * sea;
    const H = rows.reduce((a, r) => a + r.h + sea, sea);
    const score = Math.abs(Math.log(W / H / aspect));
    if (!best || score < best.score - 1e-9 || (Math.abs(score - best.score) < 1e-9 && W * H < best.W * best.H)) best = { score, rows, W, H };
  }
  const pos: Point[] = new Array(sizes.length);
  let y = sea;
  for (const r of best!.rows) {
    let x = sea + Math.round((best!.W - 2 * sea - r.w) / 2);
    for (const i of r.items) { pos[i] = { x, y: y + Math.round((r.h - sizes[i].h) / 2) }; x += sizes[i].w + sea; }
    y += r.h + sea;
  }
  return { w: best!.W, h: best!.H, pos };
}

/**
 * Lay out the world: one city per country (`build(country)`, default buildCity(quarters, {repos,
 * seed: country key}): every country keeps its own city plan),
 * packed around the Datacenter (which sits at the exact centre of the map) toward 16:9 with SEA between coasts. Each country keeps its own local city
 * (walk grid, A*) plus an offset {x, y} and a harbour (world coords, middle of its south coast).
 * `margin`: more open sea around all of it.
 * Returns {w, h, countries: [...{city, x, y, w, h, harbour}], bySid, signature}.
 */
export function buildWorld<C extends Pick<Country, 'sid' | 'quarters' | 'repos'> = Country, K extends CityShape = City>(
  list: C[] | null | undefined,
  { build = ((c: C) => buildCity(c.quarters, { repos: c.repos, seed: (c as { key?: string }).key || c.sid, yard: (c as { yard?: boolean }).yard })) as unknown as (c: C) => K, sea = SEA, aspect = WORLD_ASPECT, place, margin = 0 }: { margin?: number; build?: (c: C) => K; sea?: number; aspect?: number; place?: (c: C) => Point | undefined } = {},
): World<C, K> {
  const cs = (list || []).map((c) => ({ ...c, city: build(c) }) as WorldCountry<C, K>);
  const sizes = cs.map((c) => ({ w: c.city.w, h: c.city.h }));
  let packed: { w: number; h: number; pos: Point[] };
  let dc: DcSite | null = null;
  if (!cs.length) packed = shelfPack(sizes, { sea, aspect });
  else {
    // the Datacenter sits at the exact centre of the world; the countries are packed around it
    const rp = radialPack({ w: DC_W, h: DC_H }, sizes, { sea, aspect, at: cs.map((c) => place?.(c)) });
    const p = { x: rp.hub.x + margin, y: rp.hub.y + margin };
    dc = { x: p.x, y: p.y, w: DC_W, h: DC_H, land: { x: p.x + DC_INSET, y: p.y + DC_INSET, w: DC_W - 2 * DC_INSET, h: DC_H - 2 * DC_INSET }, core: { x: p.x + DC_W / 2, y: p.y + DC_H / 2 } };
    packed = { w: rp.w + 2 * margin, h: rp.h + 2 * margin, pos: rp.pos.map((q) => ({ x: q.x + margin, y: q.y + margin })) };
  }
  const bySid: Record<string, WorldCountry<C, K>> = {};
  cs.forEach((c, i) => {
    c.x = packed.pos[i].x; c.y = packed.pos[i].y; c.w = c.city.w; c.h = c.city.h;
    const land = c.city.land || { x: 0, y: 0, w: c.w, h: c.h };
    c.harbour = { x: c.x + land.x + land.w / 2, y: c.y + land.y + land.h };
    bySid[c.sid] = c;
  });
  return { w: packed.w, h: packed.h, countries: cs, bySid, dc, signature: worldSignature(list) };
}

type Box = { x: number; y: number; w: number; h: number };
const apart = (b: Box, placed: Box[], sea: number) => placed.every((q) => b.x >= q.x + q.w + sea || q.x >= b.x + b.w + sea || b.y >= q.y + q.h + sea || q.y >= b.y + b.h + sea);
/** The free spot for a rectangle of `size` that is nearest to `want`: there, or along the edge of what is in the way. */
export function nearestSpot(placed: Box[], size: { w: number; h: number }, want: Point, sea = SEA): Point {
  const at = { x: Math.round(want.x), y: Math.round(want.y) }, free = (p: Point) => apart({ ...p, w: size.w, h: size.h }, placed, sea);
  if (free(at)) return at;
  // the nearest one has each side either where it was wanted or against something
  const xs = [at.x, ...placed.flatMap((q) => [q.x - sea - size.w, q.x + q.w + sea])], ys = [at.y, ...placed.flatMap((q) => [q.y - sea - size.h, q.y + q.h + sea])];
  const far = (p: Point) => Math.hypot(p.x - want.x, p.y - want.y);
  return xs.flatMap((x) => ys.map((y) => ({ x, y }))).sort((a, b) => far(a) - far(b)).find(free)!;
}

/**
 * Radial packing around a hub (the Datacenter): the hub lies at the centre, then every rectangle (in
 * order) takes the free spot touching an already placed one (any side, aligned to its start / middle
 * / end) that keeps the map smallest and closest to `aspect` around the hub — so the world grows in
 * rings around it, deterministic, `sea` between all coasts. The world box is symmetric about the
 * hub (sea around), so the hub's centre is the world's centre exactly.
 * `at`: where a rectangle was put by hand, from the centre of the hub. Those go first; one that has no room there
 * (it grew, or two want the same place) goes to the free spot that is nearest to it.
 * Returns {w, h, hub: {x, y}, pos: [{x, y}]}.
 */
export function radialPack(hub: { w: number; h: number }, sizes: { w: number; h: number }[], { sea = SEA, aspect = WORLD_ASPECT, at = [] }: { sea?: number; aspect?: number; at?: (Point | undefined)[] } = {}): { w: number; h: number; hub: Point; pos: Point[] } {
  // hub centred on (0, 0) while packing
  const hx = -Math.round(hub.w / 2), hy = -Math.round(hub.h / 2);
  const placed: Box[] = [{ x: hx, y: hy, w: hub.w, h: hub.h }];
  const ext = (b: Box) => ({ ex: Math.max(Math.abs(b.x), Math.abs(b.x + b.w)), ey: Math.max(Math.abs(b.y), Math.abs(b.y + b.h)) });
  let ex = Math.max(-hx, hx + hub.w), ey = Math.max(-hy, hy + hub.h);
  const free = (b: Box) => apart(b, placed, sea);
  const pos: Point[] = new Array(sizes.length);
  const order = sizes.map((_, i) => i).sort((a, b) => Number(!at[a]) - Number(!at[b]) || a - b);
  for (const i of order) {
    const s = sizes[i], want = at[i];
    let best: { b: Box; cost: number; ex: number; ey: number } | null = null;
    if (want) { const b = { ...nearestSpot(placed, s, want, sea), w: s.w, h: s.h }, e = ext(b); best = { b, cost: 0, ex: Math.max(ex, e.ex), ey: Math.max(ey, e.ey) }; }
    else for (const q of placed) {
      const xs = [q.x, q.x + Math.round((q.w - s.w) / 2), q.x + q.w - s.w];
      const ys = [q.y, q.y + Math.round((q.h - s.h) / 2), q.y + q.h - s.h];
      const cands: Box[] = [];
      for (const x of xs) cands.push({ x, y: q.y - sea - s.h, w: s.w, h: s.h }, { x, y: q.y + q.h + sea, w: s.w, h: s.h });
      for (const y of ys) cands.push({ x: q.x - sea - s.w, y, w: s.w, h: s.h }, { x: q.x + q.w + sea, y, w: s.w, h: s.h });
      for (const b of cands) {
        if (!free(b)) continue;
        const e = ext(b), nx = Math.max(ex, e.ex), ny = Math.max(ey, e.ey);
        // a smaller map first (its half-size measured in 16:9 terms), then the spot nearer the hub
        const cost = Math.max(nx / aspect, ny) * 1e3 + Math.hypot((b.x + b.w / 2) / aspect, b.y + b.h / 2);
        if (!best || cost < best.cost - 1e-6) best = { b, cost, ex: nx, ey: ny };
      }
    }
    placed.push(best!.b); ex = best!.ex; ey = best!.ey;
    pos[i] = { x: best!.b.x, y: best!.b.y };
  }
  const W = 2 * (ex + sea), H = 2 * (ey + sea);
  const ox = ex + sea, oy = ey + sea;
  return { w: W, h: H, hub: { x: hx + ox, y: hy + oy }, pos: pos.map((p) => ({ x: p.x + ox, y: p.y + oy })) };
}

/** Where the Datacenter went in the old shelf-packing order of n countries (kept for callers): the middle. */
export const dcSlot = (n: number): number => Math.ceil(n / 2);

type LinkCountry = { sid: string; x: number; y: number; harbour?: Point; city: CityShape };
type LinkWorld = { dc: DcSite | null; countries: LinkCountry[] };

/** Use parcel centres, independent of the current activity, mast or chip placement. */
export function dcBoard(world: LinkWorld): BoardPlace | null {
  const dc = world.dc;
  return dc && boardPlace(dc.land, world.countries.map(c => ({
    x: c.x + c.city.w / 2 - dc.core.x, y: c.y + c.city.h / 2 - dc.core.y,
  })));
}

/** The tip of the crystal on the uplink mast, from the foot of its landmark. */
export const CRYSTAL = { x: 15, y: -58 };
function crystalOf(c: LinkCountry): Point {
  const up = c.city.landmarks?.find(m => m.id === 'uplink');
  return up ? { x: c.x + up.base.x + CRYSTAL.x, y: c.y + up.base.y + CRYSTAL.y }
    : c.harbour || { x: c.x + c.city.w / 2, y: c.y + c.city.h };
}
/** Up from the crystal, in an arc over whatever lies between, and into the port from outside of the board. */
function leyLine(from: Point, to: Point, normal: Point): Point[] {
  const far = distance(from, to), below = normal.y > 0 ? Math.max(60, (from.y - to.y) / 2) : 0;
  const a = { x: from.x + (to.x - from.x) * 0.15, y: below ? from.y - below : Math.min(from.y, to.y) - Math.min(260, 40 + far * 0.22) };
  const reach = below || Math.min(260, 40 + far * 0.3);
  const b = { x: to.x + normal.x * reach, y: to.y + normal.y * reach };
  return Array.from({ length: 49 }, (_, i) => { const u = i / 48; return mix(bezierAt(from, a, b, u), bezierAt(a, b, to, u), u); });
}

const mix = (a: Point, b: Point, u: number) => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The line from an island to one that its agent opened: an arc from coast to coast. Of a few bends it takes the one that
 * passes over the least of the other islands (`avoid`) and stays on the map, and of those the straightest.
 */
export function tether(from: Rect, to: Rect, avoid: Rect[], map: { w: number; h: number }): Point[] {
  const aim = (r: Rect) => ({ x: r.x + r.w * 0.78, y: r.y + r.h / 2 }), a = aim(from), b = aim(to); // the board of an island is at its west end
  const inside = (r: Rect, p: Point) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
  let best: Point[] = [], least = Infinity;
  for (const bend of [0.18, -0.18, 0.4, -0.4, 0.7, -0.7, 1.1, -1.1]) {
    const c = { x: (a.x + b.x) / 2 + (b.y - a.y) * bend, y: (a.y + b.y) / 2 - (b.x - a.x) * bend };
    const all = Array.from({ length: 97 }, (_, i) => bezierAt(a, c, b, i / 96));
    const start = all.findLastIndex((p) => inside(from, p)), end = all.findIndex((p, i) => i > start && inside(to, p));
    const pts = all.slice(Math.max(0, start), end < 0 ? all.length : end + 1);
    if (pts.length < 2) continue;
    const over = pts.filter((p) => !inside({ x: 0, y: 0, w: map.w, h: map.h }, p) || avoid.some((r) => inside(r, p))).length;
    const cost = over * 4 + Math.abs(bend) * 10;
    if (cost < least) { least = cost; best = pts; }
  }
  return best.length ? best : [a, b];
}

/**
 * The way of a cable from one computer node to another that its agent opened: straight legs with round bends, out of the
 * edge of one board and into that of the other. `lane`: how many cables of the first one lie beside it. Of the ways over
 * the top, below, and between the two it takes the one that crosses the least of the other islands, then the shortest.
 */
export function cableRoute(from: Rect, to: Rect, avoid: Rect[], map: { w: number; h: number }, lane = 0): Point[] {
  const GAP = 64 + lane * 22, side = (r: Rect, n: number) => Math.min(r.y + r.h - 40, r.y + 330 + n * 44);
  const ax = from.x + from.w * 0.78 - lane * 52, bx = to.x + to.w * 0.78, A = { x: from.x + from.w, y: from.y + from.h }, B = { x: to.x + to.w, y: to.y + to.h };
  const ways: Point[][] = [], between = avoid.filter((r) => r.x < Math.max(ax, bx) && r.x + r.w > Math.min(ax, bx));
  for (const r of [from, to, ...between]) {
    const over = Math.min(from.y, to.y, r.y) - GAP, under = Math.max(A.y, B.y, r.y + r.h) + GAP;
    ways.push([{ x: ax, y: from.y }, { x: ax, y: over }, { x: bx, y: over }, { x: bx, y: to.y }]);
    ways.push([{ x: ax, y: A.y }, { x: ax, y: under }, { x: bx, y: under }, { x: bx, y: B.y }]);
  }
  for (const down of [true, false]) { // one above the other
    const y0 = down ? A.y : from.y, y1 = down ? to.y : B.y, mid = (y0 + y1) / 2;
    if (down ? y1 - y0 > 24 : y0 - y1 > 24) ways.push([{ x: ax, y: y0 }, { x: ax, y: mid }, { x: bx, y: mid }, { x: bx, y: y1 }]);
  }
  for (const right of [true, false]) { // side by side
    const x0 = right ? A.x : from.x, x1 = right ? to.x : B.x, mid = (x0 + x1) / 2, y0 = side(from, lane), y1 = side(to, 0);
    if (right ? x1 - x0 > 24 : x0 - x1 > 24) ways.push([{ x: x0, y: y0 }, { x: mid, y: y0 }, { x: mid, y: y1 }, { x: x1, y: y1 }]);
  }
  const hits = (p: Point) => p.x < 0 || p.y < 0 || p.x > map.w || p.y > map.h || [from, to, ...avoid].some((r) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h);
  let best = ways[0], least = Infinity;
  for (const way of ways) {
    let cost = 0;
    for (let i = 1; i < way.length; i++) {
      const d = distance(way[i - 1], way[i]), n = Math.ceil(d / 16);
      cost += d; for (let j = 1; j < n; j++) if (hits(mix(way[i - 1], way[i], j / n))) cost += 160;
    }
    if (cost < least) { least = cost; best = way; }
  }
  const pts = best.filter((p, i) => !i || distance(p, best[i - 1]) > 1), out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1], r = Math.min(44, distance(a, b) * 0.45, distance(b, c) * 0.45);
    const p = mix(b, a, r / distance(a, b)), q = mix(b, c, r / distance(b, c));
    for (let j = 0; j <= 8; j++) out.push(bezierAt(p, b, q, j / 8));
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Round each bend within its free corridor. The two end legs keep a straight section. */
function fillet(g: Grid, pts: Point[]): Point[] {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const ab = distance(a, b), bc = distance(b, c);
    let r = Math.min(160, ab * 0.45, bc * 0.45);
    for (; r >= 4; r /= 2) {
      const start = mix(b, a, r / ab), end = mix(b, c, r / bc);
      const arc = Array.from({ length: 11 }, (_, j) => bezierAt(start, b, end, j / 10));
      if (pathClear(g, start, arc)) { out.push(...arc); break; }
    }
    if (r < 4) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Where the fibre of a computer node leaves its board, and the coast. */
export interface Outlet { from: Point; exit: Point }
interface Run extends Outlet { sid: string; header: number; side: Side; lead: Point; to: Point }

/** The line of every country, in world order: a fibre for an island with an outlet, a ley-line for a city. */
export function dcLinks(world: LinkWorld, board = dcBoard(world),
  outlet?: (index: number, to: Point) => Outlet | undefined): DcLink[] {
  if (!board) return [];
  const runs: Run[] = [], links: DcLink[] = [];
  world.countries.forEach((c, header) => {
    const to = headerPort(board, header), { normal, side } = board.L.ports[header], out = outlet?.(header, to);
    if (out) runs.push({ sid: c.sid, header, side, ...out, lead: { x: to.x + normal.x * 94, y: to.y + normal.y * 94 }, to });
    else {
      const from = crystalOf(c);
      links.push({ sid: c.sid, header, side, from, to, pts: leyLine(from, to, normal), ley: true });
    }
  });
  if (runs.length) links.push(...fibres(world, board, runs));
  return links.sort((a, b) => a.header - b.header);
}

/** Route through the sea once per geometry change. Reserve the normal lead-ins first,
 * then run short links before long ones so the latter can go around intervening islands. */
function fibres(world: LinkWorld, board: BoardPlace, runs: Run[]): DcLink[] {
  const lots = world.countries.map(c => ({ x: c.x, y: c.y, w: c.city.w, h: c.city.h }));
  const byLength = (a: Run, b: Run) => distance(a.exit, a.lead) - distance(b.exit, b.lead);
  const order = runs.slice().sort(byLength);
  const left = Math.min(board.x, ...lots.map(b => b.x)) - SEA;
  const top = Math.min(board.y, ...lots.map(b => b.y)) - SEA;
  const width = Math.max(board.x + board.w, ...lots.map(b => b.x + b.w)) + SEA - left;
  const height = Math.max(board.y + board.h, ...lots.map(b => b.y + b.h)) + SEA - top;
  const local = (p: Point) => ({ x: p.x - left, y: p.y - top });

  let best: DcLink[] = [];
  // A crowded channel can require a finer grid and narrower separation.
  for (const cell of [12, 9, 7, 6]) {
    const cols = Math.ceil(width / cell), rows = Math.ceil(height / cell);
    const walk = new Uint8Array(cols * rows), cost = new Uint8Array(walk.length);
    const g: Grid = { cell, cols, rows, walk, cost };
    const mark = (p: Point, q: Point, pad: number, cells: Uint8Array, value: number) => {
      const x = Math.floor((Math.min(p.x, q.x) - pad) / cell), x1 = Math.floor((Math.max(p.x, q.x) + pad) / cell);
      const y = Math.floor((Math.min(p.y, q.y) - pad) / cell), y1 = Math.floor((Math.max(p.y, q.y) + pad) / cell);
      for (let j = Math.max(0, y); j <= Math.min(rows - 1, y1); j++) {
        cells.fill(value, j * cols + Math.max(0, x), j * cols + Math.min(cols, x1 + 1));
      }
    };
    // The soft margin leaves a lane for later cables between a route and the shore.
    const block = (p: Point, q: Point, pad: number) => {
      mark(p, q, pad + 3 * cell, cost, 3);
      mark(p, q, pad, walk, 0);
    };
    const reserve = (pts: Point[], pad: number) => {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], n = Math.ceil(distance(a, b) / cell);
        for (let j = 0; j <= n; j++) {
          const p = mix(a, b, j / (n || 1));
          block(p, p, pad);
        }
      }
    };
    // When a wire closes a channel, give the stranded endpoint first choice on the next pass.
    if (cell === 6) order.sort(byLength).reverse();
    const obstacles = [board, ...lots].map(b => ({
      a: local(b), b: local({ x: b.x + b.w, y: b.y + b.h }), pad: b === board ? 47 : 16,
    }));
    const prepare = (run: Run, routed: Point[][], tight = false) => {
      walk.fill(1); cost.fill(1);
      for (const box of obstacles) block(box.a, box.b, tight ? Math.max(box.pad - 10, 8) : box.pad);
      for (const other of runs) if (other !== run) {
        const pad = tight ? cell : 1.7 * cell;
        reserve([local(other.from), local(other.exit)], pad);
        reserve([local(other.lead), local(other.to)], pad);
      }
      for (const prev of routed) reserve(prev, tight ? cell : 1.25 * cell);
    };
    const promoted = new Set<number>();
    while (true) {
      const links: DcLink[] = [];
      let retry = false;
      const routed: Point[][] = [];
      for (const run of order) {
        const { sid, header, side, from, exit, lead, to } = run;
        prepare(run, routed);
        const start = local(lead), end = local(exit);
        let path = findPath(g, start, end);
        if (!pathClear(g, start, path)) {
          if (!promoted.has(header)) {
            retry = true;
            promoted.add(header);
            order.splice(order.indexOf(run), 1);
            order.unshift(run);
            break;
          }
          if (cell !== 6) break;
          // In the tightest passages reclaim the spare margin, keeping the cable
          // centre lines and all other sockets blocked.
          prepare(run, routed, true);
          path = findPath(g, start, end);
          if (!pathClear(g, start, path)) continue;
        }
        const curve = fillet(g, [local(to), start, ...path, local(from)]).reverse();
        routed.push(curve);
        const pts = curve.map(p => ({ x: p.x + left, y: p.y + top }));
        pts[0] = from; pts[pts.length - 1] = to;
        links.push({ sid, header, side, from, to, pts, ley: false });
      }
      if (routed.length === runs.length) return links;
      // Never draw a straight fallback through occupied space for an unreachable outlet.
      if (routed.length > best.length) best = links;
      if (!retry) break;
    }
  }
  return best;
}

/** Point at t (0..1) on a quadratic bezier a → ctrl → b. */
export function bezierAt(a: Point, ctrl: Point, b: Point, t: number): Point {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * ctrl.x + t * t * b.x, y: u * u * a.y + 2 * u * t * ctrl.y + t * t * b.y };
}

/** Local (country) → world coordinates. */
export const toWorld = (c: Point, p: Point): Point => ({ x: c.x + p.x, y: c.y + p.y });

// ------------------------------------------------------------------ the herald's country
/** Where polylines run between two heights: the x range of each piece. */
export function spansAt(lines: Point[][], y0: number, y1: number): [number, number][] {
  const spans: [number, number][] = [];
  for (const pts of lines) for (let i = 1; i < pts.length; i++) {
    let a = pts[i - 1], z = pts[i];
    if (a.y > z.y) [a, z] = [z, a];
    if (z.y < y0 || a.y > y1) continue;
    const dx = (z.x - a.x) / (z.y - a.y || 1);
    const p = a.x + dx * Math.max(0, y0 - a.y), q = z.x - dx * Math.max(0, z.y - y1);
    spans.push([Math.min(p, q), Math.max(p, q)]);
  }
  return spans;
}

/** An island that needs a place for its board: its land from west to east and the foot of the board on its
 * north coast. `sizes`: of the board, widest first (all world px). */
export interface BoardSite { x: number; w: number; y: number; sizes: { w: number; h: number }[] }

/**
 * Where on its north coast the board of every island stands, as near to the west end as the fibres in the sea
 * allow (`sea` = the part of the map in view when all of it is): 0 = its west end on the west end of the land,
 * 1 = east on east. A board keeps its size on the screen, so on the map it only gets smaller than this when the
 * camera comes closer: its place stays good at every zoom. No free place at all = the west end.
 */
export function pinBoards(sites: BoardSite[], fibres: Point[][], sea: { x: number; w: number }, pad = 0): number[] {
  return sites.map((s) => {
    for (const { w, h } of s.sizes) {
      const east = s.x + s.w - w;
      const lo = Math.max(Math.min(s.x, east), sea.x), hi = Math.min(Math.max(s.x, east), sea.x + sea.w - w);
      if (hi < lo) continue;
      const taken = spansAt(fibres, s.y - h - pad, s.y + pad).map(([a, z]) => [a - pad - w, z + pad]);
      const home = Math.max(lo, Math.min(hi, s.x));
      const [x] = [home, lo, hi, ...taken.flat()]
        .filter((v) => v >= lo && v <= hi && !taken.some(([a, z]) => v > a && v < z))
        .sort((a, b) => Math.abs(a - home) - Math.abs(b - home));
      if (x !== undefined) return Math.abs(s.w - w) < 1 ? 0 : (x - s.x) / (s.w - w);
    }
    return 0;
  });
}

export const FOCUS_QUIET_MS = 30 * 1000; // the auto-picked country is kept while it had news this recently

/**
 * The country the herald board / side panel show when nobody picked one: the newest session,
 * but sticky. `prev` (the last pick) is kept while it still exists and had activity in the last
 * FOCUS_QUIET_MS, so two busy sessions do not take turns on every event (each swap changed the
 * board, the panel and the camera's top margin: the world jumped up and down).
 */
export function stickyFocus(state: Pick<LabState, 'sessions'> | null | undefined, prev: string | null | undefined, now = Date.now(), quietMs = FOCUS_QUIET_MS, choice: Choice = {}): string | null {
  const ss = onMap(state, now, choice), p = ss.find((s) => s.id === prev);
  if (p && !p.ended && now - (p.lastAt || 0) <= quietMs) return prev!;
  let best: Session | null = null;
  for (const s of ss) if (!best || (s.lastAt || 0) > (best.lastAt || 0)) best = s;
  if (p && best && best.id !== prev && (best.lastAt || 0) <= (p.lastAt || 0)) return prev!;
  return best ? best.id : null;
}

// ------------------------------------------------------------------ terrain (the world map)
// Every country is a landmass around its city: the coast lies COAST_MIN..COAST_MAX px out from
// the city's land, shaped by value noise seeded with the country key (same session = same coast).
// Neighbours whose coasts meet share a border (the cell goes to the country it lies deeper in);
// a few wild islets dot the open sea. Pure + deterministic: the browser paints it, tests check it.
export const TERRAIN_CELL = 4;            // world px per terrain cell (the finest)
export const TERRAIN_CELLS_MAX = 260000;  // a bigger world uses coarser cells
export const COAST_MIN = 36, COAST_MAX = 128;
export const SEA_CELL = -1, ISLET_CELL = -2, DC_CELL = -3;

function lattice(seed: number, ix: number, iy: number): number {
  let h = (Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ seed) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
/** Smooth value noise in [0, 1] (lattice spacing 1). */
export function valueNoise(seed: number, x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = lattice(seed, ix, iy), b = lattice(seed, ix + 1, iy), c = lattice(seed, ix, iy + 1), d = lattice(seed, ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
/** Two octaves of value noise, [0, 1]. */
export const fbm = (seed: number, x: number, y: number): number => valueNoise(seed, x, y) * 0.65 + valueNoise((seed ^ 0x9e3779b9) >>> 0, x * 2.3 + 17, y * 2.3 + 5) * 0.35;

/** How far (world px) a country's land reaches past its city at world point (x, y). */
export function coastReach(seed: number, x: number, y: number): number {
  return COAST_MIN + (COAST_MAX - COAST_MIN) * Math.min(1, Math.max(0, (fbm(seed, x / 150, y / 150) - 0.2) / 0.6));
}

/**
 * The world map as a grid: owner[j * cols + i] = country index (world.countries order),
 * SEA_CELL or ISLET_CELL. Cell centres are at ((i + 0.5) * cell, (j + 0.5) * cell).
 * Returns {cell, cols, rows, owner}.
 */
export function buildTerrain(
  world: { w: number; h: number; dc?: DcSite | null; countries?: { x: number; y: number; w: number; h: number; key?: string; sid: string; city?: CityShape }[] },
  { cellMin = TERRAIN_CELL, maxCells = TERRAIN_CELLS_MAX }: { cellMin?: number; maxCells?: number } = {},
): Terrain {
  const W0 = Math.max(1, world.w), H0 = Math.max(1, world.h);
  let cell = cellMin;
  while ((W0 / cell) * (H0 / cell) > maxCells) cell *= 2;
  const cols = Math.ceil(W0 / cell), rows = Math.ceil(H0 / cell);
  const owner = new Int16Array(cols * rows).fill(SEA_CELL);
  const best = new Float32Array(cols * rows).fill(Infinity);
  (world.countries || []).forEach((c, k) => {
    const L = c.city && c.city.land ? c.city.land : { x: 0, y: 0, w: c.w, h: c.h };
    const lx = c.x + L.x, ly = c.y + L.y, lw = L.w, lh = L.h;
    const seed = hash('coast:' + (c.key || c.sid));
    const i0 = Math.max(0, Math.floor((lx - COAST_MAX) / cell)), i1 = Math.min(cols - 1, Math.floor((lx + lw + COAST_MAX) / cell));
    const j0 = Math.max(0, Math.floor((ly - COAST_MAX) / cell)), j1 = Math.min(rows - 1, Math.floor((ly + lh + COAST_MAX) / cell));
    for (let j = j0; j <= j1; j++) {
      const y = (j + 0.5) * cell;
      const dy = y < ly ? ly - y : y > ly + lh ? y - ly - lh : 0;
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * cell;
        const dx = x < lx ? lx - x : x > lx + lw ? x - lx - lw : 0;
        const d = dx || dy ? Math.hypot(dx, dy) : 0;
        if (d > COAST_MAX) continue;
        const s = d - (d ? coastReach(seed, x, y) : COAST_MAX); // < 0: on this country's land
        const n = j * cols + i;
        if (s <= 0 && s < best[n]) { best[n] = s; owner[n] = k; }
      }
    }
  });
  // the Datacenter island: its own small coast around its inner land, always inside its lot
  const dc = world.dc;
  if (dc) {
    const L = dc.land, seed = hash('coast:datacenter');
    const i0 = Math.max(0, Math.floor(dc.x / cell)), i1 = Math.min(cols - 1, Math.floor((dc.x + dc.w) / cell));
    const j0 = Math.max(0, Math.floor(dc.y / cell)), j1 = Math.min(rows - 1, Math.floor((dc.y + dc.h) / cell));
    for (let j = j0; j <= j1; j++) {
      const y = (j + 0.5) * cell;
      const dy = y < L.y ? L.y - y : y > L.y + L.h ? y - L.y - L.h : 0;
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * cell;
        const dx = x < L.x ? L.x - x : x > L.x + L.w ? x - L.x - L.w : 0;
        const d = dx || dy ? Math.hypot(dx, dy) : 0;
        const reach = 18 + (DC_INSET - 26) * Math.min(1, Math.max(0, (fbm(seed, x / 60, y / 60) - 0.2) / 0.6));
        if (d <= reach) owner[j * cols + i] = DC_CELL;
      }
    }
  }
  // wild islets in the open sea (well clear of every coast)
  const iseed = hash('islets:' + (world.countries || []).length);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const n = j * cols + i;
    if (owner[n] !== SEA_CELL) continue;
    const x = (i + 0.5) * cell, y = (j + 0.5) * cell;
    if (fbm(iseed, x / 70, y / 70) < 0.82) continue;
    let clear = !(dc && x > dc.x - 24 && x < dc.x + dc.w + 24 && y > dc.y - 24 && y < dc.y + dc.h + 24);
    if (clear) for (const c of world.countries || []) {
      if (x > c.x - 24 && x < c.x + c.w + 24 && y > c.y - 24 && y < c.y + c.h + 24) { clear = false; break; }
    }
    if (clear) owner[n] = ISLET_CELL;
  }
  return { cell, cols, rows, owner };
}

/** Owner of the terrain cell under world point (x, y) (SEA_CELL outside the map). */
export function terrainAt(t: Terrain, x: number, y: number): number {
  const i = Math.floor(x / t.cell), j = Math.floor(y / t.cell);
  if (i < 0 || j < 0 || i >= t.cols || j >= t.rows) return SEA_CELL;
  return t.owner[j * t.cols + i];
}
