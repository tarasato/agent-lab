// Shared reducer: the server and the browser apply the same events to the same model.
// Pure ES module, no Node or DOM imports.
import { isWorkflow } from './runs.mjs';
export const FEED_MAX = 300;
export const AGENTS_MAX = 120;
export const REPOS_MAX = 8; // repos remembered per session
export const LINKS_MAX = 40; // messages between agents / sessions remembered for the messenger
export const LINK_KEEP_MS = 2 * 60 * 1000;
export const LINK_KINDS = ['send', 'handback', 'xsession'];
export const DONE_KEEP_MS = 10 * 60 * 1000;
export const JOBS_MAX = 64; // background jobs remembered per session
export function createState() {
    return { sessions: {}, feed: [], seq: 0, links: [] };
}
/** Drop links older than LINK_KEEP_MS (and keep at most LINKS_MAX). Returns state.links. */
export function pruneLinks(state, now = Date.now()) {
    if (!Array.isArray(state.links))
        state.links = [];
    const L = state.links.filter((l) => l && now - l.at <= LINK_KEEP_MS);
    if (L.length > LINKS_MAX)
        L.splice(0, L.length - LINKS_MAX);
    state.links = L;
    return L;
}
const sameEnd = (x, y) => x.sid === y.sid && x.aid === y.aid;
/**
 * Remember one message between agents (k = dedupe key). The same message seen from both ends
 * (the sender's tool call, then the receiver's inbound record: k starts with 'in:') is kept once.
 */
export function addLink(state, link) {
    const L = pruneLinks(state, link.at);
    if (L.some((l) => l.k === link.k))
        return false;
    const inb = (k) => k.startsWith('in:');
    if (L.some((l) => inb(l.k) !== inb(link.k) && sameEnd(l.from, link.from) && sameEnd(l.to, link.to) && Math.abs(l.at - link.at) < 15000))
        return false;
    L.push(link);
    if (L.length > LINKS_MAX)
        L.splice(0, L.length - LINKS_MAX);
    return true;
}
function newAgent(sid, aid, ts) {
    return {
        id: aid, sid,
        kind: aid === 'main' ? 'head' : 'researcher',
        label: aid === 'main' ? '' : '',
        agentType: '',
        phase: '', batch: '', // workflow phase name + run (script-authored, never message text)
        status: aid === 'main' ? 'idle' : 'working',
        station: aid === 'main' ? 'coffee' : 'console',
        summary: '',
        tool: '',
        since: ts,
        startedAt: ts, endedAt: null, lastAt: ts,
        tools: {}, toolTotal: 0,
        tokens: { ctx: 0, out: 0 },
        result: null, // { station, ok, at }
        repo: '', // key of the repo it works in ('' = unknown)
        waiting: false,
    };
}
function session(state, sid, ts) {
    let s = state.sessions[sid];
    if (!s) {
        s = state.sessions[sid] = { id: sid, label: '', startedAt: ts, lastAt: ts, ended: false, hasActivity: false, agents: {}, pendingLabels: [], spawns: {}, talk: null, mail: null, status: { model: '', branch: '', add: 0, del: 0 }, sl: null, repos: {}, homeRepo: '' };
    }
    return s;
}
function agent(s, aid, ts) {
    let a = s.agents[aid];
    if (!a) {
        a = s.agents[aid] = newAgent(s.id, aid, ts);
        prune(s, ts);
    }
    return a;
}
// Keep the small timeline record when an agent leaves the live roster.
function retire(s, a) {
    if (a.status === 'done' && isWorkflow(a)) {
        const { id, batch, phase, label, startedAt, endedAt, outcome } = a;
        const parentId = a.parentId || (a.parentToolUseId ? s.spawns[a.parentToolUseId]?.parent : undefined);
        const rows = s.retired ||= [];
        rows.push({ id, batch, phase, label, startedAt, endedAt, outcome, parentId });
        if (rows.length > AGENTS_MAX * 10)
            rows.shift();
    }
    delete s.agents[a.id];
}
function prune(s, ts) {
    const ids = Object.keys(s.agents).filter((k) => k !== 'main');
    for (const k of ids) {
        const a = s.agents[k];
        if (a.status === 'done' && a.endedAt && ts - a.endedAt > DONE_KEEP_MS)
            retire(s, a);
    }
    // A burst of short tasks must not evict an older agent that is still working.
    const left = Object.values(s.agents).filter((a) => a.id !== 'main');
    if (left.length <= AGENTS_MAX)
        return;
    left.sort((a, b) => Number(b.status === 'done') - Number(a.status === 'done') || a.lastAt - b.lastAt);
    while (left.length > AGENTS_MAX)
        retire(s, left.shift());
}
/** Which background jobs are kept when there are too many: those that run, then those that ended last. */
export function jobRank(a, b) {
    return Number(a.endedAt !== null) - Number(b.endedAt !== null) || (b.endedAt ?? b.at) - (a.endedAt ?? a.at) || b.at - a.at || (a.id < b.id ? -1 : 1);
}
/**
 * A background job started, got further or ended (its end also goes into the event log). It belongs to
 * a session that is known and wakes nobody up. What is over stays over, and an end alone tells nothing.
 */
function background(state, ev, ts) {
    const s = state.sessions[ev.sid], { bg, runState } = ev;
    if (!s || !bg || !runState)
        return;
    const rows = (s.background || []).filter((j) => j.endedAt === null || ts - j.endedAt <= DONE_KEEP_MS);
    const i = rows.findIndex((j) => j.id === bg.id), was = rows[i], over = runState !== 'running';
    if (was ? was.endedAt !== null : over)
        return;
    const { n, of, pct } = over && was && bg.n === undefined && bg.pct === undefined ? was : bg; // it ended there
    const said = bg.said ?? was?.said, last = bg.last ?? (over ? was?.last : undefined);
    const job = {
        id: bg.id, aid: was ? was.aid : ev.aid || 'main', kind: was ? was.kind : ev.tool === 'Monitor' ? 'watch' : 'shell',
        label: was ? was.label : ev.label || '', station: was ? was.station : ev.station || 'flask',
        at: was ? was.at : ts, endedAt: over ? Math.max(ts, was.at) : null, state: runState,
        ...(n !== undefined && { n, of }), ...(pct !== undefined && { pct }), ...(said !== undefined && { said }), ...(last !== undefined && { last }),
    };
    if (was)
        rows[i] = job;
    else
        rows.push(job);
    if (rows.length > JOBS_MAX)
        rows.splice(rows.indexOf([...rows].sort(jobRank)[JOBS_MAX]), 1);
    s.background = rows;
    if (!over)
        return;
    const entry = {
        n: ++state.seq, ts, sid: s.id, aid: job.aid, label: s.agents[job.aid]?.label || '', type: ev.type, station: job.station,
        summary: job.label, tool: ev.tool || '', ...(runState !== 'stopped' && { ok: runState === 'done' }),
    };
    feed(state, entry);
}
function feed(state, entry) {
    state.feed.push(entry);
    if (state.feed.length > FEED_MAX)
        state.feed.splice(0, state.feed.length - FEED_MAX);
    state.lastFeed = entry;
}
/** Keep at most REPOS_MAX repos per session: the oldest `at` goes first (never the home repo). */
function pruneRepos(s) {
    const keys = Object.keys(s.repos);
    if (keys.length <= REPOS_MAX)
        return;
    const drop = keys.filter((k) => k !== s.homeRepo).sort((x, y) => s.repos[x].at - s.repos[y].at).slice(0, keys.length - REPOS_MAX);
    for (const k of drop) {
        delete s.repos[k];
        for (const a of Object.values(s.agents))
            if (a.repo === k)
                a.repo = '';
    }
}
/**
 * Repos of a session for display: home first, then the most recent; at most `max` (+ how many more).
 * order 'first': home first, then in the order they were first seen — stable, for the world map
 * (a repo touched again must not reshuffle the districts and rebuild the world).
 */
export function sessionRepos(s, max = 4, order = 'recent') {
    if (!s || !s.repos)
        return { list: [], more: 0 };
    const all = Object.entries(s.repos).map(([key, r]) => ({ key, ...r, home: key === s.homeRepo }));
    const firstOf = (r) => (Number.isFinite(r.first) ? r.first : r.at);
    if (order === 'first')
        all.sort((a, b) => (+b.home - +a.home) || (firstOf(a) - firstOf(b)) || (a.key < b.key ? -1 : 1));
    else
        all.sort((a, b) => (+b.home - +a.home) || (b.at - a.at) || (a.key < b.key ? -1 : 1));
    return { list: all.slice(0, max), more: Math.max(0, all.length - max) };
}
/** Find the agent a message is addressed to (id, id suffix or display label). */
export function resolveAgent(s, ref) {
    if (!ref)
        return null;
    const r = String(ref);
    if (r === 'main')
        return 'main';
    if (s.agents[r])
        return r;
    for (const a of Object.values(s.agents)) {
        if (a.id === 'main')
            continue;
        if (a.id.endsWith(r) || r.endsWith(a.id) || (a.label && a.label === r))
            return a.id;
    }
    return null;
}
function dropPending(s, label) {
    const k = s.pendingLabels.indexOf(label);
    if (k >= 0)
        s.pendingLabels.splice(k, 1);
}
function setActivity(a, station, summary, tool, ts) {
    if (a.station !== station || a.summary !== summary)
        a.since = ts;
    a.station = station;
    a.summary = summary || '';
    a.tool = tool || '';
}
/** Apply one event. Mutates and returns `state`. Returns feed entry via state.lastFeed. */
export function applyEvent(state, ev) {
    if (!ev || !ev.type)
        return state;
    const ts = ev.ts || Date.now();
    // country / xmsg: no activity, so they never wake a sleeping session up (lastAt stays)
    if (ev.type === 'country') {
        const cs = state.sessions[ev.sid];
        if (cs && ev.key)
            cs.country = { name: ev.name || '', key: ev.key, ...(ev.by ? { by: ev.by } : {}) };
        state.lastFeed = null;
        return state;
    }
    if (ev.type === 'background') {
        state.lastFeed = null;
        background(state, ev, ts);
        return state;
    }
    // Forget expired sessions and empty launches, including a lone SessionEnd.
    if (ev.type === 'session_gone' || (ev.type === 'session_end' && !state.sessions[ev.sid]?.hasActivity)) {
        delete state.sessions[ev.sid];
        state.lastFeed = null;
        return state;
    }
    if (ev.type === 'xmsg') {
        state.lastFeed = null;
        if (!ev.k || !ev.toSid || !ev.kind || !LINK_KINDS.includes(ev.kind))
            return state;
        const from = { sid: ev.sid || 'session', aid: ev.aid || 'main' }, to = { sid: ev.toSid, aid: ev.toAid || 'main' };
        const added = addLink(state, { k: ev.k, from, to, kind: ev.kind, at: ts });
        const fses = state.sessions[from.sid];
        // same session: the talk animation, but only for a message the tool call has not shown already
        // (a duplicate of the SendMessage link keeps its talk), with the kinds talkInfo() gives
        if (added && to.sid === from.sid && fses && fses.agents[from.aid]) {
            const kind = ev.kind === 'handback' || (from.aid !== 'main' && to.aid === 'main') ? 'report' : from.aid === 'main' ? 'task' : 'chat';
            fses.talk = { from: from.aid, to: to.aid, kind, at: ts };
        }
        return state;
    }
    const s = session(state, ev.sid || 'session', ts);
    if (ev.type === 'workflow') {
        state.lastFeed = null;
        if (!ev.batch)
            return state;
        const rows = s.workflow ||= [];
        rows.push({ ts, batch: ev.batch, label: ev.label, phase: ev.phase, runState: ev.runState });
        if (rows.length > 256)
            rows.shift();
        return state;
    }
    // SessionStart, folder/status metadata and idle notifications do not earn a country.
    // Backfill can supply only a usage record for a real, already quiet session.
    if (['prompt', 'think', 'tool_start', 'tool_end', 'wait', 'agent_start', 'compact'].includes(ev.type)
        || (ev.type === 'usage' && ev.tokens && Object.values(ev.tokens).some(n => n > 0)))
        s.hasActivity = true;
    s.lastAt = Math.max(s.lastAt, ts);
    if (ev.cwd && !s.label)
        s.label = ev.cwd;
    const aid = ev.aid || 'main';
    state.lastFeed = null;
    if (!s.status)
        s.status = { model: '', branch: '', add: 0, del: 0 };
    // a sub-agent may run in a mode of its own: it only speaks for the session while nothing else has
    if (ev.perm && (aid === 'main' || !s.status.perm))
        s.status.perm = ev.perm;
    if (ev.agent)
        s.agent = ev.agent;
    if (ev.type === 'statusline') {
        if (ev.sl)
            s.sl = { ...ev.sl, at: ts };
        return state;
    }
    if (ev.type === 'repo') {
        const r = ev.repo;
        if (!r || !r.key)
            return state;
        if (!s.repos || typeof s.repos !== 'object')
            s.repos = {};
        if (typeof s.homeRepo !== 'string')
            s.homeRepo = '';
        const was = s.repos[r.key];
        // `first` (first seen) orders the map's districts; `at` (last touched) the status rows + pruning
        s.repos[r.key] = { name: r.name || '', branch: r.branch || '', kind: r.kind || 'repo', at: ts, first: was ? (Number.isFinite(was.first) ? was.first : was.at) : ts };
        if (ev.home)
            s.homeRepo = r.key;
        else
            agent(s, aid, ts).repo = r.key;
        pruneRepos(s);
        return state;
    }
    if (ev.type === 'usage') {
        if (aid === 'main') {
            if (ev.model)
                s.status.model = ev.model;
            if (ev.branch)
                s.status.branch = ev.branch;
        }
        const a = agent(s, aid, ts);
        if (ev.tokens) {
            if (Number.isFinite(ev.tokens.ctx))
                a.tokens.ctx = ev.tokens.ctx;
            if (Number.isFinite(ev.tokens.out))
                a.tokens.out = ev.tokens.out;
            if (Number.isFinite(ev.tokens.outDelta))
                a.tokens.out += ev.tokens.outDelta;
        }
        if (ev.rate && !(a.rate && a.rate.at > ev.rate.at))
            a.rate = { tps: ev.rate.tps, at: ev.rate.at };
        return state;
    }
    const a = agent(s, aid, ts);
    a.lastAt = Math.max(a.lastAt, ts);
    if (aid !== 'main') {
        if (ev.perm)
            a.perm = ev.perm;
        if (ev.parentToolUseId) {
            a.parentToolUseId = ev.parentToolUseId;
            const sp = (s.spawns || {})[ev.parentToolUseId];
            if (sp) {
                if (!a.label && !ev.label) {
                    a.label = sp.label;
                    dropPending(s, sp.label);
                }
                if (!a.agentType && sp.type)
                    a.agentType = sp.type;
            }
        }
        if (ev.label && !a.label) {
            a.label = ev.label;
            dropPending(s, ev.label);
        }
        if (ev.agentType && !a.agentType)
            a.agentType = ev.agentType;
        if (ev.phase && !a.phase)
            a.phase = ev.phase;
        if (ev.batch && !a.batch)
            a.batch = ev.batch;
    }
    if (aid !== 'main' && a.status === 'done' && ev.type !== 'agent_stop') {
        // late events from a finished agent: ignore for animation
    }
    if (ev.ok === false && (ev.type === 'stop' || ev.type === 'agent_stop' || ev.type === 'session_end')) {
        a.result = { station: a.station, ok: false, at: ts };
    }
    switch (ev.type) {
        case 'session':
            s.ended = false;
            a.status = 'idle';
            setActivity(a, 'coffee', '', '', ts);
            break;
        case 'prompt':
            if (ev.source !== 'watch')
                delete a.watch;
            else if (a.status === 'idle')
                a.watch = 'over';
            if (ev.source !== 'watch' && ev.source !== 'task')
                s.mail = { at: ts, source: ev.source || 'terminal' };
            a.status = 'working';
            a.waiting = false;
            setActivity(a, 'console', '', '', ts);
            break;
        case 'think':
            if (a.status !== 'done') {
                a.status = 'working';
                a.waiting = false;
                setActivity(a, 'console', '', '', ts);
            }
            break;
        case 'tool_start':
            if (a.status === 'done')
                break;
            a.status = 'working';
            a.waiting = false;
            setActivity(a, ev.station || 'console', ev.summary, ev.tool, ts);
            a.toolAt = ts; // every tool call (since only moves when the activity changes)
            if (ev.tool) {
                a.tools[ev.tool] = (a.tools[ev.tool] || 0) + 1;
                a.toolTotal++;
            }
            if (a.watch && ev.tool === 'Monitor')
                a.watch = 'again';
            if (ev.lines) {
                s.status.add += ev.lines.add || 0;
                s.status.del += ev.lines.del || 0;
            }
            if (ev.talkKind) {
                const to = resolveAgent(s, ev.talkTo);
                s.talk = { from: aid, to: to || '', kind: ev.talkKind, at: ts };
                if (to && to !== aid && ev.toolUseId)
                    addLink(state, { k: ev.toolUseId, from: { sid: s.id, aid }, to: { sid: s.id, aid: to }, kind: ev.talkKind === 'report' ? 'handback' : 'send', at: ts });
            }
            if (ev.spawnLabel || (aid !== 'main' && ev.station === 'summon')) {
                if (ev.spawnLabel) {
                    s.pendingLabels.push(ev.spawnLabel);
                    if (s.pendingLabels.length > 64)
                        s.pendingLabels.shift();
                }
                if (ev.toolUseId) {
                    s.spawns = s.spawns || {};
                    s.spawns[ev.toolUseId] = { label: ev.spawnLabel || '', type: ev.spawnType || '', ...(aid !== 'main' ? { parent: aid } : {}) };
                    const keys = Object.keys(s.spawns);
                    if (keys.length > 300)
                        delete s.spawns[keys[0]];
                }
            }
            break;
        case 'tool_end':
            a.waiting = false;
            if (a.status === 'waiting')
                a.status = 'working';
            if (typeof ev.ok === 'boolean' && ev.station)
                a.result = { station: ev.station, ok: ev.ok, at: ts };
            break;
        case 'wait':
            if (a.status === 'done')
                break;
            a.status = 'waiting';
            a.waiting = true;
            setActivity(a, 'waiting', ev.summary || a.summary, ev.tool || a.tool, ts);
            break;
        case 'agent_start':
            if (a.endedAt !== null && isWorkflow(a)) {
                a.startedAt = ts;
                a.result = null;
                a.waiting = false;
                delete a.outcome;
            }
            a.status = 'working';
            a.endedAt = null;
            if (ev.label) {
                a.label = ev.label;
                dropPending(s, ev.label);
            }
            else if (!a.label && s.pendingLabels.length)
                a.label = s.pendingLabels.shift();
            if (ev.agentType)
                a.agentType = ev.agentType;
            if (ev.phase && !a.phase)
                a.phase = ev.phase;
            if (ev.batch && !a.batch)
                a.batch = ev.batch;
            setActivity(a, 'console', '', '', ts);
            break;
        case 'agent_stop':
            if (isWorkflow(a)) {
                if (ev.ok === false)
                    a.outcome = 'failed';
                else if (ev.silent && a.status !== 'done')
                    a.outcome = 'stopped';
                else if (ev.ok === true)
                    delete a.outcome;
            }
            a.status = 'done';
            a.waiting = false;
            a.endedAt = ts;
            setActivity(a, 'console', '', '', ts);
            break;
        case 'stop':
            a.status = 'idle';
            a.waiting = false;
            delete a.watch;
            setActivity(a, 'coffee', '', '', ts);
            break;
        case 'compact':
            a.status = 'working';
            setActivity(a, 'recycle', ev.summary || '', '', ts);
            break;
        case 'session_end':
            s.ended = true;
            a.status = 'idle';
            setActivity(a, 'coffee', '', '', ts);
            for (const o of Object.values(s.agents))
                if (o.id !== 'main' && o.status !== 'done') {
                    o.status = 'done';
                    o.endedAt = ts;
                    if (isWorkflow(o))
                        o.outcome = 'stopped';
                }
            for (const j of s.background || [])
                if (j.endedAt === null) {
                    j.endedAt = ts;
                    j.state = 'stopped';
                } // they end with their session
            break;
        default:
            return state;
    }
    if (ev.type !== 'think') {
        const entry = {
            n: ++state.seq, ts, sid: s.id, aid, label: a.kind === 'head' ? '' : a.label,
            type: ev.type, station: ev.station || a.station, summary: ev.summary || '', tool: ev.tool || '', ok: ev.ok,
        };
        if (!(ev.type === 'tool_end' && ev.ok !== false))
            feed(state, entry); // keep feed readable: only failed ends
    }
    return state;
}
/** Empty placeholders must not evict a country at the session cap. */
export function sessionPriority(a, b) {
    return Number(b.hasActivity) - Number(a.hasActivity) || b.lastAt - a.lastAt;
}
/** Most recently active session id (or null). */
export function latestSession(state) {
    let best = null;
    for (const s of Object.values(state.sessions))
        if (!best || s.lastAt > best.lastAt)
            best = s;
    return best ? best.id : null;
}
/** JSON-safe copy for sending a snapshot. */
export function snapshot(state) {
    return JSON.parse(JSON.stringify({ sessions: state.sessions, feed: state.feed, seq: state.seq, links: Array.isArray(state.links) ? state.links : [] }));
}
/**
 * Unique display names for the researchers of one session.
 * Agents without a label become "<fallback> 1", "<fallback> 2"... (stable, by start order);
 * agents that share a name get " #2", " #3"... in start order.
 */
export function displayNames(session, fallback = 'researcher') {
    const out = {};
    if (!session)
        return out;
    const list = Object.values(session.agents).filter((a) => a.id !== 'main').sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
    const seen = {};
    let anon = 0;
    for (const a of list) {
        const base = a.label || `${fallback} ${++anon}`;
        seen[base] = (seen[base] || 0) + 1;
        out[a.id] = seen[base] > 1 ? `${base} #${seen[base]}` : base;
    }
    return out;
}
