// Physical sockets are permanent addresses. Fill holes before extending a rack and never
// compact surviving chips, even across detail thresholds or a reordered snapshot.
import { isWorkflow, jobsFor, runsFor, splitRuns, RUN_KEEP_MS } from '/lib/runs.mjs';
import type { Run, Phase, Worker } from '/lib/runs.mjs';
import type { Agent, BackgroundJob, Link, Session } from '/lib/types.mjs';
import type { City, Point, Rect } from '/lib/city.mjs';
import { hash } from '/lib/world.mjs';
import type { DcLink } from '/lib/world.mjs';
import { callSign, message, type Stroke } from './morse.js';

export type Style = 'city' | 'node';
export type Policy = Style | 'mixed';
export function islandStyle(sid: string, policy: Policy, override?: Style): Style {
  if (policy !== 'mixed') return policy;
  return override || (hash('node:' + sid) % 101 >= 51 ? 'node' : 'city');
}

export const LIMIT = 64, TRAVEL = 900;
/** How long a trace blinks after something was sent along it. */
export const BURST = 1060;
/** When a blinking trace is lit, ms from its start: uneven, like the light of a network port. Its beeps keep the same time. */
export const FLASHES: [on: number, off: number][] = [[0, 130], [240, 400], [510, 640], [750, 950]];
/** A line that carries the calls of many agents rests in between, so that it stays lit most of the time. */
export const REST = 2500;
export const stations = ['microscope', 'computer', 'flask', 'centrifuge', 'antenna', 'tube', 'rocket', 'console', 'summon', 'talk'] as const;
export type Station = typeof stations[number];
export const centre = (b: Rect) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const box = (x: number, y: number, w: number, h: number): Rect => ({ x: x - w / 2, y: y - h / 2, w, h });
export const main = box(500, 210, 218, 162);
export const blocks = stations.map((id, i) => ({ id, ...box(i % 2 ? 856 : 144, 94 + Math.floor(i / 2) * 70, 152, 52) }));
export const port = box(500, 40, 64, 36);
/** Use the edge facing the Datacenter so the fibre never crosses its own packages. */
export function socket(wc: Rect, to: Point): Rect {
  if (to.x < wc.x || to.x > wc.x + wc.w) return box(to.x < wc.x ? 34 : 966, 234, 36, 54);
  return to.y < wc.y ? port : box(440, wc.h - 32, 54, 32);
}

/** Where the `n`th cable to another node is plugged into the top of the chip: beside the fibre, which is in the middle. */
export const chipSocket = (n: number): Point => ({ x: main.x + main.w / 2 + [46, -46, 82, -82][n % 4], y: main.y });

/** How long the plugs of a cable blink after a word went through it: three bursts. */
export const TALK_MS = 3 * BURST;
/**
 * The last word between a session and one that its agent opened: `back` = to the first. An order comes in as a prompt of the
 * second, and the end of its turn is the answer (a command in the terminal leaves no message); messages count as well.
 */
export function lastWord(from: string, to: string, sessions: Record<string, Session>, links: Link[] = []): { at: number; back: boolean } {
  const s = sessions[to], main = s?.agents.main, order = s?.mail?.at || 0;
  let word = { at: order, back: false };
  if (order && main?.status === 'idle' && main.since > order) word = { at: main.since, back: true };
  for (const l of links) {
    const back = l.from.sid === to && l.to.sid === from;
    if (l.at > word.at && (back || (l.from.sid === from && l.to.sid === to))) word = { at: l.at, back };
  }
  return word;
}

// A channel below the last station, above the first row of pins.
const workflowY = 416, firstRow = 488;

/** Connector to controller, in board coordinates: always into the middle of the top of the chip. From the side or from
 * below it runs up the margin and along the upper edge. The left margin stays clear even when a daughterboard extends
 * well beyond the right edge of the controller. */
export function fibreLane(socket: Rect): Point[] {
  const plug = centre(socket), chip = { x: main.x + main.w / 2, y: main.y };
  if (plug.x === chip.x) return [plug, chip];
  const mirror = plug.x > chip.x, point = (x: number, y: number) => ({ x: mirror ? 1000 - x : x, y });
  const over = [point(74, 36), point(480, 36), point(500, 56), chip];
  if (socket.h > socket.w) return [plug, point(44, 224), point(44, 66), ...over];
  return [plug, { x: plug.x - 6, y: plug.y - 6 }, { x: 66, y: plug.y - 6 }, { x: 34, y: plug.y - 38 }, { x: 34, y: 76 }, ...over];
}

/** Start the sea route clear of the parcel, perpendicular to the island socket. */
export function nodeOutlet(wc: Rect, socket: Rect) {
  const p = centre(socket), from = { x: wc.x + p.x, y: wc.y + p.y };
  const exit = socket.h > socket.w
    ? { x: p.x < 500 ? wc.x - 54 : wc.x + wc.w + 54, y: from.y }
    : { x: from.x, y: p.y < main.y ? wc.y - 54 : wc.y + wc.h + 54 };
  return { from, exit };
}

/** A common distance scale from the main chip, or from the mast of a city, to the port on the Datacenter. */
export function linePath(socket: Rect | null, link: DcLink) {
  const lane = socket ? fibreLane(socket) : [link.from], plug = lane[0];
  const pts = lane.reverse().map(p => ({ x: link.from.x + (p.x - plug.x), y: link.from.y + (p.y - plug.y) }));
  pts.push(...link.pts.slice(1));
  return { ...measured(pts), connector: lengthOf(pts.slice(0, lane.length)) };
}
const lengthOf = (pts: Point[]) => pts.reduce((n, p, i) => n + (i ? Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);
/** A line with its length, and the point `distance` along it. */
export function measured(pts: Point[]) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const length = cum[cum.length - 1];
  function at(distance: number) {
    let i = 1;
    while (i < pts.length - 1 && cum[i] < distance) i++;
    const a = pts[i - 1], b = pts[i];
    const u = Math.max(0, Math.min(1, (distance - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  }
  return { pts, length, at };
}
export type LinePath = ReturnType<typeof linePath>;

const slots = [2, 4, 6, 11, 13, 15];
for (let row = 0; row < 3; row++) for (let col = 1; col <= 7; col++) {
  const i = row * 9 + col;
  if (!slots.includes(i)) slots.push(i);
}
for (let i = 0; i < 63; i++) if (!slots.includes(i)) slots.push(i);
slots.push(67);

/** `beat`: when it last called a tool or changed its state. `lane`: the station it works at, or last did. */
export interface Chip { agent: Agent; slot: number; box: Rect; born: number; end: number; parent: string; beat: number; lane: Station | null }
export interface JobChip { worker: Worker; box: Rect; path: Point[]; beat: number }
/** `input`: from the name plate of the run. `next`: from this step to the one after it. `sent`: when its line
 * last blinked for a call of one of its agents. */
export interface PhaseBlock { phase: Phase; box: Rect; chips: JobChip[]; input: Point[]; next: Point[] | null; beat: number; sent: number }
/** `feed`: from the controller to the name plate. */
export interface Expansion { run: Run; box: Rect; title: Rect; feed: Point[]; blocks: PhaseBlock[]; beat: number; sent: number }
/** A place for a background job. `beat`: when that job started or ended. */
export interface Slot { job: BackgroundJob | null; box: Rect; beat: number }
/** The board for background jobs. `more`: how many run without a place. */
export interface Bay { jobs: BackgroundJob[]; slots: Slot[]; more: number; box: Rect; title: Rect; feed: Point[] }

const STEP_H = 118, BEND = 12;
// An agent of a run gets a chip with room for its whole name (NAME_MAX letters at most), well below its step.
const JOB_H = 36, JOB_ROW = 54, GUTTER = 20, RAIL = 40, DROP = 60;
/** Agents side by side under a step: one below the other up to eight, then a block about as wide as it is high. */
const columns = (n: number) => Math.max(1, Math.round(Math.sqrt(n / 4)));
/** A wire of upright and level legs, with its corners cut. */
function bent(pts: Point[], cut: number) {
  const p = pts.filter((q, i) => !i || q.x !== pts[i - 1].x || q.y !== pts[i - 1].y);
  return p.flatMap((q, i) => {
    const a = p[i - 1], z = p[i + 1];
    if (!a || !z) return [q];
    if ((a.x === q.x) === (q.x === z.x)) return [];
    const to = (o: Point) => { const d = Math.hypot(o.x - q.x, o.y - q.y), u = Math.min(cut, d / 2) / d; return { x: q.x + (o.x - q.x) * u, y: q.y + (o.y - q.y) * u }; };
    return [to(a), to(z)];
  });
}
/** From the controller to a board at `y`: straight down when nothing is in between, else down the left side. */
function feedTo(y: number, clear: boolean): Point[] {
  const start = { x: 500, y: main.y + main.h };
  return clear ? [start, { x: 500, y: y + 7 }]
    : [start, { x: 500, y: 328 }, { x: 412, y: workflowY }, { x: 76, y: workflowY }, { x: 52, y: workflowY + 24 },
      { x: 52, y: y + 14 }, { x: 64, y: y + 26 }, { x: 74, y: y + 26 }];
}
/** One board per run, laid out as a tree: the name plate, a stem down its middle, a branch per step and
 * the agents of each step below it. `clear`: no sub-agent chips between the controller and the boards, so
 * the first one plugs in straight from above. The others get their feed down the left side. */
export function expansions(runs: Run[], top: number, clear = false) {
  const list: Expansion[] = [];
  let width = 1000;
  for (const run of runs) {
    const even = Math.max(210, Math.floor(840 / run.phases.length));
    const wide = run.phases.map(p => Math.max(even, columns(p.count) * 168 + 28));
    const w = wide.reduce((a, b) => a + b) + 32, mid = 64 + w / 2;
    width = Math.max(width, w + 96);
    const y = top + 16, bus = y + 84, head = bus + 42, foot = head + STEP_H, split = foot + DROP / 2;
    const at = wide.map((p, i) => 80 + p / 2 + wide.slice(0, i).reduce((a, b) => a + b, 0));
    /** Up to the bus, along it and down to a step. */
    const over = (from: number, to: number, y0: number) => {
      if (Math.abs(to - from) < 2 * BEND) from = to;
      return bent([{ x: from, y: y0 }, { x: from, y: bus }, { x: to, y: bus }, { x: to, y: head }], BEND);
    };
    const blocks = run.phases.map((phase, i): PhaseBlock => {
      const cx = at[i], room = wide[i] - 28, n = phase.count;
      const cols = Math.min(n, Math.max(columns(n), Math.floor((room + GUTTER) / (170 + GUTTER))));
      // One row hangs below its step. With more rows a wire runs down between two columns and branches to
      // the left and to the right. A column without a neighbour has its wire on the left, one that stands
      // alone has it at the edge of the card.
      const rows = n > cols;
      const gaps: number[] = Array.from({ length: cols }, (_, c) => rows && cols === 1 ? RAIL / 2 : rows && (c % 2 || c === cols - 1) ? RAIL : c && GUTTER);
      const before = (c: number) => gaps.slice(0, c + 1).reduce((a, b) => a + b, 0), w = Math.min(230, (room - before(cols)) / cols);
      const left = (c: number) => cx - (before(cols) + cols * w) / 2 + before(c) + c * w;
      const chips = phase.agents.map((worker, j) => {
        const c = j % cols, r = { x: left(c), y: foot + DROP + Math.floor(j / cols) * JOB_ROW, w, h: JOB_H };
        const p = centre(r), down = rows ? left((c | 1) < cols ? c | 1 : c) - RAIL / 2 : p.x;
        const path = bent([{ x: cx, y: foot }, { x: cx, y: split }, { x: down, y: split },
          ...(rows ? [{ x: down, y: p.y }, { x: down < r.x ? r.x : r.x + w, y: p.y }] : [{ x: down, y: r.y }])], 6);
        return { worker, box: r, path, beat: -Infinity };
      });
      return { phase, box: { x: cx - room / 2, y: head, w: room, h: STEP_H }, chips, input: over(mid, cx, y + 46),
        next: i + 1 < run.phases.length ? over(cx, at[i + 1], head) : null, beat: -Infinity, sent: -Infinity };
    });
    const bottom = Math.max(foot, ...blocks.map(b => b.chips.length ? b.chips.at(-1)!.box.y + JOB_H : 0)) + 28;
    list.push({ run, box: { x: 64, y, w, h: bottom - y }, title: { x: 76, y: y + 5, w: w - 24, h: 42 },
      feed: feedTo(y, clear && !list.length), blocks, beat: -Infinity, sent: -Infinity });
    top = bottom;
  }
  return { list, width, bottom: top };
}

/** Places of the bay: this many for what ran lately, up to twice as many when all of them run. */
const SEATS = 4, SPENT = 60_000, FRESH = 20_000;
/** A job keeps its place when it is over, until a new one needs it. That one takes a free place, or that of
 * the job that ended first: at once when all places are taken, else after a minute. `opened`: nobody saw
 * yet what ended before. */
export function seat(old: (BackgroundJob | null)[], jobs: BackgroundJob[], now: number, opened: boolean) {
  const seats = old.map(was => jobs.find(j => j.id === was?.id) || null);
  let more = 0;
  for (const job of jobs) {
    if (seats.includes(job) || (job.endedAt !== null && !opened && now - job.endedAt > FRESH)) continue;
    const spent = seats.filter(j => j?.endedAt != null && j.endedAt < (job.endedAt ?? Infinity)).sort((p, q) => p!.endedAt! - q!.endedAt!)[0];
    if (seats.includes(null)) seats[seats.indexOf(null)] = job;
    else if (spent && (seats.length >= SEATS || now - spent.endedAt! > SPENT)) seats[seats.indexOf(spent)] = job;
    else if (seats.length < (job.endedAt === null ? 2 * SEATS : SEATS)) seats.push(job);
    else if (job.endedAt === null) more++;
  }
  while (seats.length > 1 && !seats.at(-1)) seats.pop();
  return { jobs, seats: seats.length ? seats : [null], more };
}
/** The last board of a node: one card alone has all of its width, more of them stand in two columns. */
function bay({ jobs, seats, more }: ReturnType<typeof seat>, top: number, clear: boolean): Bay {
  const y = top + 16, cols = Math.min(2, seats.length), w = (848 - 16 * (cols - 1)) / cols, h = 80, row = h + 14;
  return { jobs, more, title: { x: 76, y: y + 5, w: 848, h: 42 }, feed: feedTo(y, clear),
    box: { x: 64, y, w: 872, h: 60 + Math.ceil(seats.length / cols) * row + 4 },
    slots: seats.map((job, i) => ({ job, box: { x: 76 + (i % cols) * (w + 16), y: y + 60 + Math.floor(i / cols) * row, w, h }, beat: -Infinity })) };
}

export interface NodeBoard {
  expansions: Expansion[]; bay: Bay | null; jobs: Map<string, JobChip>; width: number; baseHeight: number;
  socket: Rect; chips: Map<string, Chip>; more: Agent[]; overflow: Rect; height: number; signature: string;
  names: Record<string, string>; next: number;
  /** what each agent, step and run was doing, and since when (page clock) */
  marks: Map<string, { mark: string; at: number }>;
  /** Did a trace start to blink just now (since the last snapshot), and is it for a call that failed? */
  sent: 'call' | 'failed' | null;
  /** What is said here, in Morse code, one after the other, and what of it is new since the last snapshot. */
  talk: Message[]; said: Message[];
  /** The last talk, message of the user and link that were seen, and how often the main agent wrote to somebody outside. */
  heard: { talk: number; mail: number; call: number; link: number; status: string; phone: number } | null;
}
/** One end of a message: an agent of this node, the user, or somebody at another session. */
export type Party = string;
export const USER = '@user', FAR = '@far';
/** Where the user reads and writes. */
export type Via = 'terminal' | 'telegram' | 'channel';
/** `via`: with the user, where. `sid`: the other session, when one end is there. `names`: what the agents at its ends are called, for one that leaves. */
export interface Message { from: Party; to: Party; at: number; end: number; strokes: Stroke[]; names: [string, string]; sid?: string; via?: Via }
/** How long the line of a message stays after its last stroke (ms). */
export const LINGER = 4000;
/** Tools that write to the user, or to others outside of the session. */
const WRITES = /^mcp__.+__(reply|send_message|post_message)$/i;
export function newBoard(): NodeBoard {
  return { expansions: [], bay: null, jobs: new Map(), width: 1000, baseHeight: 452, socket: port, chips: new Map(), more: [], overflow: box(788, firstRow + 7 * 76, 88, 44), height: 452, signature: '', names: {}, next: Infinity, marks: new Map(), sent: null, talk: [], said: [], heard: null };
}

/** Its last call failed a moment ago: its trace is red. */
export const failed = (a: Agent, now: number) => !!a.result && !a.result.ok && now - a.result.at < 3000;
/** Changes when an agent calls a tool, moves to another station, fails, waits or stops. */
const doing = (a: Agent) => [a.status, a.station, a.toolAt, a.result && !a.result.ok ? a.result.at : ''].join('/');

/** Only agents seen alive get a return trip. Live agents always outrank departing ones. */
/** Who starts to talk to whom, since the last look: agents with each other, the user with the main agent and back. */
function listen(b: NodeBoard, s: Session, now: number, links: Link[]) {
  const main = s.agents.main, was = b.heard, status = main?.status || '';
  const far = links.filter(l => (l.from.sid === s.id) !== (l.to.sid === s.id)), link = Math.max(0, ...far.map(l => l.at));
  // counted, because a reply can share a snapshot with the calls that came right after it
  const count = (re: RegExp) => Object.entries(main?.tools || {}).reduce((n, [tool, times]) => n + (WRITES.test(tool) && re.test(tool) ? times : 0), 0);
  const call = count(/./), phone = count(/telegram/i), asked: Via = s.mail?.source === 'telegram' || s.mail?.source === 'channel' ? s.mail.source : 'terminal';
  b.heard = { talk: s.talk?.at || 0, mail: s.mail?.at || 0, call, link, status, phone };
  b.said = [];
  b.talk = b.talk.filter(m => m.end > now - LINGER);
  if (!was) return; // a page that just opened has missed nothing
  const nameOf = (id: Party) => b.names[id] || (id !== 'main' && s.agents[id]?.label) || '';
  const say = (from: Party, to: Party, about: string, sid?: string, via?: Via) => {
    // the link to another session can come after the call that made it
    const same = sid && b.talk.find(m => m.from === from && m.to === to && !m.sid && now - m.at < LINGER);
    if (same) { same.sid = sid; return; }
    // what belongs together is one message, and nobody listens to a long queue
    if (b.talk.some(m => m.from === from && m.to === to && now - m.at < 4000) || b.talk.filter(m => m.end > now).length > 1) return;
    const sign = to === USER ? 'OP' : to === FAR ? 'DX' : to === 'main' ? 'HQ' : callSign(b.names[to] || s.agents[to]?.label || '');
    const strokes = message(sign, about), at = Math.max(now, ...b.talk.map(m => m.end + 250)), m = { from, to, at, end: at + strokes[strokes.length - 1].off, strokes, names: [nameOf(from), nameOf(to)] as [string, string], ...(sid ? { sid } : {}), ...(via ? { via } : {}) };
    b.talk.push(m); b.said.push(m);
  };
  if (b.heard.mail > was.mail) say(USER, 'main', 'K', undefined, asked);
  if (s.talk && b.heard.talk > was.talk && s.talk.to !== s.talk.from) say(s.talk.from, s.talk.to && s.agents[s.talk.to] ? s.talk.to : FAR, s.talk.kind === 'report' ? 'QSL' : 'K');
  if (link > was.link) for (const l of far) if (l.at > was.link) { if (l.from.sid === s.id) say(l.from.aid, FAR, 'K', l.to.sid); else say(FAR, s.agents[l.to.aid] ? l.to.aid : 'main', 'K', l.from.sid); }
  if (main && call > was.call) say('main', USER, 'K', undefined, phone > was.phone ? 'telegram' : 'channel');
  else if (status !== was.status && status === 'waiting') say('main', USER, '?', undefined, 'terminal');
  else if (status === 'idle' && was.status === 'working' && !s.ended) say('main', USER, 'SK', undefined, asked); // the end of the contact
}

export function populate(b: NodeBoard, s: Session, now: number, runs = splitRuns(runsFor(s), now).visible, links: Link[] = []) {
  listen(b, s, now, links);
  const agents = Object.values(s.agents);
  const live = agents.filter(a => a.kind !== 'head' && !isWorkflow(a) && a.status !== 'done').sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  const occupied = new Set<number>();
  const next = new Map<string, Chip>();
  const marks: NodeBoard['marks'] = new Map();
  // Something new on a board that is already up is news. A page that just opened has missed nothing.
  b.sent = null;
  const beat = (key: string, mark: string, failure = false, shown = true) => {
    const old = b.marks.get(key), same = old?.mark === mark;
    const at = same ? old!.at : old || b.signature ? now : -Infinity;
    marks.set(key, { mark, at });
    if (!same && at === now && shown && b.sent !== 'failed') b.sent = failure ? 'failed' : 'call';
    return at;
  };
  const bad = (a?: Agent) => !!a && failed(a, now);
  const relay = (key: string, calls: number[]) => {
    const call = Math.max(-Infinity, ...calls), old = b.marks.get(key)?.at ?? -Infinity, at = call >= old + REST ? call : old;
    marks.set(key, { mark: '', at });
    return at;
  };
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
    const lane = activeStation(a, a.station) || prev?.lane || null;
    // who talks has the Morse code instead of the usual blinking, but what waits for the user is shown at its block too
    const talks = !bad(a) && a.status !== 'waiting' && b.talk.some(m => m.end > now && (m.from === a.id || m.to === a.id));
    const at = beat(a.id, doing(a), bad(a), !!prev && !!lane && !talks);
    next.set(a.id, { agent: a, slot, box: main, born, end: 0, parent, beat: at, lane });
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
    c.box = box(116 + col * 96, firstRow + r * 76, wide ? 164 : dense ? 70 : 82, count <= 6 ? 50 : dense ? 38 : 44);
  }
  // A node that had a job in the background keeps the board for it: islands do not move for every command.
  const jobs = s.background?.length ? seat(b.bay?.slots.map(p => p.job) || [], jobsFor(s, now), now, !b.signature) : null;
  b.baseHeight = row < 0 ? (runs.length || jobs ? firstRow : 452) : firstRow + row * 76 + 92;
  const rack = expansions(runs, b.baseHeight, !count);
  b.expansions = rack.list; b.width = rack.width;
  b.bay = jobs && bay(jobs, rack.bottom, !count && !runs.length);
  // Leave room for the bottom connector and its diagonal turn below the last board.
  const last = b.bay?.box || rack.list.at(-1)?.box;
  b.height = last ? last.y + last.h + 86 : b.baseHeight;
  for (const p of b.bay?.slots || []) {
    if (!p.job) continue;
    const { id, state, at, endedAt } = p.job;
    // A job from before the page or the server knew this session is no news.
    if (now - (endedAt ?? at) < FRESH) p.beat = beat('job/' + id, state, state === 'failed');
    if (endedAt !== null) b.next = Math.min(b.next, endedAt + RUN_KEEP_MS);
  }
  b.jobs.clear();
  for (const e of rack.list) {
    e.beat = beat('run/' + e.run.id, [e.run.state, ...e.run.phases.map(p => p.state)].join('/'));
    for (const p of e.blocks) {
      const { state, count: n, done, failed, waiting } = p.phase;
      p.beat = beat(['step', e.run.id, p.phase.name].join('/'), [state, n, done, failed, waiting].join('/'));
      for (const c of p.chips) {
        const a = s.agents[c.worker.id];
        c.beat = beat(c.worker.id, a ? doing(a) : c.worker.state, bad(a));
        b.jobs.set(c.worker.id, c);
      }
      p.sent = relay(['calls', e.run.id, p.phase.name].join('/'), p.chips.map(c => c.beat));
    }
    e.sent = relay('calls/' + e.run.id, e.blocks.flatMap(p => p.chips.map(c => c.beat)));
  }
  b.marks = marks;
  b.signature = b.height + '/' + subs.map(c => [c.slot, c.box.w, c.box.h].join('.')).sort().join(',') + (b.more.length ? '+' : '')
    + JSON.stringify([b.bay?.slots.length, ...rack.list.map(e => e.blocks.map(p => p.chips.length))]);
}

/** A land parcel for the existing packer, coast, camera and minimap. No walk grid or streets. */
export function parcel(b: NodeBoard, sid: string): City {
  const w = b.width, h = b.height, land = { x: 32, y: 32, w: w - 64, h: h - 64 };
  const door = centre(port);
  const gate = { ...port, id: 'uplink', stations: [], body: port, door };
  return { w, h, land, core: land, seed: hash('mask:' + sid), buildings: [], repoBlocks: [], repoById: {}, byId: {},
    quarters: [], houses: {}, parks: [], plaza: port, yard: null, landmarks: [], amenities: [], roads: [], river: null,
    bridges: [], roundabouts: [], lots: [], fields: [], pad: port, harbour: door, gate, portal: door,
    grid: { cell: 1, cols: 0, rows: 0, walk: new Uint8Array(0) } };
}

/** The work that the word on a block names: the block of thinking says so while a context is compacted there. */
export const workOf = (b: NodeBoard, id: Station) => id === 'console'
  && [...b.chips.values()].some(c => !c.end && c.agent.station === 'recycle' && c.agent.status === 'working') ? 'recycle' : id;

export function activeStation(a: Agent, station: string): Station | null {
  if (a.status !== 'working' || station === 'coffee' || station === 'waiting') return null;
  return stations.find(id => id === station) || 'console';
}

/** A call is heard for this long at least (ms): most of them are over in no time. One that has no end after
 * a quarter of an hour belongs to a session that was killed. */
const HEARD = 1400, LOST = 15 * 60_000;
/** What runs at the moment: the stations with an open call, and how many each. */
export function running(s: Session, now: number): Map<Station, number> {
  const open = new Map<Station, number>();
  for (const a of Object.values(s.agents)) {
    const st = activeStation(a, a.station), at = a.toolAt ?? 0, most = at > (a.result?.at ?? 0) ? LOST : HEARD;
    if (st && now - at < most) open.set(st, (open.get(st) ?? 0) + 1);
  }
  return open;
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
