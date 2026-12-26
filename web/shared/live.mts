// Dev mode (npm run dev): pure helpers shared by the supervisor (scripts/dev.mjs), the server
// and the browser. No Node or DOM imports, so the browser can import it too.

import type { AssetVersions } from './types.mjs';

/** City theme camera kept across a reload. */
export interface CityView { x: number; y: number; w: number; mode: 'auto' | 'manual' }
/** UI choices kept across a dev reload (decodeUiState). */
export interface UiState {
  focus: string;
  guide: boolean;
  closedGroups: string[];
  expandedAgents: string[];
  showAllDone: string[];
  expanded: number[];
  allExpanded: boolean;
  scroll: number;
  city: CityView | null;
}

/** Paths are relative to the repo root, with forward slashes. */
const IGNORE = /(^|\/)(\.git|node_modules|docs|test)(\/|$)|(^|\/)\.|~$|\.(swp|swo|swx|tmp|bak|orig|log)$|(^|\/)4913$|\.md$/i;

export interface Change { server: boolean; browser: 'css' | 'js' | null }

/**
 * What a changed file means.
 *  server  — the running server must restart (server.mjs, lib/**, hooks/**, rust/** except rust/target/**)
 *  browser — 'css' (hot-swap the stylesheet), 'js' (reload the page) or null
 * Returns null for files dev mode does not care about (editor temp files, tests, docs, …).
 */
export function classifyChange(rel: unknown): Change | null {
  const p = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || IGNORE.test(p)) return null;
  if (p === 'server.mjs') return { server: true, browser: null };
  if (p.startsWith('hooks/')) return { server: true, browser: null };
  if (p.startsWith('rust/')) return p.startsWith('rust/target/') ? null : { server: true, browser: null };
  if (p.startsWith('lib/')) return { server: true, browser: SHARED_LIB.has(p) ? 'js' : null };
  if (p.startsWith('public/')) return { server: false, browser: /\.css$/i.test(p) ? 'css' : 'js' };
  return null;
}

/** lib/ modules the server also serves to the browser (keep in step with SHARED in server.mjs). */
export const SHARED_LIB: Set<string> = new Set(['lib/state.mjs', 'lib/mapping.mjs', 'lib/redact.mjs', 'lib/legend.mjs', 'lib/statusline.mjs', 'lib/layout.mjs', 'lib/groups.mjs', 'lib/runs.mjs', 'lib/live.mjs', 'lib/ambience.mjs', 'lib/sysparse.mjs', 'lib/touch.mjs', 'lib/city.mjs', 'lib/world.mjs', 'lib/board.mjs', 'lib/agents.mjs']);

export interface BatchPlan { restart: boolean; css: boolean; js: boolean; files: string[] }

/** One debounced batch of changed paths → what to do: restart the server and/or notify browsers. */
export function planBatch(paths: Iterable<string>): BatchPlan {
  const plan: BatchPlan = { restart: false, css: false, js: false, files: [] };
  for (const p of new Set(paths)) {
    const c = classifyChange(p);
    if (!c) continue;
    plan.files.push(p);
    if (c.server) plan.restart = true;
    if (c.browser === 'css') plan.css = true;
    if (c.browser === 'js') plan.js = true;
  }
  return plan;
}

export interface Debouncer<T> { push(item: T): void; flushNow(): void; cancel(): void; readonly pending: number }

/**
 * Trailing debounce with a ceiling: flush(batch) runs once nothing has changed for `wait` ms,
 * or at the latest `maxWait` ms after the first change of the batch (a save storm — formatter,
 * git checkout — still lands, once). Timers are injectable for tests
 * (their handles are opaque: setTimeout gives a number in the browser and an object in Node).
 */
export function createDebouncer<T>(
  flush: (batch: T[]) => void,
  { wait = 150, maxWait = 1000, now = Date.now, setTimer = setTimeout as (fn: () => void, ms: number) => unknown, clearTimer = clearTimeout as (h: unknown) => void }:
  { wait?: number; maxWait?: number; now?: () => number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (h: unknown) => void } = {},
): Debouncer<T> {
  let batch: T[] = [];
  let first = 0;
  let timer: unknown = null;
  const fire = () => {
    timer = null;
    const out = batch; batch = [];
    if (out.length) flush(out);
  };
  return {
    push(item: T) {
      const t = now();
      if (!batch.length) first = t;
      batch.push(item);
      if (timer) clearTimer(timer);
      timer = setTimer(fire, Math.max(0, Math.min(wait, first + maxWait - t)));
    },
    flushNow() { if (timer) clearTimer(timer); fire(); },
    cancel() { if (timer) clearTimer(timer); timer = null; batch = []; },
    get pending() { return batch.length; },
  };
}

/**
 * Supervisor policy after the child process exits.
 *  - we asked it to stop (restart / shutdown)   → start the next one now
 *  - it crashed (syntax error, port in use, …) → wait for the next file change; never loop
 */
export function onChildExit({ expected, shuttingDown }: { expected: boolean; shuttingDown: boolean }): 'exit' | 'start' | 'wait-for-change' {
  if (shuttingDown) return 'exit';
  return expected ? 'start' : 'wait-for-change';
}

/**
 * Browser: what to do when the asset versions change. `prev` / `next` are { css, js } hashes
 * (null before the first snapshot). 'none' | 'css' (swap stylesheets, keep the page) | 'reload'.
 */
export function assetAction(prev: AssetVersions | null | undefined, next: AssetVersions | null | undefined): 'none' | 'css' | 'reload' {
  if (!prev || !next) return 'none';
  if (prev.js !== next.js) return 'reload';
  if (prev.css !== next.css) return 'css';
  return 'none';
}

/** Browser: is a reload allowed now? At most one per `gap` ms (no reload storms). */
export function reloadAllowed(lastAt: number, nowMs: number, gap = 2000): boolean {
  return !(lastAt > 0) || nowMs - lastAt >= gap;
}

// UI state kept across a dev reload (sessionStorage). Only UI choices — never lab content.
const UI_MAX_AGE = 30 * 1000;
const strList = (v: unknown, max = 200): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.length <= 200).slice(0, max) : []);
const numList = (v: unknown, max = 400): number[] => (Array.isArray(v) ? v.filter((x) => Number.isFinite(x)).slice(0, max) : []);
/** City theme camera ({ x, y, w } world px + auto / manual), or null. */
// v: parsed JSON, checked field by field
const cityView = (v: any): CityView | null => (v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.w) && v.w > 0 && v.w < 1e5 && Math.abs(v.x) < 1e5 && Math.abs(v.y) < 1e5
  ? { x: v.x, y: v.y, w: v.w, mode: v.mode === 'manual' ? 'manual' : 'auto' } : null);

export function encodeUiState(ui: Partial<UiState>, nowMs: number): string {
  return JSON.stringify({ v: 1, at: nowMs, ...ui });
}

/** Parse and validate; anything stale, foreign or malformed gives null. */
export function decodeUiState(raw: string | null, nowMs: number): UiState | null {
  let j: any; // parsed JSON: every field is checked below
  try { j = JSON.parse(raw as string); /* null → null → rejected below */ } catch { return null; }
  if (!j || j.v !== 1 || !Number.isFinite(j.at) || nowMs - j.at > UI_MAX_AGE || nowMs < j.at - 5000) return null;
  return {
    focus: typeof j.focus === 'string' && j.focus.length <= 200 ? j.focus : 'auto',
    guide: j.guide === true,
    closedGroups: strList(j.closedGroups),
    expandedAgents: strList(j.expandedAgents),
    showAllDone: strList(j.showAllDone),
    expanded: numList(j.expanded),
    allExpanded: j.allExpanded === true,
    scroll: Number.isFinite(j.scroll) ? Math.max(0, j.scroll) : 0,
    city: cityView(j.city),
  };
}

/**
 * Browser: a fresh snapshot arrived. Should the lab keep showing what it had ("rebuilding")
 * instead of the new, emptier state? When the server restarted (bootId changed) and came
 * back with no sessions while we were showing some — and, while already rebuilding (`stale`),
 * on every reconnect that still brings no session (same boot: a network blip, a proxy timeout).
 */
export function keepStale({ prevBoot, nextBoot, prevSessions, nextSessions, stale = false }: { prevBoot?: string | null; nextBoot?: string | null; prevSessions: number; nextSessions: number; stale?: boolean }): boolean {
  if (nextSessions !== 0 || !(prevSessions > 0)) return false;
  if (stale) return true;
  return !!prevBoot && !!nextBoot && prevBoot !== nextBoot;
}

/** Waits between two tries to reach the server, ms. The last one repeats. */
const RETRY_MS = [250, 500, 1000, 2000];
/**
 * Browser: keep the event stream open. On its own a browser waits three seconds or more before it
 * tries again, and it does not notice a connection that died while a phone slept.
 *   open()       starts a new stream (the old one is closed) and returns it
 *   heard(due)   a sign of life; the next one is due within so many ms (left out: as before)
 *   failed()     the stream broke: try again, soon at first
 *   look()       somebody looks at the page again: do not wait if the stream broke or went quiet
 *   check()      call this every second: opens a new stream when a sign of life is overdue
 */
export function keepOpen(open: () => { close(): void }) {
  let stream: { close(): void } | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let heardAt = 0, due = 0, tries = 0;
  const connect = () => {
    clearTimeout(timer); timer = undefined;
    stream?.close();
    heardAt = Date.now(); due = 4000;
    stream = open();
  };
  return {
    heard(next = due) { heardAt = Date.now(); due = next; tries = 0; },
    failed() { stream?.close(); timer ??= setTimeout(connect, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]); },
    look() { if (timer || Date.now() - heardAt > 2000) connect(); },
    check() { if (!timer && Date.now() - heardAt > due) connect(); },
  };
}
