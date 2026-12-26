import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { longPress, sheetSnap, slideZoom, phoneLayout, btopPlan, LONG_PRESS_MS, TAP_SLOP, PHONE_MAX_W } from '../lib/touch.mjs';
import { SHARED_LIB } from '../lib/live.mjs';

test('longPress: pending, fire after the hold, cancel once the finger wanders', () => {
  const s = { x: 100, y: 100, t: 0 };
  assert.equal(longPress(s, { x: 100, y: 100, t: 100 }), 'pending');
  assert.equal(longPress(s, { x: 103, y: 104, t: LONG_PRESS_MS }), 'fire');
  assert.equal(longPress(s, { x: 100 + TAP_SLOP + 1, y: 100, t: 50 }), 'cancel');
  assert.equal(longPress(s, { x: 100, y: 130, t: 2000 }), 'cancel');
  assert.equal(longPress(null, { x: 0, y: 0, t: 0 }), 'cancel');
  assert.equal(longPress(s, { x: 100, y: 100, t: 300 }, { ms: 300 }), 'fire');
});

test('slideZoom: down comes closer, up goes back, the same way for the same distance', () => {
  assert.deepEqual([0, 100, -100, 200].map(slideZoom), [1, 2, 0.5, 4]);
});

test('sheetSnap: tap toggles, flicks follow their direction, slow drags need a third', () => {
  assert.equal(sheetSnap({ open: true }), false);
  assert.equal(sheetSnap({ open: false, dy: 3 }), true);
  assert.equal(sheetSnap({ open: true, dy: 30, vy: 1.2 }), false);   // flick down
  assert.equal(sheetSnap({ open: false, dy: -30, vy: -0.9 }), true); // flick up
  assert.equal(sheetSnap({ open: true, dy: -30, vy: -0.9 }), true);  // flick up while open: stays open
  assert.equal(sheetSnap({ open: true, dy: 60, vy: 0.1, h: 450 }), true);   // short slow drag snaps back
  assert.equal(sheetSnap({ open: true, dy: 200, vy: 0.1, h: 450 }), false); // past a third: closes
  assert.equal(sheetSnap({ open: false, dy: -200, vy: -0.1, h: 450 }), true);
  assert.equal(sheetSnap({ open: false, dy: 200, vy: 0.1, h: 450 }), false); // dragging a closed sheet down
});

test('phoneLayout: portrait lab is full width 16:9 with the sheet filling the rest', () => {
  const o = phoneLayout({ w: 390, h: 700, peek: 52, open: true });
  assert.equal(o.canvasW, 378);
  assert.equal(o.canvasH, Math.round((378 * 9) / 16));
  assert.equal(o.stageH + o.sheetH, 700);
  assert.ok(o.sheetH >= 700 * 0.45 && o.sheetH <= 700 * 0.8);
  assert.ok(o.canvasH <= o.stageH - 12, 'canvas fits above the sheet');
  const c = phoneLayout({ w: 390, h: 700, peek: 52, open: false });
  assert.equal(c.sheetH, 52);
  assert.equal(c.canvasW, 378, 'closed: still full width (width-bound in portrait)');
});

test('phoneLayout: landscape phone keeps 16:9 inside the space above the sheet', () => {
  const open = phoneLayout({ w: 844, h: 330, peek: 52, open: true });
  assert.ok(open.canvasH <= open.stageH - 12);
  assert.equal(open.canvasH, Math.round((open.canvasW * 9) / 16));
  const closed = phoneLayout({ w: 844, h: 330, peek: 52, open: false });
  assert.ok(closed.canvasW > open.canvasW, 'closing the sheet gives the lab more room');
  assert.equal(closed.stageH, 330 - 52);
});

test('phoneLayout: btop takes every pixel above the sheet (tall in portrait)', () => {
  const b = phoneLayout({ w: 390, h: 700, peek: 52, open: false, btop: true });
  assert.equal(b.canvasW, 378);
  assert.equal(b.canvasH, 700 - 52 - 12);
  const bo = phoneLayout({ w: 390, h: 700, peek: 52, open: true, btop: true });
  assert.equal(bo.sheetH, 280);
  assert.ok(bo.canvasH > bo.canvasW * 0.9, 'still portrait, so btop stacks its panes');
  // the City theme fills the stage the same way (its camera takes any shape)
  assert.deepEqual(phoneLayout({ w: 390, h: 700, peek: 52, open: true, fill: true }), bo);
  assert.deepEqual(phoneLayout({ w: 390, h: 700, peek: 52, open: false, fill: true }), b);
  // the thought log tab opens the sheet to a set share (60 %)
  const th = phoneLayout({ w: 390, h: 700, peek: 52, open: true, fill: true, frac: 0.6 });
  assert.equal(th.sheetH, 420);
  assert.equal(th.stageH, 280);
  assert.equal(phoneLayout({ w: 390, h: 700, peek: 52, open: false, fill: true, frac: 0.6 }).sheetH, 52, 'closed is closed');
  const tiny = phoneLayout({ w: 0, h: 0 });
  assert.ok(tiny.canvasW >= 120 && tiny.canvasH >= 67);
});

test('btopPlan: desktop keeps the 100-column layout, portrait stacks every pane', () => {
  const desk = btopPlan(1070, 602, 1);
  assert.equal(desk.narrow, false);
  assert.equal(desk.stack, null);
  assert.equal(desk.fs, Math.min(15, Math.floor(1070 / 100 / 0.6)), 'same font rule as before');
  assert.equal(btopPlan(1400, 790, 2).fs, Math.floor(1400 / 100 / 0.6));
  const tall = btopPlan(1134, 1800, 3, true);
  assert.equal(tall.tall, true);
  assert.equal(tall.narrow, true);
  assert.deepEqual(tall.stack.map((p) => p[0]), ['mem', 'net', 'disk', 'agents', 'procs']);
  assert.ok(Math.abs(tall.stack.reduce((n, p) => n + p[1], 0) - 1) < 1e-9);
  assert.ok(tall.fs / 3 >= 10, 'readable on a phone: at least 10 CSS px');
  const noAgents = btopPlan(1134, 1800, 3, false);
  assert.ok(!noAgents.stack.some((p) => p[0] === 'agents'));
  assert.ok(Math.abs(noAgents.stack.reduce((n, p) => n + p[1], 0) - 1) < 1e-9);
  const wideSmall = btopPlan(320, 180, 1); // landscape but under 70 columns
  assert.equal(wideSmall.narrow, true);
  assert.equal(wideSmall.tall, false);
  assert.deepEqual(wideSmall.stack.map((p) => p[0]), ['mem', 'procs']);
});

test('touch helpers are served to the browser and the CSS breakpoint matches PHONE_MAX_W', () => {
  assert.ok(SHARED_LIB.has('lib/touch.mjs'));
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /'\/lib\/touch\.mjs'/);
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.ok(css.includes(`@media (max-width: ${PHONE_MAX_W}px)`));
});

test('every keyboard shortcut has an on-screen control', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // L → hide / show the panel (desktop buttons + the phone sheet handle), B → Btop button,
  // Escape → guide close. There is one blended world: no theme switch (no T key, no theme button).
  for (const id of ['log-toggle', 'log-show', 'panel-close', 'sheet-toggle', 'tab-crew', 'tab-log', 'tab-thoughts', 'sec-thoughts', 'btop-btn', 'guide-btn', 'guide-close', 'tip', 'conn-banner']) assert.ok(html.includes(`id="${id}"`), id);
  for (const id of ['theme-btn', 'theme-pick', 'session']) assert.ok(!html.includes(`id="${id}"`), `${id} is gone`);
  assert.match(app, /e\.key === 'l' \|\| e\.key === 'L'/);
  assert.match(app, /e\.key === 'b' \|\| e\.key === 'B'/);
  assert.match(app, /e\.key === 'Escape'/);
  assert.doesNotMatch(app, /agentlab\.theme|setTheme|[?&]theme=|get\('theme'\)/);
  const keys = [...app.matchAll(/e\.key === '([^']+)'/g)].map((m) => m[1].toLowerCase());
  assert.deepEqual([...new Set(keys)].sort(), ['b', 'escape', 'l'], 'a new shortcut needs a button too (then add it here)');
});

test('every City shortcut has an on-screen control (toolbar or info card)', () => {
  const city = fs.readFileSync(new URL('../public/city.js', import.meta.url), 'utf8');
  const keys = new Set([...city.matchAll(/e\.key === '([^']+)'/g)].map((m) => m[1].toLowerCase()));
  // key → the data-act of the button that does the same
  const controls = { f: 'follow', 0: 'overview', home: 'overview', '+': 'in', '=': 'in', '-': 'out', _: 'out', escape: 'close' };
  assert.deepEqual([...keys].sort(), Object.keys(controls).sort(), 'a new City shortcut needs a button too (then add it here)');
  for (const [k, act] of Object.entries(controls)) assert.ok(city.includes(`data-act="${act}"`), `${k} → ${act}`);
  // pan / zoom by touch (drag, pinch) and mouse (drag, wheel); long-press = the touch tooltip
  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'wheel']) assert.ok(city.includes(`view.addEventListener('${ev}'`), ev);
  assert.match(city, /camPinch/);
  assert.match(city, /LONG_PRESS_MS/);
});

test('no page header: every remaining shortcut has a control (sr-only button + a canvas act in the world)', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const city = fs.readFileSync(new URL('../public/city.js', import.meta.url), 'utf8');
  const cityLib = fs.readFileSync(new URL('../lib/city.mjs', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /<header[\s>]/i, 'the header is gone');
  for (const id of ['title', 'subtitle', 'mode', 'conn']) assert.ok(!html.includes(`id="${id}"`), `#${id} is gone (it lives in the world now)`);
  // keyboard / screen reader: visually hidden but focusable buttons in <nav id="scene-controls">
  const nav = html.match(/<nav id="scene-controls"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(nav, '<nav id="scene-controls">');
  for (const id of ['btop-btn', 'guide-btn', 'log-toggle', 'log-show']) {
    const m = nav[1].match(new RegExp(`<button id="${id}"[^>]*>`));
    assert.ok(m, `#${id} in the nav`);
    assert.match(m[0], /class="sr-only"/, `#${id} is sr-only`);
    assert.doesNotMatch(m[0], /tabindex="-1"|aria-hidden/, `#${id} stays focusable`);
  }
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.sr-only\s*\{[^}]*clip/, 'sr-only hides visually');
  assert.match(css, /\.sr-only:focus-visible/, 'and shows the button again when focused');
  // the panel has its own ✕ in sight; on a phone the one on the handle of the sheet does it
  assert.match(html, /<aside[\s\S]*<button id="panel-close" type="button" class="x-close">/);
  assert.match(app, /'panel-close'\]\)\s*\$\(id\)\.addEventListener\('click', \(\) => setLogHidden\(true\)\)/);
  assert.match(css, /#panel-close \{ display: none; \}/);
  // touch / mouse: each shortcut act is a canvas control in the world (landmark + holo-compass)
  const shortcut = { b: 'btop', l: 'panel' };
  for (const act of ['btop', 'guide', 'panel']) {
    assert.match(city, new RegExp(`COMPASS_ACTS = \\[[^\\]]*'${act}'`), `compass button for ${act}`);
    assert.match(cityLib, new RegExp(`act: '${act}'`), `landmark for ${act}`);
  }
  assert.match(city, /'control'/, 'landmarks are hit-test entities of kind control');
  assert.match(city, /onAct\(hit\.act/, 'a tap on a control calls env.onAct');
  for (const [key, act] of Object.entries(shortcut)) assert.match(app, new RegExp(`act === '${act}'`), `${key.toUpperCase()} → ${act} also reachable from the canvas`);
  // the connection: the banner + the uplink beacon; mode / subtitle: the notice board
  assert.match(app, /connState:/);
  assert.match(app, /boardInfo:/);
});
