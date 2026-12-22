// A snapshot projection, independent of wall clock, DOM, feed length and event delivery order.
import type { Agent, LabEvent, Session } from './types.mjs';
import { short } from './redact.mjs';

export const RUN_KEEP_MS = 600_000;
type Result = NonNullable<LabEvent['runState']>;
type Source = Pick<Session, 'agents' | 'workflow' | 'retired'> & Partial<Pick<Session, 'ended' | 'spawns'>>;
export interface Worker {
  id: string; label: string; phase: string; parent?: string;
  state: 'working' | 'waiting' | 'failed' | 'done';
  start: number; end: number | null;
}
interface Stats {
  done: number; failed: number; working: number; waiting: number;
  // Number actually seen. No denominator for an open set of jobs.
  count: number; total: number | null;
}
export interface Phase extends Stats {
  name: string; agents: Worker[]; state: Result | 'coming' | 'waiting';
  start: number | null; end: number | null;
}
export interface Run extends Stats {
  id: string; name: string; phases: Phase[]; state: Result;
  start: number; end: number | null;
}

export function isWorkflow(a: Pick<Agent, 'batch' | 'phase' | 'agentType'>) {
  return !!(a.batch || a.phase || a.agentType === 'workflow-subagent');
}

function stats(agents: Worker[], closed: boolean): Stats {
  const n = agents.length;
  const s = { done: 0, failed: 0, working: 0, waiting: 0, count: n, total: closed ? n : null };
  for (const a of agents) s[a.state]++;
  return s;
}

export function runsFor(s: Source): Run[] {
  type Row = NonNullable<Session['retired']>[number] & Partial<Agent>;
  const batches = new Map<string, Map<string, Row>>();
  for (const a of [...(s.retired || []), ...Object.values(s.agents).filter(isWorkflow)]) {
    if (a.id === 'main') continue;
    const key = a.batch || '';
    if (!batches.has(key)) batches.set(key, new Map());
    const rows = batches.get(key)!;
    const old = rows.get(a.id);
    if (!old || old.startedAt <= a.startedAt) rows.set(a.id, a);
  }
  // A named phase can be announced before its first worker exists.
  for (const e of s.workflow || []) if (e.batch && e.phase && !batches.has(e.batch)) batches.set(e.batch, new Map());
  const runs: Run[] = [];
  for (const [id, rows] of batches) {
    const events = (s.workflow || []).filter(e => e.batch === id).sort((a, b) => a.ts - b.ts);
    const byPhase = new Map<string, Worker[]>();
    const order = new Map<string, number>();
    let name = '', result: Result | undefined, finished: number | null = null;
    for (const ev of events) {
      if (ev.label) name = short(ev.label, 32);
      if (ev.phase) {
        const phase = short(ev.phase, 24);
        if (!order.has(phase)) order.set(phase, ev.ts);
        byPhase.set(phase, []);
      }
      if (ev.runState) { result = ev.runState; finished = result === 'running' ? null : ev.ts; }
    }
    const ordered = [...rows.values()].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
    const start = Math.min(ordered[0]?.startedAt ?? Infinity, events[0]?.ts ?? Infinity);
    let stopped = false;
    const workers = ordered.map((a): Worker => {
      const phase = short(a.phase || '', 24);
      const spawn = a.parentToolUseId && s.spawns?.[a.parentToolUseId];
      const end = a.endedAt ?? (a.status === 'done' ? a.lastAt ?? a.startedAt : finished);
      order.set(phase, Math.min(a.startedAt, order.get(phase) ?? Infinity));
      stopped ||= a.outcome === 'stopped';
      const state = end != null ? a.outcome === 'failed' ? 'failed' : 'done'
        : a.status === 'waiting' || a.status === 'idle' ? 'waiting' : 'working';
      const worker: Worker = { id: a.id, label: short(a.label || a.id, 40), phase, state,
        parent: a.parentId || (spawn ? spawn.parent || 'main' : undefined), start: a.startedAt, end };
      if (!byPhase.has(phase)) byPhase.set(phase, []);
      byPhase.get(phase)!.push(worker);
      return worker;
    });
    const active = workers.some(a => a.end == null) || (!workers.length && !s.ended);
    const state = finished !== null ? result! : active ? 'running' : stopped ? 'stopped'
      : result === 'running' && !s.ended ? 'running' : workers.some(a => a.state === 'failed') ? 'failed' : 'done';
    const closed = state !== 'running';
    const end = closed ? Math.max(start, finished ?? 0, ...workers.map(a => a.end ?? 0)) : null;
    const phases: Phase[] = [];
    for (const [phase, agents] of byPhase) {
      if (!agents.length && closed) continue;
      const n = stats(agents, closed);
      const ps = !n.count ? 'coming' : n.working ? 'running' : n.waiting ? 'waiting' : n.failed ? 'failed'
        : agents.some(a => rows.get(a.id)?.outcome === 'stopped') ? 'stopped' : 'done';
      phases.push({ ...n, name: phase, agents, state: ps, start: agents[0]?.start ?? null,
        end: !n.count || n.working || n.waiting ? null : Math.max(...agents.map(a => a.end!)) });
    }
    if (!phases.length) continue;
    phases.sort((a, b) => order.get(a.name)! - order.get(b.name)!);
    runs.push({ ...stats(workers, closed), id, name, state, start, end, phases });
  }
  return runs.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

export function splitRuns(runs: Run[], now: number) {
  const visible: Run[] = [], recent: Run[] = [];
  for (const r of runs) (r.end !== null && now - r.end >= RUN_KEEP_MS ? recent : visible).push(r);
  return { visible, recent: recent.sort((a, b) => b.end! - a.end!).slice(0, 10) };
}

export function timeline(run: Run, now: number) {
  const end = run.end ?? now;
  const span = Math.max(1, end - run.start);
  return run.phases.map(p => p.agents.map(a => {
    const ms = Math.max(0, (a.end ?? end) - a.start);
    const left = Math.max(0, Math.min(1, (a.start - run.start) / span));
    return { a, ms, left, width: Math.min(1 - left, ms / span) };
  }));
}
