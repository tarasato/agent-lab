import { createPace } from './pace.js';
import { callText } from './last-call.js';
import { callUrl, openCall } from './call-detail.js';
import { createJobDetails, POLL_MS as JOB_POLL_MS } from './job-detail.js';
import { createState, applyEvent, sessionPriority, displayNames } from '/lib/state.mjs';
import { buildCityLegend } from '/lib/legend.mjs';
import { groupAgents, PHASE_COLORS } from '/lib/groups.mjs';
import { assetAction, reloadAllowed, encodeUiState, decodeUiState, keepOpen, keepStale } from '/lib/live.mjs';
import { longPress, sheetSnap, phoneLayout, LONG_PRESS_MS, TAP_SLOP, PHONE_MAX_W } from '/lib/touch.mjs';
import { mountSounds } from './sounds.js';
import { mountNews } from './news.js';
import { doneWatch } from './all-done.js';
import { powerWatch } from './power.js';
import { limitOf } from './limit.js';
import { TEST_SID, mountTestIsland } from './test-island.js';
import { I18N } from './i18n.js';
import { createHistory, pushSample, drawBtop, boardPartTip } from './btop.js';
import { clock, colors, jobCounts, jobHTML, jobLine, lastOutput } from './runs.js';
import { jobsFor } from '/lib/runs.mjs';
import * as A from './art.js';
import * as CA from './city-art.js';
import * as G from './golems.js';
import { countLosses, screenContext } from './canvas.js';
import { markWidth, signs, stateMark, track } from './node-art.js';
import { drawCircle, drawGathering, drawPadCharge, drawRiseLight, padOf } from './magic.js';
import { createWorld, COMPASS_ACTS } from './city.js';
import { createThoughtLog, createThoughtView, nearBottom, drawGlyph } from './thoughts.js';
import { buildCity } from '/lib/city.mjs';
import { atWork, flagFor, onMap, stickyFocus, countries as worldCountries } from '/lib/world.mjs';
import { countryStatus, rateInfo, agentPerm, permLabel, permColor } from '/lib/statusline.mjs';
import { foreignAgent, headName } from '/lib/agents.mjs';
const { PAL } = A;
// ------------------------------------------------------------ state
const T = I18N.en;
let state = createState();
let modes = [];
let clockOffset = 0;
let connected = false;
// btop: machine samples (CPU / memory / GPU / net / disk / processes) streamed by the server
const sysHist = createHistory();
let btopOn = false;
const SYS_STALE_MS = 5000;
const now = () => Date.now() + clockOffset;
let autoSid = null; // autoFocus(): the country shown when nobody picked one
const namesFor = (sid) => displayNames(sid ? state.sessions[sid] : undefined, T.researcher);
// ------------------------------------------------------------ canvas: one blended world
// Every session is a country of the world (public/city.js); the side panel shows the focused one.
const view = document.getElementById('lab');
const vctx = screenContext(view);
const jobDetails = createJobDetails({ T, fetch: (url, o) => fetch(url, o) });
setInterval(() => jobDetails.poll(), JOB_POLL_MS);
/** What goes out at a used up limit, and comes back. */
const power = powerWatch();
const world = createWorld({
    islands: true, view, T, now, looks: (k) => looks(k),
    getState: () => state,
    getSession: (sid) => state.sessions[sid] || null,
    getNames: (sid) => namesFor(sid),
    defaultSid: () => autoFocus(),
    effectiveStation: (ag) => effectiveStation(ag),
    sysInfo: () => rackInfo(),
    // the mainboard on the Datacenter island: the samples + who started each process (its PCH panel lists them)
    board: () => ({ hist: sysHist, info: { linkOf, groups: frameGroups, title: T.city.dc.title, listsLabel: T.city.dc.lists.toUpperCase() } }),
    showTip: (text, x, y) => showTip(text, x, y), // long-press on the canvas (touch) / hover on a control
    hideTip: () => hideTip(),
    onFocus: () => renderPanel(true),
    onSent: (sid, flashes, failed) => sounds.beep(sid, flashes, failed),
    onTalk: (sid, strokes, delay) => sounds.morse(sid, strokes, delay),
    onTest: () => testIsland.toggle(), testOn: () => testIsland.open,
    power: (sid) => power.of(sid),
    onAlarm: () => sounds.pressAlarm(), alarmRings: () => sounds.alarmRings(),
    onAct: (act) => landmarkAct(act),
    openThoughts: (sid, aid, calls) => openThoughts(sid, aid, calls),
    mountJob: (host, sid, job) => jobDetails.mount(host, 'card', sid, job),
    // the old page header lives in the world now: mode / subtitle on the notice board, the connection on the rack beacon
    boardInfo: () => ({ subtitle: T.subtitle, mode: modes.map((m) => T.modes[m] || m).join(' + ') }),
    connState: () => (!connected ? 'bad' : pending ? 'warn' : 'ok'),
    controlState: () => ({ btop: btopOn, guide: !$('guide').hidden, panel: !$('main').classList.contains('log-hidden') }),
});
const sounds = mountSounds(document.querySelector('.city-bar'), T.sound);
mountNews(document.querySelector('.canvas-wrap'), T.update);
const done = doneWatch();
// An island that wears the barrier tape sounds the alarm, and what goes out there is heard, also while nobody looks at it.
function watchLimits() {
    const at = now(), { sessions } = world.state, here = onMap(world.state, at, world.choices), of = new Map(here.map(s => [s.id, limitOf(s, sessions, at)]));
    sounds.power(power.step(here, s => of.get(s.id), at));
    sounds.alarm([...of.values()].filter(l => !!l), now);
    const all = Object.values(sessions);
    if (done.step(all, s => !!limitOf(s, sessions, at), at))
        sounds.allDone(`rest|${Math.max(...all.map(s => s.lastAt || 0))}`);
}
setInterval(watchLimits, 250);
const testIsland = mountTestIsland(document.querySelector('.god-bar'), T.map.test, evs => {
    for (const ev of evs) {
        sounds.event(ev, state.sessions[ev.sid]);
        applyEvent(state, ev);
    }
    watchLimits();
    schedulePanel();
}, now, sid => world.flyTo(sid), () => world.menu());
/** A control was used (landmark or holo-compass): btop, the guide or the side panel (toggles). */
function landmarkAct(act) {
    if (act === 'btop')
        datacenterAct();
    else if (act === 'fullboard')
        setBtop(true);
    else if (act === 'guide') {
        const g = $('guide');
        g.hidden = !g.hidden;
        if (!g.hidden)
            renderGuide();
    }
    else if (act === 'panel')
        setLogHidden(!$('main').classList.contains('log-hidden'));
    btopKey = ''; // the compass on the btop view shows the new state
}
/**
 * The Datacenter control (B, the compass, an uplink mast): fly onto the mainboard on its island;
 * when the camera is already on it, open the full view; from the full view, back to the world.
 */
function datacenterAct() {
    if (btopOn)
        setBtop(false);
    else if (world.boardFocused())
        setBtop(true);
    else
        world.flyToBoard();
}
// btop covers the canvas (the world is inactive): the holo-compass drawn on top still works
// (only presses that began on the btop view: the world's own tap that just opened btop is not one)
// Its glyphs explain themselves like in the world: a tooltip on mouse hover, a long-press on touch
// (the lifting finger is then not a tap).
let btopPress = null, btopHover = '';
const compassTip = (act) => (act && T.city.actTips && T.city.actTips[act]) || '';
/** The mainboard part under a pointer event (canvas px), or null. */
function boardHitAt(e) {
    const r = view.getBoundingClientRect();
    if (!r.width)
        return null;
    const x = (e.clientX - r.left) * (view.width / r.width), y = (e.clientY - r.top) * (view.height / r.height);
    // the headers and the PCH win over the lists panel they may sit under
    const hits = boardHits.slice().sort((a, b) => (a.id === 'lists' ? 1 : 0) - (b.id === 'lists' ? 1 : 0));
    return hits.find((h) => x >= h.x && y >= h.y && x <= h.x + h.w && y <= h.y + h.h) || null;
}
const boardKey = (h) => (h ? `board:${h.id}:${h.sid || ''}` : null);
/** A tap on the mainboard: the PCH (or the lists) shows / hides the lists, a country header flies there. */
function boardAct(key) {
    const [, id, ...rest] = key.split(':');
    const sid = rest.join(':');
    if (id === 'gpu')
        btopNvtop = !btopNvtop;
    else if (id === 'nvclose')
        btopNvtop = false;
    else if (id === 'nvtop') { /* taps inside the nvtop panel do nothing */ }
    else if (id === 'pch' || id === 'lists') {
        btopLists = !boardLists;
        try {
            localStorage.setItem('agentlab.btopLists', btopLists ? '1' : '0');
        }
        catch { /* private mode */ }
    }
    else if (id === 'header' && sid && state.sessions[sid]) {
        setBtop(false);
        world.flyTo(sid);
    }
    btopKey = '';
}
// the tall (phone) board scrolls: drag it or use the wheel
let boardScroll = 0, boardMaxScroll = 0, boardDrag = null;
view.addEventListener('wheel', (e) => {
    if (!btopOn)
        return;
    e.preventDefault();
    boardScroll = Math.max(0, Math.min(boardMaxScroll, boardScroll + e.deltaY * (e.deltaMode === 1 ? 33 : 1) * (window.devicePixelRatio || 1)));
    btopKey = '';
}, { passive: false });
view.addEventListener('pointerdown', (e) => {
    if (btopOn) {
        boardDrag = { y: e.clientY, s0: boardScroll, id: e.pointerId };
        try {
            view.setPointerCapture(e.pointerId);
        }
        catch { /* synthetic */ }
    }
    const act = btopOn ? world.compassAtEvent(e) || boardKey(boardHitAt(e)) : null;
    btopPress = act ? { act, x: e.clientX, y: e.clientY, long: false, timer: undefined } : null;
    if (btopPress && e.pointerType !== 'mouse') {
        const pr = btopPress;
        pr.timer = setTimeout(() => { if (btopPress === pr && !pr.act.startsWith('board:')) {
            pr.long = true;
            showTip(compassTip(pr.act), pr.x, pr.y);
        } }, LONG_PRESS_MS);
    }
});
view.addEventListener('pointerup', (e) => {
    if (boardDrag && boardDrag.id === e.pointerId)
        boardDrag = null;
    const pr = btopPress;
    btopPress = null;
    if (!pr)
        return;
    clearTimeout(pr.timer);
    if (btopOn && !pr.long && pr.act.startsWith('board:')) {
        if (boardKey(boardHitAt(e)) === pr.act)
            boardAct(pr.act);
    }
    else if (btopOn && !pr.long && world.compassAtEvent(e) === pr.act)
        landmarkAct(pr.act);
});
view.addEventListener('pointercancel', () => { boardDrag = null; if (btopPress)
    clearTimeout(btopPress.timer); btopPress = null; });
view.addEventListener('pointermove', (e) => {
    if (btopPress && longPress({ x: btopPress.x, y: btopPress.y, t: 0 }, { x: e.clientX, y: e.clientY, t: 0 }, { slop: TAP_SLOP }) === 'cancel') {
        clearTimeout(btopPress.timer);
        btopPress = null;
    }
    if (btopOn && boardDrag && boardDrag.id === e.pointerId && Math.abs(e.clientY - boardDrag.y) > TAP_SLOP) {
        const r = view.getBoundingClientRect(), k = r.height ? view.height / r.height : 1;
        boardScroll = Math.max(0, Math.min(boardMaxScroll, boardDrag.s0 - (e.clientY - boardDrag.y) * k));
        btopKey = '';
    }
    if (!btopOn || e.pointerType !== 'mouse')
        return;
    const act = world.compassAtEvent(e), hit = boardHitAt(e);
    view.style.cursor = act || hit ? 'pointer' : '';
    const key = act || (hit?.id === 'header' ? boardKey(hit) : '') || '';
    if (key !== btopHover) {
        btopHover = key;
        if (act)
            showTip(compassTip(act), e.clientX, e.clientY);
        else if (hit?.id === 'header')
            showTip(boardPartTip('header', sysHist.last, boardList.find(k => k.sid === hit.sid)), e.clientX, e.clientY);
        else
            hideTip();
    }
});
view.addEventListener('pointerleave', () => { if (btopOn && btopHover) {
    btopHover = '';
    hideTip();
} });
const phoneMQ = window.matchMedia(`(max-width: ${PHONE_MAX_W}px)`);
const THOUGHTS_SHEET = 0.6; // phone: the thought log tab opens the sheet to 60 % of the screen
function setCanvasSize(cssW, cssH) {
    const dpr = window.devicePixelRatio || 1;
    view.style.width = cssW + 'px';
    view.style.height = cssH + 'px';
    view.width = Math.round(cssW * dpr);
    view.height = Math.round(cssH * dpr);
}
function resize() {
    const stage = view.parentElement.parentElement;
    const main = document.getElementById('main');
    if (phoneMQ.matches) {
        // phone: the panel is a bottom sheet; the world (or the btop view) takes the space above it
        const handle = document.getElementById('sheet-handle');
        const lay = phoneLayout({ w: main.clientWidth, h: main.clientHeight, peek: (handle && handle.offsetHeight) || 52, open: !main.classList.contains('log-hidden'), btop: btopOn, fill: true, frac: sheetTab === 'thoughts' ? THOUGHTS_SHEET : null });
        main.style.setProperty('--stage-h', lay.stageH + 'px');
        main.style.setProperty('--sheet-h', lay.sheetH + 'px');
        setCanvasSize(Math.max(120, lay.canvasW - 2), Math.max(68, lay.canvasH - 2));
        return;
    }
    main.style.removeProperty('--stage-h');
    main.style.removeProperty('--sheet-h');
    const cs = getComputedStyle(stage);
    const availW = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
    const availH = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 2;
    // the whole stage (no header any more): the world camera handles any aspect, so no empty bands
    setCanvasSize(Math.max(120, Math.floor(availW)), Math.max(68, Math.floor(availH)));
}
window.addEventListener('resize', resize);
if (phoneMQ.addEventListener)
    phoneMQ.addEventListener('change', resize);
// watch <main>, not the stage: on a phone the stage height is ours to set
if (typeof ResizeObserver !== 'undefined')
    new ResizeObserver(() => resize()).observe(document.getElementById('main'));
// ------------------------------------------------------------ data
// Server restarts: each server process has its own `boot` id. When a restarted server comes back
// empty (it could not rebuild the lab) we keep showing the last lab, dimmed, under "rebuilding"
// until the new server has seen a session (or STALE_MAX_MS passes) — never a blank lab.
const STALE_MAX_MS = 60 * 1000;
let boot = null;
let pending = null; // fresh server state collected while the stale lab is still shown
let staleSince = 0;
let assets = null; // dev mode: { css, js } versions of the browser files
const sessionCount = (st) => Object.values(st?.sessions || {}).filter(s => s.hasActivity && s.id !== TEST_SID).length;
function adopt(next) {
    // the world keeps its walking crowds: actors whose agent is gone leave on the next frame
    const test = state.sessions[TEST_SID]; // the server knows nothing about it
    state = next;
    state.lastFeed = null;
    if (test)
        state.sessions[TEST_SID] = test;
    if (!Array.isArray(state.links))
        state.links = [];
    pending = null;
    renderPanel(true);
}
/** A server with --pwd that was started again asks for the password again: show its login page. */
async function locked() {
    try {
        if ((await fetch('/login')).status === 401)
            location.reload();
    }
    catch { /* it is away */ }
}
const stream = keepOpen(() => {
    const es = new EventSource('/stream');
    es.addEventListener('snapshot', (e) => {
        stream.heard(Infinity);
        const d = JSON.parse(e.data);
        // state = the lab on screen (the stale one while rebuilding), so a reconnect keeps it too
        const stale = keepStale({ prevBoot: boot, nextBoot: d.boot, prevSessions: sessionCount(state), nextSessions: sessionCount(d.state), stale: !!pending });
        boot = d.boot || null;
        modes = d.modes || [];
        sounds.reset(d.serverNow, d.state.sessions);
        power.reset();
        done.reset();
        clockOffset = d.serverNow - Date.now();
        connected = true;
        world.share();
        if (d.dev && d.assets)
            onAssets(d.assets);
        if (stale) {
            if (!pending)
                staleSince = Date.now();
            pending = d.state;
            renderPanel(true);
        } // 60 s counts from the first restart
        else
            adopt(d.state);
    });
    es.addEventListener('sys', (e) => { stream.heard(8000); try {
        pushSample(sysHist, JSON.parse(e.data));
    }
    catch { /* ignore a bad sample */ } });
    es.addEventListener('ev', (e) => {
        const target = pending || state;
        const evs = JSON.parse(e.data);
        for (const ev of evs) {
            sounds.event(ev, target.sessions[ev.sid]);
            applyEvent(target, ev);
        }
        thoughts.onEvents(evs); // the shown agent did something: refetch its new entries (debounced)
        const ids = Object.values(target.sessions).filter(s => s.id !== TEST_SID).sort(sessionPriority).slice(12).map((s) => s.id);
        for (const id of ids)
            delete target.sessions[id];
        if (pending && sessionCount(pending)) {
            adopt(pending);
            return;
        }
        watchLimits();
        if (unseen())
            listen(true);
        else
            earsAt = -1e9;
        schedulePanel(); // hooks arrive one POST at a time: coalesce the crew / log rebuild
    });
    es.addEventListener('map', (e) => { try {
        world.share(JSON.parse(e.data));
    }
    catch { /* the next one */ } });
    es.addEventListener('assets', (e) => onAssets(JSON.parse(e.data)));
    es.onerror = () => { sounds.reset(Infinity); connected = false; renderPanel(true); stream.failed(); void locked(); };
    es.onopen = () => { connected = true; stream.heard(20_000); };
    return es;
});
let left = 0;
const look = () => {
    if (document.hidden) {
        left = Date.now();
        return;
    }
    stream.look();
    // A phone may drop the pictures of a page that was put away. Where the browser does not tell, assume that it did.
    if (left && Date.now() - left > 5000 && !('oncontextrestored' in HTMLElement.prototype))
        view.dispatchEvent(new Event('contextrestored'));
    left = 0;
};
const lost = countLosses(devReload);
view.addEventListener('contextlost', () => lost(performance.now()));
view.addEventListener('contextrestored', () => { if (!$('guide').hidden)
    renderGuide(); });
document.addEventListener('visibilitychange', look);
for (const ev of ['pageshow', 'online'])
    window.addEventListener(ev, look);
setInterval(() => { if (unseen())
    listen(true); if (!document.hidden)
    stream.check(); }, 1000);
setInterval(() => { if (pending && Date.now() - staleSince > STALE_MAX_MS)
    adopt(pending); }, 1000);
// ------------------------------------------------------------ dev mode: live reload (npm run dev)
const UI_KEY = 'agentlab.dev.ui';
const RELOAD_KEY = 'agentlab.dev.reloadAt';
let assetTimer;
function onAssets(next) {
    const prev = assets;
    assets = next;
    const act = assetAction(prev, next);
    if (act === 'none')
        return;
    clearTimeout(assetTimer); // a burst of saves → one action
    assetTimer = setTimeout(() => (act === 'css' ? swapStyles(next.css) : devReload()), 120);
}
function swapStyles(v) {
    for (const l of document.querySelectorAll('link[rel="stylesheet"]')) {
        const u = new URL(l.href, location.href);
        u.searchParams.set('v', v);
        l.href = u.pathname + u.search;
    }
    setTimeout(resize, 50);
}
function devReload() {
    let last = 0;
    try {
        last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0;
    }
    catch { /* ignore */ }
    const t = Date.now();
    if (!reloadAllowed(last, t)) {
        clearTimeout(assetTimer);
        assetTimer = setTimeout(devReload, 2000 - (t - last));
        return;
    }
    try {
        sessionStorage.setItem(RELOAD_KEY, String(t));
        sessionStorage.setItem(UI_KEY, encodeUiState({
            focus: world.focusSid || 'auto', guide: !$('guide').hidden, closedGroups: [...closedGroups], expandedAgents: [...expandedAgents],
            showAllDone: [...showAllDone], expanded: [...expanded], allExpanded, scroll: document.querySelector('aside').scrollTop,
            city: world.view,
        }, t));
    }
    catch { /* private mode: reload anyway */ }
    location.reload();
}
function restoreUi() {
    let ui = null;
    try {
        ui = decodeUiState(sessionStorage.getItem(UI_KEY), Date.now());
        sessionStorage.removeItem(UI_KEY);
    }
    catch { /* ignore */ }
    if (!ui)
        return;
    if (ui.focus !== 'auto')
        restoreFocus = ui.focus;
    ui.closedGroups.forEach((k) => closedGroups.add(k));
    ui.expandedAgents.forEach((k) => expandedAgents.add(k));
    ui.showAllDone.forEach((k) => showAllDone.add(k));
    ui.expanded.forEach((n) => expanded.add(n));
    allExpanded = ui.allExpanded;
    if (ui.guide)
        $('guide').hidden = false;
    if (ui.city)
        world.view = ui.city;
    if (ui.scroll) {
        const aside = document.querySelector('aside');
        let n = 0;
        const go = () => { aside.scrollTop = ui.scroll; if (aside.scrollTop < ui.scroll && ++n < 20)
            setTimeout(go, 100); };
        setTimeout(go, 100);
    }
}
let restoreFocus = null; // a dev reload remembers the focused country until it is back
function focusId() {
    const f = world.focusSid || restoreFocus;
    if (f && onMap(world.state, now(), world.choices).some((s) => s.id === f))
        return f;
    return autoFocus();
}
// Nobody picked a country: the newest session, kept while it stays busy (lib/world.mjs stickyFocus).
// The plain newest one swapped on every event when two sessions were busy: the herald board, the
// side panel and the camera's top margin (the board's height) swapped with it, the world flickered.
function autoFocus() { autoSid = stickyFocus(world.state, autoSid, now(), undefined, world.choices); return autoSid; }
function effectiveStation(agent) {
    if (agent.status === 'waiting')
        return 'waiting';
    if (agent.status === 'idle' || agent.status === 'working' && !atWork(agent, now()))
        return 'coffee';
    return agent.station === 'robotarm' ? 'tube' : agent.station || 'console';
}
function looks(key) {
    const h = A.hash(key);
    return {
        coat: A.COATS[h % A.COATS.length], skin: A.SKINS[(h >> 3) % A.SKINS.length], hair: A.HAIRS[(h >> 6) % A.HAIRS.length], phase: (h % 100) / 10,
        hairStyle: A.HAIR_STYLES[(h >> 9) % A.HAIR_STYLES.length], goggles: (h >> 12) % 3 === 0 ? 'up' : null,
    };
}
// ------------------------------------------------------------ frame
let last = performance.now();
// labelled groups of the focused session (btop tags processes with their phase)
let frameGroups = [], groupsAt = -1e9, earsAt = -1e9;
function refreshGroups() {
    const fid = focusId();
    const s = fid ? state.sessions[fid] : undefined;
    frameGroups = s ? groupAgents(s, { other: T.runs.other }).filter((g) => g.label) : [];
}
/** Nothing is drawn: a tab in the background, or a screen that is off or locked (there the page still counts as visible, but gets no frames). */
const unseen = () => document.hidden || performance.now() - drawnAt > 1000;
let drawnAt = performance.now();
const pace = createPace();
for (const kind of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'resize'])
    window.addEventListener(kind, () => pace.stir(performance.now()), { passive: true });
function frame(ts) {
    drawnAt = performance.now();
    if (!pace.due(ts)) {
        requestAnimationFrame(frame);
        return;
    }
    if (world.stirs())
        pace.stir(ts);
    const dt = Math.min(0.05, (ts - last) / 1000);
    last = ts;
    if (restoreFocus && state.sessions[restoreFocus]?.hasActivity) {
        world.flyTo(restoreFocus);
        restoreFocus = null;
    }
    // One picture that fails (a phone that has no memory left for a layer) must not stop all that follow.
    requestAnimationFrame(frame);
    try {
        picture(ts, dt);
        if (failures >= 60)
            $('conn-banner').hidden = true;
        failures = 0;
    }
    catch (error) {
        if (!failures++)
            console.error(error);
        if (failures % 60)
            return;
        world.repaint();
        $('conn-banner').textContent = `${T.drawFailed}: ${error instanceof Error ? error.message : error}`;
        $('conn-banner').hidden = false;
    }
}
let failures = 0;
function picture(ts, dt) {
    // btop covers the canvas; the world keeps walking underneath (no hidden render)
    if (btopOn) {
        world.step(dt);
        refreshGroups();
        drawBtopView();
    }
    else {
        if (ts - groupsAt > 250) {
            refreshGroups();
            groupsAt = ts;
        }
        world.frame(dt);
    }
    if (ts - earsAt > 250) {
        earsAt = ts;
        listen();
    }
}
/** What is heard where the camera is. No frames are drawn in a tab in the background or on a screen that is off: there the events and a timer ask (`step`). */
function listen(step = false) {
    if (step)
        world.step(0);
    const busy = sysFresh() ? sysHist.last.cpu.total / 100 : 0, all = { x: 0, y: 0, w: 1, h: 1 };
    const [at, places, sky] = btopOn ? [all, [{ sid: '', kind: 'rack', ...all, busy }]] : world.ears(busy);
    if (at)
        sounds.place(at, places, sky);
}
// The mainboard animates (pulses on the traces, LEDs, fans): redrawn about 30 times a second.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let btopKey = '', btopAt = -1e9;
let btopLists = (() => { try {
    const v = localStorage.getItem('agentlab.btopLists');
    return v === null ? null : v === '1';
}
catch {
    return null;
} })();
let boardHits = [], boardLists = false, btopNvtop = false;
/** Every country as the mainboard shows it (one status entry each), in world order. */
function boardCountries() {
    const nowMs = now();
    return worldCountries(world.state, nowMs, world.choices).map((c) => {
        const st = countryStatus(state.sessions[c.sid], nowMs);
        return { sid: c.sid, name: c.name, color: c.color, working: c.sleeping ? 0 : st.working, idle: st.idle, waiting: st.waiting, sleeping: c.sleeping };
    });
}
let boardList = [], boardListAt = -1e9;
function drawBtopView() {
    const dpr = window.devicePixelRatio || 1;
    const key = `${sysHist.at}|${view.width}x${view.height}|${dpr}|${focusId()}|${frameGroups.length}`;
    const nowP = performance.now();
    if (key === btopKey && nowP - btopAt < 33)
        return;
    btopKey = key;
    btopAt = nowP;
    if (nowP - boardListAt > 500) {
        boardList = boardCountries();
        boardListAt = nowP;
    }
    vctx.clearRect(0, 0, view.width, view.height);
    // the holo-compass sits top left: the board starts below it
    const top = Math.min(Math.round(view.height * 0.3), world.compassBottom() + Math.round(4 * dpr));
    vctx.fillStyle = '#04060c';
    vctx.fillRect(0, 0, view.width, top);
    // the title strip beside the compass (the ✕ is at the top right)
    vctx.font = `800 ${Math.round(13 * dpr)}px Consolas, "DejaVu Sans Mono", monospace`;
    vctx.textBaseline = 'middle';
    vctx.textAlign = 'left';
    vctx.fillStyle = '#3ef0ff';
    const tx = world.compassRight() + 12 * dpr, room = view.width - tx - 60 * dpr;
    const title = vctx.measureText(T.city.dc.title).width <= room ? T.city.dc.title : T.city.dc.name;
    if (vctx.measureText(title).width <= room)
        vctx.fillText(title, tx, top / 2);
    const res = drawBtop(vctx, { x: 0, y: top, w: view.width, h: view.height - top }, sysHist, { dpr, linkOf, groups: frameGroups, title: T.city.dc.title, closeW: 52 * dpr, countries: boardList, reduced: reducedMotion.matches, lists: btopLists, listsLabel: T.city.dc.lists.toUpperCase(), listsHint: T.city.dc.listsHide, t: nowP / 1000, scroll: boardScroll, nvtop: btopNvtop, nvtopLabel: T.city.dc.nvtop });
    boardHits = res.hits;
    boardLists = res.lists;
    boardMaxScroll = res.maxScroll;
    boardScroll = Math.min(boardScroll, boardMaxScroll);
    world.drawCompass(); // the way back (and to the guide / panel) without a header
}
// ------------------------------------------------------------ btop links
const sysFresh = () => sysHist.last && Date.now() - sysHist.at < SYS_STALE_MS;
/** Who started a process: { name, color, group } for the focused session, a grey tag for other sessions. */
function linkOf(link) {
    if (!link)
        return null;
    const sid = focusId();
    if (link.sid !== sid)
        return { name: 'other session', color: '#8892b5', group: null };
    const ses = state.sessions[sid];
    if (!ses)
        return null;
    if (link.aid === 'main')
        return { name: headName(ses, T.head), color: PAL.cyan, group: null };
    const ag = ses.agents[link.aid];
    if (!ag)
        return null;
    const g = frameGroups.find((x) => x.members.includes(link.aid)) || null;
    return { name: namesFor(sid)[link.aid] || ag.label || T.researcher, color: looks(`${sid}/${link.aid}`).coat, group: g ? { label: g.label, color: g.color } : null };
}
/** Linked processes of the focused session per agent: aid → { cpu, name, test }. */
function agentProcs() {
    const out = new Map();
    if (!sysFresh())
        return out;
    const sid = focusId();
    for (const p of sysHist.last.procs || []) {
        if (!p.link || p.link.sid !== sid || p.role === 'claude')
            continue; // Claude Code itself: btop view only
        let e = out.get(p.link.aid);
        if (!e) {
            e = { cpu: 0, name: p.name, top: -1, test: false };
            out.set(p.link.aid, e);
        }
        e.cpu += p.cpu;
        e.test = e.test || p.test;
        if (p.cpu > e.top) {
            e.top = p.cpu;
            e.name = p.name;
        }
    }
    return out;
}
function rackInfo() {
    const on = !!sysFresh();
    const units = [];
    for (const [aid, e] of agentProcs()) {
        const who = linkOf({ sid: focusId(), aid });
        if (who)
            units.push({ color: who.group ? who.group.color : who.color, level: Math.min(1, e.cpu / 100) });
    }
    const d = sysHist.last;
    const io = on && d.disk ? Math.min(0.9, (d.disk.read + d.disk.write) / (50 * 1024 * 1024)) : 0;
    // bytes / s → 0..1 on a log scale (1 KB/s … 100 MB/s)
    const busy = (bps) => Math.max(0, Math.min(1, Math.log10(Math.max(1, bps) / 1024) / 5));
    const g = on && d.gpu && d.gpu[0] ? d.gpu[0] : null;
    return {
        on, cpu: on ? d.cpu.total : 0, hist: sysHist.cpu, units, io,
        cores: on ? d.cpu.cores : [],
        mem: on && d.mem && d.mem.total ? d.mem.used / d.mem.total : null,
        swap: on && d.mem && d.mem.swapTotal ? d.mem.swapUsed / d.mem.swapTotal : null,
        disk: on && d.disk ? busy(d.disk.read + d.disk.write) : 0,
        net: on && d.net ? busy(d.net.rx + d.net.tx) : 0,
        up: on && d.net ? busy(d.net.tx) : 0, down: on && d.net ? busy(d.net.rx) : 0,
        gpu: g ? { busy: g.busy, vram: g.vramTotal ? (g.vramUsed || 0) / g.vramTotal : null } : null,
    };
}
function setBtop(on) {
    btopOn = on;
    btopKey = '';
    if (btopHover) {
        btopHover = '';
        hideTip();
    }
    const x = $('btop-close');
    x.hidden = !on;
    x.setAttribute('aria-label', T.city.dc.close);
    x.title = T.city.dc.close;
    if (on)
        sounds.close();
    world.setActive(!on); // the world toolbar / card / gestures step aside for btop
    if (on)
        view.style.touchAction = 'none'; // the board takes the drag (it scrolls on a phone)
    boardScroll = 0;
    $('btop-btn').setAttribute('aria-pressed', on ? 'true' : 'false');
    if (phoneMQ.matches)
        resize(); // portrait phone: btop takes the full height above the sheet
    try {
        localStorage.setItem('agentlab.btop', on ? '1' : '0');
    }
    catch { /* private mode */ }
}
// ------------------------------------------------------------ guide (one legend: the world + its ambience)
const ICON_W = 40, ICON_H = 32;
/** Ambience icons (art.js pieces) for the env-* legend entries. */
function drawEnvIcon(id, cnv) {
    const g = cnv.getContext('2d');
    g.imageSmoothingEnabled = false;
    const small = document.createElement('canvas');
    small.width = ICON_W;
    small.height = ICON_H;
    const sc = small.getContext('2d');
    sc.fillStyle = '#121a2e';
    sc.fillRect(0, 0, ICON_W, ICON_H);
    A.setCtx(sc);
    CA.setCtx(sc);
    const t = 1.3;
    switch (id) {
        case 'env-ctx':
            A.propCoolantTank(12, 30, t, { level: 0.3, tone: 'ok' }, null);
            A.propCoolantTank(28, 30, t, { level: 0.9, tone: 'crit' }, null);
            sc.fillStyle = 'rgba(170,184,210,0.14)';
            sc.fillRect(0, 22, 40, 10);
            break;
        case 'env-limits':
            CA.drawLandmark({ id: 'obelisk', w: 14, h: 40, base: { x: 20, y: 31 } }, t, { alarm: 'crit' });
            break;
        case 'env-cost':
            CA.drawVault({ x: 0, y: 4, w: 38, h: 40 }, t, { coins: 8, fill: 0.6 });
            break;
        case 'env-reactor':
            A.propReactor(11, 30, t, { level: 0.2 }, null);
            A.propReactor(29, 30, t, { level: 1 }, null);
            break;
        case 'env-ultra':
            CA.drawUltraBeacon(20, 30, 40, t, 28);
            sc.fillStyle = '#7ff6ff';
            sc.fillRect(18, 28, 4, 4);
            break;
        case 'env-sky':
            A.drawWindow(t, 0, 6, { night: 0 });
            A.drawWindow(t, 20, 6, { night: 1 });
            break;
        case 'env-clean':
            CA.drawGolem(12, 28, t, 1);
            CA.drawGolem(30, 24, t + 0.5, -1);
            break;
        case 'env-hum': {
            sc.fillStyle = CA.DAY.grass;
            sc.fillRect(0, 0, 40, 32);
            sc.fillStyle = CA.DAY.roadD;
            sc.fillRect(0, 9, 40, 16);
            sc.fillStyle = CA.DAY.road;
            sc.fillRect(0, 10, 40, 14);
            PHASE_COLORS.slice(0, 3).forEach((c, i) => CA.drawCart(7 + i * 13, 18, 1, c, t));
            break;
        }
        default: break;
    }
    g.clearRect(0, 0, cnv.width, cnv.height);
    g.drawImage(small, 0, 0, cnv.width, cnv.height);
}
// Guide icons: the district / landmark drawn small (from the same art as the world)
const LANDMARK_ICON = { uplink: 'uplink', board: 'board', obelisk: 'obelisk', flagpole: 'flag' };
const ICON_CITY = buildCity([]);
let iconLayer = null; // the guide's road / river icons crop this
function drawCityIcon(id, cnv) {
    const g = cnv.getContext('2d');
    g.imageSmoothingEnabled = false;
    const small = document.createElement('canvas');
    small.width = 120;
    small.height = 96;
    const sc = small.getContext('2d');
    const inTown = !!ICON_CITY.byId[id] || !!LANDMARK_ICON[id] || ['quarter', 'repo', 'portal', 'beacon', 'market', 'temple', 'garden', 'power', 'pad', 'fields', 'river', 'roads'].includes(id);
    sc.fillStyle = inTown ? CA.DAY.grass : '#121a2e';
    sc.fillRect(0, 0, 120, 96);
    CA.setCtx(sc);
    A.setCtx(sc);
    const t = 1.3;
    const fakeFx = { spawn() { } };
    try {
        const b = ICON_CITY.byId[id];
        if (b) {
            const ox = b.x + b.w / 2 - 60, oy = b.y + b.h - 92;
            sc.translate(-ox, -oy);
            CA.drawDistrict(b);
            CA.drawBuildingFx(b, t, { n: 1, res: id === 'colosseum' ? { ok: true, at: 0 } : null, now: 600, mail: id === 'gate' ? { age: 400, source: 'telegram', opened: false } : null, summon: true, recycle: true }, fakeFx);
            if (id === 'skyport') {
                const pad = padOf(b);
                drawPadCharge(sc, pad, 800, true);
                CA.drawAirship(b, t, fakeFx);
                drawGathering(sc, pad, 800, true);
            }
            const p = { x: b.door.x, y: b.door.y + 10 };
            A.drawPerson(p.x, p.y, { t, pose: id === 'tavern' ? 'sip' : 'work', facing: id === 'tavern' ? 'front' : 'back', coat: A.COATS[0], skin: A.SKINS[1], hair: A.HAIRS[1], visor: CA.CPAL.cyan });
        }
        else if (id === 'country') {
            // a small island with its flag
            sc.fillStyle = CA.SEA.deep;
            sc.fillRect(0, 0, 120, 96);
            [['#4f97c4', 0], ['#e2cd96', 4], [CA.DAY.grass, 9]].forEach(([c, d]) => { sc.fillStyle = c; const i = d; sc.fillRect(14 + i, 34 + i, 92 - 2 * i, 44 - 2 * i); sc.fillRect(26 + i, 28 + i, 62 - 2 * i, 56 - 2 * i); });
            const f = flagFor('demo', '#3ef0ff');
            sc.fillStyle = '#c9d4ff';
            sc.fillRect(58, 12, 2, 32);
            f.bands.forEach((c, i) => { sc.fillStyle = c; sc.fillRect(60, 12 + i * 5, 24, 5); });
        }
        else if (id === 'node') {
            // the main chip with its traces to three blocks: the last one is lit, somebody talks there
            sc.fillStyle = '#075036';
            sc.fillRect(0, 0, 120, 96);
            ['microscope', 'flask', 'talk'].forEach((st, i) => {
                const y = 6 + i * 30, { icon, color } = signs[st], lit = st === 'talk';
                for (const [w, c] of [[5, lit ? color + '66' : '#301e18'], [2, lit ? color : '#d39a58']]) {
                    sc.strokeStyle = c;
                    sc.lineWidth = w;
                    sc.beginPath();
                    sc.moveTo(44, 40 + i * 8);
                    sc.lineTo(56, 40 + i * 8);
                    sc.lineTo(66, y + 12);
                    sc.lineTo(78, y + 12);
                    sc.stroke();
                }
                sc.fillStyle = '#708494';
                sc.fillRect(76, y, 40, 24);
                sc.fillStyle = '#122336';
                sc.fillRect(78, y + 2, 36, 20);
                sc.fillStyle = color;
                icon.forEach((row, j) => { for (let k = 0; k < row.length; k++)
                    if (row[k] === '1')
                        sc.fillRect(87 + k * 2, y + 4 + j * 2, 2, 2); });
            });
            sc.fillStyle = '#ffd480';
            for (let j = 0; j < 5; j++) {
                sc.fillRect(4, 30 + j * 8, 44, 4);
                sc.fillRect(10 + j * 7, 24, 4, 48);
            }
            sc.fillStyle = '#5b6b7c';
            sc.fillRect(7, 27, 38, 42);
            sc.fillStyle = '#091524';
            sc.fillRect(9, 29, 34, 38);
            sc.fillStyle = '#55ffce';
            sc.fillRect(14, 39, 24, 18);
            sc.fillStyle = '#06111f';
            sc.fillRect(17, 42, 18, 12);
            sc.fillStyle = '#eef8ff';
            sc.fillRect(20, 45, 4, 6);
            sc.fillRect(28, 45, 4, 6);
        }
        else if (id === 'quarter') {
            sc.fillStyle = CA.DAY.roadD;
            sc.fillRect(0, 65, 120, 20);
            sc.fillStyle = CA.DAY.road;
            sc.fillRect(0, 66, 120, 18);
            [0, 1, 2, 3].forEach((i) => { const h = { x: 8 + i * 27, y: 34, color: ['#3ef0ff', '#ff4fd8', '#7dff6a', '#ffc247'][i] }; CA.drawHouse(h); CA.drawHouseFx(h, t, i === 3 ? 'done' : 'work'); });
            A.drawPerson(46, 90, { t, pose: 'work', facing: 'back', coat: A.COATS[1], skin: A.SKINS[0], hair: A.HAIRS[0] });
        }
        else if (id === 'background') {
            [{ state: 'running', n: 6, of: 10 }, { state: 'done' }].forEach((j, i) => {
                const y = 44 + i * 26, job = j;
                sc.fillStyle = '#07101f';
                sc.fillRect(6, y, 108, 24);
                if (job.state !== 'running') {
                    sc.fillStyle = colors[job.state];
                    sc.fillRect(6, y, 24, 24);
                }
                stateMark(sc, job.state, 18 - markWidth(job.state), y + 5, 2, '#04121f', 0);
                sc.fillStyle = '#e8ecff';
                sc.fillRect(36, y + 5, [46, 38][i], 4);
                track(sc, job, 36, y + 14, 72, 5, 600, true);
            });
            const golem = { kind: 'shell', state: 'running', at: 0, n: 6, of: 10 };
            G.drawPlate(sc, { x: 50, y: 38 }, colors.running, 0.5);
            G.drawGolem(sc, { x: 50, y: 38 }, golem, t, Infinity, Infinity, false);
        }
        else if (id === 'portal') {
            drawCircle(sc, 60, 70, 1, 1, 0);
            drawRiseLight(sc, 60, 70, 500);
            sc.save();
            sc.beginPath();
            sc.rect(0, 0, 120, 71);
            sc.clip();
            A.drawPerson(60, 78, { t, pose: 'stand', coat: A.COATS[2], skin: A.SKINS[2], hair: A.HAIRS[3], visor: CA.CPAL.cyan });
            sc.restore();
            drawCircle(sc, 60, 70, 1, 1, 0, true);
        }
        else if (id === 'beacon') {
            A.drawPerson(60, 84, { t, pose: 'raise', coat: A.COATS[3], skin: A.SKINS[1], hair: A.HAIRS[2] });
            CA.drawBeacon(60, 84, t);
        }
        else if (id === 'hud') {
            sc.fillStyle = 'rgba(3,12,10,0.9)';
            sc.fillRect(10, 18, 100, 60);
            sc.fillStyle = '#7dff9a';
            [70, 54, 80, 40, 62].forEach((w, i) => sc.fillRect(16, 26 + i * 10, w, 3));
            sc.fillStyle = '#ffe066';
            sc.fillRect(16, 66, 6, 3);
        }
        else if (id === 'repo') {
            const b = { x: 4, y: 0, w: 112, h: 96, repo: 'demo', body: { x: 18, y: 0, w: 84, h: 64 } };
            CA.drawRepoBlock(b);
            CA.drawRepoFx(b, t, 1);
            A.drawPerson(60, 88, { t, pose: 'work', facing: 'back', coat: A.COATS[1], skin: A.SKINS[0], hair: A.HAIRS[0], visor: CA.CPAL.cyan });
        }
        else if (id === 'messenger') {
            CA.drawCourierShip(60, 50, t, 1);
            CA.drawCourierWalker(24, 88, t, 1);
        }
        else if (id === 'sleep') {
            sc.fillStyle = '#0b0f1c';
            sc.fillRect(0, 0, 120, 96);
            const c = ICON_CITY.byId.citadel;
            sc.translate(-(c.x + c.w / 2 - 60), -(c.y + c.h - 92));
            CA.drawDistrict(c);
            sc.setTransform(1, 0, 0, 1, 0, 0);
            sc.fillStyle = 'rgba(3,4,14,0.55)';
            sc.fillRect(0, 0, 120, 96);
            sc.fillStyle = '#c9d4ff';
            sc.font = '800 22px sans-serif';
            sc.fillText('Zzz', 40, 50);
        }
        else if (id === 'compass') {
            COMPASS_ACTS.forEach((act, i) => {
                const cx = 22 + i * 38, cy = 48;
                sc.strokeStyle = ['#7dff6a', '#ff9bea', '#3ef0ff'][i];
                sc.lineWidth = 2;
                sc.beginPath();
                sc.arc(cx, cy, 16, 0, Math.PI * 2);
                sc.stroke();
                drawGlyph(sc, ['tool', 'text', 'mail'][i], sc.strokeStyle, cx - 8, cy - 8, 2);
            });
        }
        else if (id === 'thoughts') {
            [['thinking', '#b9a7ff'], ['text', '#e8ecff'], ['tool', '#ffc247'], ['ok', '#7dff6a'], ['mail', '#3ef0ff']].forEach(([g, c], i) => {
                sc.fillStyle = 'rgba(255,255,255,0.06)';
                sc.fillRect(8, 6 + i * 17, 104, 15);
                drawGlyph(sc, g, c, 12, 9 + i * 17, 1.25);
                sc.fillStyle = c;
                sc.globalAlpha = 0.6;
                sc.fillRect(28, 11 + i * 17, 40 + ((i * 23) % 40), 3);
                sc.globalAlpha = 1;
            });
        }
        else if (id === 'market' || id === 'temple' || id === 'garden' || id === 'power') {
            const a = ICON_CITY.amenities.find((x) => x.id === id);
            if (a) {
                sc.translate(-(a.x + a.w / 2 - 60), -(a.y + a.h - (id === 'power' ? 80 : 92)));
                CA.drawAmenity(a);
                CA.drawAmenityFx(a, t, { working: 4, idle: 3, cpu: 64 });
            }
        }
        else if (id === 'harbour') {
            sc.fillStyle = '#16466c';
            sc.fillRect(0, 30, 120, 66);
            sc.fillStyle = CA.DAY.grass;
            sc.fillRect(0, 0, 120, 26);
            sc.fillStyle = '#e2cd96';
            sc.fillRect(0, 26, 120, 5);
            CA.drawPier(60, 18, 52, t, true);
        }
        else if (id === 'pad') {
            const p = { x: 32, y: 34, w: 56, h: 26 };
            CA.drawPadIcon(p);
            CA.drawPadFx(p, t, true);
        }
        else if (id === 'fields') {
            CA.drawFieldIcon({ x: 8, y: 14, w: 48, h: 30 }, 0);
            CA.drawFieldIcon({ x: 64, y: 14, w: 48, h: 30 }, 1);
            CA.drawFieldIcon({ x: 30, y: 52, w: 60, h: 30 }, 2);
        }
        else if (id === 'river' || id === 'roads') {
            const c0 = ICON_CITY;
            const focus = id === 'river' && c0.bridges.length ? c0.bridges[0] : c0.roundabouts.length ? c0.roundabouts[0] : c0.byId.citadel.door;
            const L = iconLayer || (iconLayer = CA.buildCityStatic(c0, 2048));
            sc.drawImage(L, focus.x - 60, focus.y - 48, 120, 96, 0, 0, 120, 96);
            if (id === 'river' && c0.river) {
                sc.translate(-(focus.x - 60), -(focus.y - 48));
                CA.drawRiverFx(CA.riverFlow(c0), t);
            }
        }
        else if (id === 'datacenter') {
            // the board on its island: cores, memory, a fan, and in the rim the plug of a computer node and the crystal of a city
            sc.fillStyle = '#16466c';
            sc.fillRect(0, 0, 120, 96);
            sc.fillStyle = '#e2cd96';
            sc.fillRect(8, 10, 104, 76);
            sc.fillStyle = '#0f4a34';
            sc.fillRect(12, 14, 96, 68);
            sc.fillStyle = '#071512';
            sc.fillRect(22, 22, 76, 52);
            for (let i = 0; i < 12; i++) {
                sc.fillStyle = ['#4fd16a', '#2c7a44', '#ffc247', '#2c7a44', '#4fd16a'][(i * 3) % 5];
                sc.fillRect(29 + (i % 4) * 9, 28 + Math.floor(i / 4) * 9, 7, 7);
            }
            for (let i = 0; i < 4; i++) {
                sc.fillStyle = '#39445a';
                sc.fillRect(72 + i * 6, 28, 4, 25);
                sc.fillStyle = '#ffc247';
                sc.fillRect(72 + i * 6, [32, 40, 36, 46][i], 4, 53 - [32, 40, 36, 46][i]);
            }
            sc.fillStyle = '#39445a';
            sc.fillRect(29, 59, 62, 9);
            sc.fillStyle = '#7ff6ff';
            sc.fillRect(33, 61, 5, 5);
            sc.fillRect(42, 63, 30, 2);
            sc.fillStyle = '#528bff';
            sc.fillRect(0, 60, 18, 4);
            sc.fillStyle = '#dfe9f5';
            sc.fillRect(16, 57, 8, 10);
            const gem = (r, color) => { sc.fillStyle = color; sc.beginPath(); sc.moveTo(104 - r, 40); sc.lineTo(104, 40 - r * 0.6); sc.lineTo(104 + r, 40); sc.lineTo(104, 40 + r * 0.6); sc.fill(); };
            sc.strokeStyle = '#ff9b63';
            sc.lineWidth = 2;
            sc.setLineDash([4, 3]);
            sc.beginPath();
            sc.moveTo(110, 39);
            sc.lineTo(120, 32);
            sc.stroke();
            sc.setLineDash([]);
            gem(12, '#ffd479');
            gem(9, '#ff9b63');
            gem(4, '#ffffff');
        }
        else if (id === 'status') {
            sc.fillStyle = 'rgba(8,11,24,0.9)';
            sc.fillRect(6, 30, 108, 36);
            sc.strokeStyle = '#3ef0ff';
            sc.lineWidth = 2;
            sc.strokeRect(6, 30, 108, 36);
            sc.fillStyle = '#3ef0ff';
            sc.fillRect(9, 34, 3, 28);
            const f = flagFor('demo', '#3ef0ff');
            f.bands.forEach((c, i) => { sc.fillStyle = c; sc.fillRect(16, 35 + i * 4, 16, 4); });
            sc.fillStyle = '#ffffff';
            sc.fillRect(36, 37, 50, 6);
            ['#7dff9a', '#ffd479', '#e59cff', '#ffe066'].forEach((c, i) => { sc.fillStyle = c; sc.fillRect(16 + i * 24, 52, 18, 5); });
            sc.fillStyle = '#3ef0ff';
            sc.beginPath();
            sc.moveTo(12, 66);
            sc.lineTo(24, 66);
            sc.lineTo(12, 76);
            sc.fill();
        }
        else if (LANDMARK_ICON[id]) {
            const m = { ...ICON_CITY.landmarks.find((x) => x.id === LANDMARK_ICON[id]) };
            m.base = { x: 60, y: 84 };
            CA.drawLandmark(m, t, { sys: { on: true, cpu: 62, cores: [72, 35, 90, 12, 55, 64, 20, 80], mem: 0.62, swap: 0.1, disk: 0.5, net: 0.4, up: 0.5, down: 0.6, gpu: { busy: 40, vram: 0.5 } }, alarm: 'warn', flag: flagFor('demo', '#3ef0ff') });
        }
    }
    finally {
        sc.setTransform(1, 0, 0, 1, 0, 0);
    }
    g.clearRect(0, 0, cnv.width, cnv.height);
    g.drawImage(small, 0, 0, cnv.width, cnv.height);
}
/** The word on the sign over a house of a village (always English, like the rest of the map) and its colour. */
function signOf(id) {
    const b = ICON_CITY.byId[id], mark = b && signs[b.stations[0]];
    const text = b && (T.island.places[id] || T.island.stations[b.stations[0]]);
    return text ? { text, color: (mark || CA.PLACES[id]).color } : null;
}
/** The guide's language: Thai when picked (or the browser is Thai), else English. */
let guideLang = (() => { try {
    const v = localStorage.getItem('agentlab.guideLang');
    if (v === 'th' || v === 'en')
        return v;
}
catch { /* private mode */ } return /^th\b/i.test(navigator.language || '') ? 'th' : 'en'; })();
function guideText() {
    const th = guideLang === 'th' ? I18N.th : null;
    return {
        title: th ? th.city.title : T.city.title, note: th ? `${th.city.note} · ${th.city.hint}` : `${T.city.note} · ${T.city.hint}`,
        env: th ? th.city.env : T.city.env, legend: (th ? th.city.legend : T.city.legend),
        does: (th ? th.island : T.island).does,
        guide: th ? th.guide : T.guide, privacy: th ? th.city.privacy : T.city.privacy, lang: th ? th.city.lang : T.city.lang,
    };
}
function renderGuide() {
    const box = $('guide-list');
    const G = guideText();
    $('guide-title').textContent = G.title;
    $('guide-close').textContent = '✕';
    $('guide-close').setAttribute('aria-label', G.guide.close);
    $('guide-close').title = G.guide.close;
    $('guide-lang').textContent = G.lang;
    $('guide-note').textContent = G.note;
    box.innerHTML = '';
    let envHead = false;
    for (const e of buildCityLegend()) {
        const [name, meaning] = G.legend[e.id] || T.city.legend[e.id] || [e.id, ''];
        if (e.env && !envHead) {
            envHead = true;
            const h = document.createElement('li');
            h.className = 'section';
            h.textContent = G.env;
            box.appendChild(h);
        }
        const li = document.createElement('li');
        const cnv = document.createElement('canvas');
        cnv.className = 'icon';
        if (e.env) {
            cnv.width = ICON_W * 2;
            cnv.height = ICON_H * 2;
            drawEnvIcon(e.id, cnv);
        }
        else {
            cnv.width = 120;
            cnv.height = 96;
            drawCityIcon(e.id, cnv);
        }
        const body = document.createElement('div');
        const tools = e.tools.length ? `<div class="tools"><span>${esc(e.env ? G.guide.source : G.guide.tools)}:</span> ${e.tools.map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
        const trig = e.triggers.length ? `<div class="tools"><span>${esc(e.env ? G.guide.levels : G.guide.triggers)}:</span> ${e.triggers.map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
        const sign = e.env ? null : signOf(e.id);
        const word = (text, color) => `<span class="sign" style="--c:${color}">${esc(text)}</span> `;
        // the word on every block, and what it stands for
        const words = e.id !== 'node' ? '' : `<div class="words">${Object.entries(G.does).map(([st, does]) => `${word(T.island.stations[st], (signs[st] || signs.console).color)}<span>${esc(does)}</span>`).join('')}</div>`;
        body.innerHTML = `${sign ? word(sign.text, sign.color) : ''}<b>${esc(name)}</b><p>${esc(meaning)}</p>${words}${tools}${trig}`;
        li.append(cnv, body);
        box.appendChild(li);
    }
    // privacy: what the page can and cannot show (plain text only)
    const ph = document.createElement('li');
    ph.className = 'section';
    ph.textContent = G.privacy.title;
    box.appendChild(ph);
    for (const text of G.privacy.items) {
        const li = document.createElement('li');
        li.className = 'privacy';
        li.textContent = text;
        box.appendChild(li);
    }
}
// ------------------------------------------------------------ panel
const $ = (id) => document.getElementById(id);
let lastPanel = 0;
let panelTimer = null;
const PANEL_MS = 250;
/** Rebuild the side panel at most every PANEL_MS, always including the latest event. */
function schedulePanel() {
    if (panelTimer)
        return;
    panelTimer = setTimeout(() => { panelTimer = null; renderPanel(true); }, Math.max(0, PANEL_MS - (Date.now() - lastPanel)));
}
function renderPanel(force) {
    const t = Date.now();
    if (!force && t - lastPanel < PANEL_MS)
        return;
    const marked = getSelection(), at = marked && !marked.isCollapsed ? marked.anchorNode?.parentElement : null;
    if (at?.closest('#agents .job-more'))
        return; // someone copies a command
    lastPanel = t;
    $('guide-btn').textContent = T.guide.button;
    const fsid = focusId();
    const fses = fsid && state.sessions[fsid];
    $('agents-h').textContent = fses ? `${T.agents} · ${(fses.country && fses.country.name) || fses.label || fsid.slice(0, 8)}` : T.agents;
    $('feed-h').textContent = T.feed;
    const banner = !connected ? T.reconnecting : pending ? T.rebuildingLong : '';
    $('conn-banner').textContent = banner;
    $('conn-banner').hidden = !banner;
    $('main').classList.toggle('stale', !connected || !!pending);
    const sid = focusId();
    const s = sid && state.sessions[sid];
    const names = namesFor(sid);
    const list = $('agents');
    list.innerHTML = '';
    if (s) {
        const ags = Object.values(s.agents).sort((a, b) => (a.kind === 'head' ? -1 : b.kind === 'head' ? 1 : (a.status === 'done') - (b.status === 'done') || b.startedAt - a.startedAt));
        const compact = ags.filter((a) => a.kind !== 'head' && a.status !== 'done').length > 12;
        const row = (ag) => {
            const li = document.createElement('li');
            const st = effectiveStation(ag);
            const statusKey = ag.status === 'working' && st === 'coffee' ? 'idle' : ag.status;
            li.className = 'agent ' + (ag.outcome || statusKey) + (ag.kind === 'head' ? ' head' : '') + (compact && ag.kind !== 'head' ? ' compact' : '') + (expandedAgents.has(ag.id) ? ' expanded' : '');
            li.dataset.aid = ag.id;
            const color = ag.kind === 'head' ? foreignAgent(s)?.color || PAL.cyan : looks(`${sid}/${ag.id}`).coat;
            const elapsed = (ag.endedAt || now()) - ag.startedAt;
            const tools = Object.entries(ag.tools).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `<span class="chip">${esc(shortTool(k))} ${v}</span>`).join('');
            const tok = ag.tokens && (ag.tokens.ctx || ag.tokens.out) ? `<span class="tok">${T.ctx} ${fmtTok(ag.tokens.ctx)} · ${T.out} ${fmtTok(ag.tokens.out)}</span>` : '';
            const rt = ag.status === 'done' ? null : rateInfo(now(), ag.rate, ag.kind === 'head' && s.sl ? s.sl.rate : null);
            const rate = rt ? `<span class="tok${rt.live ? '' : ' old'}">${rt.text}</span>` : '';
            const pm = ag.status === 'done' ? null : agentPerm(s, ag);
            const perm = pm ? `<span class="chip" style="color:${permColor(pm)}">${esc(permLabel(pm))}</span>` : '';
            li.innerHTML = `<div class="row"><i class="dot" style="background:${color}"></i><b>${esc(ag.kind === 'head' ? headName(s, T.head) : names[ag.id] || ag.label || T.researcher)}</b>${ag.kind !== 'head' && ag.agentType ? `<span class="type">${esc(ag.agentType)}</span>` : ''}<span class="time" data-start="${ag.startedAt}" data-end="${ag.endedAt || ''}">${fmtDur(elapsed)}</span></div>
        <div class="row sub"><span class="st">${esc(ag.outcome ? T.runs[ag.outcome] : T.status[statusKey] || statusKey)}</span>${ag.status !== 'done' && st !== 'coffee' ? `<span class="act">${esc((T.station[st] || st) + (ag.summary ? ' · ' + ag.summary : ''))}</span>` : ''}</div>
        ${ag.status !== 'done' && ag.toolAt ? `<div class="row sub call" data-call="${esc(ag.id)}">${esc(callText(ag, now(), T))}</div>` : ''}<div class="row chips">${perm}${tools}${tok}${rate}</div>`;
            return li;
        };
        /** The rows of a list. Those that are over fold into one "+N" line beyond the first few (click to show them). */
        const rows = (ul, all, key, draw, over, keep, word) => {
            let ended = 0, hidden = 0;
            for (const x of all)
                if (over(x) && ++ended > keep && !showAllDone.has(key))
                    hidden++;
                else
                    ul.appendChild(draw(x));
            if (hidden) {
                const li = document.createElement('li');
                li.className = 'more';
                li.dataset.key = key;
                li.textContent = `+${hidden} ${word}`;
                ul.appendChild(li);
            }
        };
        const fill = (ul, members, key) => rows(ul, members, key, row, (a) => a.status === 'done', 10, T.groups.done);
        /** A part of the list that folds, and stays as it was left. */
        const part = (key, color, label, note) => {
            const wrap = document.createElement('li');
            wrap.className = 'group-wrap';
            const det = document.createElement('details');
            det.className = 'group';
            det.open = !closedGroups.has(key);
            det.addEventListener('toggle', () => { if (det.open)
                closedGroups.delete(key);
            else
                closedGroups.add(key); });
            det.innerHTML = `<summary><i class="dot" style="background:${color}"></i><b>${esc(label)}</b><span>${esc(note)}</span></summary>`;
            const ul = document.createElement('ul');
            det.appendChild(ul);
            wrap.appendChild(det);
            list.appendChild(wrap);
            return ul;
        };
        const head = ags.find((a) => a.kind === 'head');
        if (head)
            list.appendChild(row(head));
        const jobs = jobsFor(s, now());
        const jobRow = (j) => {
            const li = document.createElement('li'), who = j.aid === 'main' ? '' : names[j.aid] || s.agents[j.aid]?.label || T.researcher;
            const open = openJobs.has(`${sid}/${j.id}`);
            li.className = `agent job ${j.state}${open ? ' open' : ''}`;
            li.dataset.job = j.id;
            li.setAttribute('aria-expanded', String(open));
            const [state, bar] = jobHTML(j, now(), T);
            li.innerHTML = `<div class="row"><i class="dot" style="background:${colors[j.state]}"></i><b>${esc(j.label || T.jobs.title)}</b><i class="fold">${open ? '▾' : '▸'}</i><span class="time" data-start="${j.at}" data-end="${j.endedAt ?? ''}">${fmtDur((j.endedAt ?? now()) - j.at)}</span></div>
        <div class="row sub"><span class="st">${esc(state)}</span><span class="when">${clock(j)}</span>${who ? `<span class="act">${esc(who)}</span>` : ''}</div>${bar}`;
            if (open) {
                const more = document.createElement('div');
                more.className = 'job-more';
                more.innerHTML = `<div class="btns"><button type="button" data-map>${esc(T.jobs.onMap)}</button></div>`;
                li.appendChild(more);
                jobDetails.mount(more, 'panel', sid, j);
            }
            return li;
        };
        if (jobs.length) {
            rows(part('jobs', jobs[0].endedAt === null ? colors.running : colors.coming, T.jobs.title, jobCounts(jobs, T)), jobs, 'jobs', jobRow, (j) => j.endedAt !== null, 3, T.jobs.more);
        }
        const groups = groupAgents(s, { other: T.runs.other }).filter((g) => g.label);
        const inGroup = new Set();
        for (const g of groups) {
            const members = ags.filter((a) => g.members.includes(a.id));
            if (!members.length)
                continue;
            members.forEach((a) => inGroup.add(a.id));
            const c = { working: 0, waiting: 0, done: 0, failed: 0 };
            for (const a of members)
                c[a.outcome === 'failed' ? 'failed' : a.status === 'done' ? 'done' : a.status === 'waiting' ? 'waiting' : 'working']++;
            const parts = [];
            if (c.working)
                parts.push(`${c.working} ${T.groups.working}`);
            if (c.waiting)
                parts.push(`${c.waiting} ${T.groups.waiting}`);
            parts.push(`${c.done} ${T.groups.done}`);
            if (c.failed)
                parts.push(`${c.failed} ${T.runs.failed}`);
            fill(part(g.key, g.color, g.label, parts.join(' · ')), members, g.key);
        }
        fill(list, ags.filter((a) => a.kind !== 'head' && !inGroup.has(a.id)), '');
    }
    const feed = $('feed');
    feed.innerHTML = '';
    const items = state.feed.filter((f) => !sid || f.sid === sid).slice(-60).reverse();
    if (!items.length) {
        const li = document.createElement('li');
        li.className = 'empty';
        li.textContent = T.empty;
        feed.appendChild(li);
    }
    for (const f of items) {
        const li = document.createElement('li');
        const who = f.aid === 'main' ? headName(state.sessions[f.sid], T.head) : (f.sid === sid && names[f.aid]) || f.label || T.researcher;
        let what;
        if (f.type === 'tool_start' && f.station === 'talk')
            what = T.talk[f.aid === 'main' ? 'task' : 'report'];
        else if (f.type === 'tool_start')
            what = `${T.station[f.station] || f.station}${f.summary ? ' · ' + f.summary : ''}`;
        else if (f.type === 'tool_end') {
            what = `${T.ev.fail} · ${f.summary || f.tool}`;
            li.className = 'bad';
        }
        else if (f.type === 'background') {
            what = `${T.jobs.title} · ${T.runs[f.ok ? 'done' : f.ok === false ? 'failed' : 'stopped']} · ${f.summary}`;
            if (f.ok === false)
                li.className = 'bad';
        }
        else if (f.ok === false) {
            what = T.ev.fail;
            li.className = 'bad';
        }
        else if (f.type === 'wait') {
            what = `${T.ev.wait}${f.summary ? ' · ' + f.summary : ''}`;
            li.className = 'warn';
        }
        else
            what = T.ev[f.type] || f.type;
        const open = allExpanded || expanded.has(f.n);
        li.classList.add('entry');
        if (open)
            li.classList.add('open');
        li.dataset.n = String(f.n);
        li.title = open ? '' : T.log.more;
        li.setAttribute('aria-expanded', open ? 'true' : 'false');
        li.innerHTML = `<span class="txt"><time>${fmtClock(f.ts)}</time> <b>${esc(who)}</b> ${esc(what)}</span>${open ? `<button class="less" type="button" aria-label="collapse">${T.log.less}</button>` : ''}`;
        feed.appendChild(li);
    }
    $('expand-all').textContent = allExpanded ? T.log.collapseAll : T.log.expandAll;
    const live = s ? Object.values(s.agents).filter((a) => a.status !== 'done').length : 0;
    $('tab-crew').textContent = `${T.agents}${live ? ' · ' + live : ''}`;
    $('tab-log').textContent = T.feed;
    $('tab-thoughts').textContent = T.thoughts.tab;
    $('log-toggle').textContent = T.sheet.closeLabel;
    $('log-show').textContent = T.sheet.openLabel;
    $('panel-close').textContent = T.sheet.close;
    $('panel-close').setAttribute('aria-label', T.sheet.closeLabel);
    $('panel-close').title = T.sheet.closeLabel + ' (L)';
    $('thoughts-h').textContent = T.thoughts.title;
    $('thoughts-all').textContent = T.thoughts.all;
    $('thoughts-calls').textContent = T.thoughts.calls;
    $('thoughts-calls').title = T.thoughts.openCalls;
    showCalls(callsOnly);
    $('thoughts-close').textContent = '✕';
    $('thoughts-close').classList.add('x-close');
    $('thoughts-close').setAttribute('aria-label', T.thoughts.close);
    $('thoughts-close').title = T.thoughts.close;
    thoughtsWho();
    if (!$('guide').hidden)
        renderGuide();
}
const closedGroups = new Set(); // collapsed phase groups (kept across re-renders)
const expandedAgents = new Set(); // compact rows opened by a click
const openJobs = new Set(); // background jobs that show how they were called
const showAllDone = new Set(); // lists whose older done agents are shown
// ------------------------------------------------------------ event log: hide / expand
const expanded = new Set();
let allExpanded = false;
function setLogHidden(hidden) {
    $('main').classList.toggle('log-hidden', hidden);
    $('log-show').hidden = !hidden;
    $('log-toggle').hidden = hidden;
    $('sheet-toggle').textContent = hidden ? T.sheet.open : T.sheet.close;
    $('sheet-toggle').classList.toggle('x-close', !hidden);
    $('sheet-toggle').setAttribute('aria-expanded', hidden ? 'false' : 'true');
    $('sheet-toggle').setAttribute('aria-label', hidden ? T.sheet.openLabel : T.sheet.closeLabel);
    $('sheet-toggle').title = (hidden ? T.sheet.openLabel : T.sheet.closeLabel) + ' (L)';
    try {
        localStorage.setItem('agentlab.logHidden', hidden ? '1' : '0');
    }
    catch { /* private mode */ }
    thoughts.setActive(thoughtsShown());
    resize();
}
/** Phone sheet tab: 'crew' (agents), 'log' (event log) or 'thoughts' (thought log). Desktop shows crew + log (or the thought log). */
let sheetTab = 'crew';
function setSheetTab(tab) {
    sheetTab = tab === 'log' || tab === 'thoughts' ? tab : 'crew';
    $('main').classList.toggle('tab-log', sheetTab === 'log');
    $('main').classList.toggle('tab-th', sheetTab === 'thoughts');
    for (const [id, t] of [['tab-crew', 'crew'], ['tab-log', 'log'], ['tab-thoughts', 'thoughts']]) {
        $(id).classList.toggle('on', sheetTab === t);
        $(id).setAttribute('aria-pressed', sheetTab === t ? 'true' : 'false');
    }
    if (sheetTab !== 'thoughts') {
        try {
            localStorage.setItem('agentlab.sheetTab', sheetTab);
        }
        catch { /* private mode */ }
    }
    thoughts.setActive(thoughtsShown());
    if (phoneMQ.matches)
        resize(); // the thought log takes 60 % of the screen
}
// ------------------------------------------------------------ thought log (side panel / third sheet tab)
// Tapping an agent in the world opens its thought log: newest first, older pages as you scroll,
// new entries on top (refetched when the agent's events arrive, plus a slow poll). Local-only:
// from another device the server answers 403 and the panel says so.
let thoughtsOn = false; // desktop: the side panel shows the thought log instead of the crew / log
const thoughtView = createThoughtView({ list: $('thoughts'), note: $('thoughts-note'), T, scroller: () => thoughtScroller() });
const thoughts = createThoughtLog({
    fetch: (url, o) => fetch(url, o),
    onUpdate: (ch) => { thoughtView.update(ch); noteCalls(); fillThoughts(); },
    reading: () => { const sc = thoughtScroller(); return !!sc && sc.scrollTop > 400; }, // scrolled down: keep what they read
});
const thoughtScroller = () => (phoneMQ.matches ? $('sheet-body') : document.querySelector('aside'));
/** Shown right now (and so polling): desktop = opened + panel visible; phone = its tab + sheet open. */
function thoughtsShown() {
    if ($('main').classList.contains('log-hidden'))
        return false;
    return phoneMQ.matches ? sheetTab === 'thoughts' : thoughtsOn;
}
function thoughtsWho() {
    const { sid, aid } = thoughts.state;
    const ses = sid && state.sessions[sid];
    const name = !sid ? '' : aid === 'main' ? headName(ses || null, T.head) : namesFor(sid)[aid] || (ses && ses.agents[aid] && ses.agents[aid].label) || T.researcher;
    const country = ses ? (ses.country && ses.country.name) || ses.label || sid.slice(0, 8) : '';
    $('thoughts-who').textContent = sid ? `${name}${country ? ' · ' + country : ''}` : '';
}
let callsOnly = false; // the panel shows only what the agent called
/** Only calls are shown and there are none: say so (with everything shown the view writes its own note). */
function noteCalls() {
    const { status, entries } = thoughts.state, note = $('thoughts-note');
    if (status !== 'ready' || !entries.length)
        return;
    note.hidden = !callsOnly || entries.some((e) => e.kind === 'tool');
    note.textContent = note.hidden ? '' : T.thoughts.noCalls;
}
function showCalls(on) {
    callsOnly = on;
    $('thoughts').classList.toggle('calls', on);
    $('thoughts-all').setAttribute('aria-pressed', String(!on));
    $('thoughts-calls').setAttribute('aria-pressed', String(on));
    noteCalls();
    fillThoughts();
}
function openThoughts(sid, aid, calls = callsOnly) {
    showCalls(calls);
    thoughtsOn = true;
    $('main').classList.add('th-open');
    thoughts.open(sid, aid);
    thoughtsWho();
    if (phoneMQ.matches)
        setSheetTab('thoughts');
    if ($('main').classList.contains('log-hidden'))
        setLogHidden(false);
    else {
        thoughts.setActive(thoughtsShown());
        if (phoneMQ.matches)
            resize();
    }
    const sc = thoughtScroller();
    if (sc)
        sc.scrollTop = 0;
}
function closeThoughts() {
    thoughtsOn = false;
    $('main').classList.remove('th-open');
    if (sheetTab === 'thoughts')
        setSheetTab('crew');
    thoughts.setActive(false);
}
/** Infinite scroll: near the bottom (or a list too short to scroll) → the next older page. */
function fillThoughts() {
    requestAnimationFrame(() => {
        const sc = thoughtScroller();
        if (thoughtsShown() && thoughts.state.next !== null && nearBottom(sc))
            thoughts.more();
    });
}
for (const el of [document.querySelector('aside'), $('sheet-body')])
    el.addEventListener('scroll', () => { if (thoughtsShown() && nearBottom(el))
        thoughts.more(); }, { passive: true });
$('thoughts-close').addEventListener('click', closeThoughts);
$('thoughts-all').addEventListener('click', () => showCalls(false));
$('thoughts-calls').addEventListener('click', () => showCalls(true));
$('thoughts').addEventListener('click', (e) => {
    const at = e.target, li = at.closest('li.thought');
    if (!li || at.closest('.call-detail') || String(window.getSelection && window.getSelection()).length)
        return;
    const open = li.classList.toggle('open'), { sid, aid } = thoughts.state;
    li.querySelector('.call-detail')?.remove();
    if (open && li.dataset.call && sid && aid)
        openCall(li, callUrl(sid, aid, Number(li.dataset.line), li.dataset.call), { T, fetch: (url, o) => fetch(url, o) });
});
function shortTool(k) { return k.startsWith('mcp__') ? 'MCP' : k; }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }
function fmtTok(n) { if (!n)
    return '0'; return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n); }
function fmtDur(ms) { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; }
function fmtClock(ts) { const d = new Date(ts); return d.toTimeString().slice(0, 8); }
setInterval(() => {
    for (const el of document.querySelectorAll('.time[data-start]')) {
        const st = Number(el.dataset.start);
        const en = el.dataset.end ? Number(el.dataset.end) : now();
        el.textContent = fmtDur(en - st);
    }
    for (const el of document.querySelectorAll('[data-call]')) {
        const a = state.sessions[focusId() || '']?.agents[el.dataset.call];
        if (a)
            el.textContent = callText(a, now(), T);
    }
    for (const j of jobsFor(state.sessions[focusId() || ''], now())) { // when it last printed something
        const out = lastOutput(j, now(), T), el = document.querySelector(`[data-job="${j.id}"] ${out ? '.ago' : '.st'}`);
        if (el)
            el.textContent = out ? out.after : jobLine(j, now(), T);
    }
}, 1000);
setInterval(() => renderPanel(true), 5000);
$('feed').addEventListener('click', (e) => {
    const li = e.target.closest('li.entry');
    if (!li)
        return;
    const n = Number(li.dataset.n);
    if (allExpanded) {
        allExpanded = false;
        for (const x of state.feed)
            expanded.add(x.n);
    }
    if (expanded.has(n))
        expanded.delete(n);
    else
        expanded.add(n);
    renderPanel(true);
});
$('agents').addEventListener('click', (e) => {
    const more = e.target.closest('li.more');
    if (more) {
        showAllDone.add(more.dataset.key);
        renderPanel(true);
        return;
    }
    const li = e.target.closest('li.agent');
    if (!li)
        return;
    const { aid, job } = li.dataset;
    if (job) {
        const key = `${focusId()}/${job}`, at = e.target;
        if (at.closest('[data-map]'))
            world.focusJob(job, focusId());
        else if (!at.closest('.job-more')) {
            if (openJobs.has(key))
                openJobs.delete(key);
            else
                openJobs.add(key);
            renderPanel(true);
        }
        return;
    }
    world.focusAgent(aid, focusId());
    if (expandedAgents.has(aid))
        expandedAgents.delete(aid);
    else
        expandedAgents.add(aid);
    li.classList.toggle('expanded');
});
$('expand-all').addEventListener('click', () => { allExpanded = !allExpanded; expanded.clear(); renderPanel(true); });
for (const id of ['log-toggle', 'panel-close'])
    $(id).addEventListener('click', () => setLogHidden(true));
$('log-show').addEventListener('click', () => setLogHidden(false));
window.addEventListener('keydown', (e) => {
    if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement && document.activeElement.tagName)))
        setLogHidden(!$('main').classList.contains('log-hidden'));
});
$('btop-btn').addEventListener('click', () => datacenterAct());
window.addEventListener('keydown', (e) => {
    if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement && document.activeElement.tagName)))
        datacenterAct();
});
$('guide-btn').addEventListener('click', () => { const g = $('guide'); g.hidden = !g.hidden; if (!g.hidden)
    renderGuide(); });
$('guide-close').addEventListener('click', () => { $('guide').hidden = true; });
$('guide-lang').addEventListener('click', () => {
    guideLang = guideLang === 'th' ? 'en' : 'th';
    try {
        localStorage.setItem('agentlab.guideLang', guideLang);
    }
    catch { /* private mode */ }
    renderGuide();
});
$('btop-close').addEventListener('click', () => setBtop(false));
$('guide').addEventListener('click', (e) => { if (e.target.id === 'guide')
    $('guide').hidden = true; });
window.addEventListener('keydown', (e) => {
    if ($('guide').hidden && world.onKey(e)) {
        e.preventDefault();
        return;
    }
    if (e.key === 'Escape') {
        if ($('guide').hidden && btopOn && btopNvtop) {
            btopNvtop = false;
            btopKey = '';
            return;
        }
        if ($('guide').hidden && btopOn)
            setBtop(false);
        $('guide').hidden = true;
        hideTip();
    }
});
// ------------------------------------------------------------ touch: bottom sheet + long-press tooltips
// Sheet handle: tap = open / close, drag or flick up / down, tabs pick the section (and open it).
$('tab-crew').addEventListener('click', () => { setSheetTab('crew'); setLogHidden(false); });
$('tab-log').addEventListener('click', () => { setSheetTab('log'); setLogHidden(false); });
$('tab-thoughts').addEventListener('click', () => { setSheetTab('thoughts'); setLogHidden(false); });
$('sheet-toggle').addEventListener('click', () => setLogHidden(!$('main').classList.contains('log-hidden')));
{
    const handle = $('sheet-handle');
    let drag = null;
    // drag anywhere on the handle, tabs included
    handle.addEventListener('pointerdown', (e) => {
        if (!phoneMQ.matches)
            return;
        drag = { id: e.pointerId, captured: false, onButton: !!e.target.closest('button'), y: e.clientY, t: performance.now(), lastY: e.clientY, lastT: performance.now(), vy: 0, h: $('sheet').offsetHeight };
    });
    handle.addEventListener('pointermove', (e) => {
        if (!drag)
            return;
        // capture only once it is a real drag, so a plain tap still clicks the tab / toggle under it
        if (!drag.captured && Math.abs(e.clientY - drag.y) > TAP_SLOP) {
            drag.captured = true;
            try {
                handle.setPointerCapture(drag.id);
            }
            catch { /* ignore */ }
        }
        const t = performance.now();
        if (t > drag.lastT)
            drag.vy = (e.clientY - drag.lastY) / (t - drag.lastT);
        drag.lastY = e.clientY;
        drag.lastT = t;
    });
    const end = (e) => {
        if (!drag)
            return;
        const open = !$('main').classList.contains('log-hidden');
        const dy = e.clientY - drag.y, { onButton } = drag;
        const next = sheetSnap({ open, dy, vy: drag.vy, h: drag.h });
        drag = null;
        if (onButton && Math.abs(dy) <= TAP_SLOP)
            return; // a tap on a tab / the toggle: its click handles it
        if (onButton)
            swallowClick = true; // a drag that began on a tab is not a tap on it
        if (next !== open)
            setLogHidden(!next);
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', () => { drag = null; });
}
// Long-press (touch) shows what a mouse would see on hover: the element's title, or the full text
// of a truncated name / activity / log line. A tap elsewhere (or Escape) hides it.
let swallowClick = false, tipTimer = null, press = null;
function hideTip() { $('tip').hidden = true; clearTimeout(tipTimer ?? undefined); tipTimer = null; }
function tipText(el) {
    const titled = el.closest('[title], [data-tip]');
    const trunc = el.closest('.row b, .act, #feed li .txt, .type, .chip');
    if (trunc && trunc.scrollWidth > trunc.clientWidth + 1)
        return trunc.textContent || '';
    if (titled)
        return titled.getAttribute('data-tip') || titled.getAttribute('title') || '';
    return '';
}
function showTip(text, x, y) {
    const tip = $('tip');
    tip.textContent = text;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x - r.width / 2)) + 'px';
    tip.style.top = (y - r.height - 18 > 8 ? y - r.height - 18 : y + 22) + 'px';
    clearTimeout(tipTimer ?? undefined);
    tipTimer = setTimeout(hideTip, 4000);
}
document.addEventListener('pointerdown', (e) => {
    if (!$('tip').hidden)
        hideTip();
    swallowClick = false;
    if (e.pointerType !== 'touch' || !e.isPrimary)
        return;
    const text = tipText(e.target);
    if (!text)
        return;
    const start = { x: e.clientX, y: e.clientY, t: performance.now() };
    press = { start, timer: setTimeout(() => { if (press && press.start === start) {
            showTip(text, start.x, start.y);
            swallowClick = true;
            press = null;
        } }, LONG_PRESS_MS) };
}, { passive: true });
document.addEventListener('pointermove', (e) => {
    if (press && longPress(press.start, { x: e.clientX, y: e.clientY, t: performance.now() }, { slop: TAP_SLOP }) === 'cancel') {
        clearTimeout(press.timer);
        press = null;
    }
}, { passive: true });
for (const ev of ['pointerup', 'pointercancel'])
    document.addEventListener(ev, () => { if (press) {
        clearTimeout(press.timer);
        press = null;
    } }, { passive: true });
// the finger lifting after a long-press is not a tap: swallow that one click (capture phase)
document.addEventListener('click', (e) => { if (swallowClick) {
    e.preventDefault();
    e.stopPropagation();
    swallowClick = false;
} }, true);
// a long-press must not open the browser's context menu or select text on top of our tooltip
document.addEventListener('contextmenu', (e) => { if (e.pointerType === 'touch' || swallowClick || press)
    e.preventDefault(); });
{
    let hidden = false, tab = 'crew';
    try {
        hidden = localStorage.getItem('agentlab.logHidden') === '1';
        tab = localStorage.getItem('agentlab.sheetTab') === 'log' ? 'log' : 'crew';
    }
    catch { /* private mode */ }
    thoughtView.update({ type: 'reset', entries: [], state: thoughts.state }); // "tap an agent…" until one is picked
    setSheetTab(tab);
    setLogHidden(hidden);
}
world.setActive(true);
restoreUi();
try {
    if (localStorage.getItem('agentlab.btop') === '1')
        setBtop(true);
}
catch { /* ignore */ }
resize();
stream.look();
requestAnimationFrame(frame);
window.__agentLab = { get thoughts() { return thoughts.state; }, openThoughts: (sid, aid, calls) => openThoughts(sid, aid, calls), get state() { return state; }, get world() { return world.debug; }, get city() { return world.debug; }, flyTo: (sid) => world.flyTo(sid), get focus() { return focusId(); }, get sys() { return sysHist.last; }, get btop() { return btopOn; }, get board() { return { hits: boardHits, lists: boardLists, scroll: boardScroll, maxScroll: boardMaxScroll, nvtop: btopNvtop }; } };
