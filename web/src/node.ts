// Physical sockets are permanent addresses. Fill holes before extending a rack and never
// compact surviving chips, even across detail thresholds or a reordered snapshot.
import { isWorkflow, runsFor, splitRuns } from '/lib/runs.mjs';
import type { Run, Phase, Worker } from '/lib/runs.mjs';
import type { Agent, Session } from '/lib/types.mjs';
import type { City, Point, Rect } from '/lib/city.mjs';
import { hash } from '/lib/world.mjs';

export type Style = 'city' | 'node';
export type Policy = Style | 'mixed';
export function islandStyle(sid: string, policy: Policy, override?: Style): Style {
  if (policy !== 'mixed') return policy;
  return override || (hash('node:' + sid) % 101 >= 51 ? 'node' : 'city');
}

export const LIMIT = 64, TRAVEL = 900;
export const stations = ['microscope', 'computer', 'flask', 'centrifuge', 'antenna', 'tube', 'rocket', 'console', 'summon', 'talk'] as const;
export type Station = typeof stations[number];
export const centre = (b: Rect) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const box = (x: number, y: number, w: number, h: number): Rect => ({ x: x - w / 2, y: y - h / 2, w, h });
export const main = box(500, 210, 218, 162);
export const blocks = stations.map((id, i) => ({ id, ...box(i % 2 ? 856 : 144, 94 + Math.floor(i / 2) * 70, 152, 52) }));
export const port = box(500, 40, 64, 36);
/** Use the edge facing the header so the fibre never crosses its own packages. */
export function socket(wc: Rect, to: Point): Rect {
  if (to.x < wc.x || to.x > wc.x + wc.w) return box(to.x < wc.x ? 34 : 966, 234, 36, 54);
  return to.y < wc.y ? port : box(500, wc.h - 32, 54, 32);
}
const slots = [2, 4, 6, 11, 13, 15];
for (let row = 0; row < 3; row++) for (let col = 1; col <= 7; col++) {
  const i = row * 9 + col;
  if (!slots.includes(i)) slots.push(i);
}
for (let i = 0; i < 63; i++) if (!slots.includes(i)) slots.push(i);
slots.push(67);

export interface Chip { agent: Agent; slot: number; address: number; box: Rect; born: number; end: number; parent: string }
export interface JobChip { worker: Worker; box: Rect; path: Point[] }
export interface PhaseBlock { phase: Phase; box: Rect; chips: JobChip[]; input: Point[] }
export interface Expansion { run: Run; box: Rect; title: Rect; blocks: PhaseBlock[] }

/** One horizontal bus per run. The left trunk passes outside every daughterboard. */
export function expansions(runs: Run[], top: number) {
  const list: Expansion[] = [];
  let width = 1000;
  for (const run of runs) {
    const pitch = Math.max(216, Math.floor(872 / run.phases.length));
    const w = pitch * run.phases.length + 32;
    width = Math.max(width, w + 96);
    const y = top + 16, bus = y + 60;
    const blocks = run.phases.map((phase, i) => {
      const x = 80 + pitch * i, cx = x + pitch / 2;
      const r = box(cx, bus + 51, pitch - 28, 76);
      const input = [{ x: 500, y: 291 }, { x: 500, y: 334 }, { x: 456, y: 378 }, { x: 252, y: 378 }, { x: 252, y: 410 }, { x: 46, y: 410 },
        { x: 46, y: bus }, { x: cx, y: bus }, { x: cx, y: r.y }];
      const cols = Math.floor((pitch - 12) / 66), step = (pitch - 12) / cols;
      const chips = phase.agents.map((worker, j) => {
        const row = Math.floor(j / cols), n = Math.min(cols, phase.count - row * cols);
        const px = cx + (j % cols - (n - 1) / 2) * step, py = bus + 122 + row * 44;
        const path = [{ x: r.x, y: r.y + 54 }, { x: x + 3, y: r.y + 54 }, { x: x + 3, y: py - 21 },
          { x: px, y: py - 21 }, { x: px, y: py - 13 }];
        return { worker, box: box(px, py, 54, 26), path };
      });
      return { phase, box: r, chips, input };
    });
    const bottom = Math.max(bus + 110, ...blocks.map(b => b.chips.at(-1)?.box.y ?? 0)) + 54;
    list.push({ run, box: { x: 64, y, w, h: bottom - y }, title: { x: 76, y: y + 5, w: w - 24, h: 42 }, blocks });
    top = bottom;
  }
  return { list, width, height: top + (runs.length ? 66 : 0) };
}

export interface NodeBoard {
  expansions: Expansion[]; jobs: Map<string, JobChip>; width: number; baseHeight: number;
  socket: Rect; chips: Map<string, Chip>; more: Agent[]; overflow: Rect; height: number; signature: string;
  names: Record<string, string>; next: number;
}
export function newBoard(): NodeBoard {
  return { expansions: [], jobs: new Map(), width: 1000, baseHeight: 452, socket: port, chips: new Map(), more: [], overflow: box(788, 988, 88, 44), height: 450, signature: '', names: {}, next: Infinity };
}

/** Only agents seen alive get a return trip. Live agents always outrank departing ones. */
export function populate(b: NodeBoard, s: Session, now: number, runs = splitRuns(runsFor(s), now).visible) {
  const agents = Object.values(s.agents);
  const live = agents.filter(a => a.kind !== 'head' && !isWorkflow(a) && a.status !== 'done').sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  const occupied = new Set<number>();
  const next = new Map<string, Chip>();
  let spare = LIMIT - live.length;
  b.next = Infinity;
  for (const [id, chip] of b.chips) {
    const a = s.agents[id];
    if (a && isWorkflow(a)) continue;
    // A stop and a spawn can arrive in the same snapshot. Reserve room for the
    // return pulse when possible, without ever displacing a live agent.
    if (!a || a.status === 'done') {
      const end = chip.end || now;
      if (chip.slot < 0 || spare <= 0 || now >= end + TRAVEL + 350) continue;
      spare--;
      next.set(id, { ...chip, agent: a || chip.agent, end });
      b.next = Math.min(b.next, end + TRAVEL + 350);
    }
    occupied.add(chip.slot);
  }
  b.more = [];
  let free = 0;
  for (const a of [s.agents.main, ...live]) {
    if (!a) continue;
    const prev = b.chips.get(a.id);
    while (occupied.has(free)) free++;
    const slot = a.kind === 'head' ? -1 : prev?.slot ?? free++;
    if (slot >= LIMIT) { b.more.push(a); continue; }
    occupied.add(slot);
    const spawn = a.parentToolUseId && s.spawns?.[a.parentToolUseId];
    const parent = a.parentId || (spawn && spawn.parent) || prev?.parent || 'main';
    const born = prev && !prev.end ? prev.born : b.signature || now - a.startedAt < 20000 ? now : -Infinity;
    next.set(a.id, { agent: a, slot, address: slot < 0 ? 0 : Math.min(LIMIT, slots[slot] + 1), box: main, born, end: 0, parent });
  }
  b.chips = next;
  const subs = [...next.values()].filter(c => c.slot >= 0);
  const count = subs.length, dense = count > 20;
  let row = -1;
  for (const c of subs) {
    const i = slots[c.slot], r = Math.floor(i / 9), col = i % 9;
    row = Math.max(row, r);
    // A rack that thins out may have adjacent survivors. Keep both at their sockets.
    const wide = count <= 6 && col > 0 && col < 8 && !subs.some(o => o !== c && Math.abs(slots[o.slot] - i) === 1);
    c.box = box(116 + col * 96, 456 + r * 76, wide ? 164 : dense ? 70 : 82, count <= 6 ? 50 : dense ? 38 : 44);
  }
  b.baseHeight = row < 0 ? 452 : 532 + row * 76;
  const rack = expansions(runs, b.baseHeight);
  b.expansions = rack.list; b.height = rack.height; b.width = rack.width;
  b.jobs.clear();
  for (const e of rack.list) for (const p of e.blocks) for (const c of p.chips) b.jobs.set(c.worker.id, c);
  b.signature = b.height + '/' + subs.map(c => [c.slot, c.box.w, c.box.h].join('.')).sort().join(',') + (b.more.length ? '+' : '')
    + JSON.stringify(rack.list.map(e => e.blocks.map(p => p.chips.length)));
}

/** A land parcel for the existing packer, coast, camera and minimap. No walk grid or streets. */
export function parcel(b: NodeBoard, sid: string): City {
  const w = b.width, h = b.height, land = { x: 32, y: 32, w: w - 64, h: h - 64 };
  const door = centre(port);
  const gate = { ...port, id: 'uplink', stations: [], body: port, door };
  return { w, h, land, core: land, seed: hash('mask:' + sid), buildings: [], repoBlocks: [], repoById: {}, byId: {},
    quarters: [], houses: {}, parks: [], plaza: port, landmarks: [], amenities: [], roads: [], river: null,
    bridges: [], roundabouts: [], lots: [], fields: [], pad: port, harbour: door, gate, portal: door,
    grid: { cell: 1, cols: 0, rows: 0, walk: new Uint8Array(0) } };
}

export function activeStation(a: Agent, station: string): Station | null {
  if (a.status !== 'working' || station === 'coffee' || station === 'waiting') return null;
  return stations.find(id => id === station) || 'console';
}

// The run from each package to its row bus is private, the side trunks are shared.
// The horizontal part sits in the gutter above a row, clear of pins and labels.
export function branch(r: Rect, right: boolean): Point[] {
  const p = centre(r), x = right ? 954 : 46, y = p.y - 38;
  return [{ x: p.x, y: r.y }, { x: p.x, y: y + 6 }, { x: p.x + Math.sign(x - p.x) * 6, y }, { x, y }, { x, y: 410 }, { x: right ? 748 : 252, y: 410 }];
}
export function trunk(block: Rect): Point[] {
  const p = centre(block), sign = p.x > 500 ? 1 : -1;
  const bend = Math.min(Math.abs(p.y - 210), 108);
  const start = 210 + Math.sign(p.y - 210) * Math.min(54, Math.abs(p.y - 210) * 0.4);
  const end = { x: p.x - sign * block.w / 2, y: p.y };
  return [{ x: 500 + sign * main.w / 2, y: start }, { x: 500 + sign * 126, y: start },
    { x: 500 + sign * (126 + bend), y: p.y }, end];
}
export function toStation(r: Rect, block: Rect): Point[] {
  if (r === main) return trunk(block);
  const p = centre(block), right = p.x > 500;
  const path = branch(r, right), x = right ? 748 : 252;
  return [...path, { x, y: p.y + 12 }, { x: x + (right ? 12 : -12), y: p.y }, { x: p.x + (right ? -1 : 1) * block.w / 2, y: p.y }];
}
export function between(a: Rect, b: Rect): Point[] {
  const right = centre(a).x + centre(b).x > 1000;
  const leg = (r: Rect) => r === main ? [{ x: 500, y: main.y + main.h }, { x: 500, y: 334 },
    { x: right ? 544 : 456, y: 378 }, { x: right ? 748 : 252, y: 378 }] : branch(r, right);
  const from = leg(a), to = leg(b);
  if (a !== main && b !== main) {
    // Siblings meet on the nearest common bus, never doubling back through the controller.
    const n = from[2].y === to[2].y ? 3 : 4;
    return [...from.slice(0, n), ...to.slice(0, n).reverse()];
  }
  return [...from, ...to.reverse()];
}
