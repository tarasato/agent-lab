// The thought log panel (public/thoughts.js) with a fake fetch, fake timers and a tiny fake DOM:
// first page, paging with before=next, live prepend with after=end, the 700 ms event debounce,
// the 5 s fallback poll, the local-only answer, and text that only ever goes in as textContent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { I18N } from '../public/i18n.js';
import { createThoughtLog, createThoughtView, KEEP_MAX, HARD_MAX, thoughtsUrl, nearBottom, glyphOf, entryLabel, entryText, DEBOUNCE_MS, POLL_MS, THOUGHT_EVENTS } from '../public/thoughts.js';

const T = I18N.en;
const flush = () => new Promise((r) => setImmediate(r));

function fakeTimers() {
  let now = 0, seq = 0;
  const jobs = new Map(); // id → { at, fn, every }
  return {
    setTimeout(fn, ms) { const id = ++seq; jobs.set(id, { at: now + ms, fn, every: 0 }); return id; },
    clearTimeout(id) { jobs.delete(id); },
    setInterval(fn, ms) { const id = ++seq; jobs.set(id, { at: now + ms, fn, every: ms }); return id; },
    clearInterval(id) { jobs.delete(id); },
    get pending() { return jobs.size; },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, j] of jobs) if (j.at <= end && (!next || j.at < next[1].at)) next = [id, j];
        if (!next) break;
        const [id, j] = next;
        now = j.at;
        if (j.every) j.at += j.every; else jobs.delete(id);
        j.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}

/** A transcript of `n` entries; entry i (0 = oldest) sits at byte offset i * 100. */
function fakeServer(n = 100) {
  const log = Array.from({ length: n }, (_, i) => ({ at: Date.UTC(2026, 11, 19, 10, 0, i), kind: 'text', text: `entry ${i}` }));
  const calls = [];
  const server = {
    log, calls, status: 200, body: null,
    add(e) { log.push({ at: Date.UTC(2026, 11, 19, 11, 0, log.length), ...e }); },
    async fetch(url) {
      calls.push(url);
      const u = new URL(url, 'http://x');
      const m = u.pathname.match(/^\/api\/agent\/([^/]+)\/([^/]+)\/thoughts$/);
      assert.ok(m, url);
      if (server.status !== 200) return { status: server.status, ok: false, json: async () => server.body };
      const limit = Number(u.searchParams.get('limit')) || 40;
      const end = log.length * 100;
      let entries, next;
      if (u.searchParams.has('after')) {
        const from = Number(u.searchParams.get('after')) / 100;
        const slice = log.slice(from, from + limit);
        entries = slice.slice().reverse();
        next = from + limit < log.length ? (from + limit) * 100 : null;
      } else {
        const before = u.searchParams.has('before') ? Number(u.searchParams.get('before')) / 100 : log.length;
        const lo = Math.max(0, before - limit);
        entries = log.slice(lo, before).reverse();
        next = lo > 0 ? lo * 100 : null;
      }
      return { status: 200, ok: true, json: async () => ({ entries: entries.map((e) => ({ ...e })), next, end, redactedThinking: 0 }) };
    },
  };
  return server;
}

function setup({ n = 100, limit = 10 } = {}) {
  const srv = fakeServer(n);
  const timers = fakeTimers();
  const updates = [];
  const log = createThoughtLog({ fetch: srv.fetch, onUpdate: (u) => updates.push({ type: u.type, texts: u.entries.map((e) => e.text) }), timers, limit });
  return { srv, timers, updates, log };
}

test('thought log: the first page is the newest, newest first; paging fetches before=next and appends', async () => {
  const { srv, log, updates } = setup();
  await log.open('s1', 'a1');
  assert.equal(srv.calls[0], '/api/agent/s1/a1/thoughts?limit=10');
  assert.equal(log.state.status, 'ready');
  assert.deepEqual(log.state.entries.map((e) => e.text).slice(0, 2), ['entry 99', 'entry 98']);
  assert.equal(log.state.next, 9000);
  assert.equal(log.state.end, 10000);
  assert.deepEqual(updates.map((u) => u.type), ['reset', 'status', 'reset']);
  assert.equal(await log.more(), true);
  assert.match(srv.calls[1], /before=9000/);
  assert.equal(log.state.entries.length, 20);
  assert.equal(log.state.entries.at(-1).text, 'entry 80');
  assert.deepEqual(updates.at(-1), { type: 'append', texts: Array.from({ length: 10 }, (_, i) => `entry ${89 - i}`) });
  // two scroll events at once: one request
  const a = log.more(), b = log.more();
  assert.equal(await b, false, 'a page already loading');
  await a;
  assert.equal(srv.calls.filter((c) => c.includes('before=')).length, 2);
  // down to the start of the file: next = null, more() stops asking
  while (log.state.next !== null) await log.more();
  assert.equal(log.state.entries.length, 100);
  assert.equal(log.state.entries.at(-1).text, 'entry 0');
  const before = srv.calls.length;
  assert.equal(await log.more(), false);
  assert.equal(srv.calls.length, before);
});

test('thought log: events of the shown agent refetch after=end once, 700 ms after the last; new entries prepend', async () => {
  const { srv, log, timers, updates } = setup();
  await log.open('s1', 'a1');
  const calls = () => srv.calls.filter((c) => c.includes('after=')).length;
  srv.add({ kind: 'thinking', text: 'new 1' }); srv.add({ kind: 'tool', tool: 'Bash', summary: 'npm test', text: undefined });
  // a burst of events: think, tool_start, tool_end within the window → one fetch
  assert.equal(log.onEvents([{ type: 'think', sid: 's1', aid: 'a1' }]), true);
  await timers.advance(300);
  log.onEvents([{ type: 'tool_start', sid: 's1', aid: 'a1' }]);
  await timers.advance(300);
  log.onEvents([{ type: 'tool_end', sid: 's1', aid: 'a1' }]);
  await timers.advance(DEBOUNCE_MS - 1);
  assert.equal(calls(), 0, 'still inside the debounce window');
  await timers.advance(1);
  assert.equal(calls(), 1, 'one refetch for the burst');
  assert.match(srv.calls.at(-1), /after=10000/);
  const pre = updates.at(-1);
  assert.equal(pre.type, 'prepend');
  assert.deepEqual(log.state.entries.slice(0, 3).map((e) => e.text || e.tool), ['Bash', 'new 1', 'entry 99'], 'newest at the top');
  assert.equal(log.state.end, 10200);
  // events that are not ours, or not a turn, do nothing
  assert.equal(log.onEvents([{ type: 'think', sid: 's1', aid: 'other' }, { type: 'think', sid: 's2', aid: 'a1' }, { type: 'stop', sid: 's1', aid: 'a1' }, { type: 'agent_start', sid: 's1', aid: 'a1' }]), false);
  // main: an event without aid is the head's; prompt counts
  assert.ok(THOUGHT_EVENTS.has('prompt'));
  // hidden panel: events are ignored
  log.setActive(false);
  assert.equal(log.onEvents([{ type: 'think', sid: 's1', aid: 'a1' }]), false);
});

test('thought log: a 5 s poll runs only while the panel is shown; catching up follows next until done', async () => {
  const { srv, log, timers } = setup({ limit: 3 });
  await log.open('s1', 'a1');
  const after = () => srv.calls.filter((c) => c.includes('after=')).length;
  await timers.advance(POLL_MS);
  assert.equal(after(), 1, 'the fallback poll asks after=end');
  // 7 new entries, 3 per page: the refresh follows `next` (3 + 3 + 1) in one go
  for (let i = 0; i < 7; i++) srv.add({ kind: 'text', text: `live ${i}` });
  await timers.advance(POLL_MS);
  assert.equal(after(), 4);
  assert.deepEqual(log.state.entries.slice(0, 8).map((e) => e.text), ['live 6', 'live 5', 'live 4', 'live 3', 'live 2', 'live 1', 'live 0', 'entry 99']);
  log.setActive(false);
  await timers.advance(POLL_MS * 3);
  assert.equal(after(), 4, 'no polling while hidden');
  srv.add({ kind: 'text', text: 'while hidden' });
  log.setActive(true); // shown again: catches up at once
  await flush(); await flush();
  assert.equal(log.state.entries[0].text, 'while hidden');
  log.close();
  assert.equal(timers.pending, 0, 'close stops every timer');
  assert.equal(log.state.sid, null);
});

test('thought log: an answer for an agent that is no longer shown is dropped', async () => {
  const { srv, log } = setup();
  const first = log.open('s1', 'a1');
  const second = log.open('s1', 'a2');
  await Promise.all([first, second]);
  assert.equal(log.state.aid, 'a2');
  assert.equal(log.state.entries.length, 10, 'one page, not two');
  assert.equal(srv.calls.length, 2);
  // the same agent again keeps its list
  await log.open('s1', 'a2');
  assert.equal(log.state.entries.length, 10);
});

test('thought log: 403 {local:false} = local-only (no polling); 404 = no log yet; errors retry on the poll', async () => {
  const { srv, log, timers } = setup();
  srv.status = 403; srv.body = { local: false };
  await log.open('s1', 'a1');
  assert.equal(log.state.status, 'local');
  assert.equal(timers.pending, 0, 'nothing to poll');
  assert.equal(log.onEvents([{ type: 'think', sid: 's1', aid: 'a1' }]), true);
  await timers.advance(DEBOUNCE_MS);
  assert.equal(srv.calls.length, 1, 'never asks again');
  const b = setup();
  b.srv.status = 404; b.srv.body = { error: 'not found' };
  await b.log.open('s1', 'a1');
  assert.equal(b.log.state.status, 'missing');
  b.srv.status = 200;
  await b.timers.advance(POLL_MS);
  assert.equal(b.log.state.status, 'ready', 'the transcript appeared: loaded on the next poll');
});

test('thought view: newest at top, prepends glow, encrypted thinking stays collapsed, text only via textContent', async () => {
  const made = [];
  const el = (tag) => {
    const e = {
      tag, className: '', children: [], attrs: {}, textContentSets: 0, _text: '', parent: null,
      get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
      set textContent(v) { this._text = String(v); this.children = []; this.textContentSets++; },
      append(...xs) { for (const x of xs) { if (x.parent) x.parent.children.splice(x.parent.children.indexOf(x), 1); x.parent = this; this.children.push(x); } },
      insertBefore(x, ref) { if (x.parent) x.parent.children.splice(x.parent.children.indexOf(x), 1); x.parent = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, x); },
      get firstChild() { return this.children[0] || null; },
      querySelector(sel) { const cls = sel.split('.').pop(); return this.children.find((c) => c.className.split(' ').includes(cls)) || null; },
      remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; },
      setAttribute(k, v) { this.attrs[k] = v; },
      set innerHTML(v) { throw new Error('innerHTML used'); },
    };
    made.push(e);
    return e;
  };
  const doc = { createElement: el };
  const list = el('ul'), note = el('p');
  const timers = fakeTimers();
  const view = createThoughtView({ doc, list, note, T, timers });
  const srv = fakeServer(3);
  srv.log[0] = { at: 1, kind: 'thinking', redacted: true };
  srv.log[1] = { at: 2, kind: 'tool', tool: 'Bash', summary: 'npm test', input: 'command: npm test' };
  srv.log[2] = { at: 3, kind: 'text', text: '<img src=x onerror=alert(1)> done' };
  const log = createThoughtLog({ fetch: srv.fetch, onUpdate: (u) => view.update(u), timers, limit: 10 });
  view.update({ type: 'reset', entries: [], state: log.state });
  assert.equal(note.textContent, T.thoughts.pick);
  await log.open('s1', 'a1');
  const rows = () => list.children.filter((c) => c.tag === 'li' && c.className.includes('thought'));
  assert.equal(rows().length, 3);
  assert.equal(rows()[0].className, 'thought k-text');
  assert.match(rows()[0].textContent, /<img src=x onerror=alert\(1\)> done/, 'markup stays text');
  assert.match(rows()[1].textContent, /Bash.*npm test\ncommand: npm test/s);
  assert.ok(rows()[2].className.includes('redacted'));
  assert.match(rows()[2].textContent, /\(thinking encrypted\)/);
  assert.ok(list.children.at(-1).className === 'th-end', 'start of the log marked at the bottom');
  // live: a new entry is prepended with the glow, which fades
  srv.add({ kind: 'result', ok: false, tool: 'Bash', text: 'exit 1' });
  await log.refresh();
  assert.ok(rows()[0].className.includes('fresh') && rows()[0].className.includes('bad'));
  assert.match(rows()[0].textContent, /Bash · failed/);
  await timers.advance(3000);
  assert.ok(!rows()[0].className.includes('fresh'), 'the highlight fades');
  assert.equal(note.hidden, true);
  // local-only message
  srv.status = 403; srv.body = { local: false };
  log.close(); view.update({ type: 'reset', entries: [], state: log.state });
  await log.open('s9', 'main');
  assert.equal(note.textContent, T.thoughts.local);
  assert.match(note.textContent, /local-only/);
  // the source never touches innerHTML
  const src = fs.readFileSync(new URL('../public/thoughts.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ''), /innerHTML|insertAdjacentHTML|outerHTML/);
});

test('thought helpers: urls, near-bottom, glyph sprites (no emoji), labels', () => {
  assert.equal(thoughtsUrl('s 1', 'a/b', { before: 5, after: null, limit: 40 }), '/api/agent/s%201/a%2Fb/thoughts?before=5&limit=40');
  assert.equal(nearBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 300 }), true);
  assert.equal(nearBottom({ scrollHeight: 2000, scrollTop: 500, clientHeight: 300 }), false);
  assert.equal(nearBottom(null), false);
  assert.equal(glyphOf({ kind: 'result', ok: true }).glyph, 'ok');
  assert.equal(glyphOf({ kind: 'result', ok: false }).glyph, 'fail');
  for (const k of ['user', 'peer', 'xmsg']) assert.equal(glyphOf({ kind: k }).glyph, 'mail');
  assert.equal(entryLabel({ kind: 'xmsg', dir: 'out', peer: 'Aurora' }, T), 'message to Aurora');
  assert.equal(entryLabel({ kind: 'user', source: 'telegram' }, T), 'prompt · Telegram');
  assert.equal(entryText({ kind: 'thinking', redacted: true }, T), '(thinking encrypted)');
  const src = fs.readFileSync(new URL('../public/thoughts.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, 'kind icons are sprites, not emoji');
  for (const k of Object.keys(T.thoughts.kinds)) assert.ok(T.thoughts.kinds[k]);
});

test('thought log: live prepends keep at most keepMax entries (oldest pages dropped, next moves back); more() stops at hardMax', async () => {
  const srv = fakeServer(30);
  const timers = fakeTimers();
  const types = [];
  let reading = false;
  const log = createThoughtLog({ fetch: srv.fetch, onUpdate: (u) => types.push(u.type), timers, limit: 10, keepMax: 25, hardMax: 45, reading: () => reading });
  await log.open('s1', 'a1');
  for (let r = 0; r < 6; r++) { for (let i = 0; i < 5; i++) srv.add({ kind: 'text', text: `live ${r}.${i}` }); await log.refresh(); }
  assert.ok(log.state.entries.length <= 25, String(log.state.entries.length));
  assert.ok(types.includes('trim'));
  assert.equal(log.state.entries[0].text, 'live 5.4', 'newest kept');
  // the cursor points right below the oldest kept entry: more() continues without a gap or a repeat
  const oldest = log.state.entries.at(-1).text;
  await log.more();
  const texts = log.state.entries.map((e) => e.text);
  assert.equal(new Set(texts).size, texts.length, 'no duplicates');
  const i = texts.indexOf(oldest);
  const all = srv.log.map((e) => e.text).reverse();
  assert.deepEqual(texts.slice(i, i + 3), all.slice(all.indexOf(oldest), all.indexOf(oldest) + 3));
  // reading (scrolled down): the live trim waits until hardMax
  reading = true;
  for (let r = 0; r < 3; r++) { for (let i = 0; i < 5; i++) srv.add({ kind: 'text', text: `more ${r}.${i}` }); await log.refresh(); }
  assert.ok(log.state.entries.length > 25 && log.state.entries.length <= 45);
  while (await log.more());
  assert.ok(log.state.entries.length <= 45 + 10, 'infinite scroll stops at hardMax');
  assert.ok(KEEP_MAX >= 100 && HARD_MAX > KEEP_MAX);
});

test('thought view: a trim removes the dropped rows from the bottom', () => {
  const rows = [];
  const mk = (cls) => { const e = { className: cls, remove() { const k = list.children.indexOf(e); if (k >= 0) list.children.splice(k, 1); } }; return e; };
  const list = { children: [] };
  for (let i = 0; i < 5; i++) list.children.push(mk('thought k-text'));
  list.children.push(mk('th-end'));
  rows.push(...list.children);
  const view = createThoughtView({ doc: {}, list, note: { set textContent(v) {}, hidden: false }, T });
  view.update({ type: 'trim', entries: [], state: { status: 'ready', entries: [1, 2, 3], next: 5 } });
  assert.equal(list.children.filter((c) => c.className.startsWith('thought')).length, 3);
  assert.deepEqual(list.children.slice(0, 3), rows.slice(0, 3));
});

test('only the commands: a button on the card and one in the panel leave the calls and those that failed', () => {
  const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), html = read('public/index.html'), app = read('public/app.js');
  for (const id of ['thoughts-all', 'thoughts-calls']) assert.ok(html.includes(`id="${id}"`) && app.includes(`$('${id}').addEventListener('click'`), id);
  assert.match(read('public/city.js'), /data-act="calls"/);
  assert.match(read('public/style.css'), /#thoughts\.calls li\.thought:not\(\.k-tool, \.k-result\.bad\) \{ display: none; \}/);
});
