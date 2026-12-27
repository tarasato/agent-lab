// Guide / legend data, built from the same tables the mapping uses (so it cannot drift).
// Pure ES module: used by the browser guide panel and the tests.
import { STATIONS, TOOL_TABLE, ROCKET_TRIGGERS, TEST_TRIGGERS } from './mapping.mjs';
import { ambienceLegend } from './ambience.mjs';
import { DISTRICTS } from './city.mjs';
// What makes a station appear when it is not a tool call.
const EVENT_TRIGGERS = {
    coffee: ['Stop', 'quiet 10 min'],
    waiting: ['PermissionRequest', 'Notification (permission)'],
    recycle: ['PreCompact'],
    console: ['TodoWrite', 'ToolSearch', 'Skill', '…'],
    talk: [...TOOL_TABLE.talk, 'SubagentStop'],
    summon: [...TOOL_TABLE.summon],
    tube: [...TOOL_TABLE.tube, 'UserPromptSubmit', 'Telegram / terminal'],
};
export const LEGEND_EXTRA = ['walk', 'tag', 'monitor', 'rack'];
export function buildLegend() {
    const out = [];
    for (const id of STATIONS) {
        const e = { id, tools: [], triggers: [] };
        if (id === 'centrifuge') {
            e.tools = ['Bash', 'PowerShell'];
            e.triggers = TEST_TRIGGERS.map((t) => t.example);
        }
        else if (id === 'rocket') {
            e.tools = ['Bash', 'PowerShell'];
            e.triggers = ROCKET_TRIGGERS.map((t) => t.example);
        }
        else if (EVENT_TRIGGERS[id])
            e.tools = EVENT_TRIGGERS[id];
        else if (TOOL_TABLE[id])
            e.tools = TOOL_TABLE[id];
        out.push(e);
    }
    out.push({ id: 'walk', tools: ['SubagentStart', 'SubagentStop'], triggers: [] });
    out.push({ id: 'tag', tools: [], triggers: [] });
    out.push({ id: 'monitor', tools: ['statusLine', 'scripts/statusline-tee.mjs'], triggers: [] });
    out.push({ id: 'rack', tools: ['B key', 'Btop button', 'cpu', 'mem', 'disk', 'net', 'gpu'], triggers: [] });
    // the room itself mirrors the status line (lib/ambience.mjs)
    for (const e of ambienceLegend())
        out.push({ ...e, env: true });
    return out;
}
// The world's guide (the notice board): one entry per district (tools merged from the stations
// that send agents there, so it follows the same tables), the city symbols and landmarks, then the
// ambience (lib/ambience.mjs) as the city shows it. One list: there is no other theme.
export const CITY_EXTRA = ['country', 'node', 'status', 'roads', 'quarter', 'background', 'portal', 'beacon', 'hud', 'repo', 'messenger', 'harbour', 'river', 'market', 'temple', 'garden', 'power', 'pad', 'fields', 'sleep', 'datacenter', 'uplink', 'board', 'obelisk', 'flagpole', 'compass', 'thoughts'];
export function buildCityLegend() {
    const lab = Object.fromEntries(buildLegend().map((e) => [e.id, e]));
    const out = [];
    for (const d of DISTRICTS) {
        const e = { id: d.id, tools: [], triggers: [] };
        for (const st of d.stations) {
            e.tools.push(...lab[st].tools);
            e.triggers.push(...lab[st].triggers);
        }
        // owner messages arrive at the gate in the city (the lab's tube does both jobs)
        if (d.id === 'teleport')
            e.tools = e.tools.filter((t) => t.startsWith('mcp__'));
        if (d.id === 'gate')
            e.tools.push('UserPromptSubmit', 'Telegram / terminal');
        if (d.id === 'guild')
            e.tools.push(...lab.talk.tools.filter((t) => t !== 'SubagentStop'), 'SubagentStart', 'SubagentStop');
        e.tools = [...new Set(e.tools)];
        out.push(e);
    }
    out.push({ id: 'country', tools: ['session', 'agent-name', 'custom-title'], triggers: [] });
    out.push({ id: 'node', tools: [], triggers: [] });
    out.push({ id: 'status', tools: ['statusLine', 'context', 'cost', 'branch', 'agents'], triggers: [] });
    out.push({ id: 'roads', tools: ['session (seed)'], triggers: [] });
    out.push({ id: 'quarter', tools: ['workflowPhase', 'agentType'], triggers: [] });
    out.push({ id: 'background', tools: ['Bash (run_in_background)', 'Monitor'], triggers: [] });
    out.push({ id: 'portal', tools: ['SubagentStart', 'SubagentStop'], triggers: [] });
    out.push({ id: 'beacon', tools: [...lab.waiting.tools], triggers: [] });
    out.push({ id: 'hud', tools: [...lab.monitor.tools], triggers: [] });
    out.push({ id: 'repo', tools: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash (cd)', 'cwd'], triggers: ['.git dir / gitdir file', 'HEAD branch'] });
    out.push({ id: 'messenger', tools: ['SendMessage', 'hand-back', 'cross-session message'], triggers: [] });
    out.push({ id: 'harbour', tools: ['cross-session message', 'hand-back'], triggers: [] });
    out.push({ id: 'river', tools: [], triggers: [] });
    out.push({ id: 'market', tools: ['agents working'], triggers: [] });
    out.push({ id: 'temple', tools: ['agents idle'], triggers: [] });
    out.push({ id: 'garden', tools: [], triggers: [] });
    out.push({ id: 'power', tools: ['btop: CPU'], triggers: [] });
    out.push({ id: 'pad', tools: [...lab.rocket.triggers.slice(0, 3)], triggers: [] });
    out.push({ id: 'fields', tools: [], triggers: [] });
    out.push({ id: 'sleep', tools: ['SessionEnd', 'idle 10 min'], triggers: [] });
    out.push({ id: 'datacenter', tools: ['tap the island / an uplink', ...lab.rack.tools], triggers: [] });
    out.push({ id: 'uplink', tools: ['agents working', 'btop: CPU / net', 'connection'], triggers: [] });
    out.push({ id: 'board', tools: [], triggers: [] });
    out.push({ id: 'obelisk', tools: ['L key'], triggers: [] });
    out.push({ id: 'flagpole', tools: [], triggers: [] });
    out.push({ id: 'compass', tools: ['B key', 'L key'], triggers: [] });
    out.push({ id: 'thoughts', tools: ['thinking', 'text', 'tool_use', 'tool_result'], triggers: ['this machine only'] });
    for (const e of ambienceLegend())
        out.push({ ...e, env: true });
    return out;
}
