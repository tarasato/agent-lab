// UI strings (English only).
export const I18N = {
  en: {
    title: 'Agent Lab', subtitle: 'Live Claude Code laboratory',
    head: 'Lab Head', researcher: 'Researcher',
    agents: 'Lab crew', feed: 'Event log', session: 'Session', auto: 'Auto (latest)',
    connected: 'Connected', disconnected: 'Disconnected — retrying', mode: 'Mode',
    modes: { hooks: 'live hooks', tail: 'transcript tail', demo: 'demo' },
    empty: 'No events yet — start Claude Code or run npm run demo',
    tools: 'Tools', tokens: 'Tokens', ctx: 'context', out: 'output', elapsed: 'Time', more: 'queued',
    status: { working: 'Working', idle: 'Coffee break', waiting: 'Needs approval', done: 'Done', entering: 'Entering' },
    station: {
      microscope: 'Inspecting', computer: 'Writing', flask: 'Experimenting', centrifuge: 'Testing', antenna: 'Fetching',
      rocket: 'Launching', tube: 'Tube mail', summon: 'Summoning', talk: 'Talking', console: 'Thinking', coffee: 'Coffee', waiting: 'Asking', recycle: 'Compacting',
    },
    mail: { read: 'New message', ding: 'Ding!' },
    log: { hide: 'Hide ▶', show: '◀ Log', expandAll: 'Expand all', collapseAll: 'Collapse all', more: 'click to expand', less: '▲' },
    monitor: { agents: 'Agents:', working: 'working', idle: 'idle', total: 'total' },
    groups: { working: 'working', waiting: 'waiting', done: 'done', queued: 'queued', more: 'more' },
    talk: { task: 'New task', taskAck: 'On it!', report: 'Report', reportAck: 'Thanks', chat: 'Message' },
    ev: {
      session: 'Lab opened', prompt: 'New instruction', agent_start: 'joined the lab', agent_stop: 'reported and left', stop: 'Turn done, coffee',
      compact: 'Compacting context', session_end: 'Lab closed', wait: 'Raised hand for approval', fail: 'failed',
    },
    guide: {
      button: 'Guide', title: 'Lab legend', close: 'Close', tools: 'Tools', triggers: 'Triggered by',
      note: 'Generated from the same tables the renderer uses, so it never drifts · only short summaries are shown, never message content or secrets',
    },
    legend: {
      microscope: ['Microscope', 'Read / search files'],
      computer: ['Computer', 'Edit / write files'],
      flask: ['Bubbling flask', 'Run a shell command'],
      centrifuge: ['Centrifuge', 'Tests / builds · green light = pass · black smoke = fail'],
      antenna: ['Satellite dish', 'Web search / fetch'],
      rocket: ['Mini rocket', 'Ship somewhere else: push / deploy / publish · lift-off = success · tilt + smoke = fail'],
      tube: ['Pneumatic tube', 'Owner messages arrive here (capsule drops with a "Ding!", paper-plane icon = Telegram, > = terminal; the head walks over and reads it, content never shown) + MCP tools / external services · capsule whooshes up = call · drops back + green light = reply · stuck + red light = failed'],
      summon: ['Glowing door + clipboard', 'The head launches a sub-agent and hands it the task'],
      talk: ['Walk over and talk', 'Messages between agents / a sub-agent reporting back before leaving'],
      console: ['Chemistry lab bench', 'The head thinks / plans / uses general tools · mixing reagents, burner on'],
      coffee: ['Coffee-corner sofa', 'Idle / turn done: sitting with a coffee'],
      waiting: ['Raised hand + yellow "!"', 'Waiting for your approval (permission)'],
      recycle: ['Recycling bin + broom', 'Context compaction'],
      walk: ['Walking in / out the door', 'A sub-agent starts / finishes'],
      monitor: ['Big wall monitor', 'Same fields as your Claude Code status line (≈ = estimate · — = not available) · bottom row counts agents in the session: working / idle / total (head + unfinished sub-agents)'],
      tag: ['Name tag + small text under the bench', 'Sub-agent task description and type (e.g. general-purpose) · duplicates get #2'],
    },
  },
};

