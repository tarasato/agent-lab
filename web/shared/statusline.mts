// Wall monitor content: the user's Claude Code status line, rebuilt from Agent Lab data.
// Pure ES module (browser + tests).
// Same fields, order and labels as the user's Claude Code status line. Exact values come from
// the status line JSON when scripts/statusline-tee.mjs posts it; otherwise Agent Lab derives what
// it can (≈ = estimated) and shows "—" for what only Claude Code knows.
import { sessionRepos } from './state.mjs';
import { foreignAgent } from './agents.mjs';
import { atWork } from './world.mjs';
import type { AgentGroup } from './groups.mjs';
import type { Agent, RateLimit, Session, StatusLine, TokenRate } from './types.mjs';

/** One coloured run of text: [text, colour]. */
export type Seg = [string, string];
export type SlStamped = StatusLine & { at: number };
export interface PhaseRow { label: string; color: string; done: number; total: number; working: number; waiting: number }

export const SL_FRESH_MS = 2 * 60 * 1000;
const CRT = { fg: '#7dff9a', dim: '#3f8f57', cyan: '#7ff0e0', magenta: '#e59cff', yellow: '#ffe066', red: '#ff6b6b' };

export function prettyModel(id: string | null | undefined): string {
  if (!id) return '';
  const m = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/i.exec(id);
  if (!m) return id;
  const name = m[1][0].toUpperCase() + m[1].slice(1);
  return `${name} ${m[2]}${m[3] ? '.' + m[3] : ''}${/\[1m\]/i.test(id) ? ' (1M context)' : ''}`;
}
const tok = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
/** The status line JSON of a session if it is fresh enough to trust, else null. */
export const freshSl = (s: Pick<Session, 'sl'> | null | undefined, nowMs: number): SlStamped | null => (s && s.sl && nowMs - s.sl.at < SL_FRESH_MS ? s.sl : null);
/**
 * The last status line JSON of a session, however old, else null. Claude Code only re-runs the
 * status line when the conversation updates, so during a pause the last values (limits, cost,
 * effort) are still the current ones: freshness only decides whether they count as exact.
 */
export const lastSl = (s: Pick<Session, 'sl'> | null | undefined): SlStamped | null => (s && s.sl ? s.sl : null);
/** A 5h / 7d limit window from the last status line, unless its reset time has already passed. */
export function liveWindow(w: RateLimit | null | undefined, nowMs: number): RateLimit | null {
  if (!w || !Number.isFinite(w.pct)) return null;
  if (Number.isFinite(w.resets) && w.resets! * 1000 <= nowMs) return null;
  return w;
}
export interface CtxInfo { pct: number | undefined; used: number | undefined; size: number | undefined; est: boolean }

/**
 * Context window use: exact from a fresh status line, else estimated from the head's last usage,
 * else the last (stale) status line value. { pct, used, size, est } (pct undefined = unknown).
 */
export function ctxInfo(s: Pick<Session, 'sl' | 'status' | 'agent'> | null | undefined, head: Pick<Agent, 'tokens'> | null | undefined, nowMs: number): CtxInfo {
  const sl = freshSl(s, nowMs);
  if (sl && Number.isFinite(sl.ctxPct)) return { pct: sl.ctxPct, used: sl.ctxUsed, size: sl.ctxSize, est: false };
  // (the estimate knows Claude's window sizes only: another agent reports its own, or none)
  if (!foreignAgent(s) && head && head.tokens && head.tokens.ctx) {
    const used = head.tokens.ctx;
    const size = /\[1m\]/i.test((s && s.status && s.status.model) || '') || used > 200000 ? 1000000 : 200000;
    return { pct: (used / size) * 100, used, size, est: true };
  }
  const old = lastSl(s);
  if (old && Number.isFinite(old.ctxPct)) return { pct: old.ctxPct, used: old.ctxUsed, size: old.ctxSize, est: true };
  return { pct: undefined, used: undefined, size: undefined, est: false };
}
/**
 * Session duration: exact from a fresh status line; with a stale one, its duration plus the time
 * since it was posted (the lab may have read only the tail of a long transcript, so its own
 * first-seen time is far too late); else since the lab first saw the session.
 */
export function durationInfo(s: Pick<Session, 'sl' | 'startedAt'> | null | undefined, nowMs: number): { ms: number; est: boolean } {
  const sl = freshSl(s, nowMs);
  if (sl && Number.isFinite(sl.durationMs)) return { ms: sl.durationMs!, est: false };
  const lab = Math.max(0, nowMs - ((s && s.startedAt) || nowMs));
  const old = lastSl(s);
  if (old && Number.isFinite(old.durationMs) && Number.isFinite(old.at)) return { ms: Math.max(lab, old.durationMs! + Math.max(0, nowMs - old.at)), est: true };
  return { ms: lab, est: true };
}
const pctColor = (p: number): string => (p < 50 ? CRT.fg : p < 80 ? CRT.yellow : CRT.red);
export function countdown(secs: number): string {
  secs = Math.max(0, Math.floor(secs));
  const d = Math.floor(secs / 86400); secs %= 86400;
  const h = Math.floor(secs / 3600); secs %= 3600;
  const m = Math.floor(secs / 60); const s = secs % 60;
  const p2 = (x: number) => String(x).padStart(2, '0');
  if (d) return `${d}d ${p2(h)}h ${p2(m)}m ${p2(s)}s`;
  if (h) return `${h}h ${p2(m)}m ${p2(s)}s`;
  return `${m}m ${p2(s)}s`;
}
function resetLabel(label: string, resetsAt: number): string {
  const d = new Date(resetsAt * 1000);
  if (label === '5h') return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Session modes from the last status line (marked ≈ nowhere: they only change by hand):
 * ultracode on, the permission mode and the workflow size. Claude Code's status line JSON has
 * none of them; scripts/statusline-tee.mjs adds them (`agent_lab`, lib/sessmode.mjs). The
 * permission mode also comes with every hook post (permission_mode) and transcript record
 * (permissionMode): s.status.perm. null = never seen.
 */
export function sessionMode(s: (Pick<Session, 'sl'> & { status?: Partial<Session['status']> }) | null | undefined): { ultra: boolean; perm: string | null; wfSize: string | null; effort: string | null } {
  const sl = lastSl(s);
  return {
    ultra: !!(sl && sl.ultra),
    perm: (sl && sl.perm) || (s && s.status && s.status.perm) || null,
    wfSize: (sl && sl.wfSize) || null,
    effort: (sl && sl.effort) || null,
  };
}
/** Permission mode colour: bypass red (a warning), auto / acceptEdits / dontAsk amber, default dim, plan (and unknown modes) cyan. */
export const permColor = (m: string) => (/^bypass/i.test(m) ? CRT.red : m === 'auto' || m === 'acceptEdits' || m === 'dontAsk' ? CRT.yellow : m === 'default' ? CRT.dim : CRT.cyan);
/** Permission mode as the boards print it: known modes in short words, anything else as Claude Code sent it. */
export function permLabel(m: string): string {
  const known: Record<string, string> = { default: 'default', acceptEdits: 'accept edits', plan: 'plan', auto: 'auto', bypassPermissions: 'BYPASS', dontAsk: "don't ask" };
  return Object.prototype.hasOwnProperty.call(known, m) ? known[m] : m;
}

/** A token rate counts as current this long after its reply ended, then it is dimmed, then it goes. */
export const RATE_LIVE_MS = 60 * 1000;
export const RATE_KEEP_MS = 10 * 60 * 1000;
/** The newest of some token rates as { text, live }, or null when there is none or it is too old to show. */
export function rateInfo(nowMs: number, ...rates: (TokenRate | null | undefined)[]): { text: string; live: boolean } | null {
  let r: TokenRate | null = null;
  for (const x of rates) if (x && Number.isFinite(x.tps) && Number.isFinite(x.at) && (!r || x.at > r.at)) r = x;
  if (!r || nowMs - r.at > RATE_KEEP_MS) return null;
  return { text: `${Math.round(r.tps)} tok/s`, live: nowMs - r.at <= RATE_LIVE_MS };
}
/**
 * The permission mode to show on an agent's own row: BYPASS whenever it runs without approvals (a
 * sub-agent without a mode of its own has the session's), else only a mode that differs from the session's.
 */
export function agentPerm(s: Parameters<typeof sessionMode>[0], a: Pick<Agent, 'kind' | 'perm'>): string | null {
  const session = sessionMode(s).perm;
  const own = a.kind === 'head' ? session : a.perm || session;
  return own && (/^bypass/i.test(own) || own !== session) ? own : null;
}

/**
 * The branch of the checkout the session stands in. The transcript's own branch is the one of the folder the
 * session was started in, so it only counts while the checkout is not known.
 */
function homeBranch(s: Session): string {
  const home = s.homeRepo && s.repos && s.repos[s.homeRepo];
  return (home && home.branch) || (s.status && s.status.branch) || '';
}

/** Build the status lines as arrays of [text, colour] segments. */
export function statusLines(s: Session, head: Pick<Agent, 'tokens' | 'rate'> | null | undefined, nowMs: number): { lines: Seg[][]; exact: boolean; repoRows: number } {
  const sl = freshSl(s, nowMs);
  const known = lastSl(s);                    // last values; marked ≈ once stale
  const st: Partial<Session['status']> = s.status || {};
  const SEP: Seg = [' · ', CRT.dim];
  const dash = '—';
  // line 1: folder · branch
  const l1: Seg[] = [[sl && sl.folder ? sl.folder : s.label || dash, CRT.cyan]];
  const branch = homeBranch(s);
  if (branch) l1.push(SEP, [branch, CRT.magenta]);
  // line 2: model (effort) · fast · agent · vim
  const model = (sl && sl.model) || prettyModel(st.model) || dash;
  const other = foreignAgent(s);
  const l2: Seg[] = other ? [[other.name, other.color], SEP, [model, CRT.fg]] : [[model, CRT.fg]];
  if (known && known.effort) l2.push([` (${known.effort})`, CRT.dim]);
  if (known && known.fast) l2.push(SEP, ['fast', CRT.yellow]);
  const md = sessionMode(s);
  if (md.ultra) {
    l2.push(SEP, ['⚡ULTRACODE', CRT.magenta]);
    if (md.wfSize) l2.push([` (${md.wfSize})`, CRT.dim]);
  }
  if (md.perm) l2.push(SEP, [permLabel(md.perm), permColor(md.perm)]);
  if (sl && sl.agent) l2.push(SEP, [`agent:${sl.agent}`, CRT.fg]);
  if (sl && sl.vim) l2.push(SEP, [sl.vim, CRT.fg]);
  // line 3: ctx bar
  const { pct, used, size, est } = ctxInfo(s, head, nowMs);
  const l3: Seg[] = [['ctx ', CRT.fg]];
  if (Number.isFinite(pct)) {
    const filled = Math.round(Math.max(0, Math.min(100, pct!)) / 10);
    l3.push(['▓'.repeat(filled), pctColor(pct!)], ['░'.repeat(10 - filled), CRT.dim], [` ${est ? '≈' : ''}${Math.round(pct!)}%`, CRT.fg]);
    if (used && size) l3.push([` (${tok(used)}/${tok(size)})`, CRT.dim]);
  } else l3.push([dash, CRT.dim]);
  // line 4: 5h · 7d limits
  const l4: Seg[] = [];
  for (const [label, w0] of [['5h', known && known.five], ['7d', known && known.seven]] as [string, RateLimit | null | undefined][]) {
    if (l4.length) l4.push(SEP);
    const w = liveWindow(w0, nowMs);
    if (w) {
      l4.push([`${label} `, CRT.fg], [`${sl ? '' : '≈'}${Math.round(w.pct)}%`, pctColor(w.pct)]);
      if (w.resets) l4.push([` ↻ ${resetLabel(label, w.resets)} (${countdown(w.resets - nowMs / 1000)})`, CRT.dim]);
    } else l4.push([`${label} ${dash}`, CRT.dim]);
  }
  const fable = liveWindow(known && known.fable, nowMs); // resets with the 7d window
  if (fable) l4.push(SEP, ['Fable ', CRT.fg], [`${sl ? '' : '≈'}${Math.round(fable.pct)}%`, pctColor(fable.pct)]);
  // line 5: cost · duration · +added/-removed · token rate
  const hasCost = !!(known && Number.isFinite(known.cost));
  const cost = hasCost ? `${sl ? '' : '≈'}$${known!.cost!.toFixed(2)}` : `$${dash}`;
  const dI = durationInfo(s, nowMs);
  const mins = Math.floor(dI.ms / 60000);
  const dur = `${dI.est ? '≈' : ''}${mins >= 60 ? `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}m` : `${mins}m`}`;
  const add = known && Number.isFinite(known.added) ? known.added : st.add || 0;
  const del = known && Number.isFinite(known.removed) ? known.removed : st.del || 0;
  const l5: Seg[] = [[cost, hasCost ? CRT.fg : CRT.dim], SEP, [dur, CRT.fg]];
  if (add || del) l5.push(SEP, [`+${add}`, CRT.fg], ['/', CRT.dim], [`-${del}`, CRT.red]);
  const rate = rateInfo(nowMs, known && known.rate, head && head.rate);
  if (rate) l5.push(SEP, [rate.text, rate.live ? CRT.fg : CRT.dim]);
  // repo rows: folder · branch for each repo the session works in (home first, at most 4, then +n)
  const { list, more } = sessionRepos(s, 4);
  const rows = list.map((r) => {
    const row: Seg[] = [[(r.home ? '⌂ ' : '  ') + (r.name || dash), CRT.cyan]];
    if (r.branch) row.push(SEP, [r.branch, CRT.magenta]);
    return row;
  });
  if (more && rows.length) rows[rows.length - 1].push([` +${more}`, CRT.dim]);
  return { lines: [l1, l2, l3, l4, l5, ...rows], exact: !!sl, repoRows: rows.length };
}

/**
 * Agents in the session that have not finished: the lab head plus sub-agents.
 * idle = coffee break (turn done, or no longer atWork).
 */
export function agentCounts(session: Pick<Session, 'agents'> | null | undefined, nowMs: number): { working: number; idle: number; total: number } {
  let working = 0, idle = 0;
  for (const a of Object.values<Agent>((session && session.agents) || {})) {
    if (a.status === 'done') continue;
    if (a.status === 'waiting' || atWork(a, nowMs)) working++; else idle++;
  }
  return { working, idle, total: working + idle };
}

export type CrewState = 'working' | 'idle' | 'waiting' | 'done';
/** The main agent and its sub-agents apart: what the main agent does now (null = none), and how many sub-agents work, rest or wait for approval. */
export function crewStatus(session: Pick<Session, 'agents'> | null | undefined, nowMs: number): { main: CrewState | null; subs: { working: number; idle: number; waiting: number; total: number } } {
  const subs = { working: 0, idle: 0, waiting: 0, total: 0 };
  let main: CrewState | null = null;
  for (const [id, a] of Object.entries<Agent>((session && session.agents) || {})) {
    const state = a.status === 'done' || a.status === 'waiting' ? a.status : atWork(a, nowMs) ? 'working' : 'idle';
    if (id === 'main') main = state;
    else if (state !== 'done') { subs[state]++; subs.total++; }
  }
  return { main, subs };
}

/**
 * Rows for the phase board: one per labelled group (in start order), at most `max`.
 * idle agents count as working (they are still on the job, just between steps).
 */
export function phaseRows(groups: AgentGroup[] | null | undefined, session: Pick<Session, 'agents'> | null | undefined, max = 4): PhaseRow[] {
  const agents: Record<string, Agent> = (session && session.agents) || {};
  const rows: PhaseRow[] = [];
  for (const g of groups || []) {
    if (!g.label) continue;
    const r: PhaseRow = { label: g.label, color: g.color, done: 0, total: 0, working: 0, waiting: 0 };
    for (const id of g.members) {
      const a = agents[id];
      if (!a) continue;
      r.total++;
      if (a.status === 'done') r.done++;
      else if (a.status === 'waiting') r.waiting++;
      else r.working++;
    }
    if (r.total) rows.push(r);
  }
  return rows.slice(0, max);
}

/** One country's own status (its banner on the map): the herald board's key numbers in short. */
export interface CountryStatus {
  ctx: number | null; ctxEst: boolean;
  cost: number | null; costEst: boolean;
  branch: string;
  working: number; idle: number; waiting: number; total: number;
  /** ultracode on / permission mode (null = default or unknown), see sessionMode */
  ultra: boolean; perm: string | null;
}
/**
 * The status a country's banner shows, from that session only: context use, cost, the branch of
 * its home repo, agents working / idle / waiting for approval, ultracode and the permission mode. Unknown values are null / '' (shown
 * as "—"), estimates are flagged (≈) the same way the herald board does.
 */
export function countryStatus(s: Session | null | undefined, nowMs: number): CountryStatus {
  if (!s) return { ctx: null, ctxEst: false, cost: null, costEst: false, branch: '', working: 0, idle: 0, waiting: 0, total: 0, ultra: false, perm: null };
  const head = (s.agents && s.agents.main) || null;
  const c = ctxInfo(s, head, nowMs);
  const sl = freshSl(s, nowMs), known = lastSl(s);
  const hasCost = !!(known && Number.isFinite(known.cost));
  const n = agentCounts(s, nowMs);
  let waiting = 0;
  for (const a of Object.values<Agent>(s.agents || {})) if (a.status === 'waiting') waiting++;
  const branch = homeBranch(s);
  const md = sessionMode(s);
  return {
    ctx: Number.isFinite(c.pct) ? Math.round(c.pct!) : null, ctxEst: c.est,
    cost: hasCost ? known!.cost! : null, costEst: hasCost && !sl,
    branch, working: n.working - Math.min(n.working, waiting), idle: n.idle, waiting, total: n.total,
    ultra: md.ultra, perm: md.perm,
  };
}
