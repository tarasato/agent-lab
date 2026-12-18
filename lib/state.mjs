// Shared reducer: the server and the browser apply the same events to the same model.
// Pure ES module, no Node or DOM imports.

export const FEED_MAX = 120;
export const AGENTS_MAX = 40;
const DONE_KEEP_MS = 10 * 60 * 1000;

export function createState() {
  return { sessions: {}, feed: [], seq: 0 };
}

function newAgent(sid, aid, ts) {
  return {
    id: aid, sid,
    kind: aid === 'main' ? 'head' : 'researcher',
    label: aid === 'main' ? '' : '',
    agentType: '',
    status: aid === 'main' ? 'idle' : 'working',
    station: aid === 'main' ? 'coffee' : 'console',
    summary: '',
    tool: '',
    since: ts,
    startedAt: ts, endedAt: null, lastAt: ts,
    tools: {}, toolTotal: 0,
    tokens: { ctx: 0, out: 0 },
    result: null, // { station, ok, at }
    waiting: false,
  };
}

function session(state, sid, ts) {
  let s = state.sessions[sid];
  if (!s) {
    s = state.sessions[sid] = { id: sid, label: '', startedAt: ts, lastAt: ts, ended: false, agents: {}, pendingLabels: [] };
  }
  return s;
}

function agent(s, aid, ts) {
  let a = s.agents[aid];
  if (!a) {
    a = s.agents[aid] = newAgent(s.id, aid, ts);
    if (aid !== 'main' && s.pendingLabels.length) a.label = s.pendingLabels.shift();
    prune(s, ts);
  }
  return a;
}

function prune(s, ts) {
  const ids = Object.keys(s.agents).filter((k) => k !== 'main');
  for (const k of ids) {
    const a = s.agents[k];
    if (a.status === 'done' && a.endedAt && ts - a.endedAt > DONE_KEEP_MS) delete s.agents[k];
  }
  const left = Object.values(s.agents).filter((a) => a.id !== 'main').sort((a, b) => a.lastAt - b.lastAt);
  while (left.length > AGENTS_MAX) delete s.agents[left.shift().id];
}

function setActivity(a, station, summary, tool, ts) {
  if (a.station !== station || a.summary !== summary) a.since = ts;
  a.station = station;
  a.summary = summary || '';
  a.tool = tool || '';
}

/** Apply one event. Mutates and returns `state`. Returns feed entry via state.lastFeed. */
export function applyEvent(state, ev) {
  if (!ev || !ev.type) return state;
  const ts = ev.ts || Date.now();
  const s = session(state, ev.sid || 'session', ts);
  s.lastAt = Math.max(s.lastAt, ts);
  if (ev.cwd && !s.label) s.label = ev.cwd;
  const aid = ev.aid || 'main';
  state.lastFeed = null;

  if (ev.type === 'usage') {
    const a = agent(s, aid, ts);
    if (ev.tokens) {
      if (Number.isFinite(ev.tokens.ctx)) a.tokens.ctx = ev.tokens.ctx;
      if (Number.isFinite(ev.tokens.out)) a.tokens.out = ev.tokens.out;
      if (Number.isFinite(ev.tokens.outDelta)) a.tokens.out += ev.tokens.outDelta;
    }
    return state;
  }

  const a = agent(s, aid, ts);
  a.lastAt = Math.max(a.lastAt, ts);
  if (aid !== 'main' && a.status === 'done' && ev.type !== 'agent_stop') {
    // late events from a finished agent: ignore for animation
  }

  switch (ev.type) {
    case 'session':
      s.ended = false;
      a.status = 'idle'; setActivity(a, 'coffee', '', '', ts);
      break;
    case 'prompt':
      a.status = 'working'; a.waiting = false; setActivity(a, 'console', '', '', ts);
      break;
    case 'think':
      if (a.status !== 'done') { a.status = 'working'; a.waiting = false; setActivity(a, 'console', '', '', ts); }
      break;
    case 'tool_start':
      if (a.status === 'done') break;
      a.status = 'working'; a.waiting = false;
      setActivity(a, ev.station || 'console', ev.summary, ev.tool, ts);
      if (ev.tool) { a.tools[ev.tool] = (a.tools[ev.tool] || 0) + 1; a.toolTotal++; }
      if (ev.spawnLabel) { s.pendingLabels.push(ev.spawnLabel); if (s.pendingLabels.length > 20) s.pendingLabels.shift(); }
      break;
    case 'tool_end':
      a.waiting = false;
      if (a.status === 'waiting') a.status = 'working';
      if (typeof ev.ok === 'boolean' && ev.station) a.result = { station: ev.station, ok: ev.ok, at: ts };
      break;
    case 'wait':
      if (a.status === 'done') break;
      a.status = 'waiting'; a.waiting = true;
      setActivity(a, 'waiting', ev.summary || a.summary, ev.tool || a.tool, ts);
      break;
    case 'agent_start':
      a.status = 'working'; a.endedAt = null;
      if (ev.label) a.label = ev.label;
      if (ev.agentType) a.agentType = ev.agentType;
      if (!a.label && s.pendingLabels.length) a.label = s.pendingLabels.shift();
      if (!a.label) a.label = a.agentType || 'researcher';
      setActivity(a, 'console', '', '', ts);
      break;
    case 'agent_stop':
      a.status = 'done'; a.waiting = false; a.endedAt = ts;
      setActivity(a, 'console', '', '', ts);
      break;
    case 'stop':
      a.status = 'idle'; a.waiting = false;
      setActivity(a, 'coffee', '', '', ts);
      break;
    case 'compact':
      a.status = 'working'; setActivity(a, 'recycle', ev.summary || '', '', ts);
      break;
    case 'session_end':
      s.ended = true;
      a.status = 'idle'; setActivity(a, 'coffee', '', '', ts);
      for (const o of Object.values(s.agents)) if (o.id !== 'main' && o.status !== 'done') { o.status = 'done'; o.endedAt = ts; }
      break;
    default:
      return state;
  }

  if (ev.type !== 'think') {
    const entry = {
      n: ++state.seq, ts, sid: s.id, aid, label: a.kind === 'head' ? '' : a.label,
      type: ev.type, station: ev.station || a.station, summary: ev.summary || '', tool: ev.tool || '', ok: ev.ok,
    };
    if (!(ev.type === 'tool_end' && ev.ok !== false)) { // keep feed readable: only failed ends
      state.feed.push(entry);
      if (state.feed.length > FEED_MAX) state.feed.splice(0, state.feed.length - FEED_MAX);
      state.lastFeed = entry;
    }
  }
  return state;
}

/** Most recently active session id (or null). */
export function latestSession(state) {
  let best = null;
  for (const s of Object.values(state.sessions)) if (!best || s.lastAt > best.lastAt) best = s;
  return best ? best.id : null;
}

/** JSON-safe copy for sending a snapshot. */
export function snapshot(state) {
  return JSON.parse(JSON.stringify({ sessions: state.sessions, feed: state.feed, seq: state.seq }));
}
