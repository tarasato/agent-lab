// Event -> lab animation mapping and tool-input summaries.
// Pure ES module (no Node imports) so the hook script, server and tests share it.
import { short, redact } from './redact.mjs';

export const STATIONS = [
  'microscope', // Read / Grep / Glob
  'computer',   // Edit / Write
  'flask',      // Bash (generic)
  'centrifuge', // Bash build / test
  'antenna',    // WebSearch / WebFetch
  'rocket',     // git push / deploy
  'robotarm',   // MCP tools
  'summon',     // Agent / Task (spawning a sub-agent)
  'console',    // everything else / thinking
  'coffee',     // idle
  'waiting',    // waiting for permission / approval
  'recycle',    // context compaction
];

const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'LSP']);
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'BashOutput', 'Monitor']);
const WEB_TOOLS = new Set(['WebSearch', 'WebFetch']);
const AGENT_TOOLS = new Set(['Agent', 'Task']);

// Patterns are matched against the start of each command segment (split on && || ; |).
const TEST_RE = /^(npx\s+|pnpm\s+exec\s+|bunx\s+)?((npm|pnpm|yarn|bun)\s+(run\s+)?(test|build|lint|typecheck|check)\b|(jest|vitest|mocha|pytest|tsc|eslint|playwright\s+test)\b|node\s+--test\b|(deno|go|cargo|dotnet|mvn|gradle|flutter|swift)\s+(test|build)\b|\.?\/?gradlew\b|make(\s|$)|docker\s+(compose\s+)?build\b|python3?\s+-m\s+(pytest|unittest)\b)/i;
const DEPLOY_RE = /^((npx\s+)?git\s+(-C\s+\S+\s+)?push\b|(npx\s+)?(?!(echo|cat|printf|grep|rg|less|head|tail|type|more)\s)[\w.-]+(\s+functions)?\s+deploy(\s|$)|npm\s+publish\b|gh\s+release\s+create\b|docker\s+push\b|kubectl\s+apply\b|terraform\s+apply\b|helm\s+(install|upgrade)\b|(npx\s+)?vercel\b|((bash|sh|zsh|pwsh|powershell|node|python3?|deno\s+run)\s+(-\S+\s+)*)?[\w./\\-]*deploy[\w-]*\.(sh|ps1|mjs|js|py)\b)/i;
const SKIP_HEAD = /^(cd|pushd|popd|set|export|source|\.|echo|sleep|true)$/i;

/** Split a shell command into segments (rough, good enough for classification). */
export function segments(command) {
  return String(command || '').split(/&&|\|\||;|\||\n/).map((x) => x.trim().replace(/^\(+/, '')).filter(Boolean);
}

/** Classify a shell command into flask / centrifuge / rocket. */
export function bashStation(command) {
  const segs = segments(command);
  if (segs.some((x) => DEPLOY_RE.test(x))) return 'rocket';
  if (segs.some((x) => TEST_RE.test(x))) return 'centrifuge';
  return 'flask';
}

/** Which lab station does a tool call go to? */
export function stationFor(tool, input = {}) {
  const t = String(tool || '');
  if (READ_TOOLS.has(t)) return 'microscope';
  if (WRITE_TOOLS.has(t)) return 'computer';
  if (SHELL_TOOLS.has(t)) return t === 'Bash' || t === 'PowerShell' ? bashStation(input && input.command) : 'flask';
  if (WEB_TOOLS.has(t)) return 'antenna';
  if (AGENT_TOOLS.has(t)) return 'summon';
  if (t.startsWith('mcp__')) return 'robotarm';
  return 'console';
}

function baseName(p) {
  const s = String(p || '').replace(/[\\/]+$/, '');
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s;
}

const MULTI_WORD = new Set(['git', 'npm', 'pnpm', 'yarn', 'npx', 'bun', 'docker', 'supabase', 'deno', 'cargo', 'go', 'gh', 'kubectl', 'dotnet', 'pip', 'uv']);

/** First word(s) of a shell command, never arguments that could hold data. */
export function commandHead(command) {
  const segs = segments(command);
  const seg = segs.find((x) => !SKIP_HEAD.test(x.split(/\s+/)[0])) || segs[0] || '';
  const words = seg.split(/\s+/).filter(Boolean);
  const safe = (w) => /^[A-Za-z][\w:.+-]{0,30}$/.test(w) && !/[=]/.test(w);
  const out = [];
  let i = 0;
  // skip env assignments like FOO=bar
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
  if (/^(npx|bunx|pnpx)$/i.test(words[i] || '') && words[i + 1] && !words[i + 1].startsWith('-')) i++;
  let first = words[i] || '';
  const q = /^["']/.exec(first);
  if (q) { const whole = words.slice(i).join(' '); const end = whole.indexOf(q[0], 1); first = end > 0 ? whole.slice(1, end) : first; }
  first = baseName(first.replace(/^["']|["']$/g, '')).replace(/\.exe$/i, '');
  if (!safe(first)) return 'shell';
  out.push(first);
  if (MULTI_WORD.has(first.toLowerCase())) {
    // allow "git -C x push" -> "git push"
    for (let j = i + 1; j < words.length && out.length < 3; j++) {
      const w = words[j];
      if (w === '-C') { j++; continue; }
      if (w.startsWith('-')) continue;
      if (!safe(w) || w.includes('/') || w.includes('\\')) break;
      out.push(w);
      if (!['run', 'functions', 'release', 'db', 'repo', 'pr'].includes(w)) break;
    }
  }
  return out.join(' ');
}

function hostOf(url) {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([^/:?#\s]+)/i.exec(String(url || ''));
  return m ? m[1] : 'web';
}

/** Short, redacted, human-readable summary of a tool call. */
export function summarize(tool, input = {}) {
  const t = String(tool || '');
  const i = input && typeof input === 'object' ? input : {};
  switch (t) {
    case 'Read': case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit': case 'NotebookRead':
      return short(baseName(i.file_path || i.notebook_path || i.path || ''), 32) || t;
    case 'Grep':
      return short(`/${String(i.pattern || '').slice(0, 24)}/`, 30);
    case 'Glob':
      return short(String(i.pattern || ''), 30);
    case 'LS':
      return short(baseName(i.path || ''), 30);
    case 'Bash': case 'PowerShell':
      return commandHead(i.command);
    case 'BashOutput': case 'Monitor':
      return 'output';
    case 'WebSearch':
      return short(i.query || 'search', 32);
    case 'WebFetch':
      return hostOf(i.url);
    case 'Agent': case 'Task':
      return short(i.description || i.subagent_type || 'sub-agent', 40);
    case 'TodoWrite':
      return 'todo';
    case 'Skill':
      return short(i.skill || 'skill', 30);
    default:
      if (t.startsWith('mcp__')) {
        const parts = t.split('__');
        const server = (parts[1] || '').replace(/^claude_ai_|^plugin_/i, '');
        return short(`${server}:${parts.slice(2).join('_')}`, 40);
      }
      return short(t, 30);
  }
}

/** Helper: is this tool the sub-agent launcher? */
export function isAgentTool(tool) { return AGENT_TOOLS.has(String(tool || '')); }

/**
 * Turn a Claude Code hook payload (stdin JSON) into zero or more lab events.
 * Raw tool inputs never leave this function: only summaries do.
 * `readMeta(agentId)` (optional) returns sub-agent meta {description, agentType}.
 */
export function normalizeHook(p, opts = {}) {
  const evs = normalizeHookRaw(p, opts);
  // Events from inside a sub-agent carry its name too, so an agent first seen
  // through a tool call (e.g. it started before the lab was running) is not anonymous.
  if (p && p.agent_id && evs.length) {
    let meta = null;
    if (opts.readMeta && evs.some((e) => e.type !== 'agent_start' || !e.label)) {
      try { meta = opts.readMeta(String(p.agent_id), p); } catch { meta = null; }
    }
    for (const e of evs) {
      if (e.aid === 'main') continue;
      if (!e.label && meta && meta.description) e.label = short(meta.description, 40);
      if (!e.agentType && (p.agent_type || (meta && meta.agentType))) e.agentType = short(p.agent_type || meta.agentType, 30);
      if (meta && meta.toolUseId && !e.parentToolUseId) e.parentToolUseId = short(meta.toolUseId, 80);
    }
  }
  return evs;
}

function normalizeHookRaw(p, { now = Date.now(), readMeta } = {}) {
  if (!p || typeof p !== 'object') return [];
  const sid = String(p.session_id || 'session');
  const name = String(p.hook_event_name || '');
  const aid = p.agent_id ? String(p.agent_id) : 'main';
  const base = { ts: now, sid, aid, cwd: p.cwd ? baseName(p.cwd) : undefined };
  const tool = p.tool_name ? String(p.tool_name) : undefined;
  switch (name) {
    case 'SessionStart':
      return [{ ...base, aid: 'main', type: 'session', summary: short(p.source || 'start', 20) }];
    case 'UserPromptSubmit':
      return [{ ...base, aid: 'main', type: 'prompt', summary: '' }];
    case 'PreToolUse': {
      const ev = { ...base, type: 'tool_start', tool, station: stationFor(tool, p.tool_input), summary: summarize(tool, p.tool_input), toolUseId: p.tool_use_id };
      if (isAgentTool(tool)) { ev.spawnLabel = summarize(tool, p.tool_input); if (p.tool_input && p.tool_input.subagent_type) ev.spawnType = short(p.tool_input.subagent_type, 30); }
      return [ev];
    }
    case 'PostToolUse': {
      let ok = true;
      const r = p.tool_response;
      if (r && typeof r === 'object' && (r.is_error === true || r.isError === true || r.success === false || (typeof r.exit_code === 'number' && r.exit_code !== 0) || r.interrupted === true)) ok = false;
      return [{ ...base, type: 'tool_end', tool, station: stationFor(tool, p.tool_input), summary: summarize(tool, p.tool_input), ok, toolUseId: p.tool_use_id }];
    }
    case 'PostToolUseFailure':
      return [{ ...base, type: 'tool_end', tool, station: stationFor(tool, p.tool_input), summary: summarize(tool, p.tool_input), ok: false, toolUseId: p.tool_use_id }];
    case 'PermissionRequest':
      return [{ ...base, type: 'wait', tool, summary: tool ? summarize(tool, p.tool_input) : '' }];
    case 'Notification': {
      const nt = String(p.notification_type || '');
      const msg = String(p.message || '');
      if (nt === 'idle_prompt' || /waiting for your input/i.test(msg)) return [{ ...base, aid: 'main', type: 'stop', summary: '' }];
      return [{ ...base, aid: 'main', type: 'wait', summary: short(msg, 48) }];
    }
    case 'SubagentStart': {
      const id = String(p.agent_id || 'agent');
      let label; let agentType = p.agent_type ? String(p.agent_type) : undefined;
      if (readMeta) {
        try { const m = readMeta(id, p); if (m) { label = m.description; agentType = agentType || m.agentType; } } catch { /* ignore */ }
      }
      return [{ ...base, aid: id, type: 'agent_start', label: label ? short(label, 40) : undefined, agentType: agentType ? short(agentType, 30) : undefined }];
    }
    case 'SubagentStop':
      return [{ ...base, aid: String(p.agent_id || 'agent'), type: 'agent_stop' }];
    case 'Stop':
      return [{ ...base, aid: 'main', type: 'stop' }];
    case 'PreCompact':
      return [{ ...base, aid: 'main', type: 'compact', summary: short(p.trigger || '', 12) }];
    case 'SessionEnd':
      return [{ ...base, aid: 'main', type: 'session_end', summary: short(p.reason || '', 20) }];
    default:
      return [];
  }
}

const EVENT_TYPES = new Set(['session', 'prompt', 'tool_start', 'tool_end', 'wait', 'agent_start', 'agent_stop', 'stop', 'compact', 'session_end', 'usage', 'think']);

/** Validate + re-redact an event that arrived over HTTP (defense in depth). */
export function sanitizeEvent(ev) {
  if (!ev || typeof ev !== 'object' || !EVENT_TYPES.has(ev.type)) return null;
  const out = {
    ts: Number.isFinite(ev.ts) ? ev.ts : Date.now(),
    sid: short(ev.sid || 'session', 64),
    aid: short(ev.aid || 'main', 64),
    type: ev.type,
  };
  if (ev.tool) out.tool = short(ev.tool, 80);
  if (ev.station && STATIONS.includes(ev.station)) out.station = ev.station;
  if (ev.summary !== undefined) out.summary = short(ev.summary, 60);
  if (ev.label) out.label = short(ev.label, 48);
  if (ev.spawnLabel) out.spawnLabel = short(ev.spawnLabel, 48);
  if (ev.spawnType) out.spawnType = short(ev.spawnType, 30);
  if (ev.parentToolUseId) out.parentToolUseId = short(ev.parentToolUseId, 80);
  if (ev.agentType) out.agentType = short(ev.agentType, 30);
  if (ev.cwd) out.cwd = short(ev.cwd, 40);
  if (typeof ev.ok === 'boolean') out.ok = ev.ok;
  if (ev.toolUseId) out.toolUseId = short(ev.toolUseId, 80);
  if (ev.tokens && typeof ev.tokens === 'object') {
    const n = (x) => (Number.isFinite(x) && x >= 0 ? Math.round(x) : undefined);
    out.tokens = { ctx: n(ev.tokens.ctx), out: n(ev.tokens.out), outDelta: n(ev.tokens.outDelta) };
  }
  return out;
}

export { redact };
