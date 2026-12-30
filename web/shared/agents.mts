// The kinds of coding agent the lab can show: one row each (name, colour).
// Pure ES module (browser + tests). A session without a kind is Claude Code, whose look never
// changes; a kind that is not in the table gets a neutral identity named after itself.
import type { Session } from './types.mjs';

export interface AgentIdentity { kind: string; name: string; color: string }

/** The colours are the lab's own (no company logos). Add a row for a new agent. */
const ROWS: [kind: string, name: string, color: string][] = [
  ['claude', 'Claude', '#5a3e8a'],
  ['codex', 'Codex', '#2fae8f'],
  ['copilot', 'Copilot', '#4d8dff'],
  ['hermes', 'Hermes', '#e0a02c'],
  ['gemini', 'Gemini', '#6f7cff'],
  ['cursor', 'Cursor', '#9aa7bd'],
  ['devin', 'Devin', '#2bb7c9'],
  ['opencode', 'OpenCode', '#d9793f'],
  ['cline', 'Cline', '#c2559b'],
  ['pi', 'Pi', '#8fbf3f'],
  ['omp', 'Oh My Pi', '#6fa83a'],
  ['agy', 'Antigravity', '#5fa8e8'],
  ['mastracode', 'Mastra Code', '#48c774'],
  ['kimi', 'Kimi', '#5b6ee0'],
  ['kiro', 'Kiro', '#a56be8'],
  ['droid', 'Droid', '#e06a3a'],
  ['amp', 'Amp', '#e8503a'],
  ['grok', 'Grok', '#7f8794'],
  ['kilo', 'Kilo', '#d8c63a'],
  ['qodercli', 'Qoder', '#38c46e'],
  ['qwen', 'Qwen', '#7a5cf0'],
  ['letta', 'Letta', '#c98a6a'],
  ['maki', 'Maki', '#e07a8f'],
  ['muse', 'Muse', '#d06ad8'],
];
export const AGENT_KINDS: Record<string, AgentIdentity> = Object.fromEntries(ROWS.map(([kind, name, color]) => [kind, { kind, name, color }]));
/** Hat colour of an agent kind nobody has described yet. */
export const UNKNOWN_COLOR = '#76809c';

export function agentIdentity(kind: string): AgentIdentity {
  if (Object.prototype.hasOwnProperty.call(AGENT_KINDS, kind)) return AGENT_KINDS[kind];
  const word = String(kind || 'agent').replace(/[-_]+/g, ' ').trim() || 'agent';
  return { kind, name: word[0].toUpperCase() + word.slice(1), color: UNKNOWN_COLOR };
}

/** Identity of a session's agent, or null for Claude Code (which keeps its own look and names). */
export function foreignAgent(s: Pick<Session, 'agent'> | null | undefined): AgentIdentity | null {
  return s && s.agent && s.agent !== 'claude' ? agentIdentity(s.agent) : null;
}

/** Name of a session's head: the agent's own name, `fallback` for Claude Code. In a session that another agent opened it is
 * the name which that one gave it, so that only what the user opened has a main agent. */
export function headName(s: Pick<Session, 'agent' | 'country'> | null | undefined, fallback: string): string {
  const id = foreignAgent(s);
  return s?.country?.by ? s.country.name || fallback : id ? id.name : fallback;
}
