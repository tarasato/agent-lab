// The lab's environment mirrors the status line: one pure function turns a session (+ its status
// line JSON) into ambience parameters the renderer draws. Pure ES module (browser + tests).
//
//   context %      → coolant tank level; past 60 % a haze rises and the ceiling lamps dim
//   5h / 7d limits → two power gauges + a beacon on the cabinet (amber ≥ 50 %, red ≥ 80 %)
//   cost           → coins in the jar on the cabinet (log scale)
//   effort         → reactor core glow (low … max); fast mode spins it faster
//   ultracode      → an arcane beacon over the citadel (a magenta beam + rune ring) while it is on
//   duration       → sky through the windows: day → dusk → night
//   compaction     → cleaning robots sweep the floor (one per compacting agent, at most 3)
//   busy crew      → light pulses run along the wall pipe, in the colours of the active
//                    workflow phases (Build / Review / Fix …), more and faster with more agents
//
// Only numbers and script-authored phase labels are used, never message text.
// A stale status line (the main conversation paused > 2 min) keeps its last limits / cost / effort
// on display (`stale: true`, `exact: false`), and the sky extrapolates its last duration.
import { freshSl, lastSl, liveWindow, ctxInfo, durationInfo, agentCounts, sessionMode } from './statusline.mjs';
import { groupAgents } from './groups.mjs';
import type { AgentGroup } from './groups.mjs';
import type { Agent, Session } from './types.mjs';

export type Tone = 'ok' | 'warn' | 'crit';
export interface Gauge { pct: number; level: number; tone: Tone | null }
/** A guide entry (legend.mts / ambienceLegend). */
export interface LegendEntry { id: string; tools: string[]; triggers: string[]; env?: boolean }

export const EFFORT_LEVELS: Record<string, number> = { low: 0.2, medium: 0.4, high: 0.6, xhigh: 0.8, max: 1 };
export const TONE_WARN = 50, TONE_CRIT = 80;          // same thresholds as the wall monitor colours
export const HAZE_FROM = 60, HAZE_MAX = 0.2;           // ctx % where the haze starts / its max alpha
export const DIM_FROM = 70, DIM_MAX = 0.35;            // ctx % where the lamps start to dim / max dimming
export const COIN_MAX = 12;                            // coins in a full jar
export const DUSK_FROM_H = 1, NIGHT_FROM_H = 3;        // session hours: day < 1 h, dusk 1–3 h, night ≥ 3 h
export const CLEAN_WINDOW_MS = 2 * 60 * 1000;          // a compaction counts this long after it started
export const CREW_MAX = 3;
export const HUM_FULL = 8;                             // working agents for a full hum (1–8 spans the range)
export const PULSES_MAX = 12;
const HEAD_COLOR = '#3ef0ff';

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const ramp = (x: number, from: number, to: number): number => clamp01((x - from) / (to - from));
export const toneOf = (pct: number | null | undefined): Tone | null => (!Number.isFinite(pct) ? null : pct! >= TONE_CRIT ? 'crit' : pct! >= TONE_WARN ? 'warn' : 'ok');
const TONE_RANK: Record<string, number> = { ok: 0, warn: 1, crit: 2 };

/** Coins for a cost in USD: two per doubling ($1 → 2, $3 → 4, $7 → 6, $63 → 12). */
export function coinsFor(usd: number | null | undefined): number {
  if (!Number.isFinite(usd) || usd! <= 0) return 0;
  return Math.min(COIN_MAX, Math.max(1, Math.round(Math.log2(1 + usd!) * 2)));
}

/** 0 = day, 1 = night, from the session duration. */
export function nightFor(hours: number): number {
  return ramp(hours, DUSK_FROM_H, NIGHT_FROM_H);
}

/**
 * Ambience parameters for one session.
 * @param {object|null} s  session from lib/state.mjs (with .sl from the status line, if any)
 * @param {number} nowMs
 * @param {{ idleAfterMs?: number, groups?: Array }} [opts]  groups = groupAgents(s) if already computed
 */
export function ambience(s: Session | null | undefined, nowMs: number, { idleAfterMs = 75 * 1000, groups }: { idleAfterMs?: number; groups?: AgentGroup[] } = {}) {
  // A stale status line (no conversation update for > SL_FRESH_MS) still holds the current
  // limits / cost / effort: keep showing them; only `exact` / `stale` say they may be outdated.
  const fresh = freshSl(s, nowMs);
  const sl = lastSl(s);
  const agents: Record<string, Agent> = (s && s.agents) || {};
  const head = agents.main;

  // context → coolant tank, haze, lamp dimming
  const c = ctxInfo(s, head, nowMs);
  const pct = Number.isFinite(c.pct) ? Math.max(0, Math.min(100, c.pct!)) : null;
  const ctx = { pct, level: pct === null ? null : pct / 100, tone: toneOf(pct), est: c.est };
  const haze = pct === null ? 0 : +(ramp(pct, HAZE_FROM, 100) * HAZE_MAX).toFixed(3);
  const lampDim = pct === null ? 0 : +(ramp(pct, DIM_FROM, 100) * DIM_MAX).toFixed(3);

  // 5h / 7d limits → gauges + beacon
  const lim = (w0: Parameters<typeof liveWindow>[0]): Gauge | null => { const w = liveWindow(w0, nowMs); return w ? { pct: Math.max(0, Math.min(100, w.pct)), level: clamp01(w.pct / 100), tone: toneOf(w.pct) } : null; };
  const five = lim(sl && sl.five), seven = lim(sl && sl.seven);
  let alarm: Tone | 'none' = 'none';
  for (const w of [five, seven]) if (w && TONE_RANK[w.tone!] > (TONE_RANK[alarm] ?? -1)) alarm = w.tone!;
  if (alarm === 'ok') alarm = 'none';

  // cost → coin jar
  const usd = sl && Number.isFinite(sl.cost) ? sl.cost! : null;
  const coins = coinsFor(usd);

  // effort → reactor
  const effort = sl && typeof sl.effort === 'string' && sl.effort ? sl.effort.toLowerCase() : null;
  const md = sessionMode(s);
  const reactor = { effort, level: effort && EFFORT_LEVELS[effort] !== undefined ? EFFORT_LEVELS[effort] : null, fast: !!(sl && sl.fast), ultra: md.ultra, perm: md.perm };

  // duration → sky
  const d = durationInfo(s, nowMs);
  const hours = d.ms / 3600000;
  const night = +nightFor(hours).toFixed(3);
  const sky = { hours: +hours.toFixed(2), night, phase: night < 0.15 ? 'day' : night < 0.85 ? 'dusk' : 'night', est: d.est };

  // compaction → cleaning crew (head or any sub-agent, workflow or not)
  let compacting = 0;
  for (const a of Object.values(agents)) {
    if (a.status === 'done' || a.station !== 'recycle') continue;
    if (nowMs - (a.since || a.lastAt || 0) < CLEAN_WINDOW_MS) compacting++;
  }
  const cleaning = { active: compacting > 0, crew: Math.min(CREW_MAX, compacting), compacting };

  // busy crew → hum along the wall pipe, coloured by the active workflow phases
  const n = s ? agentCounts(s, nowMs, idleAfterMs) : { working: 0, idle: 0, total: 0 };
  const level = clamp01(n.working / HUM_FULL);
  const colors: string[] = [];
  const phases: string[] = [];
  for (const g of groups || (s ? groupAgents(s) : [])) {
    if (!g.label) continue;
    const live = g.members.some((id) => agents[id] && agents[id].status !== 'done');
    if (!live) continue;
    phases.push(g.label);
    if (!colors.includes(g.color)) colors.push(g.color);
  }
  if (!colors.length) colors.push(HEAD_COLOR);
  const hum = { level: +level.toFixed(3), working: n.working, pulses: n.working ? Math.max(1, Math.round(level * PULSES_MAX)) : 0, speed: +(0.6 + level * 1.4).toFixed(3), colors, phases };

  return { exact: !!fresh, stale: !!sl && !fresh, ctx, haze, lampDim, limits: { five, seven, alarm }, cost: { usd, coins, fill: coins / COIN_MAX }, reactor, sky, cleaning, hum };
}

/**
 * Guide entries for the environment, built from the same constants the function uses.
 * `source` = which status line field (or lab event) drives it, `rules` = the thresholds.
 */
export function ambienceLegend(): LegendEntry[] {
  return [
    { id: 'env-ctx', tools: ['context_window.used_percentage'], triggers: [`< ${TONE_WARN}% green`, `${TONE_WARN}–${TONE_CRIT}% amber`, `≥ ${TONE_CRIT}% red`, `haze from ${HAZE_FROM}%`, `lamps dim from ${DIM_FROM}%`] },
    { id: 'env-limits', tools: ['rate_limits.five_hour', 'rate_limits.seven_day'], triggers: [`beacon amber ≥ ${TONE_WARN}%`, `beacon red ≥ ${TONE_CRIT}%`] },
    { id: 'env-cost', tools: ['cost.total_cost_usd'], triggers: ['$1 → 2 coins', '$3 → 4', '$7 → 6', `$63+ → ${COIN_MAX} (full)`] },
    { id: 'env-reactor', tools: ['effort.level', 'fast_mode'], triggers: Object.keys(EFFORT_LEVELS) },
    { id: 'env-ultra', tools: ['/effort → Ultracode on', 'statusline-tee agent_lab'], triggers: ['ultracode on → beacon', 'off → none'] },
    { id: 'env-sky', tools: ['cost.total_duration_ms'], triggers: [`day < ${DUSK_FROM_H} h`, `dusk ${DUSK_FROM_H}–${NIGHT_FROM_H} h`, `night ≥ ${NIGHT_FROM_H} h`] },
    { id: 'env-clean', tools: ['PreCompact'], triggers: [`1 robot per compacting agent (max ${CREW_MAX})`] },
    { id: 'env-hum', tools: ['SubagentStart', 'workflow phases'], triggers: [`1–${HUM_FULL} working agents`, 'pulse colour = phase colour'] },
  ];
}
