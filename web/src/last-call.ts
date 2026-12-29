// Which agent called a tool last. An island blinks with every call, also with those of a sub-agent while the main
// agent rests, and also when it is the same command again, so the panel and the card say who it was.
import type { Agent, Session } from '/lib/types.mjs';
import type { Strings } from './i18n.js';

export function lastCaller(s: Pick<Session, 'agents'>): Agent | null {
  let last: Agent | null = null;
  for (const a of Object.values(s.agents)) if ((a.toolAt || 0) > (last?.toolAt || 0)) last = a;
  return last;
}
/** "Bash · cargo · 3 s ago · 41 calls" */
export function callText(a: Agent, now: number, T: Pick<Strings, 'calls' | 'jobs'>): string {
  const s = Math.max(0, Math.floor((now - (a.toolAt || 0)) / 1000)), time = s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} m` : `${Math.floor(s / 3600)} h`;
  return [a.tool, a.tool && a.summary, T.jobs.ago.replace('{}', time), T.calls.count.replace('{}', String(a.toolTotal))].filter(Boolean).join(' · ');
}
