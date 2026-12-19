// World of countries: one country (a city) per session, packed into one map with sea between
// them. Pure ES module (browser + Node tests): no DOM, no Node imports.
import { PHASE_COLORS } from './groups.mjs';
import { cityQuarters, citySignature, buildCity } from './city.mjs';
import { sessionRepos, REPOS_MAX } from './state.mjs';
import type { City, Point, Quarter, Rect } from './city.mjs';
import type { LabState, RepoRow, Session } from './types.mjs';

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
  repos: RepoRow[];
  homeRepo: string;
}
/** What buildWorld() needs of a city: its size and (optionally) its land. */
export interface CityShape { w: number; h: number; land?: Rect }
/** A country placed on the world map (buildWorld). */
export type WorldCountry<C = Country, K extends CityShape = City> = C & { city: K; x: number; y: number; w: number; h: number; harbour: Point };
/** buildWorld() result. */
export interface World<C = Country, K extends CityShape = City> {
  w: number;
  h: number;
  countries: WorldCountry<C, K>[];
  bySid: Record<string, WorldCountry<C, K>>;
  signature: string;
}
/** buildTerrain() result: owner[j * cols + i] = country index, SEA_CELL or ISLET_CELL. */
export interface Terrain { cell: number; cols: number; rows: number; owner: Int16Array }

export const SLEEP_MS = 10 * 60 * 1000;   // no activity this long (and nobody working) = asleep
export const SEA = 144;                     // between two cities (and around the world): their land + the sea
export const WORLD_ASPECT = 16 / 9;
export const COUNTRY_COLORS = [...PHASE_COLORS, '#ff7a45', '#3d8bff', '#e8e2c8']; // + coral, azure, parchment
export const FLAG_PATTERNS: FlagPattern[] = ['h', 'v', 'd']; // 3 bands: horizontal, vertical, diagonal
export const RUNES = ['ᚠ', 'ᚢ', 'ᚦ', 'ᚨ', 'ᚱ', 'ᚲ', 'ᚷ', 'ᚹ', 'ᚺ', 'ᚾ', 'ᛁ', 'ᛃ', 'ᛇ', 'ᛈ', 'ᛉ', 'ᛊ', 'ᛏ', 'ᛒ', 'ᛖ', 'ᛗ', 'ᛚ', 'ᛜ', 'ᛞ', 'ᛟ'];
const FLAG_DARK = '#0b1020';

export function hash(str: unknown): number {
  let h = 2166136261;
  for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Asleep: ended or quiet for SLEEP_MS, and no agent is working. */
export function isSleeping(s: Pick<Session, 'agents' | 'ended' | 'lastAt'> | null | undefined, now = Date.now()): boolean {
  if (!s) return true;
  const working = Object.values(s.agents || {}).some((a) => a.status === 'working' || a.status === 'waiting');
  if (working) return false;
  return !!s.ended || now - (s.lastAt || 0) > SLEEP_MS;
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
export function countries(state: Pick<LabState, 'sessions'> | null | undefined, now = Date.now()): Country[] {
  const list = Object.values<Session>((state && state.sessions) || {}).sort((a, b) => (a.startedAt - b.startedAt) || (a.id < b.id ? -1 : 1));
  const out: Country[] = [];
  for (const s of list) {
    const key = (s.country && s.country.key) || s.id;
    const name = (s.country && s.country.name) || shortName(s.label) || s.id.slice(0, 8);
    const near = out.slice(-2).map((c) => c.color);
    let ci = hash(key) % COUNTRY_COLORS.length;
    for (let t = 0; t < COUNTRY_COLORS.length && near.includes(COUNTRY_COLORS[ci]); t++) ci = (ci + 1) % COUNTRY_COLORS.length;
    const color = COUNTRY_COLORS[ci];
    out.push({
      sid: s.id, key, name, color, flag: flagFor(key, color),
      sleeping: isSleeping(s, now),
      quarters: cityQuarters(s),
      repos: sessionRepos(s, REPOS_MAX, 'first').list,
      homeRepo: s.homeRepo || '',
    });
  }
  return out;
}

function shortName(label: string | null | undefined): string {
  const s = String(label || '').trim();
  return s.length > 32 ? s.slice(0, 31) + '…' : s;
}

/** Rebuild signature: the world is rebuilt only when a country's city layout or its repo list changes. */
export function worldSignature(list: Pick<Country, 'sid' | 'quarters' | 'repos'>[] | null | undefined): string {
  return (list || []).map((c) => c.sid + '#' + citySignature(c.quarters) + '#' + (c.repos || []).map((r) => r.key + '=' + (r.name || '') + '·' + (r.branch || '') + (r.home ? '^' : '')).join(',')).join('||');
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
 * shelf-packed toward 16:9 with SEA between coasts. Each country keeps its own local city
 * (walk grid, A*) plus an offset {x, y} and a harbour (world coords, middle of its south coast).
 * Returns {w, h, countries: [...{city, x, y, w, h, harbour}], bySid, signature}.
 */
export function buildWorld<C extends Pick<Country, 'sid' | 'quarters' | 'repos'> = Country, K extends CityShape = City>(
  list: C[] | null | undefined,
  { build = ((c: C) => buildCity(c.quarters, { repos: c.repos, seed: (c as { key?: string }).key || c.sid })) as unknown as (c: C) => K, sea = SEA, aspect = WORLD_ASPECT }: { build?: (c: C) => K; sea?: number; aspect?: number } = {},
): World<C, K> {
  const cs = (list || []).map((c) => ({ ...c, city: build(c) }) as WorldCountry<C, K>);
  const packed = shelfPack(cs.map((c) => ({ w: c.city.w, h: c.city.h })), { sea, aspect });
  const bySid: Record<string, WorldCountry<C, K>> = {};
  cs.forEach((c, i) => {
    c.x = packed.pos[i].x; c.y = packed.pos[i].y; c.w = c.city.w; c.h = c.city.h;
    const land = c.city.land || { x: 0, y: 0, w: c.w, h: c.h };
    c.harbour = { x: c.x + land.x + land.w / 2, y: c.y + land.y + land.h };
    bySid[c.sid] = c;
  });
  return { w: packed.w, h: packed.h, countries: cs, bySid, signature: worldSignature(list) };
}

/** Local (country) → world coordinates. */
export const toWorld = (c: Point, p: Point): Point => ({ x: c.x + p.x, y: c.y + p.y });

// ------------------------------------------------------------------ the herald's country
export const FOCUS_QUIET_MS = 30 * 1000; // the auto-picked country is kept while it had news this recently

/**
 * The country the herald board / side panel show when nobody picked one: the newest session,
 * but sticky. `prev` (the last pick) is kept while it still exists and had activity in the last
 * FOCUS_QUIET_MS, so two busy sessions do not take turns on every event (each swap changed the
 * board, the panel and the camera's top margin: the world jumped up and down).
 */
export function stickyFocus(state: Pick<LabState, 'sessions'> | null | undefined, prev: string | null | undefined, now = Date.now(), quietMs = FOCUS_QUIET_MS): string | null {
  const ss: Record<string, Session> = (state && state.sessions) || {};
  const p = prev && ss[prev];
  if (p && !p.ended && now - (p.lastAt || 0) <= quietMs) return prev!;
  let best: Session | null = null;
  for (const s of Object.values(ss)) if (!best || (s.lastAt || 0) > (best.lastAt || 0)) best = s;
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
export const SEA_CELL = -1, ISLET_CELL = -2;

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
  world: { w: number; h: number; countries?: { x: number; y: number; w: number; h: number; key?: string; sid: string; city?: CityShape }[] },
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
  // wild islets in the open sea (well clear of every coast)
  const iseed = hash('islets:' + (world.countries || []).length);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const n = j * cols + i;
    if (owner[n] !== SEA_CELL) continue;
    const x = (i + 0.5) * cell, y = (j + 0.5) * cell;
    if (fbm(iseed, x / 70, y / 70) < 0.82) continue;
    let clear = true;
    for (const c of world.countries || []) {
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
