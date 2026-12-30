// An island to try things on: a session that only this page knows. Its buttons tell the page what a real session would
// tell it, so that the board, the sounds and the alarms can be seen and heard without waiting for them to happen.
import { stationFor } from '/lib/mapping.mjs';
import type { LabEvent, StatusLine } from '/lib/types.mjs';
import type { Strings } from './i18n.js';

export const TEST_SID = 'test-island';
type Told = Omit<LabEvent, 'ts' | 'sid' | 'aid'> & { aid?: string };
export const acts = ['five', 'seven', 'work', 'fail', 'spawn', 'gone', 'job', 'flow', 'ask', 'talk', 'done', 'broken'] as const;
export type Act = typeof acts[number];

/** A call of every tool block of a board, one after the other. */
const calls: [tool: string, summary: string, input?: Record<string, string>][] = [
  ['Read', 'README.md'], ['Edit', 'app.ts'], ['Bash', 'ls', { command: 'ls' }], ['Bash', 'npm test', { command: 'npm test' }], ['WebSearch', 'pixel art'],
  ['mcp__docs__search', 'docs:search'], ['Bash', 'git push', { command: 'git push' }], ['TodoWrite', 'todo'],
];
const CALL_MS = 1500, GAP_MS = 500, RISE_MS = 700;

/** What the buttons do. `tell` gets the events, `now` is the clock of the page, `later` a timer. */
export function testSession(tell: (events: LabEvent[]) => void, now: () => number, later: (act: () => void, ms: number) => unknown = setTimeout, name = 'Test island') {
  let open = false, run = '', life = 0, turn = 0, born = 0, working = false, asks = false;
  const team = new Set<string>(), jobs = new Set<string>(), flow = new Set<string>(), pct = { five: 40, seven: 25 }, resets = { five: 0, seven: 0 };
  const full = new Set<'five' | 'seven'>();
  const say = (type: LabEvent['type'], extra: Partial<Told> = {}) => tell([{ ts: now(), sid: TEST_SID, aid: 'main', type, ...extra } as LabEvent]);
  /** Later, unless the island is gone by then. */
  const then = (ms: number, act: () => void) => { const mine = life; later(() => { if (open && mine === life) act(); }, ms); };
  const line = () => {
    const sl: StatusLine = { folder: name, model: 'Test', effort: 'high', ctxPct: 21, ctxUsed: 42000, ctxSize: 200000, five: { pct: pct.five, resets: resets.five }, seven: { pct: pct.seven, resets: resets.seven } } as StatusLine;
    say('statusline', { sl });
  };
  const fresh = (of: 'five' | 'seven') => { resets[of] = Math.max(resets[of] + 1, Math.floor(now() / 1000) + (of === 'five' ? 2 * 3600 + 17 * 60 : 3 * 86400 + 5 * 3600)); };
  const call = (aid: string, [tool, summary, input]: typeof calls[number], ok = true) => {
    say('tool_start', { aid, tool, summary, station: stationFor(tool, input) } as Partial<Told>);
    then(CALL_MS, () => { if (aid === 'main' || team.has(aid)) say('tool_end', { aid, tool, summary, ok }); });
  };
  const round = () => {
    if (!working) return;
    call('main', calls[turn % calls.length]); [...team].forEach((aid, i) => call(aid, calls[(turn + 3 * i + 2) % calls.length])); turn++;
    then(CALL_MS + GAP_MS, round);
  };
  const start = () => { asks = false; say('prompt', { source: 'terminal' } as Partial<Told>); };
  const gone = () => { for (const aid of team) say('agent_stop', { aid }); team.clear(); };
  const job = (id: string, runState: 'running' | 'stopped') => say('background', { tool: 'Bash', summary: 'npm run build', label: 'Build', runState, bg: { id } } as Partial<Told>);
  const stopRest = () => { for (const id of jobs) job(id, 'stopped'); jobs.clear(); for (const aid of flow) say('agent_stop', { aid }); if (flow.size) say('workflow', { batch: run, runState: 'done' } as Partial<Told>); flow.clear(); };
  const beat = () => { line(); then(5000, beat); };
  const act: Record<Act, () => void> = {
    work() { working = !working; if (working) { start(); round(); } else say('stop'); },
    fail() { if (!working) start(); call('main', ['Bash', 'npm test', { command: 'npm test' }], false); },
    spawn() {
      const aid = `t${++born}`, label = `${name} ${born}`;
      if (!working) start();
      say('tool_start', { tool: 'Agent', summary: label, spawnLabel: label, station: 'summon' } as Partial<Told>);
      then(300, () => { team.add(aid); say('agent_start', { aid, label } as Partial<Told>); say('tool_end', { tool: 'Agent', ok: true }); if (!working) call(aid, calls[born % calls.length]); });
    },
    gone,
    job() { if (jobs.size) { for (const id of jobs) job(id, 'stopped'); jobs.clear(); } else { const id = `j${++born}`; jobs.add(id); job(id, 'running'); } },
    flow() {
      if (flow.size) { const left = [...jobs]; jobs.clear(); stopRest(); left.forEach(id => jobs.add(id)); return; }
      const batch = run = `wf_test${life}_${++born}`;
      say('workflow', { batch, label: 'Release', phase: 'Build', runState: 'running' } as Partial<Told>);
      for (let i = 1; i <= 3; i++) { const aid = `w${born}_${i}`; flow.add(aid); say('agent_start', { aid, agentType: 'workflow-subagent', label: `Part ${i}`, phase: 'Build', batch } as Partial<Told>); }
    },
    ask() { asks = !asks; if (asks) { start(); asks = true; say('wait', { tool: 'Bash', summary: 'Permission: Bash' }); } else if (working) start(); else say('stop'); },
    talk() { start(); then(900, () => { if (!working) say('stop'); }); },
    done() { working = asks = false; gone(); start(); say('stop'); },
    broken() { working = asks = false; gone(); start(); say('stop', { ok: false }); },
    five() { limit('five'); }, seven() { limit('seven'); },
  };
  /** The last steps up to 100 %, or over again. Whoever works stops there. */
  function limit(of: 'five' | 'seven') {
    fresh(of);
    if (full.delete(of)) { pct[of] = 3; line(); return; }
    full.add(of); pct[of] = 97; line();
    const up = () => {
      if (!full.has(of)) return;
      pct[of]++; line();
      if (pct[of] < 100) { then(RISE_MS, up); return; }
      if (working || team.size || jobs.size || flow.size) { working = false; gone(); stopRest(); say('stop'); }
    };
    then(RISE_MS, up);
  }
  return {
    get open() { return open; },
    /** Which switches are on. */
    on: (a: Act) => a === 'work' ? working : a === 'ask' ? asks : a === 'job' ? jobs.size > 0 : a === 'flow' ? flow.size > 0 : a === 'five' || a === 'seven' ? full.has(a) : null,
    show() {
      if (open) return;
      open = true; life++; turn = born = 0; pct.five = 40; pct.seven = 25; fresh('five'); fresh('seven');
      say('session', { cwd: name } as Partial<Told>); start(); line(); then(700, () => { if (!working && !asks) say('stop'); }); then(5000, beat);
    },
    hide() { if (!open) return; open = working = asks = false; life++; team.clear(); jobs.clear(); flow.clear(); full.clear(); say('session_gone' as LabEvent['type']); },
    press(a: Act) { if (open) act[a](); },
  };
}

/** The bar with the buttons, at the lower edge of the map while the island is there. */
export function mountTestIsland(before: Element, t: Strings['map']['test'], tell: (events: LabEvent[]) => void, now: () => number, fly: (sid: string) => boolean, changed: () => void) {
  const session = testSession(tell, now, setTimeout, t.name), bar = document.createElement('div');
  bar.id = 'test-bar'; bar.className = 'move-bar god-bar'; bar.hidden = true;
  bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', t.name);
  bar.innerHTML = `<b>${t.name}</b>${acts.map(a => `<button type="button" data-try="${a}">${t.acts[a]}</button>`).join('')}<button type="button" data-try="close">${t.close}</button>`;
  before.before(bar);
  const render = () => { bar.hidden = !session.open; for (const b of bar.querySelectorAll('button')) { const on = b.dataset.try === 'close' ? null : session.on(b.dataset.try as Act); if (on !== null) b.setAttribute('aria-pressed', String(on)); } };
  // the map may need a moment to know the island
  const go = (tries = 20) => { if (session.open && !fly(TEST_SID) && tries) setTimeout(go, 150, tries - 1); };
  const toggle = () => { if (session.open) session.hide(); else { session.show(); setTimeout(go, 150); } render(); changed(); };
  bar.addEventListener('click', e => {
    const a = (e.target as Element).closest('button')?.dataset.try; if (!a) return;
    if (a === 'close') toggle(); else session.press(a as Act);
    render();
  });
  // a limit ends the work by itself
  setInterval(() => { if (session.open) render(); }, 500);
  return { toggle, get open() { return session.open; } };
}
