// Thought log panel (browser): what one agent thought, said and did, read on demand from
// GET /api/agent/:sid/:aid/thoughts (local-only, see lib/thoughts.mjs + server.mjs).
//
// createThoughtLog = the data side (no DOM): first page from the end of the transcript, older pages
// (`before=next`) as the list scrolls, and live updates (`after=end`) when an SSE event of that agent
// arrives (debounced) plus a fallback poll while the panel is shown. The SSE stream itself never
// carries message text; it only tells us when to refetch.
// createThoughtView = the DOM side: every string goes in with textContent, never as HTML.

import type { LabEvent, ThoughtEntry, ThoughtsPage } from '/lib/types.mjs';
import type { Strings } from './i18n.js';

export type ThoughtStatus = 'idle' | 'loading' | 'ready' | 'local' | 'missing' | 'error';
export type ThoughtUpdateType = 'reset' | 'append' | 'prepend' | 'trim' | 'status';
export interface ThoughtState {
  sid: string | null;
  aid: string | null;
  /** newest first */
  entries: ThoughtEntry[];
  /** cursor for older pages */
  next: number | null;
  /** cursor for live updates */
  end: number | null;
  status: ThoughtStatus;
  pages: { n: number; older: number | null }[];
}
export interface ThoughtUpdate { type: ThoughtUpdateType; entries: ThoughtEntry[]; state: ThoughtState }
type TimerId = ReturnType<typeof setTimeout>;
/** Injectable timers (tests drive them by hand). */
export interface Timers {
  setTimeout?: (fn: () => void, ms: number) => TimerId;
  clearTimeout?: (id: TimerId) => void;
  setInterval?: (fn: () => void, ms: number) => TimerId;
  clearInterval?: (id: TimerId) => void;
}
/** The subset of fetch() the log uses. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Pick<Response, 'status' | 'ok' | 'json'>>;
export interface ThoughtLogOptions {
  fetch: FetchLike;
  onUpdate?: (u: ThoughtUpdate) => void;
  timers?: Timers;
  limit?: number;
  debounceMs?: number;
  pollMs?: number;
  keepMax?: number;
  hardMax?: number;
  reading?: () => boolean;
}
type GetResult = { stale: true; err?: undefined; body?: undefined } | { err: 'error' | 'local' | 'missing' | 'busy'; stale?: undefined; body?: undefined } | { body: ThoughtsPage; stale?: undefined; err?: undefined };

export const THOUGHT_EVENTS = new Set(['think', 'tool_start', 'tool_end', 'prompt']);
export const DEBOUNCE_MS = 700;   // a burst of events → one refetch
export const POLL_MS = 5000;      // fallback while the panel is open (events can be missed)
export const PAGE = 40;
export const NEAR_BOTTOM_PX = 240; // scrolled this close to the bottom → load the next older page
export const FRESH_MS = 2600;     // new entries glow this long
const AFTER_LOOPS = 5;            // forward pages per refresh when the server says more are waiting
export const KEEP_MAX = 300;      // live entries kept: older pages are dropped (and re-fetched when scrolled to)
export const HARD_MAX = 1500;     // never more than this, even while the reader is scrolled down

/** URL of one page of an agent's thought log. */
export function thoughtsUrl(sid: string, aid: string, q: Record<string, string | number | null | undefined> = {}): string {
  const base = `/api/agent/${encodeURIComponent(sid)}/${encodeURIComponent(aid)}/thoughts`;
  const qs = Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
  return qs ? `${base}?${qs}` : base;
}

/** True when a scroll container is within `px` of its bottom. */
export function nearBottom(el: Pick<Element, 'scrollHeight' | 'scrollTop' | 'clientHeight'> | null | undefined, px = NEAR_BOTTOM_PX): boolean {
  return !!el && el.scrollHeight - el.scrollTop - el.clientHeight <= px;
}

/**
 * The thought log of one agent at a time.
 * onUpdate({ type: 'reset'|'append'|'prepend'|'trim'|'status', entries, state }) after every change.
 * state: { sid, aid, entries (newest first), next (cursor for older), end (cursor for live),
 *          status: 'idle'|'loading'|'ready'|'local'|'missing'|'error', pages }
 * Bounded: live prepends drop the oldest pages past keepMax (hardMax while reading() — the reader
 * is scrolled down), and more() stops at hardMax. Timers are injectable for tests.
 */
export function createThoughtLog({ fetch: doFetch, onUpdate = () => {}, timers = {}, limit = PAGE, debounceMs = DEBOUNCE_MS, pollMs = POLL_MS, keepMax = KEEP_MAX, hardMax = HARD_MAX, reading = () => false }: ThoughtLogOptions = {} as ThoughtLogOptions) {
  const tm: Required<Timers> = {
    setTimeout: timers.setTimeout || ((fn, ms) => setTimeout(fn, ms)),
    clearTimeout: timers.clearTimeout || ((id) => clearTimeout(id)),
    setInterval: timers.setInterval || ((fn, ms) => setInterval(fn, ms)),
    clearInterval: timers.clearInterval || ((id) => clearInterval(id)),
  };
  // pages: newest first, { n, older } — `older` = the before-cursor of everything older than the page,
  // so whole pages can be dropped from the old end and fetched again by more()
  const blank = (sid: string | null = null, aid: string | null = null): ThoughtState => ({ sid, aid, entries: [], next: null, end: null, status: 'idle', pages: [] });
  let st = blank();
  let gen = 0;               // bumped on open / close: answers for an older agent are dropped
  let active = false;        // the panel is on screen: poll + react to events
  let deb: TimerId | null = null, poll: TimerId | null = null;
  let busy = false, again = false, loadingMore = false;

  const emit = (type: ThoughtUpdateType, entries: ThoughtEntry[] = []) => onUpdate({ type, entries, state: st });

  async function get(q: Record<string, number | null>, g: number): Promise<GetResult> {
    let res;
    try { res = await doFetch(thoughtsUrl(st.sid!, st.aid!, { limit, ...q }), { cache: 'no-store', headers: { accept: 'application/json' } }); } catch { return g === gen ? { err: 'error' } : { stale: true }; }
    if (g !== gen) return { stale: true };
    let body: (ThoughtsPage & { local?: boolean }) | null = null;
    try { body = await res.json(); } catch { body = null; }
    if (g !== gen) return { stale: true };
    if (res.status === 403 && body && body.local === false) return { err: 'local' };
    if (res.status === 404) return { err: 'missing' };
    if (res.status === 429) return { err: 'busy' };
    if (!res.ok || !body || !Array.isArray(body.entries)) return { err: 'error' };
    return { body };
  }
  const cursor = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  /** First page: the newest entries (from the end of the transcript). */
  async function load() {
    const g = gen;
    if (st.status !== 'ready') { st.status = 'loading'; emit('status'); }
    const r = await get({}, g);
    if (r.stale) return;
    if (r.err) {
      if (r.err !== 'busy') st.status = r.err;
      if (r.err === 'local') stopTimers(); // LAN / other host: it will not change
      emit('status');
      return;
    }
    st.entries = r.body.entries.slice();
    st.next = cursor(r.body.next);
    st.end = cursor(r.body.end);
    st.pages = st.entries.length ? [{ n: st.entries.length, older: st.next }] : [];
    st.status = 'ready';
    emit('reset', st.entries);
  }

  /** New entries since `end`, prepended (newest first). Several calls in flight collapse into one more. */
  async function refresh() {
    if (!st.sid || st.status === 'local') return;
    if (busy) { again = true; return; }
    busy = true;
    const g = gen;
    try {
      if (st.status !== 'ready' || st.end === null) { await load(); return; }
      for (let i = 0; i < AFTER_LOOPS; i++) {
        const r = await get({ after: st.end }, g);
        if (r.stale || r.err) return;
        const fresh = r.body.entries;
        const next = cursor(r.body.next);
        const from = st.end;
        st.end = next !== null ? next : cursor(r.body.end) ?? st.end;
        if (fresh.length) {
          st.entries.unshift(...fresh);
          st.pages.unshift({ n: fresh.length, older: from });
          emit('prepend', fresh);
          trim(reading() ? hardMax : keepMax);
        }
        if (next === null) return;
      }
    } finally {
      if (g === gen) {
        busy = false;
        if (again) { again = false; refresh(); }
      }
    }
  }

  /** The next older page (infinite scroll). Resolves true when entries were added. */
  async function more() {
    if (st.status !== 'ready' || st.next === null || loadingMore || st.entries.length >= hardMax) return false;
    loadingMore = true;
    const g = gen;
    try {
      const r = await get({ before: st.next }, g);
      if (r.stale || r.err) return false;
      st.entries.push(...r.body.entries);
      st.next = cursor(r.body.next);
      if (r.body.entries.length) st.pages.push({ n: r.body.entries.length, older: st.next });
      emit('append', r.body.entries);
      return true;
    } finally { if (g === gen) loadingMore = false; }
  }

  /** Drop whole pages from the old end until at most `max` entries are left (never the newest page). */
  function trim(max: number) {
    let drop = 0;
    while (st.pages.length > 1 && st.entries.length - drop > max) {
      const p = st.pages.pop()!;
      drop += p.n;
      st.next = st.pages[st.pages.length - 1].older;
    }
    if (!drop) return;
    st.entries.splice(st.entries.length - drop, drop);
    emit('trim', []);
  }

  function stopTimers() {
    if (deb !== null) { tm.clearTimeout(deb); deb = null; }
    if (poll !== null) { tm.clearInterval(poll); poll = null; }
  }

  /** Panel shown / hidden: the poll and the event refetch only run while it is shown. */
  function setActive(on: boolean) {
    on = !!on && !!st.sid;
    if (on === active) return;
    active = on;
    stopTimers();
    if (!on || st.status === 'local') return;
    poll = tm.setInterval(() => refresh(), pollMs);
    if (st.status === 'ready') refresh(); // catch up on what happened while hidden
  }

  return {
    get state() { return st; },
    get active() { return active; },
    /** Show agent sid/aid (the same agent again keeps its list and only catches up). */
    open(sid: string, aid: string): Promise<void> {
      if (st.sid === sid && st.aid === aid && st.status !== 'idle') {
        if (!active) setActive(true); else refresh();
        return Promise.resolve();
      }
      gen++; busy = false; again = false; loadingMore = false;
      stopTimers(); active = false;
      st = blank(sid, aid);
      emit('reset');
      const p = refresh(); // not loaded yet: the first page
      setActive(true);
      return p;
    },
    close() { gen++; stopTimers(); active = false; busy = false; again = false; loadingMore = false; st = blank(); emit('reset'); },
    more,
    refresh,
    setActive,
    /**
     * SSE events arrived: when one is from the shown agent and is a turn of its thinking / tools /
     * prompts, refetch the new entries DEBOUNCE_MS after the last of them. Returns true when it did.
     */
    onEvents(evs: LabEvent[]): boolean {
      if (!active || !st.sid || !Array.isArray(evs)) return false;
      const hit = evs.some((ev) => ev && ev.sid === st.sid && (ev.aid || 'main') === st.aid && THOUGHT_EVENTS.has(ev.type));
      if (!hit) return false;
      if (deb !== null) tm.clearTimeout(deb);
      deb = tm.setTimeout(() => { deb = null; refresh(); }, debounceMs);
      return true;
    },
  };
}

// ------------------------------------------------------------ glyph sprites (no emoji)
// 8 × 8 pixel icons per entry kind: thought cloud, sparkle (said), gear (tool), check / cross
// (result), envelope (prompt, report, message).
export const KIND_GLYPHS: Record<string, string[]> = {
  thinking: ['..####..', '.#....#.', '#......#', '#......#', '.#....#.', '..####..', '.....#..', '......#.'],
  text: ['...#....', '...#....', '..###...', '#######.', '..###...', '...#....', '...#....', '........'],
  tool: ['..#..#..', '.######.', '##.##.##', '.#....#.', '.#....#.', '##.##.##', '.######.', '..#..#..'],
  ok: ['........', '.......#', '......##', '#....##.', '##..##..', '.####...', '..##....', '........'],
  fail: ['##....##', '###..###', '.######.', '..####..', '..####..', '.######.', '###..###', '##....##'],
  mail: ['########', '##....##', '#.#..#.#', '#..##..#', '#......#', '#......#', '########', '........'],
};
export const KIND_COLORS: Record<string, string> = { thinking: '#b9a7ff', text: '#e8ecff', tool: '#ffc247', ok: '#7dff6a', fail: '#ff5468', user: '#3ef0ff', peer: '#7dff6a', xmsg: '#ffc247' };

/** Glyph + colour of an entry. */
export function glyphOf(e: ThoughtEntry): { glyph: string; color: string } {
  if (e.kind === 'result') return { glyph: e.ok === false ? 'fail' : 'ok', color: KIND_COLORS[e.ok === false ? 'fail' : 'ok'] };
  if (e.kind === 'user' || e.kind === 'peer' || e.kind === 'xmsg') return { glyph: 'mail', color: KIND_COLORS[e.kind] };
  return { glyph: KIND_GLYPHS[e.kind] ? e.kind : 'text', color: KIND_COLORS[e.kind] || KIND_COLORS.text };
}

/** Draw a glyph onto a 2D context (also used by the guide icons). */
export function drawGlyph(g: CanvasRenderingContext2D, name: string, color: string, x: number, y: number, cell = 1): void {
  const rows = KIND_GLYPHS[name]; if (!rows) return;
  g.fillStyle = color;
  for (let j = 0; j < rows.length; j++) for (let i = 0; i < rows[j].length; i++) if (rows[j][i] === '#') g.fillRect(x + i * cell, y + j * cell, cell, cell);
}

/** The header line of an entry (plain text). */
export function entryLabel(e: ThoughtEntry, T: Strings): string {
  const t = T.thoughts, k = t.kinds;
  switch (e.kind) {
    case 'thinking': return k.thinking;
    case 'text': return k.text;
    case 'tool': return e.tool || k.tool;
    case 'result': return `${e.tool ? e.tool + ' · ' : ''}${e.ok === false ? t.fail : t.ok}`;
    case 'user': return `${k.user}${e.source ? ' · ' + (t.sources[e.source as keyof typeof t.sources] || e.source) : ''}`;
    case 'peer': return `${e.handback ? t.handback : k.peer}${e.from ? ` ${t.from} ${e.from}` : ''}`;
    case 'xmsg': return `${k.xmsg} ${e.dir === 'out' ? t.to : t.from} ${e.peer || ''}${e.handback ? ' · ' + t.handback : ''}`.trim();
    default: return String((e as { kind?: string }).kind || '');
  }
}

/** The body text of an entry (plain text), '' for none. */
export function entryText(e: ThoughtEntry, T: Strings): string {
  if (e.kind === 'thinking' && (e.redacted || !e.text)) return T.thoughts.encrypted;
  if (e.kind === 'tool') return [e.summary, e.input].filter(Boolean).join('\n');
  return 'text' in e && e.text ? String(e.text) : '';
}

const pad2 = (n: number) => String(n).padStart(2, '0');
function clock(at: number | null | undefined): string {
  if (at === null || at === undefined) return '';
  const d = new Date(at);
  return Number.isFinite(d.getTime()) ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` : '';
}

/**
 * DOM side of the thought log. list = <ul>, note = status line, scroller() = the element that
 * scrolls (kept steady when entries are prepended above what the reader is looking at).
 */
export interface ThoughtViewOptions {
  doc?: Document;
  list: HTMLElement;
  note: HTMLElement;
  T: Strings;
  scroller?: () => HTMLElement | null;
  timers?: Timers;
}
export function createThoughtView({ doc = globalThis.document, list, note, T, scroller = () => null, timers = {} }: ThoughtViewOptions) {
  const later = timers.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const icons = new Map<string, string>(); // glyph|color → data URL ('' when the canvas is not available)
  function icon(e: ThoughtEntry): HTMLElement {
    const { glyph, color } = glyphOf(e);
    const key = glyph + color;
    if (!icons.has(key)) {
      let url = '';
      try {
        const cv = doc.createElement('canvas'); cv.width = 16; cv.height = 16;
        const g = cv.getContext('2d');
        if (g && cv.toDataURL) { drawGlyph(g, glyph, color, 0, 0, 2); url = cv.toDataURL(); }
      } catch { url = ''; }
      icons.set(key, url);
    }
    const url = icons.get(key);
    const el = doc.createElement(url ? 'img' : 'i') as HTMLImageElement;
    el.className = `th-ico g-${glyph}`;
    if (url) { el.src = url; el.alt = ''; el.width = 16; el.height = 16; }
    el.setAttribute && el.setAttribute('aria-hidden', 'true');
    return el;
  }
  function item(e: ThoughtEntry, fresh: boolean): HTMLLIElement {
    const li = doc.createElement('li');
    const redacted = e.kind === 'thinking' && (e.redacted || !e.text);
    li.className = `thought k-${e.kind}${redacted ? ' redacted' : ''}${e.kind === 'result' && e.ok === false ? ' bad' : ''}${fresh ? ' fresh' : ''}`;
    const head = doc.createElement('div'); head.className = 'th-head';
    const time = doc.createElement('time'); time.textContent = clock(e.at);
    const label = doc.createElement('b'); label.textContent = entryLabel(e, T);
    head.append(icon(e), time, label);
    li.append(head);
    if (e.kind === 'tool' && e.id && e.line !== undefined) { li.className += ' callable'; li.dataset.call = e.id; li.dataset.line = String(e.line); li.title = T.thoughts.call.more; }
    const text = entryText(e, T);
    if (text) {
      const body = doc.createElement('div'); body.className = 'th-text';
      body.textContent = text;
      li.append(body);
    }
    if (fresh) later(() => { li.className = li.className.replace(/\s*\bfresh\b/, ''); }, FRESH_MS);
    return li;
  }
  function setNote(s: ThoughtState) {
    const msg = ({ idle: T.thoughts.pick, loading: T.thoughts.loading, local: T.thoughts.local, missing: T.thoughts.missing, error: T.thoughts.error } as Partial<Record<ThoughtStatus, string>>)[s.status];
    let text = msg || '';
    if (s.status === 'ready' && !s.entries.length) text = T.thoughts.empty;
    note.textContent = text;
    note.hidden = !text;
  }
  function tail(s: ThoughtState) {
    let end: HTMLLIElement | null = list.querySelector ? list.querySelector<HTMLLIElement>('li.th-end') : null;
    if (s.status === 'ready' && s.next === null && s.entries.length) {
      if (!end) { end = doc.createElement('li'); end.className = 'th-end'; end.textContent = T.thoughts.end; }
      list.append(end); // always last
    } else if (end && end.remove) end.remove();
  }
  return {
    /** Apply one onUpdate change from createThoughtLog. */
    update({ type, entries, state }: ThoughtUpdate): void {
      if (type === 'reset') {
        list.textContent = '';
        for (const e of entries) list.append(item(e, false));
      } else if (type === 'append') {
        const end = list.querySelector ? list.querySelector('li.th-end') : null;
        for (const e of entries) { const li = item(e, false); if (end && list.insertBefore) list.insertBefore(li, end); else list.append(li); }
      } else if (type === 'prepend') {
        const sc = scroller();
        const before = sc ? sc.scrollHeight : 0;
        let first: Node | null = list.firstChild || null;
        // entries are newest first: insert them in order above the old first entry
        for (let i = entries.length - 1; i >= 0; i--) { const li = item(entries[i], true); if (first && list.insertBefore) list.insertBefore(li, first); else list.append(li); first = li; }
        // the reader scrolled down: keep what they look at in place
        if (sc && sc.scrollTop > 4) sc.scrollTop += sc.scrollHeight - before;
      } else if (type === 'trim') {
        // older pages were dropped from the log: drop their rows from the bottom
        const rows = Array.from(list.children || []).filter((c) => /(^|\s)thought(\s|$)/.test(c.className));
        for (let i = rows.length - 1; i >= state.entries.length; i--) rows[i].remove();
      }
      setNote(state);
      tail(state);
    },
  };
}
