import test from 'node:test';
import assert from 'node:assert/strict';
import { STATIONS, ROCKET_TRIGGERS, TEST_TRIGGERS, bashStation, stationFor, talkInfo, normalizeHook, sanitizeEvent } from '../lib/mapping.mjs';
import { buildLegend, buildCityLegend } from '../lib/legend.mjs';
import { I18N } from '../public/i18n.js';
import { createState, applyEvent } from '../lib/state.mjs';
import { parseJsonl } from '../lib/transcript.mjs';
import { target, DEFAULT_PORT, LEGACY_PORT } from '../hooks/agent-lab-hook.mjs';

test('every rocket / centrifuge trigger example really triggers it', () => {
  for (const t of ROCKET_TRIGGERS) assert.equal(bashStation(t.example), 'rocket', t.example);
  for (const t of TEST_TRIGGERS) assert.equal(bashStation(t.example), 'centrifuge', t.example);
  for (const cmd of ['gh pr merge 12 --squash', 'npx supabase functions deploy fn', 'npx wrangler deploy', 'netlify deploy --prod', 'supabase db push']) assert.equal(bashStation(cmd), 'rocket', cmd);
  for (const cmd of ['gh pr view 12', 'git pull', 'git status', 'cat deploy.md']) assert.notEqual(bashStation(cmd), 'rocket', cmd);
});

test('guide is generated from the mapping and fully translated', () => {
  const legend = buildLegend();
  const ids = legend.map((e) => e.id);
  for (const st of STATIONS) assert.ok(ids.includes(st), `station ${st} missing from guide`);
  for (const lang of Object.keys(I18N)) {
    // the Guide lists the city legend (one blended world, no lab theme strings left)
    assert.equal(I18N[lang].legend, undefined, 'no lab legend strings');
    for (const e of buildCityLegend()) {
      const [name, meaning] = I18N[lang].city.legend[e.id] || [];
      assert.ok(name && meaning, `${lang} text missing for ${e.id}`);
    }
    for (const st of STATIONS) assert.ok(I18N[lang].station[st], `${lang} station verb for ${st}`);
  }
  const rocket = legend.find((e) => e.id === 'rocket');
  assert.deepEqual(rocket.triggers, ROCKET_TRIGGERS.map((t) => t.example));
  assert.ok(rocket.triggers.includes('git push') && rocket.triggers.includes('gh pr merge') && rocket.triggers.includes('firebase deploy'));
});

test('SendMessage / SubagentHandback become talk events without content', () => {
  assert.equal(stationFor('SendMessage', {}), 'talk');
  assert.deepEqual(talkInfo('SendMessage', { to: 'a2', message: 'secret plan' }, 'main'), { talkTo: 'a2', talkKind: 'task' });
  assert.deepEqual(talkInfo('SubagentHandback', { message: 'report text' }, 'a2'), { talkTo: 'main', talkKind: 'report' });
  assert.equal(talkInfo('Read', {}, 'main'), null);
  const [ev] = normalizeHook({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'SendMessage', tool_input: { to: 'a2', message: 'password=hunter2 do X' } });
  assert.deepEqual([ev.station, ev.talkTo, ev.talkKind, ev.summary], ['talk', 'a2', 'task', '']);
  assert.ok(!JSON.stringify(sanitizeEvent(ev)).includes('hunter2'));
  const evs = parseJsonl(JSON.stringify({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 't', name: 'SendMessage', input: { to: 'abc', message: 'x' } }] } }), { sid: 's', aid: 'main' });
  assert.equal(evs[0].talkKind, 'task');
});

test('reducer records who talks to whom (id, id suffix or label)', () => {
  const s = createState();
  applyEvent(s, { sid: 's', aid: 'a1f00d', type: 'agent_start', label: 'Write tests', ts: 1 });
  applyEvent(s, { sid: 's', aid: 'main', type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'f00d', talkKind: 'task', ts: 2 });
  assert.deepEqual(s.sessions.s.talk, { from: 'main', to: 'a1f00d', kind: 'task', at: 2 });
  applyEvent(s, { sid: 's', aid: 'main', type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'Write tests', talkKind: 'task', ts: 3 });
  assert.equal(s.sessions.s.talk.to, 'a1f00d');
  applyEvent(s, { sid: 's', aid: 'a1f00d', type: 'tool_start', tool: 'SubagentHandback', station: 'talk', talkTo: 'main', talkKind: 'report', ts: 4 });
  assert.deepEqual(s.sessions.s.talk, { from: 'a1f00d', to: 'main', kind: 'report', at: 4 });
});

test('hook target: port 6767 by default, legacy fallback, loopback-only override', () => {
  assert.equal(DEFAULT_PORT, 6767);
  assert.equal(LEGACY_PORT, 4777);
  assert.deepEqual(target({}), { host: '127.0.0.1', port: 6767 });
  assert.deepEqual(target({ AGENT_LAB_PORT: '7000' }), { host: '127.0.0.1', port: 7000 });
  assert.deepEqual(target({ AGENT_LAB_URL: 'http://localhost:7100' }), { host: '127.0.0.1', port: 7100 });
  assert.deepEqual(target({ AGENT_LAB_URL: 'http://evil.example.com:80' }), { host: '127.0.0.1', port: 6767 }, 'never posts off the machine');
});

test('MCP tools go to the pneumatic tube; failures are kept for the red light', () => {
  assert.equal(stationFor('mcp__github__create_issue', {}), 'tube');
  const [ev] = normalizeHook({ hook_event_name: 'PostToolUseFailure', session_id: 's', tool_name: 'mcp__docs__fetch', tool_input: { url: 'https://x' } });
  assert.deepEqual([ev.type, ev.station, ev.ok], ['tool_end', 'tube', false]);
  const s = createState();
  applyEvent(s, { sid: 's', aid: 'main', ts: 5, ...sanitizeEvent(ev), ts: 5 });
  assert.deepEqual(s.sessions.s.agents.main.result, { station: 'tube', ok: false, at: 5 });
  const tube = buildLegend().find((e) => e.id === 'tube');
  assert.ok(tube.tools.includes('mcp__*') && tube.tools.includes('UserPromptSubmit'));
  assert.deepEqual(Object.keys(I18N), ['en', 'th'], 'English UI + the guide in Thai');
  assert.match(I18N.en.city.legend.teleport[0], /Teleport hub/);
});

test('UI strings are English (Thai only in the guide table I18N.th)', async () => {
  const fs = await import('node:fs');
  for (const f of ['public/app.js', 'public/index.html']) {
    const src = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.ok(!/[\u0E00-\u0E7F]/.test(src), `${f} contains Thai text`);
  }
  // the page strings are English; the one Thai word is the guide's "read it in Thai" button
  const { lang, ...cityEn } = I18N.en.city;
  assert.equal(lang, 'ภาษาไทย');
  assert.ok(!/[\u0E00-\u0E7F]/.test(JSON.stringify({ ...I18N.en, city: cityEn })), 'I18N.en is English');
  // the Thai guide: every legend entry and the privacy rules
  for (const e of buildCityLegend()) assert.ok(/[\u0E00-\u0E7F]/.test(I18N.th.city.legend[e.id][1]), `th ${e.id}`);
  assert.ok(I18N.th.city.privacy.items.length >= 4);
  // the words on the signs of a village and the stations of a computer node
  for (const k of ['stations', 'places', 'does']) assert.deepEqual(Object.keys(I18N.th.island[k]), Object.keys(I18N.en.island[k]), k);
  assert.equal(I18N.en.monitor.subs, 'Sub-agents');
  assert.equal(I18N.en.mail.read, 'New message');
  assert.equal(I18N.en.talk.task, 'New task');
});

test('every word on a block is explained: on the map, in the guide (English and Thai) and in the README', async () => {
  const { readFileSync } = await import('node:fs');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8'), { stations, does } = I18N.en.island;
  assert.deepEqual(Object.keys(does).sort(), Object.keys(stations).sort());
  for (const [id, text] of Object.entries(does)) {
    assert.ok(readme.includes(`| **${stations[id]}** | ${text} |`), `README: ${stations[id]}`);
    assert.match(I18N.th.island.does[id], /[\u0E00-\u0E7F]/, id);
  }
  assert.ok(buildCityLegend().some((e) => e.id === 'node'));
});

test('event log controls exist: hide/show (L) and expand/collapse', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['log-toggle', 'log-show', 'expand-all', 'feed']) assert.ok(html.includes(`id="${id}"`), id);
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /e\.key === 'l' \|\| e\.key === 'L'/);
  assert.match(app, /localStorage\.setItem\('agentlab\.logHidden'/);
  for (const k of ['hide', 'show', 'expandAll', 'collapseAll', 'less']) assert.ok(I18N.en.log[k], k);
});
