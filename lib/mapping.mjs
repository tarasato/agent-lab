// Event -> lab animation mapping and tool-input summaries.
// Pure ES module (no Node imports) so the hook script, server, browser (guide) and tests share it.
import { short, shortLine, redact, NAME_MAX } from './redact.mjs';
export const STATIONS = [
    'microscope', // read / search files
    'computer', // edit files
    'flask', // run a shell command
    'centrifuge', // test / build commands
    'antenna', // web search / fetch
    'rocket', // push / deploy / publish commands
    'tube', // MCP tools: pneumatic document tube
    'summon', // launch a sub-agent (Agent / Task)
    'talk', // agents talking (SendMessage / final report)
    'console', // thinking / other tools
    'coffee', // idle: coffee corner
    'waiting', // waiting for permission / approval
    'recycle', // context compaction
];
// Tool name tables (exported so the in-app guide is generated from the same data).
export const TOOL_TABLE = {
    microscope: ['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'LSP'],
    computer: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
    flask: ['Bash', 'PowerShell', 'BashOutput', 'Monitor'],
    antenna: ['WebSearch', 'WebFetch'],
    tube: ['mcp__*'],
    summon: ['Agent', 'Task'],
    talk: ['SendMessage', 'SubagentHandback'],
};
const READ_TOOLS = new Set(TOOL_TABLE.microscope);
const WRITE_TOOLS = new Set(TOOL_TABLE.computer);
const SHELL_TOOLS = new Set(TOOL_TABLE.flask);
const WEB_TOOLS = new Set(TOOL_TABLE.antenna);
const AGENT_TOOLS = new Set(TOOL_TABLE.summon);
const TALK_TOOLS = new Set(TOOL_TABLE.talk);
const PFX = String.raw `(?:(?:npx|bunx|pnpm\s+exec|pnpm\s+dlx)\s+)?`;
const NOT_VIEWER = String.raw `(?!(?:echo|cat|printf|grep|rg|less|head|tail|type|more)\s)`;
/**
 * Commands that launch the rocket. Each entry: an example (shown in the guide and
 * checked by the tests) and a pattern matched at the start of a command segment.
 */
export const ROCKET_TRIGGERS = [
    { example: 'git push', re: String.raw `git\s+(?:-C\s+\S+\s+)?push\b` },
    { example: 'gh pr merge', re: String.raw `gh\s+pr\s+merge\b` },
    { example: 'gh release create', re: String.raw `gh\s+release\s+create\b` },
    { example: 'npm publish', re: String.raw `(?:npm|pnpm|yarn)\s+publish\b` },
    { example: 'firebase deploy', re: String.raw `firebase\s+deploy\b` },
    { example: 'supabase functions deploy', re: String.raw `supabase\s+functions\s+deploy\b` },
    { example: 'supabase db push', re: String.raw `supabase\s+db\s+push\b` },
    { example: 'vercel --prod', re: String.raw `vercel\b` },
    { example: 'netlify deploy', re: String.raw `netlify\s+deploy\b` },
    { example: 'fly deploy', re: String.raw `(?:fly|flyctl)\s+deploy\b` },
    { example: 'wrangler deploy', re: String.raw `wrangler\s+(?:deploy|publish)\b` },
    { example: 'docker push', re: String.raw `docker\s+push\b` },
    { example: 'kubectl apply', re: String.raw `kubectl\s+apply\b` },
    { example: 'helm upgrade', re: String.raw `helm\s+(?:install|upgrade)\b` },
    { example: 'terraform apply', re: String.raw `terraform\s+apply\b` },
    { example: 'mytool deploy', re: NOT_VIEWER + String.raw `[\w.-]+\s+deploy(?:\s|$)` },
    { example: 'bash deploy.sh', re: String.raw `(?:(?:bash|sh|zsh|pwsh|powershell|node|python3?|deno\s+run)\s+(?:-\S+\s+)*)?[\w./\\-]*deploy[\w-]*\.(?:sh|ps1|mjs|js|py)\b` },
];
/** Commands that spin the centrifuge (test / build). */
export const TEST_TRIGGERS = [
    { example: 'npm test', re: String.raw `(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|typecheck|check)\b` },
    { example: 'vitest', re: String.raw `(?:jest|vitest|mocha|pytest|tsc|eslint|playwright\s+test)\b` },
    { example: 'node --test', re: String.raw `node\s+--test\b` },
    { example: 'cargo test', re: String.raw `(?:deno|go|cargo|dotnet|mvn|gradle|flutter|swift)\s+(?:test|build)\b` },
    { example: './gradlew build', re: String.raw `\.?\/?gradlew\b` },
    { example: 'make', re: String.raw `make(?:\s|$)` },
    { example: 'docker build .', re: String.raw `docker\s+(?:compose\s+)?build\b` },
    { example: 'python -m pytest', re: String.raw `python3?\s+-m\s+(?:pytest|unittest)\b` },
];
const anchored = (list) => new RegExp('^' + PFX + '(?:' + list.map((t) => t.re).join('|') + ')', 'i');
const DEPLOY_RE = anchored(ROCKET_TRIGGERS);
const TEST_RE = anchored(TEST_TRIGGERS);
const SKIP_HEAD = /^(cd|pushd|popd|set|export|source|\.|echo|sleep|true)$/i;
/** Split a shell command into segments (rough, good enough for classification). */
export function segments(command) {
    return String(command || '').split(/&&|\|\||;|\||\n/).map((x) => x.trim().replace(/^\(+/, '')).filter(Boolean);
}
/** Classify a shell command into flask / centrifuge / rocket. */
export function bashStation(command) {
    const segs = segments(command);
    if (segs.some((x) => DEPLOY_RE.test(x)))
        return 'rocket';
    if (segs.some((x) => TEST_RE.test(x)))
        return 'centrifuge';
    return 'flask';
}
/** The words of git for a push that did not get through, and for one that did. */
const PUSH_REFUSED = /^\s*! \[|^error: failed to push|^hint: (?:Updates were rejected|See the 'Note about fast-forwards')|^fatal: (?:Could not read from remote|unable to access|Authentication failed|The current branch .+ has no upstream)/;
const PUSH_WENT = /^\s*(?:[*+] )?(?:\[new [a-z]+\]|[0-9a-f]{7,}\.{2,3}[0-9a-f]{7,})\s+(\S+)\s+-> (\S+)|^Everything up-to-date/;
/**
 * Was the last push in this output refused? A pipe (`git push 2>&1 | tail -1`) hides the exit code of git, not
 * what it says. After a refusal only a later push counts, not the branches of a fetch (`main -> origin/main`).
 */
export function pushRefused(output) {
    let refused = false;
    for (const line of String(output || '').split('\n')) {
        if (PUSH_REFUSED.test(line))
            refused = true;
        else if (refused) {
            const m = PUSH_WENT.exec(line);
            if (m && !m[2]?.endsWith('/' + m[1]))
                refused = false;
        }
    }
    return refused;
}
/** Which lab station does a tool call go to? */
export function stationFor(tool, input = {}) {
    const t = String(tool || '');
    if (READ_TOOLS.has(t))
        return 'microscope';
    if (WRITE_TOOLS.has(t))
        return 'computer';
    if (SHELL_TOOLS.has(t))
        return t === 'Bash' || t === 'PowerShell' ? bashStation(input && input.command) : 'flask';
    if (WEB_TOOLS.has(t))
        return 'antenna';
    if (AGENT_TOOLS.has(t))
        return 'summon';
    if (TALK_TOOLS.has(t))
        return 'talk';
    if (t.startsWith('mcp__'))
        return 'tube';
    return 'console';
}
/**
 * Where a user turn came from, judged only from the wrapper markup (the text itself is
 * never kept): 'telegram' for Telegram channel messages, 'channel' for other channels,
 * 'terminal' otherwise. Claude Code also starts turns with notices that nobody wrote: 'watch' when
 * a watch (Monitor) ran out, 'task' when a watch saw something or background work ended.
 */
export function promptSource(text) {
    const all = String(text || ''), s = all.slice(0, 400);
    if (s.startsWith('<task-notification>'))
        return /<event>\[Monitor expired\b/.test(all.slice(0, 2000)) ? 'watch' : 'task';
    if (/<channel\b[^>]*source="(?:plugin:)?telegram/i.test(s))
        return 'telegram';
    if (/<channel\b/i.test(s))
        return 'channel';
    return 'terminal';
}
export const PROMPT_SOURCES = ['telegram', 'terminal', 'channel', 'task', 'watch'];
/** Who is being talked to, and what kind of talk. Message content is never kept. */
export function talkInfo(tool, input = {}, fromAid = 'main') {
    if (!TALK_TOOLS.has(String(tool || '')))
        return null;
    if (fromAid === 'main') {
        const i = input && typeof input === 'object' ? input : {};
        const to = i.to || i.recipient || i.agent_id || i.agentId || '';
        return { talkTo: to ? short(String(to), 64) : '', talkKind: 'task' };
    }
    return { talkTo: 'main', talkKind: 'report' };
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
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))
        i++;
    if (/^(npx|bunx|pnpx)$/i.test(words[i] || '') && words[i + 1] && !words[i + 1].startsWith('-'))
        i++;
    let first = words[i] || '';
    const q = /^["']/.exec(first);
    if (q) {
        const whole = words.slice(i).join(' ');
        const end = whole.indexOf(q[0], 1);
        first = end > 0 ? whole.slice(1, end) : first;
    }
    first = baseName(first.replace(/^["']|["']$/g, '')).replace(/\.exe$/i, '');
    if (!safe(first))
        return 'shell';
    out.push(first);
    if (MULTI_WORD.has(first.toLowerCase())) {
        // allow "git -C x push" -> "git push"
        for (let j = i + 1; j < words.length && out.length < 3; j++) {
            const w = words[j];
            if (w === '-C') {
                j++;
                continue;
            }
            if (w.startsWith('-'))
                continue;
            if (!safe(w) || w.includes('/') || w.includes('\\'))
                break;
            out.push(w);
            if (!['run', 'functions', 'release', 'db', 'repo', 'pr'].includes(w))
                break;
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
        case 'Read':
        case 'Edit':
        case 'Write':
        case 'MultiEdit':
        case 'NotebookEdit':
        case 'NotebookRead':
            return short(baseName(i.file_path || i.notebook_path || i.path || ''), 32) || t;
        case 'Grep':
            return short(`/${String(i.pattern || '').slice(0, 24)}/`, 30);
        case 'Glob':
            return short(String(i.pattern || ''), 30);
        case 'LS':
            return short(baseName(i.path || ''), 30);
        case 'Bash':
        case 'PowerShell':
            return commandHead(i.command);
        case 'BashOutput':
        case 'Monitor':
            return 'output';
        case 'WebSearch':
            return short(i.query || 'search', 32);
        case 'WebFetch':
            return hostOf(i.url);
        case 'Agent':
        case 'Task':
            return short(i.description || i.subagent_type || 'sub-agent', NAME_MAX);
        case 'TodoWrite':
            return 'todo';
        case 'SendMessage':
        case 'SubagentHandback':
            return '';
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
const countLines = (s) => (typeof s === 'string' && s.length ? s.split('\n').length : 0);
/** Approximate lines added / removed by an edit tool call (numbers only, no content kept). */
export function lineDelta(tool, input = {}) {
    const i = input && typeof input === 'object' ? input : {};
    switch (String(tool || '')) {
        case 'Write': return { add: countLines(i.content), del: 0 };
        case 'Edit': return { add: countLines(i.new_string), del: countLines(i.old_string) };
        case 'MultiEdit': {
            let add = 0, del = 0;
            for (const e of Array.isArray(i.edits) ? i.edits : []) {
                add += countLines(e && e.new_string);
                del += countLines(e && e.old_string);
            }
            return { add, del };
        }
        default: return null;
    }
}
/**
 * A permission mode as Claude Code names it (hook permission_mode, transcript permissionMode,
 * status line): default, acceptEdits, plan, auto, bypassPermissions, dontAsk, or any newer word.
 * Unknown words are kept (shown as sent); anything that is not a short word is dropped.
 */
export function permMode(x) {
    return typeof x === 'string' && /^[A-Za-z][\w-]{0,23}$/.test(x) ? x : undefined;
}
/** A token rate { tps, at } with sane numbers (tps to one decimal), else undefined. */
export function tokenRate(x) {
    if (!x || typeof x !== 'object' || !Number.isFinite(x.tps) || !Number.isFinite(x.at) || !(x.tps >= 0.1) || x.tps > 1e5 || !(x.at > 0))
        return undefined;
    return { tps: Math.round(x.tps * 10) / 10, at: x.at };
}
/** Helper: is this tool the sub-agent launcher? */
export function isAgentTool(tool) { return AGENT_TOOLS.has(String(tool || '')); }
/**
 * Turn a Claude Code hook payload (stdin JSON) into zero or more lab events.
 * Raw tool inputs never leave this function: only summaries do.
 * `readMeta(agentId)` (optional) returns sub-agent meta {description, agentType, toolUseId, phase, batch}.
 */
export function normalizeHook(p, opts = {}) {
    const evs = normalizeHookRaw(p, opts);
    // every hook payload carries the session's permission mode
    const pm = permMode(p && p.permission_mode);
    if (pm)
        for (const e of evs)
            e.perm = pm;
    // Events from inside a sub-agent carry its name too, so an agent first seen
    // through a tool call (e.g. it started before the lab was running) is not anonymous.
    if (p && p.agent_id && evs.length) {
        let meta = null;
        if (opts.readMeta && evs.some((e) => e.type !== 'agent_start' || !e.label)) {
            try {
                meta = opts.readMeta(String(p.agent_id), p);
            }
            catch {
                meta = null;
            }
        }
        for (const e of evs) {
            if (e.aid === 'main')
                continue;
            if (!e.label && meta && meta.description)
                e.label = short(meta.description, NAME_MAX);
            if (!e.agentType && (p.agent_type || (meta && meta.agentType)))
                e.agentType = short(p.agent_type || meta.agentType, 30);
            if (meta && meta.toolUseId && !e.parentToolUseId)
                e.parentToolUseId = short(meta.toolUseId, 80);
            // workflow sub-agents: script-authored phase name + run folder (never message text)
            if (!e.phase && meta && meta.phase)
                e.phase = short(meta.phase, 24);
            if (!e.batch && meta && meta.batch)
                e.batch = short(meta.batch, 24);
        }
    }
    return evs;
}
function normalizeHookRaw(p, { now = Date.now(), readMeta } = {}) {
    if (!p || typeof p !== 'object')
        return [];
    const sid = String(p.session_id || 'session');
    const name = String(p.hook_event_name || '');
    const aid = p.agent_id ? String(p.agent_id) : 'main';
    const base = { ts: now, sid, aid, cwd: p.cwd ? baseName(p.cwd) : undefined };
    const tool = p.tool_name ? String(p.tool_name) : undefined;
    switch (name) {
        case 'SessionStart':
            return [{ ...base, aid: 'main', type: 'session', summary: short(p.source || 'start', 20) }];
        case 'UserPromptSubmit':
            return [{ ...base, aid: 'main', type: 'prompt', summary: '', source: promptSource(p.prompt) }];
        case 'PreToolUse': {
            const ev = { ...base, type: 'tool_start', tool, station: stationFor(tool, p.tool_input), summary: summarize(tool, p.tool_input), toolUseId: p.tool_use_id };
            if (isAgentTool(tool)) {
                ev.spawnLabel = summarize(tool, p.tool_input);
                if (p.tool_input && p.tool_input.subagent_type)
                    ev.spawnType = short(p.tool_input.subagent_type, 30);
            }
            const ld = lineDelta(tool, p.tool_input);
            if (ld)
                ev.lines = ld;
            const talk = talkInfo(tool, p.tool_input, aid);
            if (talk)
                Object.assign(ev, talk);
            // a sub-agent's SendMessage target (talkTo is always 'main' for it): only used by the server
            // to spot messages to other sessions, dropped by sanitizeEvent
            const xto = talk && aid !== 'main' && p.tool_input && typeof p.tool_input === 'object' ? (p.tool_input.to || p.tool_input.recipient) : '';
            if (xto && typeof xto === 'string' && xto !== 'main')
                ev._xto = short(xto, 64);
            return [ev];
        }
        case 'PostToolUse': {
            const r = p.tool_response && typeof p.tool_response === 'object' ? p.tool_response : {}, station = stationFor(tool, p.tool_input);
            const failed = r.is_error === true || r.isError === true || r.success === false || (typeof r.exit_code === 'number' && r.exit_code !== 0) || r.interrupted === true
                || (station === 'rocket' && pushRefused(`${r.stdout || ''}\n${r.stderr || ''}`));
            // a call that goes on in the background is over, its command is not: nobody knows yet how that ends
            const ok = failed ? false : r.backgroundTaskId ? undefined : true;
            const evs = [{ ...base, type: 'tool_end', tool, station, summary: summarize(tool, p.tool_input), ok, toolUseId: p.tool_use_id }];
            // the answer to a workflow launch names the run
            if (tool === 'Workflow' && r.runId && r.workflowName)
                evs.push({ ...base, aid: 'main', type: 'workflow', batch: short(r.runId, 24), label: short(r.workflowName, 48) });
            return evs;
        }
        case 'PostToolUseFailure':
            return [{ ...base, type: 'tool_end', tool, station: stationFor(tool, p.tool_input), summary: summarize(tool, p.tool_input), ok: false, toolUseId: p.tool_use_id }];
        case 'PermissionRequest':
            return [{ ...base, type: 'wait', tool, summary: tool ? summarize(tool, p.tool_input) : '' }];
        case 'Notification': {
            const nt = String(p.notification_type || '');
            const msg = String(p.message || '');
            if (nt === 'idle_prompt' || /waiting for your input/i.test(msg))
                return [{ ...base, aid: 'main', type: 'stop', summary: '', silent: true }];
            return [{ ...base, aid: 'main', type: 'wait', summary: short(msg, 48) }];
        }
        case 'SubagentStart': {
            const id = String(p.agent_id || 'agent');
            let label;
            let phase;
            let batch;
            let agentType = p.agent_type ? String(p.agent_type) : undefined;
            if (readMeta) {
                try {
                    const m = readMeta(id, p);
                    if (m) {
                        label = m.description;
                        agentType = agentType || m.agentType;
                        phase = m.phase;
                        batch = m.batch;
                    }
                }
                catch { /* ignore */ }
            }
            return [{ ...base, aid: id, type: 'agent_start', label: label ? short(label, NAME_MAX) : undefined, agentType: agentType ? short(agentType, 30) : undefined, phase: phase ? short(phase, 24) : undefined, batch: batch ? short(batch, 24) : undefined }];
        }
        case 'SubagentStop':
            return [{ ...base, aid: String(p.agent_id || 'agent'), type: 'agent_stop' }];
        case 'StopFailure':
            return [{ ...base, aid: 'main', type: 'stop', ok: false }];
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
const EVENT_TYPES = new Set(['session', 'prompt', 'tool_start', 'tool_end', 'wait', 'agent_start', 'agent_stop', 'stop', 'compact', 'session_end', 'usage', 'think', 'statusline', 'repo', 'country', 'xmsg', 'session_gone', 'workflow', 'background']);
const XMSG_KINDS = ['send', 'handback', 'xsession'];
const RUN_STATES = ['running', 'done', 'failed', 'stopped'];
const AGENT_KIND = /^[a-z][a-z0-9_-]{0,23}$/;
const SAFE_KEY = /^[\w-]{1,64}$/;
const REPO_KINDS = ['repo', 'submodule', 'worktree'];
/**
 * Keep only the status-line fields Agent Lab shows (same as the user's status line script):
 * folder, model, effort, fast mode, agent, vim mode, context window, 5h / 7d limits, cost,
 * duration, lines added / removed, plus ultracode / permission mode / workflow size / token rate (`agent_lab`,
 * added by scripts/statusline-tee.mjs). Accepts Claude Code's statusline stdin JSON, or an
 * already-reduced object. Paths are cut to the last folder name.
 */
export function statuslineFields(d) {
    if (!d || typeof d !== 'object')
        return {};
    const g = (o, ...ks) => ks.reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o); // any: walks raw JSON
    const num = (x) => (Number.isFinite(x) ? x : undefined);
    const str = (x, n = 40) => (typeof x === 'string' && x ? short(x, n) : undefined);
    const cwd = g(d, 'workspace', 'current_dir') || d.cwd || d.folder;
    const mode = (x) => (typeof x === 'string' && /^[\w-]{1,24}$/.test(x) ? x : undefined);
    const lim = (w) => (w && typeof w === 'object' && Number.isFinite(w.used_percentage) ? { pct: w.used_percentage, resets: num(w.resets_at) } : undefined);
    const out = {
        folder: cwd ? short(baseName(cwd), 40) : undefined,
        model: str(g(d, 'model', 'display_name') ?? d.model, 40),
        effort: str(g(d, 'effort', 'level') ?? d.effort, 20),
        fast: d.fast_mode === true || d.fast === true ? true : undefined,
        agent: str(g(d, 'agent', 'name') ?? d.agent, 40),
        vim: str(g(d, 'vim', 'mode') ?? d.vim, 12),
        ctxPct: num(g(d, 'context_window', 'used_percentage') ?? d.ctxPct),
        ctxUsed: num((g(d, 'context_window', 'total_input_tokens') ?? 0) + (g(d, 'context_window', 'total_output_tokens') ?? 0)) || num(d.ctxUsed),
        ctxSize: num(g(d, 'context_window', 'context_window_size') ?? d.ctxSize),
        five: lim(g(d, 'rate_limits', 'five_hour')) || (d.five && lim({ used_percentage: d.five.pct, resets_at: d.five.resets })),
        seven: lim(g(d, 'rate_limits', 'seven_day')) || (d.seven && lim({ used_percentage: d.seven.pct, resets_at: d.seven.resets })),
        fable: lim(g(d, 'agent_lab', 'fable_week')) || (d.fable && lim({ used_percentage: d.fable.pct, resets_at: d.fable.resets })),
        cost: num(g(d, 'cost', 'total_cost_usd') ?? d.cost),
        durationMs: num(g(d, 'cost', 'total_duration_ms') ?? d.durationMs),
        added: num(g(d, 'cost', 'total_lines_added') ?? d.added),
        removed: num(g(d, 'cost', 'total_lines_removed') ?? d.removed),
        // not in Claude Code's status line JSON: scripts/statusline-tee.mjs adds them as `agent_lab`
        // (lib/sessmode.mjs reads them from the session's own files)
        ultra: g(d, 'agent_lab', 'ultracode') === true || d.ultra === true ? true : undefined,
        perm: mode(g(d, 'agent_lab', 'permission_mode') ?? d.perm),
        wfSize: mode(g(d, 'agent_lab', 'workflow_size') ?? d.wfSize),
        rate: tokenRate(g(d, 'agent_lab', 'token_rate') ?? d.rate),
    };
    for (const k of Object.keys(out))
        if (out[k] === undefined)
            delete out[k];
    return out;
}
/** News of a background job: its id, plain numbers and its last line, nothing else gets through. */
function jobNews(b) {
    if (!b || typeof b !== 'object' || typeof b.id !== 'string' || !SAFE_KEY.test(b.id))
        return null;
    const out = { id: b.id };
    if (Number.isInteger(b.n) && Number.isInteger(b.of) && b.n >= 0 && b.n <= b.of && b.of > 0 && b.of <= 1e9) {
        out.n = b.n;
        out.of = b.of;
    }
    if (Number.isFinite(b.pct) && b.pct >= 0 && b.pct <= 100)
        out.pct = Math.round(b.pct * 10) / 10;
    if (Number.isFinite(b.said) && b.said > 0)
        out.said = Math.round(b.said);
    const last = typeof b.last === 'string' ? shortLine(b.last) : '';
    if (last)
        out.last = last;
    return out;
}
/** Validate + re-redact an event that arrived over HTTP (defense in depth). */
export function sanitizeEvent(ev) {
    if (!ev || typeof ev !== 'object' || !EVENT_TYPES.has(ev.type))
        return null;
    const out = {
        ts: Number.isFinite(ev.ts) ? ev.ts : Date.now(),
        sid: short(ev.sid || 'session', 64),
        aid: short(ev.aid || 'main', 64),
        type: ev.type,
    };
    if (ev.tool)
        out.tool = short(ev.tool, 80);
    if (ev.station && STATIONS.includes(ev.station))
        out.station = ev.station;
    if (ev.summary !== undefined)
        out.summary = short(ev.summary, 60);
    if (ev.label)
        out.label = short(ev.label, NAME_MAX);
    if (ev.spawnLabel)
        out.spawnLabel = short(ev.spawnLabel, NAME_MAX);
    if (ev.spawnType)
        out.spawnType = short(ev.spawnType, 30);
    if (ev.parentToolUseId)
        out.parentToolUseId = short(ev.parentToolUseId, 80);
    if (typeof ev.talkTo === 'string')
        out.talkTo = short(ev.talkTo, 64);
    if (['task', 'report', 'chat'].includes(ev.talkKind))
        out.talkKind = ev.talkKind;
    if (ev.agentType)
        out.agentType = short(ev.agentType, 30);
    if (ev.phase)
        out.phase = short(ev.phase, 24);
    if (ev.batch)
        out.batch = short(ev.batch, 24);
    if ((ev.type === 'workflow' || ev.type === 'background') && RUN_STATES.includes(ev.runState))
        out.runState = ev.runState;
    if (ev.cwd)
        out.cwd = short(ev.cwd, 40);
    if (typeof ev.ok === 'boolean')
        out.ok = ev.ok;
    if (ev.silent === true)
        out.silent = true;
    if (PROMPT_SOURCES.includes(ev.source))
        out.source = ev.source;
    if (typeof ev.model === 'string' && /^[\w.:\-[\] ]{1,60}$/.test(ev.model))
        out.model = ev.model;
    if (typeof ev.branch === 'string')
        out.branch = short(ev.branch, 60);
    const pm = permMode(ev.perm);
    if (pm)
        out.perm = pm;
    const rate = tokenRate(ev.rate);
    if (rate)
        out.rate = rate;
    if (ev.lines && typeof ev.lines === 'object') {
        const n = (x) => (Number.isFinite(x) && x >= 0 ? Math.min(1e6, Math.round(x)) : 0);
        out.lines = { add: n(ev.lines.add), del: n(ev.lines.del) };
    }
    if (ev.sl && typeof ev.sl === 'object')
        out.sl = statuslineFields(ev.sl);
    if (ev.toolUseId)
        out.toolUseId = short(ev.toolUseId, 80);
    if (ev.tokens && typeof ev.tokens === 'object') {
        const n = (x) => (Number.isFinite(x) && x >= 0 ? Math.round(x) : undefined);
        out.tokens = { ctx: n(ev.tokens.ctx), out: n(ev.tokens.out), outDelta: n(ev.tokens.outDelta) };
    }
    if (typeof ev.agent === 'string' && AGENT_KIND.test(ev.agent))
        out.agent = ev.agent;
    if (ev.type === 'repo') {
        // { key (hash), name (folder), branch, kind } only: absolute paths (paths/_paths) never pass
        const r = ev.repo;
        if (!r || typeof r !== 'object' || typeof r.key !== 'string' || !/^[\w-]{1,64}$/.test(r.key) || !REPO_KINDS.includes(r.kind))
            return null;
        out.repo = { key: r.key, name: short(String(r.name || ''), 40), branch: short(String(r.branch || ''), 60), kind: r.kind };
        if (ev.home === true)
            out.home = true;
    }
    if (ev.type === 'country') {
        // { name (display name, ≤32), key (hashed project folder) }: never a path
        if (typeof ev.key !== 'string' || !SAFE_KEY.test(ev.key))
            return null;
        out.key = ev.key;
        out.name = short(String(ev.name || ''), 32);
        if (typeof ev.by === 'string' && SAFE_KEY.test(ev.by))
            out.by = ev.by; // the session whose agent opened this one
        delete out.cwd;
    }
    if (ev.type === 'xmsg') {
        // a message between agents / sessions: ids + kind only, never the message
        if (typeof ev.k !== 'string' || !/^[\w:.-]{1,80}$/.test(ev.k))
            return null;
        if (typeof ev.toSid !== 'string' || !SAFE_KEY.test(ev.toSid) || !XMSG_KINDS.includes(ev.kind))
            return null;
        out.k = ev.k;
        out.toSid = ev.toSid;
        out.kind = ev.kind;
        out.toAid = typeof ev.toAid === 'string' && SAFE_KEY.test(ev.toAid) ? ev.toAid : 'main';
        for (const f of ['summary', 'tool', 'station', 'cwd', 'label', 'talkTo', 'talkKind'])
            delete out[f];
    }
    if (ev.type === 'background') {
        const bg = jobNews(ev.bg);
        if (!bg || !out.runState)
            return null;
        out.bg = bg;
    }
    return out;
}
export { redact };
