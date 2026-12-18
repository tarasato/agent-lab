// Demo mode: a synthetic session (no real data) replayed in a loop.

const SID = 'demo-session';

// [secondsFromStart, aid, type, extra]
const SCRIPT = [
  [0.0, 'main', 'session', { cwd: 'demo-app' }],
  [1.5, 'main', 'prompt', {}],
  [2.5, 'main', 'tool_start', { tool: 'Read', summary: 'README.md' }],
  [4.5, 'main', 'tool_end', { tool: 'Read', ok: true }],
  [5.0, 'main', 'tool_start', { tool: 'Grep', summary: '/useAuth/' }],
  [7.0, 'main', 'tool_end', { tool: 'Grep', ok: true }],
  [7.5, 'main', 'tool_start', { tool: 'Agent', summary: 'Map the API routes', spawnLabel: 'Map the API routes' }],
  [8.0, 'a1', 'agent_start', { agentType: 'Explore' }],
  [8.2, 'main', 'tool_end', { tool: 'Agent', ok: true }],
  [8.6, 'main', 'tool_start', { tool: 'Agent', summary: 'Write unit tests', spawnLabel: 'Write unit tests' }],
  [9.1, 'a2', 'agent_start', { agentType: 'general-purpose' }],
  [9.3, 'main', 'tool_end', { tool: 'Agent', ok: true }],
  [9.7, 'main', 'tool_start', { tool: 'Agent', summary: 'Research the docs', spawnLabel: 'Research the docs' }],
  [10.2, 'a3', 'agent_start', { agentType: 'researcher' }],
  [10.4, 'main', 'tool_end', { tool: 'Agent', ok: true }],
  [11.0, 'a1', 'tool_start', { tool: 'Glob', summary: 'src/**/*.ts' }],
  [11.5, 'a2', 'tool_start', { tool: 'Read', summary: 'auth.ts' }],
  [12.0, 'a3', 'tool_start', { tool: 'WebSearch', summary: 'oauth pkce flow' }],
  [12.5, 'main', 'tool_start', { tool: 'TodoWrite', summary: 'todo' }],
  [13.5, 'main', 'tool_end', { tool: 'TodoWrite', ok: true }],
  [14.0, 'a1', 'tool_end', { tool: 'Glob', ok: true }],
  [14.2, 'a1', 'tool_start', { tool: 'Read', summary: 'routes.ts' }],
  [15.0, 'a2', 'tool_end', { tool: 'Read', ok: true }],
  [15.2, 'a2', 'tool_start', { tool: 'Write', summary: 'auth.test.ts' }],
  [16.0, 'a3', 'tool_end', { tool: 'WebSearch', ok: true }],
  [16.3, 'a3', 'tool_start', { tool: 'WebFetch', summary: 'example.com' }],
  [17.0, 'main', 'tool_start', { tool: 'Edit', summary: 'server.ts' }],
  [19.0, 'main', 'tool_end', { tool: 'Edit', ok: true }],
  [19.2, 'a2', 'tool_end', { tool: 'Write', ok: true }],
  [19.5, 'a2', 'tool_start', { tool: 'Bash', summary: 'npm test' }],
  [20.0, 'a1', 'tool_end', { tool: 'Read', ok: true }],
  [20.2, 'a1', 'tool_start', { tool: 'mcp__github__search_code', summary: 'github:search_code' }],
  [20.5, 'main', 'tool_start', { tool: 'Bash', summary: 'ls' }],
  [21.5, 'main', 'tool_end', { tool: 'Bash', ok: true }],
  [22.0, 'main', 'wait', { tool: 'Bash', summary: 'Permission: Bash' }],
  [23.5, 'a2', 'tool_end', { tool: 'Bash', ok: false }],
  [24.0, 'a3', 'tool_end', { tool: 'WebFetch', ok: true }],
  [24.3, 'a3', 'stop', {}],
  [24.5, 'a1', 'tool_end', { tool: 'mcp__github__search_code', ok: true }],
  [25.0, 'a2', 'tool_start', { tool: 'Edit', summary: 'auth.ts' }],
  [25.4, 'main', 'tool_start', { tool: 'SendMessage', summary: '', talkTo: 'a2', talkKind: 'task' }],
  [25.8, 'main', 'tool_end', { tool: 'SendMessage', ok: true }],
  [30.0, 'main', 'tool_start', { tool: 'Bash', summary: 'git status' }],
  [27.0, 'a1', 'agent_stop', {}],
  [30.8, 'main', 'tool_end', { tool: 'Bash', ok: true }],
  [28.0, 'a2', 'tool_end', { tool: 'Edit', ok: true }],
  [28.3, 'a2', 'tool_start', { tool: 'Bash', summary: 'npm test' }],
  [29.0, 'a3', 'tool_start', { tool: 'Write', summary: 'notes.md' }],
  [31.0, 'a3', 'tool_end', { tool: 'Write', ok: true }],
  [31.5, 'a3', 'agent_stop', {}],
  [32.0, 'a2', 'tool_end', { tool: 'Bash', ok: true }],
  [32.5, 'a2', 'agent_stop', {}],
  [31.2, 'main', 'tool_start', { tool: 'mcp__docs__fetch_page', summary: 'docs:fetch_page' }],
  [32.4, 'main', 'tool_end', { tool: 'mcp__docs__fetch_page', ok: false }],
  [34.0, 'main', 'tool_start', { tool: 'mcp__chat__reply', summary: 'chat:reply' }],
  [35.2, 'main', 'tool_end', { tool: 'mcp__chat__reply', ok: true }],
  [36.2, 'main', 'tool_start', { tool: 'Bash', summary: 'git push' }],
  [37.6, 'main', 'tool_end', { tool: 'Bash', ok: true }],
  [38.0, 'main', 'compact', { summary: 'auto' }],
  [41.0, 'main', 'stop', {}],
  [52.0, 'main', 'session_end', {}],
];

const STATION = {
  Read: 'microscope', Grep: 'microscope', Glob: 'microscope', Edit: 'computer', Write: 'computer',
  WebSearch: 'antenna', WebFetch: 'antenna', Agent: 'summon', TodoWrite: 'console', SendMessage: 'talk',
};

function stationOf(tool, summary) {
  if (!tool) return undefined;
  if (tool.startsWith('mcp__')) return 'tube';
  if (tool === 'Bash') return /push|deploy/.test(summary || '') ? 'rocket' : /test|build/.test(summary || '') ? 'centrifuge' : 'flask';
  return STATION[tool] || 'console';
}

/** Start the demo loop. emit(events[]). Returns stop(). */
export function startDemo(emit, { speed = 1, loopGapSec = 4 } = {}) {
  let timers = [];
  let round = 0;
  let lastSummary = {};
  const runOnce = () => {
    round++;
    const sid = `${SID}-${round}`;
    const t0 = Date.now();
    for (const [sec, aid, type, extra] of SCRIPT) {
      timers.push(setTimeout(() => {
        const ev = { ts: Date.now(), sid, aid, type, ...extra };
        if (type === 'tool_start') lastSummary[aid] = extra.summary;
        if (extra.tool) ev.station = stationOf(extra.tool, extra.summary || lastSummary[aid]);
        if (type === 'tool_end') ev.summary = lastSummary[aid] || '';
        if (aid === 'main' && round > 1 && type === 'session') ev.summary = 'loop';
        emit([ev]);
      }, (sec * 1000) / speed));
    }
    const total = SCRIPT[SCRIPT.length - 1][0] + loopGapSec;
    timers.push(setTimeout(runOnce, (total * 1000) / speed));
    void t0;
  };
  runOnce();
  return () => { for (const t of timers) clearTimeout(t); timers = []; };
}

export const DEMO_SCRIPT = SCRIPT;
