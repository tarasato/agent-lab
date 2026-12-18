// World of countries: one country (a city) per session, packed into one map with sea between
// them. Pure ES module (browser + Node tests): no DOM, no Node imports.
import { PHASE_COLORS } from './groups.mjs';
import { cityQuarters, citySignature, buildCity } from './city.mjs';
import { sessionRepos, REPOS_MAX } from './state.mjs';

export const SLEEP_MS = 10 * 60 * 1000;   // no activity this long (and nobody working) = asleep
export const SEA = 96;                      // sea between coasts (and around the world)
export const WORLD_ASPECT = 16 / 9;
export const COUNTRY_COLORS = [...PHASE_COLORS, '#ff7a45', '#3d8bff', '#e8e2c8']; // + coral, azure, parchment
export const FLAG_PATTERNS = ['h', 'v', 'd']; // 3 bands: horizontal, vertical, diagonal
export const RUNES = ['ᚠ', 'ᚢ', 'ᚦ', 'ᚨ', 'ᚱ', 'ᚲ', 'ᚷ', 'ᚹ', 'ᚺ', 'ᚾ', 'ᛁ', 'ᛃ', 'ᛇ', 'ᛈ', 'ᛉ', 'ᛊ', 'ᛏ', 'ᛒ', 'ᛖ', 'ᛗ', 'ᛚ', 'ᛜ', 'ᛞ', 'ᛟ'];
const FLAG_DARK = '#0b1020';

export function hash(str) {
  let h = 2166136261;
  for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Asleep: ended or quiet for SLEEP_MS, and no agent is working. */
export function isSleeping(s, now = Date.now()) {
  if (!s) return true;
  const working = Object.values(s.agents || {}).some((a) => a.status === 'working' || a.status === 'waiting');
  if (working) return false;
  return !!s.ended || now - (s.lastAt || 0) > SLEEP_MS;
}

/** Flag from the country key: 3-band pattern, band colours, rune glyph. */
export function flagFor(key, color) {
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
export function countries(state, now = Date.now()) {
  const list = Object.values((state && state.sessions) || {}).sort((a, b) => (a.startedAt - b.startedAt) || (a.id < b.id ? -1 : 1));
  const out = [];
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

function shortName(label) {
  const s = String(label || '').trim();
  return s.length > 32 ? s.slice(0, 31) + '…' : s;
}

/** Rebuild signature: the world is rebuilt only when a country's city layout or its repo list changes. */
export function worldSignature(list) {
  return (list || []).map((c) => c.sid + '#' + citySignature(c.quarters) + '#' + (c.repos || []).map((r) => r.key + '=' + (r.name || '') + '·' + (r.branch || '') + (r.home ? '^' : '')).join(',')).join('||');
}

/**
 * Shelf-pack rectangles [{w, h}] (in order) into rows, choosing the row width whose total
 * (with `sea` between and around them) is closest to `aspect`. Rows are centred.
 * Returns {w, h, pos: [{x, y}]}.
 */
export function shelfPack(sizes, { sea = SEA, aspect = WORLD_ASPECT } = {}) {
  if (!sizes.length) return { w: 2 * sea, h: 2 * sea, pos: [] };
  const widest = Math.max(...sizes.map((s) => s.w));
  const total = sizes.reduce((a, s) => a + s.w + sea, -sea);
  // candidate row widths: every prefix width of the list (each row break) between widest and total
  const cands = new Set([widest, total]);
  for (let i = 0; i < sizes.length; i++) {
    let acc = -sea;
    for (let j = i; j < sizes.length; j++) { acc += sizes[j].w + sea; if (acc >= widest) cands.add(acc); }
  }
  let best = null;
  for (const maxW of cands) {
    const rows = [];
    let row = null;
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
  const pos = new Array(sizes.length);
  let y = sea;
  for (const r of best.rows) {
    let x = sea + Math.round((best.W - 2 * sea - r.w) / 2);
    for (const i of r.items) { pos[i] = { x, y: y + Math.round((r.h - sizes[i].h) / 2) }; x += sizes[i].w + sea; }
    y += r.h + sea;
  }
  return { w: best.W, h: best.H, pos };
}

/**
 * Lay out the world: one city per country (`build(country)`, default buildCity(quarters, {repos})),
 * shelf-packed toward 16:9 with SEA between coasts. Each country keeps its own local city
 * (walk grid, A*) plus an offset {x, y} and a harbour (world coords, middle of its south coast).
 * Returns {w, h, countries: [...{city, x, y, w, h, harbour}], bySid, signature}.
 */
export function buildWorld(list, { build = (c) => buildCity(c.quarters, { repos: c.repos }), sea = SEA, aspect = WORLD_ASPECT } = {}) {
  const cs = (list || []).map((c) => ({ ...c, city: build(c) }));
  const packed = shelfPack(cs.map((c) => ({ w: c.city.w, h: c.city.h })), { sea, aspect });
  const bySid = {};
  cs.forEach((c, i) => {
    c.x = packed.pos[i].x; c.y = packed.pos[i].y; c.w = c.city.w; c.h = c.city.h;
    const land = c.city.land || { x: 0, y: 0, w: c.w, h: c.h };
    c.harbour = { x: c.x + land.x + land.w / 2, y: c.y + land.y + land.h };
    bySid[c.sid] = c;
  });
  return { w: packed.w, h: packed.h, countries: cs, bySid, signature: worldSignature(list) };
}

/** Local (country) → world coordinates. */
export const toWorld = (c, p) => ({ x: c.x + p.x, y: c.y + p.y });
