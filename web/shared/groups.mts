// Groups of researchers that belong together: one workflow phase, or one burst of parallel
// Agent calls. Pure ES module (browser + tests). Only script-authored phase names and agent
// types are used as labels, never message text.

import { isWorkflow } from './runs.mjs';
import type { Agent, Session } from './types.mjs';

export const PHASE_COLORS = ['#3ef0ff', '#ff4fd8', '#7dff6a', '#ffc247', '#9b7bff']; // cyan, magenta, lime, amber, violet

function hash(str: unknown): number {
  let h = 2166136261;
  for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export const groupColor = (label: string): string => PHASE_COLORS[hash(label) % PHASE_COLORS.length];

/** groupAgents() item. */
export interface AgentGroup { key: string; label: string; color: string; members: string[] }

/**
 * [{ key, label, color, members: [aid…] }] in start order.
 * - agents with a workflow phase: one group per batch + phase, label = the phase
 * - other researchers: spawns less than batchGapMs apart form a cluster; clusters of 3+ become a
 *   group labelled with their shared agentType ('' = mixed types: grouped, but no sign)
 */
export function groupAgents(session: Pick<Session, 'agents'> | null | undefined, { batchGapMs = 3000, minCluster = 3, other = '' }: { batchGapMs?: number; minCluster?: number; other?: string } = {}): AgentGroup[] {
  const list = Object.values<Agent>((session && session.agents) || {}).filter((a) => a.id !== 'main' && a.kind !== 'head')
    .sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
  const out: (AgentGroup & { at: number })[] = [];
  const byKey = new Map<string, AgentGroup & { at: number }>();
  let cluster: Agent[] = [];
  const flush = () => {
    if (cluster.length >= minCluster) {
      const types = new Set(cluster.map((a) => a.agentType || ''));
      const label = types.size === 1 ? [...types][0] : '';
      out.push({ key: 'c:' + cluster[0].id, label, color: groupColor(label), members: cluster.map((a) => a.id), at: cluster[0].startedAt });
    }
    cluster = [];
  };
  for (const a of list) {
    if (isWorkflow(a)) {
      const key = (a.batch || '') + '/' + a.phase;
      let g = byKey.get(key);
      if (!g) { g = { key, label: a.phase || other, color: groupColor(a.phase), members: [], at: a.startedAt }; byKey.set(key, g); out.push(g); }
      g.members.push(a.id);
      continue;
    }
    if (cluster.length && a.startedAt - cluster[cluster.length - 1].startedAt > batchGapMs) flush();
    cluster.push(a);
  }
  flush();
  // keep colours apart within a session: a label whose colour is taken by another label gets the next free one
  const byLabel = new Map<string, string>();
  const used = new Set<string>();
  const sorted = out.sort((a, b) => a.at - b.at);
  for (const g of sorted) {
    if (!byLabel.has(g.label)) {
      let c = g.color;
      if (used.has(c)) c = PHASE_COLORS.find((x) => !used.has(x)) || c;
      byLabel.set(g.label, c); used.add(c);
    }
    g.color = byLabel.get(g.label)!;
  }
  return sorted.map(({ at, ...g }) => g);
}
