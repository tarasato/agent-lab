// Guide / legend data, built from the same tables the mapping uses (so it cannot drift).
// Pure ES module: used by the browser guide panel and the tests.
import { STATIONS, TOOL_TABLE, ROCKET_TRIGGERS, TEST_TRIGGERS } from './mapping.mjs';
import { ambienceLegend } from './ambience.mjs';

// What makes a station appear when it is not a tool call.
const EVENT_TRIGGERS = {
  coffee: ['Stop', 'idle 75 s'],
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
    if (id === 'centrifuge') { e.tools = ['Bash', 'PowerShell']; e.triggers = TEST_TRIGGERS.map((t) => t.example); }
    else if (id === 'rocket') { e.tools = ['Bash', 'PowerShell']; e.triggers = ROCKET_TRIGGERS.map((t) => t.example); }
    else if (EVENT_TRIGGERS[id]) e.tools = EVENT_TRIGGERS[id];
    else if (TOOL_TABLE[id]) e.tools = TOOL_TABLE[id];
    out.push(e);
  }
  out.push({ id: 'walk', tools: ['SubagentStart', 'SubagentStop'], triggers: [] });
  out.push({ id: 'tag', tools: [], triggers: [] });
  out.push({ id: 'monitor', tools: ['statusLine', 'scripts/statusline-tee.mjs'], triggers: [] });
  out.push({ id: 'rack', tools: ['B key', 'Btop button'], triggers: [] });
  // the room itself mirrors the status line (lib/ambience.mjs)
  for (const e of ambienceLegend()) out.push({ ...e, env: true });
  return out;
}
