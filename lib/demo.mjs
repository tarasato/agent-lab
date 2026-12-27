// Demo mode: a synthetic session (no real data) replayed in a loop.

const SID = 'demo-session';

// [secondsFromStart, aid, type, extra]
const SCRIPT = [
  [0.0, 'main', 'session', { cwd: 'demo-app' }],
  [1.5, 'main', 'prompt', { source: 'telegram' }],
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
  [44.0, 'main', 'prompt', { source: 'terminal' }],
  [51.5, 'main', 'tool_start', { tool: 'Read', summary: 'CHANGELOG.md' }],
  [52.5, 'main', 'tool_end', { tool: 'Read', ok: true }],
  [53.0, 'main', 'stop', {}],
  [60.0, 'main', 'session_end', {}],
];

/**
 * Swarm scenario: a workflow fans out to 50 researchers in phases (Implement → Review → Fix →
 * Verify), so the lab grows to bigger tiers and shrinks back afterwards. Deterministic.
 */
export function swarmScript() {
  const out = [];
  const add = (sec, aid, type, extra = {}) => out.push([Math.round(sec * 100) / 100, aid, type, extra]);
  const tool = (sec, aid, name, summary, dur, ok = true) => { add(sec, aid, 'tool_start', { tool: name, summary }); add(sec + dur, aid, 'tool_end', { tool: name, ok }); };
  const files = ['auth.ts', 'routes.ts', 'db.ts', 'cache.ts', 'api.ts', 'user.ts', 'billing.ts', 'mail.ts', 'search.ts', 'jobs.ts', 'queue.ts', 'log.ts'];
  const meta = (phase, label) => ({ agentType: 'workflow-subagent', label, phase, batch: 'wf_demo1' });
  // the head reads and plans
  add(0, 'main', 'session', { cwd: 'demo-app' });
  add(1.5, 'main', 'prompt', { source: 'telegram' });
  tool(2.5, 'main', 'Read', 'PLAN.md', 2);
  tool(5, 'main', 'TodoWrite', 'todo', 1.5);
  // The script explicitly declares the pipeline. No task count is promised.
  for (const phase of ['Implement', 'Review', 'Fix', 'Verify']) {
    add(7.5, 'main', 'workflow', { batch: 'wf_demo1', label: 'Release', phase, runState: 'running' });
  }
  add(12, 'pre', 'agent_start', { ...meta('Implement', 'cache'), batch: 'wf_warmup' });
  add(18, 'pre', 'agent_stop');
  add(34, 'audit', 'agent_start', { ...meta('Review', 'dependencies'), batch: 'wf_audit' });
  add(82, 'audit', 'agent_stop');
  for (let i = 2; i <= 20; i++) {
    const aid = 'v' + i;
    add(57 + i * 0.15, aid, 'agent_start', meta('Verify', 'test:' + i));
    add(65 + i * 0.5, aid, 'agent_stop');
  }
  add(75, 'main', 'workflow', { batch: 'wf_demo1', runState: 'done' });
  // Implement: 12 agents, 0.25 s apart
  tool(7.5, 'main', 'Workflow', 'implement-review-fix', 4);
  for (let i = 0; i < 12; i++) {
    const a = `i${i + 1}`, s0 = 8 + i * 0.25, f = files[i];
    add(s0, a, 'agent_start', meta('Implement', `impl:A${i + 1}`));
    tool(s0 + 1, a, 'Read', f, 1.5);
    tool(s0 + 3, a, 'Edit', f, 3);
    tool(s0 + 7, a, 'Bash', 'npm test', 3, !(i === 3 || i === 8));
    if (i === 3 || i === 8) { tool(s0 + 11, a, 'Edit', f, 2); tool(s0 + 14, a, 'Bash', 'npm test', 3); }
    if (i === 5) { add(s0 + 11, a, 'wait', { tool: 'Bash', summary: 'Permission: Bash' }); add(s0 + 15, a, 'tool_end', { tool: 'Bash', ok: true }); }
    if (i === 10) { add(s0 + 11, a, 'stop'); tool(s0 + 17, a, 'Read', 'notes.md', 2); }
    if (i % 4 === 1) tool(s0 + 20, a, 'Grep', '/TODO/', 2);
    const early = i % 3 === 0 && i !== 3;
    if (early) add(s0 + 30, a, 'stop'); // done early: coffee until the phase ends
    add(early ? 53 + i * 0.3 : 47 + i * 0.5, a, 'agent_stop');
  }
  // Review: 12 agents
  tool(29.5, 'main', 'Workflow', 'review', 2);
  for (let j = 0; j < 12; j++) {
    const a = `r${j + 1}`, s0 = 30 + j * 0.3, f = files[(j + 5) % 12];
    add(s0, a, 'agent_start', meta('Review', `review:A${j + 1}`));
    tool(s0 + 1, a, 'Read', f, 2);
    tool(s0 + 4, a, 'Grep', '/export/', 1.5);
    tool(s0 + 7, a, 'Read', files[(j + 6) % 12], 3);
    tool(s0 + 12, a, 'Write', 'review.md', 2);
    if (j % 3 === 2) add(s0 + 13, a, 'stop'); // finished early: coffee
    add(52 + j * 0.6, a, 'agent_stop', j === 1 ? { ok: false } : {});
  }
  // Fix: 6 agents
  tool(43.5, 'main', 'Workflow', 'fix', 2);
  for (let k = 0; k < 6; k++) {
    const a = `f${k + 1}`, s0 = 44 + k * 0.4, f = files[k * 2];
    add(s0, a, 'agent_start', meta('Fix', `fix:A${k + 1}`));
    tool(s0 + 1.5, a, 'Edit', f, 2.5);
    tool(s0 + 5, a, 'Bash', 'npm test', 3, k !== 2);
    tool(s0 + 10, a, 'Edit', f, 2);
    add(58.5 + k * 0.4, a, 'agent_stop');
  }
  // Verify + ship
  tool(56.5, 'main', 'Workflow', 'verify', 1);
  add(57, 'v1', 'agent_start', meta('Verify', 'verify'));
  tool(58, 'v1', 'Bash', 'npm test', 4);
  add(64, 'v1', 'agent_stop');
  tool(63, 'main', 'Bash', 'git push', 1.5);
  tool(66, 'main', 'mcp__chat__reply', 'chat:reply', 1.5);
  add(70, 'main', 'stop');
  add(114, 'main', 'session_end'); // the lab shrinks back to the classic room before the loop restarts
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * World scenario: three sessions = three countries. 'Aurora' and 'Brimstone' are busy and send
 * messages across the sea (SendMessage to the other session, a hand-back from a peer); 'Cinder'
 * went quiet 15 minutes ago (asleep) and still receives a message. Rows: [sec, sid, aid, type, extra].
 * Deterministic; `old: true` rows are stamped 15 minutes in the past. A background job whose id ends
 * with -r is another one in every round, `said: true` = it just printed something.
 */
export const WORLD_SIDS = { a: 'world-aurora', b: 'world-brimstone', c: 'world-cinder' };
export function worldScript() {
  const { a: A, b: B, c: C } = WORLD_SIDS;
  const out = [];
  const add = (sec, sid, aid, type, extra = {}) => out.push([Math.round(sec * 100) / 100, sid, aid, type, extra]);
  const tool = (sec, sid, aid, name, summary, dur, ok = true) => { add(sec, sid, aid, 'tool_start', { tool: name, summary }); add(sec + dur, sid, aid, 'tool_end', { tool: name, ok }); };
  const repo = (key, name, branch) => ({ key, name, branch, kind: 'repo' });
  /** news: [[sec, runState, what it prints], …] */
  const job = (sid, aid, id, label, tool, summary, news) => { for (const [sec, runState, bg] of news) add(sec, sid, aid, 'background', { tool, summary, label, runState, bg: { id, ...bg } }); };
  // the sleeping country: active long ago, then quiet
  add(0, C, 'main', 'session', { cwd: 'cinder-docs', old: true });
  add(0, C, 'main', 'country', { name: 'Cinder', key: 'demo-cinder', old: true });
  add(0, C, 'main', 'repo', { repo: repo('democ0', 'cinder-docs', 'main'), home: true, old: true });
  tool(0.1, C, 'main', 'Read', 'GUIDE.md', 0.2);
  add(0.4, C, 'main', 'stop', { old: true });
  job(C, 'main', 'docs', 'Docs preview server', 'Bash', 'npm start', [[0.3, 'running', { said: true }]]);
  // two servers and a watch run all the time; what the first one wrote last cannot be shown
  job(A, 'main', 'server', 'App dev server', 'Bash', 'npm start', [[0.5, 'running', { said: true, last: 'ready on http://localhost:3000' }]]);
  job(B, 'main', 'deploy', 'Watch the deploy', 'Monitor', '', [[0.5, 'running', {}]]);
  for (const r of out) r[4].old = true;
  // two busy countries
  for (const [sid, name, key, folder] of [[A, 'Aurora', 'demo-aurora', 'aurora-app'], [B, 'Brimstone', 'demo-brimstone', 'brimstone-api']]) {
    add(0, sid, 'main', 'session', { cwd: folder });
    add(0.1, sid, 'main', 'country', { name, key });
    add(0.2, sid, 'main', 'repo', { repo: repo(key.replace('demo-', 'demo').slice(0, 12), folder, 'feat/world'), home: true });
    add(1, sid, 'main', 'prompt', { source: sid === A ? 'telegram' : 'terminal' });
  }
  tool(2, A, 'main', 'Read', 'PLAN.md', 1.5);
  add(3.5, A, 'main', 'tool_start', { tool: 'Agent', summary: 'Build the map', spawnLabel: 'Build the map' });
  add(4, A, 'wa1', 'agent_start', { agentType: 'Explore', label: 'Build the map' });
  add(4.2, A, 'main', 'tool_end', { tool: 'Agent', ok: true });
  add(4.1, A, 'wa1', 'repo', { repo: repo('demoshared01', 'shared-ui', 'main') }); // works in another repo: its own district
  tool(5, A, 'wa1', 'Grep', '/harbour/', 2);
  tool(2.5, B, 'main', 'Bash', 'npm test', 3);
  add(4, B, 'main', 'tool_start', { tool: 'Agent', summary: 'Review the API', spawnLabel: 'Review the API' });
  add(4.5, B, 'wb1', 'agent_start', { agentType: 'general-purpose', label: 'Review the API' });
  add(4.7, B, 'main', 'tool_end', { tool: 'Agent', ok: true });
  add(4.6, B, 'wb1', 'repo', { repo: repo('demoapidocs1', 'api-docs', 'feat/review') });
  tool(5.5, B, 'wb1', 'Read', 'routes.ts', 2);
  // Two node islands in the default mixed view. Cinder stays a sleeping city.
  for (const [aid, label, name] of [['wa2', 'Search', 'WebSearch'], ['wa3', 'Review', 'Edit']]) {
    add(4, A, aid, 'agent_start', { label });
    tool(5, A, aid, name, 'login.ts', 6);
    add(18, A, aid, 'agent_stop');
  }
  add(11.5, A, 'wa2', 'wait', { tool: 'Bash' });
  job(A, 'main', 'server', 'App dev server', 'Bash', 'npm start', [[5, 'running', { said: true, last: 'GET /login 200 in 12 ms' }], [13, 'running', { said: true, last: 'compiled /login in 231 ms' }]]);
  // one job counts its tests, two say a percentage
  job(A, 'main', 'tests-r', 'End to end tests', 'Bash', 'npm test', [[2.5, 'running', {}],
    ...[3, 6, 9, 12, 15, 18, 21, 23].map((n, i) => [4 + i * 1.5, 'running', { n, of: 24, said: true }]), [16, 'done', { said: true }]]);
  job(A, 'wa3', 'build-r', 'Production build', 'Bash', 'npm run build', [[6, 'running', {}],
    ...[12, 35, 58, 62].map((pct, i) => [7 + i * 2, 'running', { pct, said: true }]), [15, 'failed', { said: true }]]);
  job(B, 'wb1', 'contract-r', 'Contract tests', 'Bash', 'npm test', [[7, 'running', {}],
    ...[20, 45, 80].map((pct, i) => [8.3 + i * 1.3, 'running', { pct, said: true }]), [12.4, 'done', { said: true }]]);
  job(B, 'main', 'deploy', 'Watch the deploy', 'Monitor', '', [[9, 'running', { said: true, last: 'pod api-7 is ready' }], [17, 'running', { said: true, last: 'all 3 pods run the new version' }]]);
  const jobs = ['Read', 'Edit', 'Bash', 'WebFetch', 'mcp__demo__check', 'TodoWrite'];
  for (let i = 2; i <= 50; i++) {
    const aid = 'wb' + i;
    add(4.5, B, aid, 'agent_start', { label: 'API ' + i, phase: 'Review', batch: 'wf_api' });
    tool(5, B, aid, jobs[i % jobs.length], i % 12 === 2 ? 'npm test' : 'routes.ts', 10, i !== 14);
    add(20, B, aid, 'agent_stop');
  }
  // Aurora's head writes to Brimstone across the sea
  add(8, A, 'main', 'tool_start', { tool: 'SendMessage', summary: 'Brimstone', talkTo: B, talkKind: 'task' });
  add(8.1, A, 'main', 'xmsg', { k: 'x1', toSid: B, toAid: 'main', kind: 'xsession' });
  add(8.6, A, 'main', 'tool_end', { tool: 'SendMessage', ok: true });
  tool(9.5, B, 'main', 'Edit', 'api.ts', 2.5);
  // Brimstone's reviewer hands back to Aurora
  tool(10, B, 'wb1', 'Write', 'review.md', 2);
  add(12.5, B, 'wb1', 'xmsg', { k: 'x2', toSid: A, toAid: 'main', kind: 'handback' });
  add(13, B, 'wb1', 'agent_stop');
  // inside Aurora: the explorer reports to its head (same country: a walk, not a crossing)
  add(14, A, 'wa1', 'xmsg', { k: 'x3', toSid: A, toAid: 'main', kind: 'handback' });
  add(14.5, A, 'wa1', 'agent_stop');
  // Brimstone writes to the sleeping Cinder (it stays asleep)
  add(16, B, 'main', 'xmsg', { k: 'x4', toSid: C, toAid: 'main', kind: 'xsession' });
  tool(17, A, 'main', 'Bash', 'git push', 1.5);
  tool(19, B, 'main', 'Bash', 'npm test', 2);
  add(22, A, 'main', 'stop');
  add(23, B, 'main', 'stop');
  return out.sort((x, y) => x[0] - y[0]);
}

const STATION = {
  Workflow: 'summon',
  Read: 'microscope', Grep: 'microscope', Glob: 'microscope', Edit: 'computer', Write: 'computer',
  WebSearch: 'antenna', WebFetch: 'antenna', Agent: 'summon', TodoWrite: 'console', SendMessage: 'talk', Monitor: 'flask',
};

function stationOf(tool, summary) {
  if (!tool) return undefined;
  if (tool.startsWith('mcp__')) return 'tube';
  if (tool === 'Bash') return /push|deploy/.test(summary || '') ? 'rocket' : /test|build/.test(summary || '') ? 'centrifuge' : 'flask';
  return STATION[tool] || 'console';
}

/** Start the demo loop. emit(events[]). Returns stop(). */
export function startDemo(emit, { speed = 1, loopGapSec = 4, scenario = 'default' } = {}) {
  if (scenario === 'world') return startWorldDemo(emit, { speed, loopGapSec });
  const script = scenario === 'swarm' ? swarmScript() : SCRIPT;
  const lastSec = script[script.length - 1][0];
  let timers = [];
  let round = 0;
  let lastSummary = {};
  const runOnce = () => {
    timers.length = 0;
    round++;
    const sid = `${SID}-${round}`;
    const startedAt = Date.now();
    // synthetic status line + usage (model, branch, context) so the wall monitor has data
    const tick = () => {
      const el = (Date.now() - startedAt) / 1000;
      const ctx = Math.round(42000 + el * 900);
      emit([
        { ts: Date.now(), sid, aid: 'main', type: 'usage', tokens: { ctx, outDelta: 120 }, model: 'claude-opus-5-5', branch: 'feat/demo-lab' },
        { ts: Date.now(), sid, aid: 'main', type: 'statusline', sl: {
          folder: 'demo-app', model: 'Opus 5.5', effort: 'high', ctxPct: (ctx / 200000) * 100, ctxUsed: ctx, ctxSize: 200000,
          five: { pct: 31 + el / 6, resets: Math.floor(startedAt / 1000) + 2 * 3600 + 17 * 60 },
          seven: { pct: 12, resets: Math.floor(startedAt / 1000) + 3 * 86400 + 5 * 3600 },
          cost: 0.42 + el * 0.011, durationMs: 18 * 60000 + el * 1000, added: 12 + Math.floor(el * 2), removed: 3 + Math.floor(el / 2),
        } },
      ]);
    };
    timers.push(setTimeout(tick, 300));
    for (let k = 2; k < lastSec; k += 2) timers.push(setTimeout(tick, (k * 1000) / speed));
    for (const [sec, aid, type, extra] of script) {
      timers.push(setTimeout(() => {
        const ev = { ts: Date.now(), sid, aid, type, ...extra };
        if (type === 'tool_start') lastSummary[aid] = extra.summary;
        if (extra.tool) ev.station = stationOf(extra.tool, extra.summary || lastSummary[aid]);
        if (type === 'tool_end') ev.summary = lastSummary[aid] || '';
        if (aid === 'main' && round > 1 && type === 'session') ev.summary = 'loop';
        emit([ev]);
      }, (sec * 1000) / speed));
    }
    // Run four complete world cycles beside the original 114 s phased workflow.
    if (scenario === 'swarm') for (let i = 0; i < 4; i++) {
      scheduleWorld(emit, timers, worldScript(), (round - 1) * 4 + i + 1, speed, i * 27);
    }
    const total = lastSec + loopGapSec;
    timers.push(setTimeout(runOnce, (total * 1000) / speed));
  };
  runOnce();
  return () => { for (const t of timers) clearTimeout(t); timers = []; };
}

/** Play worldScript() in a loop (same sessions every round; message keys change per round). */
function startWorldDemo(emit, { speed = 1, loopGapSec = 4 } = {}) {
  const script = worldScript();
  const lastSec = script[script.length - 1][0];
  let timers = [];
  let round = 0;
  const runOnce = () => {
    timers.length = 0;
    scheduleWorld(emit, timers, script, ++round, speed);
    timers.push(setTimeout(runOnce, ((lastSec + loopGapSec) * 1000) / speed));
  };
  runOnce();
  return () => { for (const t of timers) clearTimeout(t); timers = []; };
}

function scheduleWorld(emit, timers, script, round, speed, offset = 0) {
  const SLEEP_AGO = 15 * 60 * 1000;
  const lastSummary = {};
  for (const [sec, sid, aid, type, extra] of script) {
    if (extra.old && round > 1) continue; // the sleeping country only wakes up once (long ago)
    timers.push(setTimeout(() => {
      const { old, ...rest } = extra;
      const ev = { ts: old ? Date.now() - SLEEP_AGO + sec * 1000 : Date.now(), sid, aid, type, ...rest };
      const key = sid + '/' + aid;
      if (type === 'tool_start') lastSummary[key] = rest.summary;
      if (rest.tool) ev.station = stationOf(rest.tool, rest.summary || lastSummary[key]);
      if (type === 'tool_end') ev.summary = lastSummary[key] || '';
      if (type === 'xmsg') ev.k = `${rest.k}-r${round}`;
      if (type === 'background') ev.bg = { ...rest.bg, id: rest.bg.id.replace(/-r$/, `-r${round}`), ...(rest.bg.said && { said: ev.ts }) };
      emit([ev]);
    }, (offset * 1000 + Math.max(1, sec * 1000)) / speed));
  }
}

export const DEMO_SCRIPT = SCRIPT;
