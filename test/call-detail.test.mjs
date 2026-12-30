// One tool call in full: what the server reads from the transcript, and how the page shows it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PART_MAX, readCall, readThoughts } from '../lib/thoughts.mjs';
import { redactText } from '../lib/redact.mjs';
import { callUrl, openCall, took } from '../public/call-detail.js';
import { I18N } from '../public/i18n.js';

const T0 = Date.parse('2026-01-02T03:04:05Z'), rec = (type, s, content) => JSON.stringify({ type, timestamp: new Date(T0 + s * 1000).toISOString(), message: { content } }) + '\n';
const use = (s, id, name, input) => rec('assistant', s, [{ type: 'tool_use', id, name, input }]);
const back = (s, id, content, more) => rec('user', s, [{ type: 'tool_result', tool_use_id: id, content, ...more }]);
function log(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'call-')), file = path.join(dir, 'a.jsonl');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(file, text);
  return { file, read: (id) => { const e = readThoughts(file, { limit: 200 }).entries.find((x) => x.id === id); return readCall(file, e.line, id); } };
}

test('the whole command and its answer, found from its entry in the log, also when others answer first', (t) => {
  const l = log(t, use(0, 't1', 'Bash', { command: 'cd /home/ann/app &&\n  npm test', timeout: 5 }) + use(1, 't2', 'Read', { file_path: '/home/ann/app/x.ts' }) + back(2, 't2', 'text') + back(3.5, 't1', [{ type: 'text', text: 'Exit code 1\n  bad\n' }], { is_error: true }) + use(4, 't3', 'Bash', { command: 'sleep 9' }));
  assert.deepEqual(l.read('t1'), { tool: 'Bash', at: T0, endedAt: T0 + 3500, ok: false, fields: [{ name: 'command', text: 'cd ~/app &&\n  npm test' }, { name: 'timeout', text: '5' }], output: 'Exit code 1\n  bad' });
  const open = l.read('t3'); assert.deepEqual([open.ok, open.endedAt, open.output], [null, null, '']);
  fs.appendFileSync(l.file, back(9, 't3', 'done').slice(0, -1)); assert.equal(l.read('t3').ok, null, 'half a line');
  fs.appendFileSync(l.file, '\n'); assert.equal(l.read('t3').output, 'done');
  assert.equal(readCall(l.file, 0, 't2'), null); assert.equal(readCall(l.file + 'x', 0, 't1'), null);
});

test('secrets are masked in every field and in the answer, by their name too', (t) => {
  const l = log(t, use(0, 'a', 'mcp__box__open', { password: 'hunter-a', to: { name: 'Ann', api_key: 'hunter-b', list: [{ token: 'hunter-c' }] }, env: 'DB_PASS=hunter-d run' })
    + back(1, 'a', '{"password": "hunter-e with \\" words", "secret":"hunter-f"}\n{\\"client_secret\\":\\"hunter-g\\"}\nAPI_TOKEN=hunter-h\n<system-reminder>hunter-i</system-reminder>'));
  const d = l.read('a'), all = JSON.stringify(d);
  assert.doesNotMatch(all, /hunter|words/); assert.match(all, /Ann/); assert.deepEqual(d.fields[1].text.split('\n').slice(0, 2), ['name: Ann', 'api_key: ***']);
  assert.equal(redactText('{"open": "yes", "tokens": 5}'), '{"open": "yes", "tokens": 5}');
});

test('of a long text the start and the end are kept', (t) => {
  const l = log(t, use(0, 'a', 'Bash', { command: 'x' }) + back(1, 'a', 'first\n' + 'some words\n'.repeat(3000) + 'last'));
  const { output } = l.read('a'); assert.ok(output.startsWith('first\n') && output.includes('\n…\n') && output.endsWith('\nlast') && output.length <= PART_MAX + 3);
});

test('the page shows the parts, asks again while it runs, and stops when it is over or closed', async (t) => {
  const make = (tag) => ({ tag, kids: [], className: '', text: '', isConnected: true, appendChild(k) { this.kids.push(k); return k; }, set textContent(v) { this.text = v; this.kids = []; }, get textContent() { return this.text + this.kids.map((k) => k.textContent).join('|'); } });
  const old = globalThis.document; globalThis.document = { createElement: make }; t.after(() => { globalThis.document = old; });
  const answers = [{ ok: null, endedAt: null }, { ok: true, endedAt: 2400, output: 'fine' }], asked = [], later = [];
  const fetch = async (u) => { asked.push(u); return { ok: true, status: 200, json: async () => ({ tool: 'Edit', at: 0, output: '', fields: [{ name: 'file_path', text: '~/x' }, { name: 'old_string', text: 'a' }], ...answers.shift() }) }; };
  const url = callUrl('s 1', 'main', 7, 'a'), el = openCall(make('li'), url, { T: I18N.en, fetch, later: (f) => later.push(f) }), tick = () => new Promise((r) => setTimeout(r, 5));
  await tick(); assert.equal(url, '/api/agent/s%201/main/call?line=7&id=a'); assert.equal(later.length, 1);
  assert.deepEqual(el.kids.map((k) => [k.tag, k.className, k.textContent]), [['h5', '', 'File~/x'], ['h5', '', 'Removed'], ['pre', 'removed', 'a'], ['p', 'job-note', 'Still running…']]);
  later.shift()(); await tick(); assert.deepEqual(el.kids.slice(-2).map((k) => k.textContent), ['Answerok · 2.4 s', 'fine']); assert.equal(later.length, 0); assert.equal(asked.length, 2);
  assert.deepEqual([340, 59_000, 185_000].map(took), ['340 ms', '59.0 s', '3 min 05 s']);
});
