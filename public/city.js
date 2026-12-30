// The world: every session is a country, a village on its own island (or a computer node), packed into one
// map with sea between them (lib/world.mjs). The main agent and the sub-agents of each country
// walk between houses that stand for their activity (A* inside their own country only), each with a sign
// that lights up while someone works there; every
// workflow run gets its own quarter with one street per phase; repos other than the home repo get a
// district of their own south of the core. Messengers (airship couriers) carry messages between
// agents and across the sea. Pan / zoom / pinch, click an agent or building for an info card,
// follow-camera, minimap, tap a country flag to fly there. Only data the side panel already shows.
// There is no page header: the landmarks of every country are the controls (rack tower = btop,
// notice board = guide, obelisk = side panel), and a holo-compass in the top-left corner of the
// screen does the same from any camera position. Tapping an agent opens its card and asks the app
// for its thought log (env.openThoughts).
import { statusLines, agentCounts, crewStatus, countryStatus, permColor, permLabel, rateInfo, agentPerm } from '/lib/statusline.mjs';
import { foreignAgent, headName } from '/lib/agents.mjs';
import { labelPolicy, placeLabel, plaqueText } from '/lib/layout.mjs';
import { clock, colors, elapsed, jobHTML, jobLine, jobNote, jobState, lasted, lastOutput, led, progress, runPanel, runPlaque, runTitle } from './runs.js';
import { jobsFor, share, shipments } from '/lib/runs.mjs';
import { buildCityLegend, buildLegend } from '/lib/legend.mjs';
import { LONG_PRESS_MS, SECOND_TAP_MS, SECOND_TAP_SLOP, slideZoom } from '/lib/touch.mjs';
import { ambience } from '/lib/ambience.mjs';
import * as C from '/lib/city.mjs';
import * as W from '/lib/world.mjs';
import * as A from './art.js';
import * as CA from './city-art.js';
import * as N from './node.js';
import * as NA from './node-art.js';
import { TEST_SID } from './test-island.js';
import { drawLimit, limitLabel, limitLamps, limitOf } from './limit.js';
import * as M from './magic.js';
import { newPicture, screenContext } from './canvas.js';
import * as G from './golems.js';
import { createChoices } from './choices.js';
import { callText, lastCaller } from './last-call.js';
import { createShared } from './shared.js';
import { skins } from './skins.js';
import { createSandbox, COLS, ROWS, STEP, TILE, TRIBES, tools } from './sandbox.js';
import { createSandboxArt } from './sandbox-art.js';
import { createShader, hourAt, lights } from './shader.js';
import { flash, blend, drawWeather, kinds, modes, nearness, newMix, weatherAt } from './weather.js';
import { renderBoardAt, boardParts, boardPartKey, boardPartTip, sysDisks, drawBoardLists, drawNvtop, createBoardCache, createHistory } from './btop.js';
import { boardToWorld } from '/lib/board.mjs';
import { eased, linesBetween, sizeAt } from './glide.js';
import { BOOT } from './power-sounds.js';
import { drawLamps, drawTall, greyOf } from './relief.js';
import { I18N } from './i18n.js';
/** How far from the Datacenter an island can be put (world px). */
const PLACE_MAX = 5000;
const MIN_DWELL = 1100;
const TALK_MS = 4500;
const MAIL_MS = 7000;
const FRESH_MS = 20 * 1000;
const SPAWN_GAP_MS = 160; // summoned one after another, not all in the same frame
const FLASH_MS = 700;
const SHIP_FRESH_MS = 10_000; // an end that is older when it is first seen launches nothing (that of a background job is up to 6 s old)
const SPEED = { head: 105, sub: 85 };
const MIN_W = 120; // closest zoom (world px across the view)
const FOLLOW_W = 300;
const LIST_MS = 250; // the country list (quarters, repos, sleep) is refreshed on change, else every 4 × this
const AMB_MS = 1000; // ambience per country
/** The colours of the states on wood and paper, by day. */
const INKS = { running: '#17769c', done: '#2b8a48', failed: '#c02f43', stopped: '#6f6a86' };
const OVER_MS = 60 * 1000; // a background job that ended stays on a herald board for this long
const OFFSCREEN_STEP = 0.25; // countries off screen step their crowd at 4 Hz
export const MSG_CROSS_MS = 4000; // a messenger's flight across the sea
export const MSG_FADE_MS = 600;
export const MSG_MAX = 12; // messengers in flight (older ones are skipped)
export const MSG_FRESH_MS = 10 * 1000; // links older than this when first seen get no messenger
export const MSG_LIFT = 40; // the flight arcs this far above the line between the harbours
const LM_LEGEND = { uplink: 'uplink', datacenter: 'datacenter', board: 'board', obelisk: 'obelisk', flag: 'flagpole' };
const AMENITY_LEGEND = { market: 'market', temple: 'temple', garden: 'garden', power: 'power' };
export const COMPASS_PX = 44; // CSS px per holo-compass button (a fingertip target)
export const COMPASS_ACTS = ['btop', 'guide', 'panel'];
/** Display CSS px per board unit from which the in-world mainboard is "close up" (or when it spans 80 % of the view): its parts answer taps (farther: a tap flies to it). */
export const BOARD_DETAIL = 0.42;
export const DOUBLE_TAP_MS = 350;
/** How small and how big a hand can make a herald board. */
const BOARD_MIN = 0.7, BOARD_MAX = 3;
export const TOUCH_PX = 22; // half a fingertip (CSS px): touch hit slop = max(0, TOUCH_PX / scale − half the box)
// holo-compass glyphs (9 × 9 pixel sprites, no emoji): btop monitor, open book, side panel
const GLYPHS = {
    btop: ['#########', '#.......#', '#.....#.#', '#...#.#.#', '#.#.#.#.#', '#.#.#.#.#', '#########', '...###...', '.#######.'],
    guide: ['##.....##', '#.##.##.#', '#...#...#', '#.#.#.#.#', '#...#...#', '#.#.#.#.#', '#...#...#', '####.####', '...###...'],
    panel: ['#########', '#....#..#', '#....#.##', '#....#..#', '#....#.##', '#....#..#', '#....#..#', '#########', '.........'],
};
const GLYPH_COLOR = { btop: '#7dff6a', guide: '#ff9bea', panel: '#3ef0ff' };
export function createWorld(env) {
    const { view, now } = env;
    const T = { ...env.T, runs: env.T.runs || I18N.en.runs, island: env.T.island || I18N.en.island, map: env.T.map || I18N.en.map, jobs: env.T.jobs || I18N.en.jobs, calls: env.T.calls || I18N.en.calls };
    const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const choices = createChoices(!!env.islands, () => tellAll());
    const getState = () => choices.complete(env.getState ? env.getState() : { sessions: {}, links: [] });
    // sid may be null / undefined (nothing selected): no session then
    const getSession = (sid) => (env.getSession && env.getSession(sid)) || (getState().sessions || {})[sid] || null;
    const getNames = (sid) => (env.getNames ? env.getNames(sid) : {}) || {};
    const looks = env.looks, effectiveStation = env.effectiveStation;
    const showTip = env.showTip || (() => { }); // long-press (touch) = what a mouse sees on hover
    const onAct = env.onAct || (() => { }); // a landmark / the compass asks for btop / the guide / the panel
    const openThoughts = env.openThoughts || (() => { }); // an agent was tapped: the app opens its thought log
    const hideTip = env.hideTip || (() => { });
    const boardInfo = env.boardInfo || (() => null); // { subtitle, mode } for the notice board
    const connState = env.connState || (() => 'ok'); // 'ok' | 'warn' | 'bad': the rack tower beacon
    const controlState = env.controlState || (() => ({}));
    const onFocus = env.onFocus || (() => { }); // the focused country changed (side panel follows)
    const sysInfo = env.sysInfo || (() => null);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const vctx = screenContext(view);
    const buf = document.createElement('canvas');
    const bctx = screenContext(buf);
    const wrap = view.parentElement;
    let active = false;
    let world = W.buildWorld([]);
    let worldSig = null, worldSids = '';
    let terrain = W.buildTerrain(world); // the world map grid (coasts, borders), rebuilt with the world
    let links = [];
    /** From an island to each one that its agent opened. */
    let tethers = [], tetherSig = '';
    let dcB = null; // where the mainboard lies on the Datacenter island (world px)
    let dcFly = false; // the auto camera frames the mainboard (tap the island / B)
    let procsOpen = false; // the small panel over the world: the process list (tap the PCH) or nvtop (tap the GPU card)
    let panelKind = 'pch';
    let procsBox = null, procsX = null;
    let boardHot = null; // the board part last tapped (outlined, its tooltip shown)
    const boardCache = createBoardCache();
    const EMPTY_HIST = createHistory();
    let boardList = [], boardListAt = -1e9;
    let terrainLayer = null, terrainSig = '';
    const countries = new Map(); // sid → country (its own city, actors, spots, layers, ambience)
    let listAt = -1e9, stateSig = '';
    const messengers = [];
    const seenLinks = new Set();
    let linksPrimed = false;
    let cam = null;
    let mode = 'auto';
    let flySid = null; // the country the auto camera frames (tapped flag), or null = all
    let focusSid = null; // the country the side panel / herald board show
    let followKey = null;
    let selected = null; // { kind, id, sid? }
    let hovered = null;
    let tSec = 0;
    let hintUntil = 0;
    let boardRoom = 0; // px that the boards take above the islands in the picture
    let banners = []; // country name + flag banners on screen (tap = fly there)
    let mini = null;
    /** The graphics card lost the pictures that are painted only once (a phone that slept, a driver that crashed): paint them again. */
    function repaint() {
        for (const K of countries.values()) {
            K.staticLayer = null;
            if (K.node)
                NA.repaint(K.node);
        }
        terrainLayer = null;
        mini = null;
        boardCache.cv = null;
        wildArt?.forget();
        CA.repaint();
    }
    for (const cv of [view, buf])
        cv.addEventListener('contextrestored', repaint);
    // every country has its own herald board; folded / unfolded per country (by country key), remembered
    const boardFold = (() => { try {
        return JSON.parse(localStorage.getItem('agentlab.boards') || '{}') || {};
    }
    catch {
        return {};
    } })();
    /** The session whose agent opened this one, by its name, or null: the user did. */
    function starterOf(sid) {
        const all = getState().sessions, by = all[sid]?.country?.by;
        return by ? all[by]?.country?.name || all[by]?.label || by.slice(0, 8) : null;
    }
    const startedBy = (sid) => { const who = starterOf(sid); return who ? `<div class="sub">↳ ${esc(T.city.startedBy.replace('{}', who))}</div>` : ''; };
    const foldKey = (K) => (K.wc && K.wc.key) || K.sid;
    const limitOn = (K, nowMs) => limitOf(getSession(K.sid), getState().sessions, nowMs);
    /** Nobody can work without quota, so the board sleeps, unless somebody still does (on credits that were bought). */
    function restsNow(K, limit, nowMs) {
        if (K.sleeping)
            return true;
        const p = reduced.matches ? undefined : env.power?.(K.sid);
        if (p)
            return NA.powerless(p.dark, nowMs - p.at) && (p.dark || nowMs - p.at < BOOT.main);
        return !!limit && !Object.values(getSession(K.sid)?.agents || {}).some(a => a.status === 'working' || a.status === 'waiting');
    }
    const skinOn = (K) => choices.skinOf(K.sid, foldKey(K)) || NA.ownSkin(K.city);
    /**
     * What was done to the board of an island is kept for its folder, so that the next session there finds it. Of two that
     * are open at once each has its own, under its session (null: nothing, whatever the folder has).
     */
    const recall = (from, K) => (K.sid in from ? from[K.sid] : from[foldKey(K)]) ?? undefined;
    function remember(into, K, v) {
        if ([...countries.values()].some((o) => o !== K && foldKey(o) === foldKey(K)))
            into[K.sid] = v;
        else {
            delete into[K.sid];
            if (v === null)
                delete into[foldKey(K)];
            else
                into[foldKey(K)] = v;
        }
        const ids = Object.keys(into);
        for (const id of ids.slice(0, Math.max(0, ids.length - 200)))
            delete into[id];
    }
    /** Folded = the compact banner. Default: open on a desktop, folded on a phone (tap to open). */
    const isFolded = (K) => { const v = recall(boardFold, K); return v ? v === 'fold' : view.width / dpr() < 480; };
    // a herald board can be dragged to another place on the map: the offset of its lower left corner
    // from the north-west corner of its island (world px) is remembered per country key, like the fold; a
    // double-click / double-tap on its title resets it
    const boardPos = (() => { try {
        return JSON.parse(localStorage.getItem('agentlab.boardAt') || '{}') || {};
    }
    catch {
        return {};
    } })();
    const saveBoardPos = () => { try {
        localStorage.setItem('agentlab.boardAt', JSON.stringify(boardPos));
    }
    catch { /* private mode */ } tellAll(); };
    // its lower right corner makes it bigger or smaller: a factor per country key. A board that got a size by hand stays where it is
    const boardSize = (() => { try {
        return JSON.parse(localStorage.getItem('agentlab.boardSize') || '{}') || {};
    }
    catch {
        return {};
    } })();
    const saveBoardSize = () => { try {
        localStorage.setItem('agentlab.boardSize', JSON.stringify(boardSize));
    }
    catch { /* private mode */ } tellAll(); };
    const sizeOf = (K) => { const z = Number(recall(boardSize, K)); return z ? Math.min(BOARD_MAX, Math.max(BOARD_MIN, z)) : 1; };
    /** Back over its island, in its own size. */
    function resetBoard(sid) {
        const K = sid ? countries.get(sid) : null;
        if (!K)
            return;
        remember(boardPos, K, null);
        remember(boardSize, K, null);
        saveBoardPos();
        saveBoardSize();
    }
    function toggleFold(sid) {
        const K = sid ? countries.get(sid) : null;
        if (!K)
            return;
        remember(boardFold, K, isFolded(K) ? 'open' : 'fold');
        try {
            localStorage.setItem('agentlab.boards', JSON.stringify(boardFold));
        }
        catch { /* private mode */ }
    }
    let policy = 'mixed';
    const overrides = new Map();
    function readStyles() {
        if (!env.islands)
            return;
        let prefs = {};
        try {
            prefs = JSON.parse(localStorage.getItem('agentlab.islands') || '{}') || {};
        }
        catch { /* private mode */ }
        policy = prefs.policy === 'node' || prefs.policy === 'city' ? prefs.policy : 'mixed';
        overrides.clear();
        for (const [sid, style] of Object.entries(prefs.overrides || {}))
            if (style === 'node' || style === 'city')
                overrides.set(sid, style);
    }
    readStyles();
    // ---------------------------------------------------------- the same map on every device
    /** What all devices share. Which boards are folded is left out, like the camera: that depends on the screen. */
    const SHARED_KEYS = ['agentlab.map', 'agentlab.islands', 'agentlab.boardAt', 'agentlab.boardSize'];
    let sharing = false;
    const sharedNow = () => { const all = {}; for (const key of SHARED_KEYS)
        try {
            const v = JSON.parse(localStorage.getItem(key) || 'null');
            if (v)
                all[key] = v;
        }
        catch { /* private mode */ } return all; };
    const shared = env.islands ? createShared({
        by: Math.random().toString(36).slice(2, 10),
        choices: () => { const all = sharedNow(); return Object.keys(all).length ? all : null; },
        onChoices(all) {
            const was = JSON.stringify(sharedNow());
            for (const key of SHARED_KEYS)
                try {
                    if (all[key])
                        localStorage.setItem(key, JSON.stringify(all[key]));
                    else
                        localStorage.removeItem(key);
                }
                catch { /* private mode */ }
            if (JSON.stringify(sharedNow()) === was)
                return;
            choices.read();
            readStyles();
            if (picker)
                picker.value = policy;
            for (const [into, key] of [[boardPos, 'agentlab.boardAt'], [boardSize, 'agentlab.boardSize']]) {
                for (const k of Object.keys(into))
                    delete into[k];
                Object.assign(into, all[key]);
            }
            if (!choices.wild && wild)
                endWild();
            changed(true);
            changed();
        },
        onWorld(text) { wildNext = text; },
        onAct: (act) => wildAct(act, false),
    }) : null;
    /** Something was chosen here: tell the others, once for all that is chosen in one go. */
    function tellAll() { if (sharing || !shared)
        return; sharing = true; queueMicrotask(() => { sharing = false; shared.choose(sharedNow()); }); }
    /** A colour for the board of the selected country. */
    function changeSkin(sid, skin) {
        const K = countries.get(sid);
        if (!K)
            return;
        choices.setSkin(sid, foldKey(K), skin, [...countries.values()].filter((o) => o !== K && foldKey(o) === foldKey(K)).map((o) => o.sid));
        changed(true);
    }
    function changeStyle(sid, style) {
        if (sid) {
            if (style === 'node' || style === 'city')
                overrides.set(sid, style);
            else
                overrides.delete(sid);
        }
        else
            policy = style === 'node' || style === 'city' ? style : 'mixed';
        try {
            localStorage.setItem('agentlab.islands', JSON.stringify({ policy, overrides: Object.fromEntries(overrides) }));
        }
        catch { /* private mode */ }
        tellAll();
        refreshWorld(now(), true);
        renderCard();
    }
    // ---------------------------------------------------------- DOM: toolbar + info card
    const bar = document.createElement('div');
    bar.className = 'city-bar';
    bar.hidden = true;
    bar.innerHTML = '<button type="button" data-act="out" title="Zoom out (-)">−</button><button type="button" data-act="in" title="Zoom in (+)">+</button><button type="button" data-act="overview" title="Overview (0)"></button>';
    const card = document.createElement('div');
    card.className = 'city-card';
    card.hidden = true;
    wrap.append(bar, card);
    let picker = null;
    if (env.islands) {
        picker = document.createElement('select');
        picker.className = 'island-style';
        picker.title = T.island.global;
        picker.setAttribute('aria-label', T.island.global);
        for (const [v, label] of [['mixed', T.island.mixed], ['city', T.island.cities], ['node', T.island.nodes]]) {
            const option = document.createElement('option');
            option.value = v;
            option.textContent = label;
            picker.append(option);
        }
        picker.value = policy;
        picker.addEventListener('change', () => changeStyle(null, picker.value));
        bar.append(picker);
    }
    // ---------------------------------------------------------- the wild islanders
    const WILD_KEY = 'agentlab.sandbox', WILD_SEA = 420; // more sea around the map, for them
    let wild = null, wildArt = null, wildSaved = 0, tool = null;
    /** The step they have come to, counted on the clock of the server, how much of the next one has passed, a world from another page, and what was done lately. */
    let wildTick = 0, wildPart = 1, wildNext = null, wildActs = [];
    /** The corner of their grid: it lies fast to the Datacenter, wherever the map begins. */
    const wildO = () => (wild && world.dc ? { x: world.dc.core.x - (COLS * TILE) / 2, y: world.dc.core.y - (ROWS * TILE) / 2 } : null);
    const toWild = (p) => { const o = wildO(); if (!o || !cam)
        return null; const w = C.screenToWorld(cam, p.x, p.y, view.width); return { x: w.x - o.x, y: w.y - o.y }; };
    function wildCover() {
        if (!env.islands || !choices.wild || !world.dc)
            return;
        if (!wild) {
            wild = createSandbox();
            wildArt = createSandboxArt(wild);
            wildSaved = now();
            let text = null;
            try {
                text = localStorage.getItem(WILD_KEY);
            }
            catch { /* private mode */ }
            wildLoad(text);
        }
        const o = wildO();
        // taken: an island with its beach, and what is beyond the edge of the map
        wild.cover((x, y) => {
            const wx = o.x + x, wy = o.y + y;
            if (wx < 24 || wy < 24 || wx > world.w - 24 || wy > world.h - 24)
                return true;
            for (const dx of [-28, 0, 28])
                for (const dy of [-28, 0, 28]) {
                    const own = W.terrainAt(terrain, wx + dx, wy + dy);
                    if (own >= 0 || own === W.DC_CELL)
                        return true;
                }
            return false;
        });
    }
    /** They are where they were left; the next step catches up with what has passed since. */
    function wildLoad(text) { const tick = Math.floor(now() / STEP_MS); wildTick = tick - Math.round(wild.load(text, tick * STEP_MS) / STEP); }
    const STEP_MS = STEP * 1000;
    const skies = Object.fromEntries(kinds.map((k) => [k, { ...newMix(), [k]: 1 }]));
    function wildStep(nowMs) {
        if (!wild)
            return;
        // what was done just now may be missing in the world that comes in
        let again = -1;
        if (wildNext !== null) {
            again = wildTick;
            wildLoad(wildNext);
            wildNext = null;
            for (const a of wildActs)
                if (a.act.name && a.tick < wildTick && a.tick > wildTick - 12)
                    wildDo(a.act);
            const h = drag?.wild;
            if (h?.p !== undefined && drag.moved)
                h.told = 0;
        }
        const tick = Math.floor(nowMs / STEP_MS);
        wildPart = nowMs / STEP_MS - tick;
        if (tick - wildTick > 600 / STEP)
            wildTick = tick - 600 / STEP;
        for (; wildTick < tick; wildTick++) {
            if (wildTick <= again)
                for (const a of wildActs)
                    if (a.tick === wildTick)
                        wildDo(a.act);
            wild.step(STEP, skies[weatherAt(choices.weather, wildTick * STEP_MS)]);
        }
        if (wildActs.length && wildActs[0].tick < tick - 80)
            wildActs = wildActs.filter((a) => a.tick >= tick - 80);
        const h = drag?.wild;
        if (h?.p !== undefined && drag.moved && nowMs - (h.told || 0) > 1000) {
            const p = wild.people.find((o) => o.id === h.p);
            if (p) {
                h.told = nowMs;
                wildAct({ hold: p.id, x: p.x, y: p.y });
            }
        }
        if (shared?.due(nowMs))
            shared.tell(wild.save(wildTick * STEP_MS), nowMs);
        if (nowMs - wildSaved > 15000)
            wildSave(nowMs);
    }
    function wildSave(nowMs) { if (!wild)
        return; wildSaved = nowMs; try {
        localStorage.setItem(WILD_KEY, wild.save(wildTick * STEP_MS));
    }
    catch { /* private mode, or full */ } }
    function wildDo(act) {
        if (!wild || (act.name && !wild.once(act.name)))
            return false;
        if ('tool' in act)
            return tools.includes(act.tool) && wild.use(act.tool, act.x, act.y);
        const id = 'poke' in act ? act.poke : 'hold' in act ? act.hold : act.drop, p = wild.people.find((o) => o.id === id);
        if (!p)
            return false;
        if ('poke' in act)
            wild.poke(p);
        else if ('hold' in act) {
            wild.hold(p);
            if (Number.isFinite(act.x) && Number.isFinite(act.y)) {
                p.x = p.ox = act.x;
                p.y = p.oy = act.y;
            }
        }
        else if (p.held)
            wild.release(p);
        return true;
    }
    /** Something is done to them, here (`own`) or on another device. It is done again if an older world comes in. */
    function wildAct(act, own = true) {
        if (!wild)
            return;
        if ('x' in act) {
            act.x = Math.round(act.x);
            act.y = Math.round(act.y);
        }
        if (own)
            shared?.act(act); // it gets its name there
        if (wildDo(act))
            wildActs.push({ tick: wildTick, act });
    }
    function endWild() { wildSave(now()); setTool(null); wild = null; wildArt = null; wildNext = null; wildActs = []; }
    function setWild(on) {
        if (!on && wild) {
            if (shared?.live)
                shared.tell(wild.save(wildTick * STEP_MS), now());
            endWild();
        }
        choices.wild = on;
        changed();
        if (on)
            void shared?.start(); // the world as the server has it
    }
    const godBar = document.createElement('div');
    function setTool(to) {
        if (to && moving)
            setMoving(false);
        tool = to;
        godBar.hidden = !to;
        godBar.innerHTML = to ? `<b>${esc(T.map.playing)}</b>${tools.map((v) => `<button type="button" data-tool="${v}" aria-pressed="${v === to}" title="${esc(T.map.toolTips[v])}">${esc(T.map.tools[v])}</button>`).join('')}<button type="button" data-tool="">${esc(T.map.done)}</button><span>${esc(T.map.toolTips[to])}</span>` : '';
    }
    const personNear = (p, touch) => { const w = toWild(p); return w && wild ? wild.personAt(w.x, w.y, Math.max(9, ((touch ? 22 : 10) * dpr()) / (view.width / cam.w))) : undefined; };
    const craftNear = (p, touch) => { const w = toWild(p); return w && wild ? wild.fleets.craftAt(w.x, w.y, Math.max(13, ((touch ? 22 : 12) * dpr()) / (view.width / cam.w))) : undefined; };
    /** A village, one of its people, or a boat, in words. */
    function wildText(id) {
        if (id.startsWith('c:')) {
            const c = wild?.fleets.crafts.find((o) => o.id === +id.slice(2)), from = c && wild.tribeOf(c.tribe), to = c && wild.tribeOf(c.to), M0 = T.map;
            if (!c || !from)
                return '';
            const what = c.leg === 'back' ? M0.cargo.back : c.war ? M0.cargo.war : c.load ? M0.cargo[c.load] : M0.cargo.out;
            return `${from.name}, ${M0.crafts[c.stage]} — ${what.replace('{}', to?.name || '?')}`;
        }
        const [kind, n] = id.split(':'), p = kind === 'p' ? wild?.people.find((o) => o.id === +n) : null, t = wild?.tribeOf(p ? p.tribe : +n);
        if (!wild || !t)
            return '';
        const c = wild.count(t.id);
        if (p)
            return `${t.name} — ${!wild.tile[wild.at(p.x, p.y)] ? T.map.jobs.sail : T.map.jobs[p.job || 'wander']}`;
        return `${t.name} — ` + T.map.village.replace(/\{(\w+)\}/g, (_, k) => String({ people: c.people, houses: c.houses, fields: c.fields, food: Math.floor(t.food), wood: Math.floor(t.wood), gold: Math.floor(t.gold), stage: T.map.stages[t.stage] }[k]))
            + [[T.map.war, wild.fleets.enemies(t.id)], [T.map.friend, wild.fleets.ties.filter((k) => k.like >= 50 && !k.war && (k.a === t.id || k.b === t.id)).map((k) => (k.a === t.id ? k.b : k.a))]]
                .filter(([, ids]) => ids.length).map(([text, ids]) => ' · ' + text.replace('{}', ids.map((i) => wild.tribeOf(i)?.name).filter(Boolean).join(', '))).join('');
    }
    /** Their names, over the villages. */
    function wildNames(c, k, D) {
        const o = wildO();
        if (!wild || !o)
            return;
        const fs = Math.round(Math.max(9 * D, Math.min(13 * D, 16 * k)));
        c.font = font(fs, 700);
        c.textAlign = 'center';
        c.lineJoin = 'round';
        c.lineWidth = fs * 0.28;
        for (const t of wild.tribes) {
            const n = wild.count(t.id), h = wild.mid(t.home);
            if (!n.land || !n.people)
                continue;
            const p = S(o.x + h.x, o.y + h.y - 30, k);
            if (p.x < 0 || p.y < 0 || p.x > view.width || p.y > view.height)
                continue;
            const text = `${wild.fleets.enemies(t.id).length ? '⚔ ' : ''}${t.name} · ${n.people}`;
            c.strokeStyle = 'rgba(8,14,30,.85)';
            c.strokeText(text, p.x, p.y);
            c.fillStyle = TRIBES[t.id - 1];
            c.fillText(text, p.x, p.y);
        }
    }
    // ---------------------------------------------------------- weather and light
    const sky0 = newMix(); // how much there is of each kind of weather
    let skyAt = 0;
    function weatherStep(nowMs) {
        if (!env.islands)
            return;
        blend(sky0, weatherAt(choices.weather, nowMs), Math.max(0, nowMs - skyAt) / 1000, !skyAt);
        skyAt = nowMs;
    }
    let shader = null; // made when somebody wants it
    // ---------------------------------------------------------- the map menu: weather, colours, places, hidden islands
    let moving = false;
    const menu = document.createElement('div'), menuButton = document.createElement('button'), wildButton = document.createElement('button'), moveBar = document.createElement('div');
    const option = (v, label, now) => `<option value="${v}"${v === now ? ' selected' : ''}>${esc(label)}</option>`;
    /** Sessions whose island is hidden and would be on the map. */
    const hiddenNow = () => { const st = getState(); return W.onMap(st, now(), { kept: choices.kept }).filter((s) => choices.hidden.has(s.id)); };
    let menuSig = '';
    const wildLit = () => wildButton.setAttribute('aria-pressed', String(choices.wild));
    function renderMenu() {
        if (!env.islands)
            return;
        wildLit();
        const gone = hiddenNow(), M0 = T.map;
        menuButton.dataset.n = gone.length ? String(gone.length) : '';
        if (menu.hidden) {
            menuSig = '';
            return;
        }
        const sky = weatherAt(choices.weather, now()), auto = choices.weather === 'random' || choices.weather === 'cycle';
        const boards = [...countries.values()].filter((K) => !!(K.node && K.wc)), colours = (now) => Object.keys(skins).map((v) => option(v, M0.skins[v], now)).join('');
        const html = `<div class="row"><b>${esc(M0.title)}</b><button type="button" class="x-close" data-do="close" aria-label="${esc(M0.close)}">✕</button></div>
      <label>${esc(M0.weather)}<select data-pick="weather">${modes.map((v) => option(v, M0.kinds[v], choices.weather)).join('')}</select></label>
      ${auto ? `<div class="sub">${esc(M0.now)}: ${esc(M0.kinds[sky])}</div>` : ''}
      <label>${esc(M0.shader)}<select data-pick="light"${shader && !shader.works ? ' disabled' : ''}>${lights.map((v) => option(v, M0.lights[v], choices.light)).join('')}</select></label>
      ${shader && !shader.works ? `<div class="sub">${esc(M0.noShader)}</div>` : ''}
      <label>${esc(M0.wild)}<select data-pick="wild">${option('on', M0.wildOn, choices.wild ? 'on' : 'off')}${option('off', M0.wildOff, choices.wild ? 'on' : 'off')}</select></label>
      ${choices.wild ? `<div class="btns"><button type="button" data-do="play">${esc(M0.play)}</button></div>` : ''}
      <div class="row head"><b>${esc(M0.skin)}</b></div>
      <label>${esc(M0.skinAll)}<select data-pick="skin">${option('', M0.skinAuto, choices.skin)}${colours(choices.skin)}</select></label>
      ${boards.map((K) => { const own = choices.ownSkin(K.sid, foldKey(K)); return `<label><span>${esc(K.wc.name)}</span><select data-skin-of="${esc(K.sid)}">${option('', M0.skinOwn, own)}${colours(own)}</select></label>`; }).join('')}
      <div class="btns"><button type="button" data-do="move">${esc(M0.move)}</button><button type="button" data-do="arrange"${choices.placed ? '' : ' disabled'}>${esc(M0.arrange)}</button></div>
      ${env.onTest ? `<div class="row head"><b>${esc(M0.test.name)}</b><button type="button" data-do="test" aria-pressed="${!!env.testOn?.()}">${esc(env.testOn?.() ? M0.test.close : M0.show)}</button></div><div class="sub">${esc(M0.test.about)}</div>` : ''}
      <div class="row head"><b>${esc(M0.hidden)}${gone.length ? ` (${gone.length})` : ''}</b>${gone.length > 1 ? `<button type="button" data-do="all">${esc(M0.showAll)}</button>` : ''}</div>
      ${gone.map((s) => `<div class="row"><span>${esc(s.country?.name || s.label || s.id.slice(0, 8))}</span><button type="button" data-show="${esc(s.id)}">${esc(M0.show)}</button></div>`).join('') || `<div class="sub">${esc(M0.none)}</div>`}`;
        if (html !== menuSig) {
            menu.innerHTML = html;
            menuSig = html;
        }
    }
    function openMenu(open) { menu.hidden = !open; menuButton.setAttribute('aria-expanded', String(open)); renderMenu(); }
    /** Something on the map was chosen: lay it out again. `skins` = the boards only need new paint. */
    function changed(paint = false) {
        if (paint) {
            for (const K of countries.values())
                if (K.node) {
                    K.staticLayer = null;
                    K.sleepLayer = null;
                }
            mini = null;
        }
        else {
            worldSig = null;
            refreshWorld(now(), true);
        }
        renderCard();
        renderMenu();
    }
    function hide(sid, yes) {
        choices.hide(sid, yes);
        if (yes && selected && sidOf(selected) === sid)
            selected = null;
        changed();
    }
    function setMoving(on) {
        if (on === moving)
            return;
        moving = on;
        moveBar.hidden = !on;
        if (on)
            setTool(null);
        if (on) {
            select(null);
            openMenu(false);
            overview();
            mode = 'manual';
        }
        else {
            endDrag();
            mode = 'auto';
        }
    }
    if (env.islands) {
        menuButton.type = 'button';
        menuButton.id = 'map-button';
        menuButton.title = T.map.title;
        menuButton.setAttribute('aria-label', T.map.title);
        menuButton.setAttribute('aria-expanded', 'false');
        menuButton.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 17c1.5 1.4 3 1.4 4.5 0s3-1.4 4.5 0 3 1.4 4.5 0 3-1.4 4.5 0"/><path d="M5 14c1.6-3.6 4-5 7-5s5.4 1.4 7 5"/><path d="M12 9V4l5 1.7-5 1.8"/></svg>';
        menuButton.addEventListener('click', () => openMenu(!!menu.hidden));
        wildButton.type = 'button';
        wildButton.id = 'wild-button';
        wildButton.title = T.map.wild;
        wildButton.setAttribute('aria-label', T.map.wild);
        wildButton.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="7" r="2.5"/><path d="M8 10v6M4.5 12h7M8 16l-2.5 4.5M8 16l2.5 4.5"/><circle cx="17.5" cy="11" r="2"/><path d="M17.5 13.5v4M15 15h5M17.5 17.5l-1.8 3M17.5 17.5l1.8 3"/><path class="off" d="M3 21 21 3"/></svg>';
        wildButton.addEventListener('click', () => setWild(!choices.wild));
        wildLit();
        bar.append(wildButton, menuButton);
        menu.id = 'map-menu';
        menu.hidden = true;
        moveBar.className = 'move-bar';
        moveBar.hidden = true;
        moveBar.innerHTML = `<span>${esc(T.map.moving)}</span><button type="button">${esc(T.map.done)}</button>`;
        moveBar.addEventListener('click', (e) => { if (e.target.closest('button'))
            setMoving(false); });
        godBar.className = 'move-bar god-bar';
        godBar.hidden = true;
        godBar.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b)
            setTool((b.dataset.tool || null)); });
        window.addEventListener('pagehide', () => wildSave(now()));
        wrap.append(menu, moveBar, godBar);
        menu.addEventListener('change', (e) => {
            const el = e.target;
            if (el.dataset.pick === 'weather') {
                choices.weather = el.value;
                renderMenu();
            }
            if (el.dataset.pick === 'wild')
                setWild(el.value === 'on');
            if (el.dataset.pick === 'light')
                choices.light = el.value;
            if (el.dataset.pick === 'skin') {
                choices.setAll(el.value);
                changed(true);
            }
            if (el.dataset.skinOf)
                changeSkin(el.dataset.skinOf, el.value);
        });
        menu.addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b)
                return;
            if (b.dataset.show)
                hide(b.dataset.show, false);
            if (b.dataset.do === 'close')
                openMenu(false);
            if (b.dataset.do === 'all') {
                for (const s of hiddenNow())
                    choices.hide(s.id, false);
                changed();
            }
            if (b.dataset.do === 'test') {
                openMenu(false);
                setTool(null);
                env.onTest?.();
            }
            if (b.dataset.do === 'move')
                setMoving(true);
            if (b.dataset.do === 'play') {
                openMenu(false);
                select(null);
                setTool('hand');
            }
            if (b.dataset.do === 'arrange') {
                choices.unplace();
                changed();
                overview();
            }
        });
    }
    bar.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b)
            return;
        if (b.dataset.act === 'overview')
            overview();
        else if (b.dataset.act === 'in' || b.dataset.act === 'out')
            zoomBy(b.dataset.act === 'in' ? 1.4 : 1 / 1.4);
    });
    card.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b)
            return;
        cardHeld = false; // the click has landed: the card may change now
        if (b.dataset.skin !== undefined && selected?.sid)
            changeSkin(selected.sid, b.dataset.skin);
        if (b.dataset.style && selected?.sid)
            changeStyle(selected.sid, b.dataset.style);
        if (b.dataset.aid && selected?.sid) {
            const sid = selected.sid;
            select({ kind: 'house', sid, id: b.dataset.aid });
            openThoughts(sid, b.dataset.aid);
        }
        const K = selected && countries.get(sidOf(selected));
        if (K && b.dataset.act === 'hide') {
            hide(K.sid, true);
            return;
        }
        if (K && b.dataset.act === 'keep') {
            const key = foldKey(K);
            choices.keep(key, choices.kept.has(key) ? null : { sid: K.sid, name: K.wc.name });
            changed();
        }
        if (b.dataset.act === 'close')
            select(null);
        if (b.dataset.act === 'follow')
            toggleFollow();
        if (b.dataset.act === 'fly' && selected && selected.sid)
            flyTo(selected.sid);
        if (b.dataset.act === 'thoughts' || b.dataset.act === 'calls') {
            const t = selectedAgent();
            if (t)
                openThoughts(t.sid, t.aid, b.dataset.act === 'calls');
        }
    });
    const panel = runPanel(wrap, bar, T.runs, now, (sid, aid) => {
        select({ kind: 'house', sid, id: aid });
        card.querySelector('button')?.focus();
    });
    let runHits = [];
    // ---------------------------------------------------------- countries
    function createCountry(sid) {
        return {
            sid, wc: null, city: null, geoSig: '', memSig: '', staticLayer: null, sleepLayer: null, qOf: new Map(),
            actors: new Map(), spots: new Map(), spawnQueue: [], lastSpawn: -1e9, results: {},
            frameInfo: { n: {}, mail: null, summon: false, recycle: false }, fx: new A.Particles(),
            amb: null, ambAt: -1e9, sleeping: false, acc: 0, twinkles: [],
        };
    }
    const geoOf = (c) => C.citySignature(c.quarters) + '#' + C.repoDistricts(c.repos).map((r) => r.key + '=' + r.name + '·' + r.branch).join(',') + (c.yard ? '#yard' : '');
    function adoptCity(K, city, members) {
        K.city = city;
        K.memSig = members;
        // the core never moves; only walks that now cut through a new house / district are re-routed
        for (const a of K.actors.values())
            if (a.path.length && !C.pathClear(city.grid, a, a.path))
                a.path = walkTo(K, a, a.path[a.path.length - 1]);
        K.qOf = new Map();
        for (const q of city.quarters)
            for (const st of q.streets)
                for (const h of st.houses)
                    K.qOf.set(h.aid, { q, s: st });
    }
    /** Countries from the state (throttled): rebuild the world when a layout / repo list changes. */
    /** Cheap fingerprint of what the layout depends on (agents, repos, background jobs, activity per session). */
    function fingerprint(st) {
        let f = '';
        for (const s of Object.values((st && st.sessions) || {}))
            f += s.id + ':' + Number(s.hasActivity) + ':' + Object.keys(s.agents || {}).length + ':' + Object.keys(s.repos || {}).length + ':' + (s.lastAt || 0) + ':' + (s.ended ? 1 : 0) + ':' + (s.background || []).map((j) => j.state[0] + (j.n ?? j.pct ?? '')) + '|';
        return f;
    }
    /** The map on its way to a new layout: from when, the coast as it was, and the lines that were there. */
    let shifting = null;
    /** Everybody at the place where they belong: what is worked out from the map must not see them on their way. */
    function settle() { for (const K of countries.values())
        if (K.way && K.wc) {
            K.wc.x = K.way.x;
            K.wc.y = K.way.y;
        } }
    function glide(nowP) {
        if (!shifting)
            return;
        const e = eased(nowP - shifting.at), at = mode === 'auto' && cam && (countries.get(flySid || '') || (countries.size === 1 && [...countries.values()][0]) || null), seenAt = at && at.seen;
        for (const K of countries.values())
            if (K.way && K.wc) {
                K.wc.x = Math.round(K.way.x + K.way.dx * (1 - e));
                K.wc.y = Math.round(K.way.y + K.way.dy * (1 - e));
                if (e >= 1)
                    K.way = undefined;
            }
        // the island that is looked at stays where it is in the picture, and the others move
        if (at && at.wc && seenAt)
            cam = { ...cam, x: cam.x + at.wc.x - seenAt.x, y: cam.y + at.wc.y - seenAt.y };
        for (const K of countries.values())
            if (K.wc)
                K.seen = { x: K.wc.x, y: K.wc.y };
        const lines = shifting.lines, bend = (key, goal) => { const was = lines.get(key); return was && e < 1 ? { ...goal, ...N.measured(linesBetween(was, goal.pts, e)) } : goal; };
        for (const l of links)
            l.path = bend('l' + l.sid, l.goal);
        for (const l of tethers)
            l.path = bend('t' + l.from + ' ' + l.to, l.goal);
        if (e >= 1)
            shifting = null;
    }
    /** How large a board is at this moment, while it gets another size. */
    function sizeNow(K) {
        if (!K.resize || !K.node)
            return null;
        const e = eased(performance.now() - K.resize.at);
        if (e >= 1) {
            K.resize = undefined;
            return null;
        }
        return sizeAt(K.resize.from, { base: K.node.baseHeight, all: K.node.height }, e);
    }
    /** The board of a node with the lower edge where it is seen now. */
    const boardOf = (K) => { const size = sizeNow(K); return size ? { ...K.node, baseHeight: Math.round(size.base / 4) * 4 } : K.node; };
    let nextRemoval = Infinity;
    function refreshWorld(nowMs, force = false) {
        force ||= nowMs >= nextRemoval;
        const st = getState();
        const fp = fingerprint(st);
        if (!force && fp === stateSig && nowMs - listAt < LIST_MS * 4 && nowMs >= listAt)
            return;
        if (!force && fp !== stateSig && nowMs - listAt < 50 && nowMs >= listAt)
            return; // a burst of events: at most 20 rebuild checks a second
        listAt = nowMs;
        stateSig = fp;
        const list = W.countries(st, nowMs, choices);
        let resized = false;
        nextRemoval = Infinity;
        for (const c of list) {
            let K = countries.get(c.sid);
            if (!K) {
                K = createCountry(c.sid);
                countries.set(c.sid, K);
            }
            const node = env.islands && (c.sid === TEST_SID ? overrides.get(c.sid) !== 'city' : N.islandStyle(c.sid, policy, overrides.get(c.sid)) === 'node');
            if (!!node !== !!K.node) {
                K.node = node ? N.newBoard() : undefined;
                // A phone is short of memory: the pictures of the other style go now, not when somebody cleans up.
                for (const cv of new Set([K.staticLayer, K.sleepLayer, K.hourLayer?.cv]))
                    if (cv)
                        cv.width = cv.height = 0;
                K.staticLayer = null;
                K.sleepLayer = null;
                K.hourLayer = undefined;
                K.relief = undefined;
                mini = null;
                K.actors.clear();
                K.spots.clear();
                K.spawnQueue = [];
                K.synced = false;
                K.frameInfo = { n: {}, mail: null, summon: false, recycle: false };
                for (let i = messengers.length - 1; i >= 0; i--) {
                    const m = messengers[i];
                    if (m.from.sid === c.sid || m.to.sid === c.sid)
                        messengers.splice(i, 1);
                }
            }
            if (K.node) {
                const prev = K.node.signature, old = K.staticLayer && { cv: layerOf(K), base: K.node.baseHeight, all: K.node.height, w: K.node.width }, from = sizeNow(K) || (old && { base: old.base, all: old.all });
                N.populate(K.node, st.sessions[c.sid], nowMs, c.runs?.visible, getState().links);
                if (!c.sleeping)
                    for (const m of K.node.said)
                        env.onTalk?.(c.sid, m.strokes, m.at - nowMs);
                if (K.node.sent && !c.sleeping)
                    env.onSent?.(c.sid, N.FLASHES, K.node.sent === 'failed');
                K.node.names = getNames(c.sid);
                nextRemoval = Math.min(nextRemoval, K.node.next);
                if (prev !== K.node.signature) {
                    K.staticLayer = null;
                    K.sleepLayer = null;
                    mini = null;
                }
                if (old && from && prev && !reduced.matches && (old.base !== K.node.baseHeight || old.all !== K.node.height)) {
                    K.resize = { old, from, at: performance.now() };
                    resized = true;
                }
            }
        }
        const sig = list.map(c => {
            const node = countries.get(c.sid).node;
            return node ? c.sid + '#node:' + node.width + '/' + node.height : W.worldSignature([c]);
        }).join('||');
        const sids = list.map(c => c.sid).join(), before = worldSig;
        if (sig === worldSig)
            settle();
        else {
            // Where everything was until now. Whoever put an island elsewhere has moved it already.
            const seen = reduced.matches || !worldSig || !(resized || sids !== worldSids) ? null
                : { places: new Map(world.countries.map(c => [c.sid, { x: c.x, y: c.y }])), sea: terrainLayer && { cv: terrainLayer, w: terrain.cols * terrain.cell, h: terrain.rows * terrain.cell },
                    lines: new Map([...links.map(l => ['l' + l.sid, l.path.pts]), ...tethers.map(l => ['t' + l.from + ' ' + l.to, l.path.pts])]) };
            worldSids = sids;
            settle();
            shifting = null;
            const was = world.dc?.core, placeOf = choices.placer(list);
            const margin = env.islands && choices.wild ? WILD_SEA : 0;
            world = W.buildWorld(list, { margin, place: c => placeOf(c.sid, c.key), build: c => {
                    const board = countries.get(c.sid).node;
                    return board ? N.parcel(board, c.sid) : C.buildCity(c.quarters, { repos: c.repos, seed: c.key || c.sid, yard: c.yard });
                } });
            worldSig = sig;
            mini = null;
            // the map is measured from its corner, and that moves when the map grows: what is in the picture stays there
            if (was && world.dc)
                shift(world.dc.core.x - was.x, world.dc.core.y - was.y);
            // the open sea around it does not make the coasts coarser
            terrain = W.buildTerrain(world, { maxCells: W.TERRAIN_CELLS_MAX * (world.w * world.h) / Math.max(1, (world.w - 2 * margin) * (world.h - 2 * margin)) });
            terrainLayer = null;
            wildCover();
            for (const c of world.countries) {
                const K = countries.get(c.sid);
                const g = K.node ? 'node:' + K.node.width + '/' + K.node.height : geoOf(c);
                if (g !== K.geoSig) {
                    K.geoSig = g;
                    K.staticLayer = null;
                    K.sleepLayer = null;
                }
                K.wc = c;
                adoptCity(K, c.city, C.cityMembers(c.quarters));
            }
            world.countries.forEach((c, i) => { const K = countries.get(c.sid); if (K && !K.node)
                K.coast = coastOf(c, i); });
            dcB = W.dcBoard(world);
            links = W.dcLinks(world, dcB, (index, to) => {
                const wc = world.countries[index], K = countries.get(wc.sid);
                if (!K.node)
                    return;
                const socket = N.socket(wc, to);
                if (socket.x !== K.node.socket.x || socket.y !== K.node.socket.y) {
                    K.staticLayer = null;
                    K.sleepLayer = null;
                }
                K.node.socket = socket;
                return N.nodeOutlet(wc, socket);
            }).map(l => { const path = N.linePath(countries.get(l.sid)?.node?.socket ?? null, l); return { ...l, path, goal: path }; });
            boardListAt = -1e9;
            for (const K of countries.values())
                K.way = undefined;
            if (seen) {
                const sx = was && world.dc ? world.dc.core.x - was.x : 0, sy = was && world.dc ? world.dc.core.y - was.y : 0;
                for (const c of world.countries) {
                    const from = seen.places.get(c.sid), K = countries.get(c.sid);
                    if (from)
                        K.way = { x: c.x, y: c.y, dx: from.x + sx - c.x, dy: from.y + sy - c.y };
                    K.seen = from && { x: from.x + sx, y: from.y + sy };
                }
                shifting = { at: performance.now(), sea: seen.sea && { ...seen.sea, x: sx, y: sy }, lines: new Map([...seen.lines].map(([key, pts]) => [key, pts.map(p => ({ x: p.x + sx, y: p.y + sy }))])) };
            }
        }
        if (sig === before) {
            list.forEach((c) => {
                const wc = world.bySid[c.sid];
                const K = countries.get(c.sid);
                if (!wc || !K)
                    return;
                Object.assign(wc, { name: c.name, color: c.color, flag: c.flag, sleeping: c.sleeping, homeRepo: c.homeRepo, repos: c.repos, quarters: c.quarters, runs: c.runs });
                if (K.node)
                    return;
                const m = C.cityMembers(c.quarters);
                if (m !== K.memSig) {
                    const city = C.buildCity(c.quarters, { repos: c.repos, seed: c.key || c.sid, yard: c.yard });
                    wc.city = city;
                    adoptCity(K, city, m);
                }
            });
        }
        const all = getState().sessions, pairs = list.flatMap((c) => { const by = all[c.sid]?.country?.by; return by && world.bySid[by] && world.bySid[c.sid] ? [{ from: by, to: c.sid }] : []; });
        const tied = JSON.stringify([worldSig, world.w, world.h, pairs.map((p) => [p, world.bySid[p.from], world.bySid[p.to]].map((c) => 'x' in c ? [c.x, c.y] : c))]);
        if (tied !== tetherSig) {
            tetherSig = tied;
            mini = null;
            const land = (c) => ({ x: c.x + c.city.land.x, y: c.y + c.city.land.y, w: c.city.land.w, h: c.city.land.h });
            /** Between two computer nodes it is a cable from chip to chip. Every one of a node has its own socket. */
            const cable = (from, to) => {
                if (!countries.get(from)?.node || !countries.get(to)?.node)
                    return null;
                const lane = pairs.filter((p) => p.from === from).findIndex((p) => p.to === to) + (pairs.some((p) => p.to === from) ? 1 : 0);
                const others = world.countries.filter((c) => c.sid !== from && c.sid !== to).map(land);
                const end = (sid, n) => { const c = world.bySid[sid], p = N.chipSocket(n); return { land: land(c), plug: { x: c.x + p.x, y: c.y + p.y } }; };
                return { from, to, cable: true, path: N.measured(W.cableRoute(end(from, lane), end(to, 0), world.dc ? [...others, world.dc.land] : others, world, lane)) };
            };
            tethers = pairs.map(({ from, to }) => {
                const others = world.countries.filter((c) => c.sid !== from && c.sid !== to).map(land);
                const line = cable(from, to) || { from, to, path: N.measured(W.tether(land(world.bySid[from]), land(world.bySid[to]), world.dc ? [...others, world.dc.land] : others, world)) };
                return { ...line, goal: line.path };
            });
        }
        panel.update(list.flatMap(c => [false, true].flatMap(recent => (c.runs?.[recent ? 'recent' : 'visible'] || []).map(run => ({ sid: c.sid, country: c.name, run, recent })))));
        const alive = new Set(list.map((c) => c.sid));
        for (const [sid, K] of countries) {
            if (alive.has(sid)) {
                K.sleeping = !!(world.bySid[sid] && world.bySid[sid].sleeping);
                continue;
            }
            countries.delete(sid);
            if (followKey && followKey.startsWith(sid + '/')) {
                followKey = null;
                if (mode === 'follow')
                    mode = 'auto';
            }
            if (flySid === sid)
                flySid = null;
            if (focusSid === sid)
                focusSid = null;
            if (selected && (selected.sid === sid || (selected.kind === 'agent' && selected.id.startsWith(sid + '/')))) {
                selected = null;
                card.hidden = true;
            }
        }
    }
    function shift(dx, dy) {
        if (!dx && !dy)
            return;
        const by = (p) => ({ ...p, x: p.x + dx, y: p.y + dy });
        if (cam)
            cam = by(cam);
        if (drag?.cam0)
            drag.cam0 = by(drag.cam0);
        if (drag?.island) {
            drag.island.at &&= by(drag.island.at);
            drag.island.spot &&= by(drag.island.spot);
        }
        if (pinch)
            pinch.cam0 = by(pinch.cam0);
        for (const m of messengers) {
            m.pts = m.pts.map(by);
            if (m.ctl)
                m.ctl = by(m.ctl);
        }
    }
    /** How far the pier and the river mouths reach to the sea (world map terrain, walked in 4 px steps). */
    function coastOf(c, idx) {
        const city = c.city, L = city.land;
        const walk = (x, y, dx, dy) => { let d = 0; while (d < 200 && W.terrainAt(terrain, c.x + x + dx * d, c.y + y + dy * d) === idx)
            d += 4; return d; };
        const rv = city.river;
        return {
            pier: Math.max(16, walk(city.harbour.x, L.y + L.h + 6, 0, 1) + 6),
            south: rv ? walk(rv.mouthS.x, city.h, 0, 1) + 8 : 0,
            west: rv ? walk(0, rv.mouthW.y, -1, 0) + 8 : 0,
        };
    }
    // ---------------------------------------------------------- one country's crowd
    function updateShown(act) {
        const want = effectiveStation(act.agent);
        if (want !== act.shown && now() - act.shownAt >= MIN_DWELL) {
            act.shown = want;
            act.shownAt = now();
        }
    }
    function newActor(key, ag, head, p) {
        const lk = head ? { ...looks('head'), coat: A.PAL.coat, hair: '#d8d8e0', skin: A.SKINS[1] } : looks(key);
        const lane = head ? 0 : ((A.hash(key) % 5) - 2) * 2; // own side of the road: a crowd does not walk in single file
        return { key, aid: ag.id, head, lane, x: p.x, y: p.y, path: [], agent: ag, shown: effectiveStation(ag), shownAt: now(), mode: 'live', alpha: 1, ...lk, phase: lk.phase, destKey: null, dest: null, spot: null };
    }
    function releaseSpot(K, a) {
        if (!a.spot)
            return;
        const m = K.spots.get(a.spot.d);
        if (m && m.get(a.spot.i) === a.key)
            m.delete(a.spot.i);
        a.spot = null;
    }
    function claimSpot(K, a, d) {
        if (a.spot && a.spot.d === d)
            return a.spot.i;
        releaseSpot(K, a);
        if (!K.spots.has(d))
            K.spots.set(d, new Map());
        const m = K.spots.get(d);
        let i = 0;
        while (m.has(i))
            i++;
        m.set(i, a.key);
        a.spot = { d, i };
        return i;
    }
    const spotCols = (b) => Math.max(1, Math.floor((b.w - 12) / C.SPOT_DX));
    const heraldSpot = (city) => { const g = city.byId.gate; return { x: g.body.x + g.body.w - 14, y: g.y + g.h - C.YARD + 10 }; };
    const wellSpot = (city) => { const w = CA.citadelWell(city.byId.citadel); return { x: w.x + 16, y: w.y + 4 }; };
    const restSpot = (K, ag) => {
        const city = K.city;
        if (ag.kind === 'head')
            return { x: city.byId.citadel.door.x, y: city.byId.citadel.door.y + 8 };
        const h = city.houses[ag.id];
        return h ? { ...h.door } : { ...city.portal };
    };
    function destFor(K, a, s, mail, talk) {
        const city = K.city;
        const st = a.shown;
        if (a.head) {
            if (mail && st !== 'waiting')
                return { key: 'mail', ...heraldSpot(city), face: 'back', mail: true };
            const partner = talk ? K.actors.get(`${s.id}/${talk.from === 'main' ? talk.to : talk.from}`) : null;
            if (partner && partner.mode === 'live' && !partner.path.length) {
                a.talkWith = partner.key;
                return { key: 'talk:' + partner.key, x: partner.x + 13, y: partner.y, face: 'front', talk: true };
            }
            a.talkWith = null;
            if (st === 'recycle') {
                releaseSpot(K, a);
                return { key: 'well', ...wellSpot(city), face: 'back' };
            }
        }
        // working in another repo: walk to that repo's district (the station glyph says what it does there)
        const repo = a.agent && a.agent.repo;
        if (repo && repo !== s.homeRepo && st !== 'waiting' && st !== 'coffee' && city.repoById && city.repoById[repo]) {
            const b = city.repoById[repo];
            const i = claimSpot(K, a, b.id);
            const p = C.spotAt(b, i);
            return { key: b.id + ':' + i, x: p.x, y: p.y, face: 'back', district: b.id, repo: true };
        }
        const d = C.districtFor(st, { head: a.head });
        if (d === null)
            return a.dest || null; // waiting: finish the walk, then stay
        if (d === 'home') {
            releaseSpot(K, a);
            const h = city.houses[a.aid];
            if (!h)
                return { key: 'guild', ...city.portal, face: 'front' };
            return { key: 'home', x: h.door.x, y: h.door.y, face: 'back', home: true };
        }
        const b = city.byId[d];
        if (a.head && d === 'citadel') {
            releaseSpot(K, a);
            return { key: 'citadel', x: b.door.x, y: b.door.y + 8, face: 'back' };
        }
        const i = claimSpot(K, a, d);
        const p = C.spotAt(b, i);
        return { key: d + ':' + i, x: p.x, y: p.y, face: d === 'tavern' ? 'front' : 'back', sit: d === 'tavern' && i < spotCols(b), district: d };
    }
    /** A sleeping country: everyone stays put at home (no pathing), done agents are not shown. */
    function syncSleeping(K, s) {
        const seen = new Set();
        for (const ag of Object.values(s.agents)) {
            if (ag.kind !== 'head' && ag.status === 'done')
                continue;
            const key = `${s.id}/${ag.id}`;
            seen.add(key);
            let act = K.actors.get(key);
            if (!act) {
                act = newActor(key, ag, ag.kind === 'head', restSpot(K, ag));
                K.actors.set(key, act);
            }
            act.agent = ag;
            act.path = [];
            act.walking = false;
            act.mode = 'live';
            act.shown = 'coffee';
            act.dest = null;
            act.destKey = 'sleep';
            act.talkWith = null;
            act.reading = false;
            releaseSpot(K, act);
        }
        for (const [k, a] of K.actors)
            if (!seen.has(k)) {
                releaseSpot(K, a);
                K.actors.delete(k);
            }
        K.spawnQueue = [];
        K.frameInfo = { n: {}, mail: null, summon: false, recycle: false };
        K.results = {};
    }
    function syncCountry(K, nowMs, nowP) {
        const s = getSession(K.sid);
        if (!s || !K.city)
            return;
        // (refreshWorld sets wc together with city)
        if (nowMs - K.ambAt > AMB_MS || nowMs < K.ambAt) {
            K.amb = ambience(s, nowMs);
            K.ambAt = nowMs;
        }
        if (K.node)
            return;
        callGolems(K, s, nowMs, nowP);
        if (K.sleeping) {
            syncSleeping(K, s);
            return;
        }
        const city = K.city;
        const talk = s.talk && nowMs - s.talk.at < TALK_MS ? s.talk : null;
        const mail = s.mail && nowMs - s.mail.at < MAIL_MS ? s.mail : null;
        const list = Object.values(s.agents).sort((a, b) => a.startedAt - b.startedAt);
        const seen = new Set();
        let head = null;
        for (const ag of list) {
            const key = `${s.id}/${ag.id}`;
            seen.add(key);
            let act = K.actors.get(key);
            if (ag.kind === 'head') {
                if (!act) {
                    act = newActor(key, ag, true, restSpot(K, ag));
                    K.actors.set(key, act);
                }
                if (act.destKey === 'sleep')
                    act.destKey = null; // woke up
                act.agent = ag;
                updateShown(act);
                head = act;
                continue;
            }
            if (ag.status === 'done') {
                if (act && act.mode !== 'leave' && act.mode !== 'gone')
                    leave(K, act, ag.endedAt && nowMs - ag.endedAt < 15000);
                if (act)
                    act.agent = ag;
                continue;
            }
            if (!act) {
                if (!K.spawnQueue.includes(key))
                    K.spawnQueue.push(key);
                continue;
            }
            if (act.destKey === 'sleep')
                act.destKey = null;
            act.agent = ag;
            updateShown(act);
        }
        // arrivals: fresh ones rise out of the magic circle one after another; old ones are just home
        const ring = () => K.circle ||= { from: nowP, until: 0, power: 0, turn: 0 };
        K.spawnQueue = K.spawnQueue.filter((k) => s.agents[k.slice(s.id.length + 1)] && !K.actors.has(k));
        while (K.spawnQueue.length) {
            const key = K.spawnQueue[0];
            const ag = s.agents[key.slice(s.id.length + 1)];
            const fresh = nowMs - ag.startedAt < FRESH_MS;
            if (fresh && nowP - K.lastSpawn < SPAWN_GAP_MS)
                break;
            K.spawnQueue.shift();
            const h = city.houses[ag.id];
            const act = newActor(key, ag, false, fresh ? placeInCircle(K, nowP) : h ? h.door : city.portal);
            if (fresh) {
                act.riseAt = K.lastSpawn = Math.max(nowP, ring().from + M.OPEN_MS);
                act.scroll = true;
                ring().until = act.riseAt + M.RISE_MS + M.STAND_MS;
            }
            K.actors.set(key, act);
        }
        // the circle also glimmers while someone stands there and calls
        if ([...K.actors.values()].some((a) => a.mode === 'live' && a.shown === 'summon'))
            ring().until = Math.max(ring().until, nowP + 300);
        if (K.circle && nowP >= K.circle.until + M.CLOSE_MS)
            K.circle = null;
        for (const [k, a] of K.actors)
            if (!seen.has(k)) {
                releaseSpot(K, a);
                K.actors.delete(k);
            }
        // destinations
        for (const a of K.actors.values()) {
            if (a.mode !== 'live')
                continue;
            const d = destFor(K, a, s, mail, talk);
            if (!d)
                continue;
            const moved = a.dest && d.key === a.destKey && Math.hypot(d.x - a.dest.x, d.y - a.dest.y) > 12;
            if (d.key !== a.destKey || moved) {
                a.path = walkTo(K, a, d);
                a.destKey = d.key;
                a.routedAt = nowP;
            }
            a.dest = d;
        }
        if (head) {
            head.reading = !!(mail && head.dest?.mail) && !head.path.length;
            if (head.reading)
                head.openedMail = mail.at;
        }
        // a call rings at the house where that work is done
        const calls = K.calls, rang = K.rang ||= {};
        K.calls = new Map(list.map((a) => [a.id, a.toolAt || 0]));
        if (calls)
            for (const a of list) {
                const old = calls.get(a.id);
                if (old === undefined || (a.toolAt || 0) <= old)
                    continue;
                const at = a.repo && a.repo !== s.homeRepo && city.repoById[a.repo] ? city.repoById[a.repo].id : C.districtFor(a.station, { head: a.kind === 'head' });
                if (at)
                    rang[at] = nowP;
            }
        if (mail && mail.at !== K.rangMail) {
            rang.gate = nowP;
            K.rangMail = mail.at;
        }
        // what the districts show
        const n = {};
        for (const a of K.actors.values())
            if (a.mode === 'live' && !a.path.length && a.dest && a.dest.district)
                n[a.dest.district] = (n[a.dest.district] || 0) + 1;
        if (head && !head.path.length && (head.destKey === 'citadel' || head.destKey === 'well'))
            n.citadel = (n.citadel || 0) + 1;
        if (mail)
            n.gate = 1;
        K.results = {};
        for (const a of K.actors.values()) {
            const r = a.agent && a.agent.result;
            if (r && nowMs - r.at < 3000 && (!K.results[r.station] || K.results[r.station].at < r.at))
                K.results[r.station] = r;
        }
        K.frameInfo = {
            n,
            mail: mail ? { age: nowMs - mail.at, source: mail.source, opened: head && head.openedMail === mail.at } : null,
            summon: !!K.circle,
            recycle: !!(head && head.shown === 'recycle'),
        };
        if (K.frameInfo.summon)
            n.guild ||= 1;
        if (syncPort(K, s, nowMs, nowP))
            n.skyport ||= 1;
        // what runs in the background is work of its house too, and its end rings there
        const ran = K.atWork;
        K.atWork = new Set();
        for (const j of s.background || []) {
            const at = houseOf(K, j);
            if (j.endedAt === null) {
                K.atWork.add(j.id);
                if (at)
                    n[at] = (n[at] || 0) + 1;
            }
            else if (at && ran?.has(j.id))
                rang[at] = nowP;
        }
    }
    /** Every background job has a golem that keeps its plate while others come and go. */
    function callGolems(K, s, nowMs, nowP) {
        if (!K.city?.yard) {
            K.seats = K.golems = undefined;
            return;
        }
        const first = !K.seats, { seats, more } = N.seat(K.seats || [], jobsFor(s, nowMs), nowMs, first), was = K.golems;
        K.seats = seats;
        K.moreJobs = more;
        K.golems = new Map();
        for (const j of seats)
            if (j) {
                const old = was?.get(j.id);
                K.golems.set(j.id, old?.state === j.state ? old : { from: old?.from ?? (nowMs - j.at < 20_000 ? nowP : -Infinity), state: j.state, over: old ? nowP : -Infinity });
            }
    }
    /** The plates of the yard, with the jobs that are at work there. */
    function plates(K) {
        const yard = K.city?.yard, seats = K.seats || [];
        if (!yard)
            return [];
        const n = G.slotsOf(seats.length);
        return Array.from({ length: n }, (_, i) => ({ job: seats[i] || null, box: G.slotBox(yard, i, n) }));
    }
    /** What is pushed or deployed: the pad charges until it is over, for a moment at least, then the beam goes up. Is it at work? */
    function syncPort(K, s, nowMs, nowP) {
        const list = shipments(s, nowMs), ended = list.filter((x) => x.end !== null), open = list.filter((x) => x.end === null);
        const port = K.port ||= { charge: null, shots: [], seen: new Set(ended.map((x) => x.id)) };
        if (open.length)
            port.charge ??= nowP - Math.max(0, nowMs - Math.min(...open.map((x) => x.at)));
        for (const { id, end, ok } of ended)
            if (!port.seen.has(id) && ok !== null && nowMs - end < SHIP_FRESH_MS) {
                port.charge ??= nowP;
                port.shots.push({ ok, at: Math.max(nowP, port.charge + M.CHARGE_MIN) });
            }
        port.seen = new Set(ended.map((x) => x.id));
        port.shots = port.shots.filter((x) => nowP - x.at < M.TRIP_MS);
        for (const x of port.shots)
            if (!x.gone && x.at <= nowP) {
                x.gone = true;
                port.charge = nowP;
            } // all of the light is let go
        if (!open.length && port.shots.every((x) => x.gone))
            port.charge = null;
        return port.charge !== null;
    }
    /** The magic circle lies in the yard of the guild hall. */
    const circleAt = (city) => ({ x: city.portal.x, y: city.portal.y + 8 });
    /** A place in it: those who come up at the same time do not stand in each other. */
    function placeInCircle(K, nowP) {
        const m = circleAt(K.city), busy = [...K.actors.values()].filter((a) => rising(a, nowP));
        const [x, y] = M.PLACES_IN_CIRCLE.find(([px, py]) => !busy.some((a) => Math.hypot(a.x - m.x - px, a.y - m.y - py) < 6)) || M.PLACES_IN_CIRCLE[busy.length % M.PLACES_IN_CIRCLE.length];
        return { x: m.x + x, y: m.y + y };
    }
    const rising = (a, nowP) => a.riseAt !== undefined && nowP < a.riseAt + M.RISE_MS + M.STAND_MS;
    /** The house where a background job runs. */
    const houseOf = (K, j) => { const id = C.districtFor(j.station); return id && K.city.byId[id] ? id : null; };
    /** The place of a background job on its island: its card, or the plate of its golem. */
    function jobBox(K, id) {
        if (K.node)
            return K.node.bay?.slots.find((p) => p.job?.id === id)?.box;
        return plates(K).find((p) => p.job?.id === id)?.box;
    }
    /** Background jobs that a herald board shows: what runs, and what has just ended. */
    const jobsNow = (sid) => jobsFor(getSession(sid), now()).filter((j) => j.endedAt === null || now() - j.endedAt < OVER_MS);
    const jobOf = (hit) => getSession(hit.sid)?.background?.find((j) => j.id === hit.id);
    const jobBy = (s, aid) => (aid === 'main' ? headName(s, T.island.main) : getNames(s?.id)[aid] || s?.agents[aid]?.label || T.researcher);
    /** A* path inside the country (its own grid, reused search buffers) with the agent's lane offset. */
    const walkTo = (K, a, to) => C.laneWaypoints(K.city.grid, a, C.findPath(K.city.grid, a, to), a.lane);
    function leave(K, act, walk) {
        releaseSpot(K, act);
        const p = K.city.portal;
        act.mode = 'leave';
        act.destKey = 'leave';
        act.dest = { key: 'leave', ...p, face: 'front' };
        if (walk)
            act.path = walkTo(K, act, p);
        else {
            act.path = [];
            act.x = p.x;
            act.y = p.y;
        }
    }
    function stepCountry(K, dt, nowP) {
        for (const a of K.actors.values()) {
            if (a.mode === 'gone') {
                if (nowP - a.flashAt > FLASH_MS) {
                    K.actors.delete(a.key);
                    if (followKey === a.key) {
                        followKey = null;
                        mode = 'auto';
                    }
                }
                continue;
            }
            if (K.sleeping || rising(a, nowP)) {
                a.walking = false;
                continue;
            }
            const speed = a.head ? SPEED.head : SPEED.sub;
            let left = speed * dt;
            const was = a.path.length > 0;
            while (a.path.length && left > 0) { // a big step (off-screen, 4 Hz) may pass several waypoints
                const p = a.path[0];
                const dx = p.x - a.x, dy = p.y - a.y, d = Math.hypot(dx, dy);
                if (d <= left) {
                    a.x = p.x;
                    a.y = p.y;
                    a.path.shift();
                    left -= d;
                }
                else {
                    a.x += (dx / d) * left;
                    a.y += (dy / d) * left;
                    left = 0;
                }
            }
            if (was) {
                a.walking = a.path.length > 0 || left === 0;
                a.phase += dt * 12;
            }
            if (!a.path.length) {
                a.walking = false;
                if (a.mode === 'leave') {
                    a.mode = 'gone';
                    a.flashAt = nowP;
                    for (let i = 0; i < 8; i++)
                        K.fx.spawn('steam', a.x, a.y - 10, {});
                }
            }
            if (a.scroll && !a.walking && a.mode === 'live' && nowP - (a.riseAt || 0) > 1500)
                a.scroll = false; // scroll handed over: on the job
        }
    }
    // ---------------------------------------------------------- messengers (state.links)
    const actorOf = (key) => {
        const i = key.indexOf('/');
        if (i < 0)
            return null;
        const K = countries.get(key.slice(0, i));
        const a = K && K.actors.get(key);
        return a ? { K: K, a } : null;
    };
    const worldPos = (K, p) => ({ x: K.wc.x + p.x, y: K.wc.y + p.y });
    function agentPoint(key) {
        const i = key.indexOf('/'), K = countries.get(key.slice(0, i)), id = key.slice(i + 1), hit = actorOf(key);
        const chip = K?.node?.chips.get(id) || K?.node?.jobs.get(id), box = chip?.box || (K && !hit && jobBox(K, id)), bay = !chip && K?.node?.bay?.box;
        // a view that is wide enough has all the jobs of a node in the picture, not only this one
        if (box && K?.wc)
            return W.toWorld(K.wc, bay && cam && cam.w > bay.w ? { x: N.centre(bay).x, y: N.centre(box).y } : N.centre(box));
        return hit ? worldPos(hit.K, hit.a) : null;
    }
    function endPoint(sid, aid) {
        const K = countries.get(sid);
        if (!K || !K.wc || !K.city)
            return null;
        if (K.node)
            return { K, local: N.centre(K.node.chips.get(aid)?.box || K.node.jobs.get(aid)?.box || N.main) };
        const hit = actorOf(`${sid}/${aid || 'main'}`) || actorOf(`${sid}/main`);
        if (hit)
            return { K, local: { x: hit.a.x, y: hit.a.y } };
        const d = K.city.byId.citadel.door;
        return { K, local: { x: d.x, y: d.y + 8 } };
    }
    function polyline(pts) {
        const cum = [0];
        for (let i = 1; i < pts.length; i++)
            cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
        return { pts, cum, len: cum[cum.length - 1] };
    }
    function makeMessenger(l, nowP) {
        if (!l || !l.from || !l.to)
            return null;
        const a = endPoint(l.from.sid, l.from.aid), b = endPoint(l.to.sid, l.to.aid);
        if (!a || !b)
            return null;
        const from = worldPos(a.K, a.local), to = worldPos(b.K, b.local);
        if (a.K === b.K) {
            if (a.K.node) {
                const board = a.K.node;
                const pts = N.between(board.chips.get(l.from.aid)?.box || N.main, board.chips.get(l.to.aid)?.box || N.main);
                return { k: l.k, kind: l.kind, cross: false, from: l.from, to: l.to, born: nowP, dur: 1400, ...polyline(pts.map(p => worldPos(a.K, p))) };
            }
            // inside one country: a courier walks there (A* on the country's own grid)
            const path = C.findPath(a.K.city.grid, a.local, b.local).map((p) => worldPos(a.K, p));
            const pl = polyline([from, ...path]);
            return { k: l.k, kind: l.kind, cross: false, from: l.from, to: l.to, born: nowP, dur: Math.max(800, Math.min(6000, (pl.len / 110) * 1000)), ...pl };
        }
        // across the sea: walk to the harbour, fly a quadratic bezier lifted over the sea, land, walk on
        const h1 = a.K.wc.harbour, h2 = b.K.wc.harbour;
        const ctl = { x: (h1.x + h2.x) / 2, y: (h1.y + h2.y) / 2 - 2 * MSG_LIFT };
        const arc = [];
        for (let i = 0; i <= 16; i++) {
            const u = i / 16, v = 1 - u;
            arc.push({ x: v * v * h1.x + 2 * u * v * ctl.x + u * u * h2.x, y: v * v * h1.y + 2 * u * v * ctl.y + u * u * h2.y });
        }
        const pl = polyline([from, ...arc, to]);
        return { k: l.k, kind: l.kind, cross: true, from: l.from, to: l.to, born: nowP, dur: MSG_CROSS_MS, ctl, ...pl };
    }
    function syncMessengers(nowMs, nowP) {
        const links = (getState().links || []).filter((l) => l && l.k);
        if (!linksPrimed) {
            for (const l of links)
                if (nowMs - l.at > MSG_FRESH_MS)
                    seenLinks.add(l.k);
            linksPrimed = true;
        }
        const fresh = links.filter((l) => !seenLinks.has(l.k)).sort((x, y) => x.at - y.at);
        for (const l of fresh) {
            if (!countries.has(l.from.sid) || !countries.has(l.to.sid))
                continue; // wait until both countries exist
            seenLinks.add(l.k);
            if (nowMs - l.at > MSG_FRESH_MS)
                continue;
            const m = makeMessenger(l, nowP);
            if (m)
                messengers.push(m);
        }
        while (messengers.length > MSG_MAX)
            messengers.shift(); // at most MSG_MAX in flight: the older ones are skipped
        for (let i = messengers.length - 1; i >= 0; i--)
            if (nowP - messengers[i].born > messengers[i].dur + MSG_FADE_MS)
                messengers.splice(i, 1);
        if (seenLinks.size > 500) {
            let n = seenLinks.size - 400;
            for (const k of seenLinks) {
                if (n-- <= 0)
                    break;
                seenLinks.delete(k);
            }
        }
    }
    const electronic = (m) => countries.get(m.from.sid)?.node || countries.get(m.to.sid)?.node;
    /** What passes the line of an island to the Datacenter now, on its way from or to a computer node. */
    const flows = new Map();
    /** What runs on the line of a country goes on where it was, also when the map is laid out anew. */
    function flowOf(sid) {
        let f = flows.get(sid);
        if (!f) {
            for (const k of flows.keys())
                if (!countries.has(k))
                    flows.delete(k);
            flows.set(sid, f = M.createFlow((A.hash(sid) % 100) / 100));
        }
        return f;
    }
    function lineMessages(sid, nowP) {
        const out = [];
        for (const m of messengers) {
            if (!m.cross || !electronic(m))
                continue;
            const u = (nowP - m.born) / m.dur;
            if (m.from.sid === sid && u <= 0.5)
                out.push({ u: u * 2, inbound: false });
            if (m.to.sid === sid && u >= 0.5 && u <= 1)
                out.push({ u: 2 - u * 2, inbound: true });
        }
        return out;
    }
    function messengerAt(m, nowP) {
        const age = nowP - m.born;
        const d = Math.min(1, age / m.dur) * m.len;
        let i = 1;
        while (i < m.cum.length - 1 && m.cum[i] < d)
            i++;
        const p0 = m.pts[i - 1], p1 = m.pts[i] || p0, seg = Math.max(1e-6, m.cum[i] - m.cum[i - 1]);
        const u = Math.max(0, Math.min(1, (d - m.cum[i - 1]) / seg));
        const alpha = age <= m.dur ? 1 : Math.max(0, 1 - (age - m.dur) / MSG_FADE_MS);
        return { x: p0.x + (p1.x - p0.x) * u, y: p0.y + (p1.y - p0.y) * u, dir: p1.x >= p0.x ? 1 : -1, alpha, flying: m.cross && i > 1 && i < m.pts.length - 1 };
    }
    // ---------------------------------------------------------- camera (world px)
    const dpr = () => window.devicePixelRatio || 1;
    // the view's own shape: 16:9 on the desktop, whatever the phone stage leaves above the sheet
    const aspect = () => (view.width > 0 && view.height > 0 ? view.width / view.height : C.ASPECT);
    let topFrac = 0; // uiTop(), measured once per frame
    const maxW = () => Math.max(world.w, (world.h * aspect()) / (1 - topFrac)) * 1.05;
    /** Fraction of the view height that is not for the islands: the controls, and below them the herald boards
     * on the coast of the islands in the picture (by size, not by where they were drawn: no feedback with the camera). */
    function uiTop() {
        if (!active || !view.height)
            return 0;
        let bottom = compassBottom();
        if (!bar.hidden) {
            // on a phone the style picker hangs below the bar
            const vr = view.getBoundingClientRect(), low = Math.max(...[bar, ...bar.children].map((el) => el.getBoundingClientRect().bottom));
            if (vr.height)
                bottom = Math.max(bottom, (low - vr.top) * (view.height / vr.height));
        }
        if (boardRoom)
            bottom += boardRoom + 6 * dpr();
        return Math.min(0.45, (bottom + 4 * dpr()) / view.height);
    }
    const clamp = (c) => C.camClamp(c, world, { aspect: aspect(), minW: MIN_W, maxW: maxW(), top: topFrac });
    /** The islands' land (not the sea around the world) fitted into the view. */
    function landRect() {
        const pts = [];
        for (const K of countries.values())
            if (K.wc && K.city)
                pts.push(...islandPts(K));
        if (world.dc && pts.length) {
            const L = world.dc.land;
            pts.push({ x: L.x, y: L.y - 18 }, { x: L.x + L.w, y: L.y + L.h + 12 });
        }
        return C.boundsOf(pts, 8) || { x: 0, y: 0, w: world.w, h: world.h };
    }
    /** An island's corners in world px: the name banner above it, the rocky underside below it. */
    const islandPts = (K) => { const L = K.city.land; return [{ x: K.wc.x + L.x, y: K.wc.y + L.y - 18 }, { x: K.wc.x + L.x + L.w, y: K.wc.y + L.y + L.h + 24 }]; };
    const fitWorld = () => clamp(C.camFit(landRect(), { aspect: aspect(), pad: 0, maxW: maxW(), top: topFrac }));
    /** Frame one country's action (a small team close up, a crowd with its working quarters). */
    function countryTarget(K) {
        if (K.node)
            return clamp(C.camFit(C.boundsOf(islandPts(K), 12), { aspect: aspect(), pad: 0, maxW: maxW(), top: topFrac }));
        const ox = K.wc.x, oy = K.wc.y, city = K.city;
        const pts = [];
        for (const a of K.actors.values()) {
            if (a.mode === 'gone')
                continue;
            pts.push({ x: ox + a.x, y: oy + a.y - 14 });
            if (a.dest)
                pts.push({ x: ox + a.dest.x, y: oy + a.dest.y - 14 });
        }
        const nActors = pts.length;
        const L = city.land;
        let crowd = 0;
        for (const a of K.actors.values())
            if (!a.head && a.mode !== 'gone')
                crowd++;
        if (crowd > 8) {
            pts.push({ x: ox + L.x - 8, y: oy + L.y - 8 }, { x: ox + L.x + C.CORE_W + 8, y: oy + L.y + C.CORE_H + 8 });
            const s = getSession(K.sid);
            for (const q of city.quarters) {
                const live = q.streets.some((st) => st.houses.some((h) => s && s.agents[h.aid] && s.agents[h.aid].status !== 'done'));
                if (live)
                    pts.push({ x: ox + q.x, y: oy + q.y }, { x: ox + q.x + q.w + 8, y: oy + q.y + q.h });
            }
        }
        else {
            const c = city.byId.citadel;
            pts.push({ x: ox + c.x + c.w / 2, y: oy + c.y }, { x: ox + c.x + c.w / 2, y: oy + c.y + c.h });
            // its full herald board stands on the corner of the land: that belongs in the picture too
            if (!isFolded(K) && (!recall(boardPos, K) || recall(boardSize, K)))
                pts.push({ x: ox + L.x + 56, y: oy + L.y + 56 });
        }
        const bb = C.boundsOf(pts, crowd > 8 ? 24 : 56); // pts always has the citadel or the core
        const fit = C.camFit(bb, { aspect: aspect(), pad: 0, minW: Math.min(crowd > 8 ? 380 : 440, maxW()), maxW: maxW(), top: topFrac });
        const asp = aspect();
        if (asp >= 1 || !nActors)
            return clamp(fit);
        // portrait (phone above the sheet): meet half-way between showing it all and filling the height
        const cover = Math.max(MIN_W, (bb.h * asp) / (1 - topFrac));
        const w = Math.min(fit.w, Math.max(MIN_W, Math.sqrt(fit.w * Math.min(fit.w, cover))));
        let cx = 0;
        for (let i = 0; i < nActors; i++)
            cx += pts[i].x;
        const c = C.camCenter({ x: cx / nActors, y: bb.y + bb.h / 2 }, w, asp);
        c.y -= (w / asp) * topFrac / 2;
        return clamp(c);
    }
    /** Auto camera: the tapped country (the whole island), the only country (its action), or the whole world. */
    function autoTarget() {
        if (dcFly && dcB) {
            const north = dcB.L.ports.some(p => p.side === 'top') ? 46 : 22;
            const south = dcB.L.ports.some(p => p.side === 'bottom') ? 46 : 6;
            return clamp(C.camFit({ x: dcB.x - 54, y: dcB.y - north, w: dcB.w + 108, h: dcB.h + north + south }, { aspect: aspect(), pad: 0, maxW: maxW(), top: topFrac }));
        }
        const F = flySid && countries.get(flySid);
        if (F && F.wc && F.city) {
            const box = C.boundsOf(islandPts(F), 8), share = F.sid === TEST_SID ? ((document.getElementById('test-bar')?.offsetHeight || 0) + 16) / Math.max(1, view.clientHeight) : 0;
            if (share && share < 0.5)
                box.h /= 1 - share; // its buttons lie over the lower edge of the map
            return clamp(C.camFit(box, { aspect: aspect(), pad: 0, maxW: maxW(), top: topFrac }));
        }
        const K = countries.size === 1 ? [...countries.values()][0] : null;
        if (K && K.wc && K.city)
            return countryTarget(K);
        return fitWorld();
    }
    function updateCam(dt) {
        if (!cam)
            cam = autoTarget();
        if (mode === 'follow') {
            const p = agentPoint(followKey);
            if (!p)
                mode = 'auto';
            else {
                cam = clamp(C.camLerp(cam, C.camCenter({ x: p.x, y: p.y - 14 }, Math.min(cam.w, Math.max(MIN_W, cam.w)), aspect()), dt, 6));
            }
        }
        if (mode === 'auto')
            cam = clamp(C.camLerp(cam, autoTarget(), dt, flySid ? 3 : 1.6));
        else
            cam = clamp(cam);
    }
    function overview() {
        mode = 'auto';
        followKey = null;
        flySid = null;
        dcFly = false;
        cam = fitWorld();
        renderCard();
    }
    /** Fly the camera to a country (tapped flag / flag pole); the panel follows it. */
    function flyTo(sid) {
        if (!countries.has(sid))
            return false;
        mode = 'auto';
        followKey = null;
        flySid = sid;
        dcFly = false;
        setFocus(sid);
        renderCard();
        return true;
    }
    /** Fly the camera onto the mainboard of the Datacenter island (tap the island, B, the compass, an uplink mast). */
    function flyToBoard() {
        if (!dcB)
            return;
        mode = 'auto';
        followKey = null;
        flySid = null;
        dcFly = true;
        renderCard();
    }
    /** Display px per board unit right now (0 without a board / camera). */
    const boardScale = () => (dcB && cam ? (view.width / cam.w) * dcB.s : 0);
    /** The mainboard is on screen and close enough that its parts answer taps. */
    // (or it spans most of the view: a phone fits the landscape board to its width, then pinches in to read it)
    const boardDetail = () => !!(dcB && cam && (boardScale() >= BOARD_DETAIL * dpr() || boardScale() * dcB.L.BW >= view.width * 0.8) && C.inView(cam, dcB, 0, aspect()));
    /** Every country as the mainboard shows it (one optical port each, world order), refreshed twice a second. */
    function boardCountries() {
        const nowP = performance.now();
        if (nowP - boardListAt < 500 && nowP >= boardListAt)
            return boardList;
        boardListAt = nowP;
        const nowMs = now();
        boardList = world.countries.map((c) => {
            const K = countries.get(c.sid), s = getSession(c.sid);
            const st = s ? countryStatus(s, nowMs) : { working: 0, idle: 0, waiting: 0 };
            const sleeping = !K || K.sleeping;
            return { sid: c.sid, name: c.name, color: c.color, working: sleeping ? 0 : st.working, idle: st.idle, waiting: st.waiting, sleeping, ley: !K?.node };
        });
        return boardList;
    }
    function boardData() {
        const bd = env.board ? env.board() : null;
        return { hist: bd ? bd.hist : EMPTY_HIST, info: { linkOf: () => null, title: T.city.dc.title, listsLabel: T.city.dc.lists.toUpperCase(), ...(bd ? bd.info : {}), countries: boardCountries(), reduced: reduced.matches, dpr: dpr(), t: tSec } };
    }
    function setFocus(sid) { if (sid && sid !== focusSid) {
        focusSid = sid;
        onFocus(sid);
    } }
    function zoomBy(f, fx0 = 0.5, fy0 = 0.5) {
        if (!cam)
            return;
        if (mode === 'follow') {
            fx0 = 0.5;
            fy0 = 0.5;
        }
        else
            mode = 'manual';
        cam = clamp(C.camZoomAt(cam, f, fx0, fy0, aspect()));
    }
    function toggleFollow() {
        if (!selected || selected.kind !== 'agent')
            return;
        if (mode === 'follow' && followKey === selected.id) {
            mode = 'manual';
            followKey = null;
        }
        else {
            mode = 'follow';
            followKey = selected.id;
            if (cam && cam.w > FOLLOW_W)
                cam = clamp(C.camZoomAt(cam, cam.w / FOLLOW_W, 0.5, 0.5, aspect()));
        }
        renderCard();
    }
    // ---------------------------------------------------------- input
    const pointers = new Map();
    let drag = null, pinch = null;
    let touchUI = matchMedia('(pointer: coarse)').matches;
    const local = (e) => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) * (view.width / r.width), y: (e.clientY - r.top) * (view.height / r.height) }; };
    const countryInView = (K, m = 0) => K.wc && C.inView(cam, { x: K.wc.x, y: K.wc.y, w: K.wc.w, h: K.wc.h }, m, aspect());
    /** Hit-test entities in world px (countries on screen only). */
    function entities(touch) {
        const out = [], tiny = touch && N.blocks[0].h * (view.width / cam.w) < 12 * dpr(); // for a finger: a tap flies to the island first
        const add = (K, kind, id, r, extra = {}) => out.push({ kind, id, sid: K.sid, x: K.wc.x + r.x, y: K.wc.y + r.y, w: r.w, h: r.h, ...extra });
        for (const K of countries.values()) {
            if (!K.city || !countryInView(K, 40))
                continue;
            const city = K.city;
            if (K.node) {
                if (!tiny) {
                    for (const b of N.blocks)
                        add(K, 'block', b.id, b);
                    add(K, 'control', 'uplink', K.node.socket, { act: 'btop' });
                }
                for (const [id, chip] of K.node.chips)
                    add(K, 'agent', K.sid + '/' + id, chip.box);
                for (const e of K.node.expansions) {
                    add(K, 'run', e.run.id, e.title);
                    e.blocks.forEach((p, i) => add(K, 'run', e.run.id, p.box, { act: String(i) }));
                    for (const p of e.blocks)
                        for (const c of p.chips)
                            add(K, 'agent', K.sid + '/' + c.worker.id, c.box);
                }
                for (const p of K.node.bay?.slots || [])
                    if (p.job)
                        add(K, 'job', p.job.id, p.box);
                if (K.node.more.length)
                    add(K, 'overflow', K.sid, K.node.overflow);
                add(K, 'island', K.sid, city.land);
                continue;
            }
            for (const b of city.buildings)
                add(K, 'building', b.id, b);
            for (const b of city.repoBlocks)
                add(K, 'repo', b.id, b, { repo: b.repo });
            for (const p of plates(K))
                if (p.job)
                    add(K, 'job', p.job.id, p.box);
            for (const a of city.amenities)
                add(K, 'amenity', a.id, a.id === 'garden' ? a : { x: a.x, y: a.y, w: a.w, h: a.h - (a.id === 'power' ? 0 : C.YARD) });
            // the rack tower / notice board / obelisk are controls (tap = act); the flag pole is a landmark (fly there)
            for (const m of city.landmarks)
                add(K, m.act === 'fly' ? 'landmark' : 'control', m.id, m, { act: m.act });
            for (const q of city.quarters) {
                add(K, 'quarter', q.key, { x: q.x, y: q.y, w: q.w, h: C.QUARTER_HEAD });
                for (const st of q.streets)
                    for (const h of st.houses)
                        add(K, 'house', h.aid, h);
            }
            for (const a of K.actors.values())
                if (a.mode !== 'gone')
                    out.push({ kind: 'agent', id: a.key, x: K.wc.x + a.x - 7, y: K.wc.y + a.y - 28, w: 14, h: 30 });
        }
        // the shared Datacenter island: far away a tap flies onto its mainboard; close up every part answers
        const dc = world.dc;
        if (dc && dcB && cam && C.inView(cam, dc, 40, aspect())) {
            const detail = boardDetail();
            const bd = env.board?.();
            for (const part of boardParts(dcB.L, boardCountries(), sysDisks(bd?.hist.last).length)) {
                if (detail || part.id === 'header')
                    out.push({ kind: 'board', id: boardPartKey(part), sid: part.sid, ...boardToWorld(dcB, part) });
            }
            if (!detail)
                out.push({ kind: 'control', id: 'datacenter', act: 'board', x: dc.land.x, y: dc.land.y, w: dc.land.w, h: dc.land.h });
        }
        return out;
    }
    function pick(p, touch) {
        const ca = compassAt(p);
        if (ca)
            return { kind: 'control', id: 'compass', act: ca, ui: true };
        if (!cam)
            return null;
        const inR = (r) => !!r && p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;
        if (procsOpen && procsX) {
            const sl = touch ? Math.max(0, (TOUCH_PX * dpr() * 2 - procsX.w) / 2) : 0;
            if (inR({ x: procsX.x - sl, y: procsX.y - sl, w: procsX.w + 2 * sl, h: procsX.h + 2 * sl }))
                return { kind: 'procs', id: 'close' };
            if (inR(procsBox))
                return { kind: 'procs', id: 'panel' };
        }
        for (const { sid, grip } of banners) {
            const sl = grip && touch ? Math.max(0, (TOUCH_PX * dpr() * 2 - grip.w) / 2) : 0;
            if (grip && inR({ x: grip.x - sl, y: grip.y - sl, w: grip.w + 2 * sl, h: grip.h + 2 * sl }))
                return { kind: 'size', id: sid, sid, ui: true };
        }
        const target = runHits.findLast(inR);
        if (target?.ui)
            return target;
        for (const bn of banners) {
            // the fold chevron: at least a fingertip on touch
            const f = bn.fold, sl = touch ? Math.max(0, (TOUCH_PX * dpr() * 2 - f.w) / 2) : 0;
            if (p.x >= f.x - sl && p.y >= f.y - sl && p.x <= f.x + f.w + sl && p.y <= f.y + f.h + sl)
                return { kind: 'fold', id: bn.sid, sid: bn.sid };
            if (p.x >= bn.x && p.y >= bn.y && p.x <= bn.x + bn.w && p.y <= bn.y + bn.h)
                return { kind: 'flag', id: bn.sid, sid: bn.sid };
        }
        if (target)
            return target;
        const w = C.screenToWorld(cam, p.x, p.y, view.width);
        const k = view.width / cam.w;
        const targets = entities(touch);
        const port = targets.find(r => r.kind === 'board' && r.id.startsWith('header:') && w.x >= r.x && w.x <= r.x + r.w && w.y >= r.y && w.y <= r.y + r.h);
        const e = port || C.hitTest(targets, w.x, w.y, touch ? { touchPx: (TOUCH_PX * dpr()) / k } : { slop: 2 });
        if (!e) {
            const who = personNear(p, touch), craft = !who && craftNear(p, touch), g = !who && toWild(p), i = g && wild ? wild.at(g.x, g.y) : -1;
            if (craft)
                return { kind: 'wild', id: 'c:' + craft.id };
            return who ? { kind: 'wild', id: 'p:' + who.id } : wild && i >= 0 && wild.tile[i] ? { kind: 'wild', id: 't:' + wild.owner[i] } : null;
        }
        if (e.kind === 'run')
            return { kind: 'run', id: e.id, sid: e.sid, act: e.act };
        if (e.kind === 'island')
            return { kind: 'flag', id: e.id, sid: e.sid };
        if (e.kind === 'house') { // a house stands for its resident
            const key = `${e.sid}/${e.id}`;
            const K = countries.get(e.sid);
            if (K && K.actors.has(key))
                return { kind: 'agent', id: key };
            return { kind: 'house', id: e.id, sid: e.sid };
        }
        if (e.kind === 'agent')
            return { kind: 'agent', id: e.id };
        if (e.kind === 'board')
            return { kind: 'board', id: e.id, sid: e.sid };
        if (e.kind === 'control')
            return { kind: 'control', id: e.id, sid: e.sid, act: e.act };
        if (e.kind === 'landmark')
            return { kind: 'landmark', id: e.id, sid: e.sid, act: e.act };
        if (e.kind === 'repo')
            return { kind: 'repo', id: e.id, sid: e.sid, repo: e.repo };
        if (e.kind === 'amenity')
            return { kind: 'amenity', id: e.id, sid: e.sid };
        return { kind: e.kind, id: e.id, sid: e.sid };
    }
    const sidOf = (e) => (!e ? null : e.kind === 'agent' ? e.id.slice(0, e.id.indexOf('/')) : e.sid || null);
    /** { sid, aid } of the selected agent / house, or null. */
    function selectedAgent(e = selected) {
        if (!e || (e.kind !== 'agent' && e.kind !== 'house'))
            return null;
        const sid = sidOf(e); // agents and houses always have one
        if (e.kind === 'house')
            return { sid, aid: e.id };
        const K = countries.get(sid), a = K && K.actors.get(e.id);
        if (K?.node)
            return { sid, aid: e.id.slice(sid.length + 1) };
        return a ? { sid, aid: a.aid } : null;
    }
    /** A tap / click on the canvas: controls act, an agent opens its card and its thought log, the rest selects. */
    let lastHeadTap = null;
    function tapAt(p, hit) {
        if (hit?.kind === 'run' || (hit?.kind === 'quarter' && hit.id.startsWith('wf:'))) {
            hideTip();
            setFocus(hit.sid);
            panel.open(hit.sid, hit.kind === 'run' ? hit.id : hit.id.slice(3), hit.act === undefined ? undefined : Number(hit.act));
            return;
        }
        if (hit?.kind === 'wild') {
            const [kind, n] = hit.id.split(':'), who = kind === 'p' && wild?.people.find((o) => o.id === +n), r = view.getBoundingClientRect(), kx = r.width ? r.width / view.width : 1;
            if (who)
                wildAct({ poke: who.id });
            select(null);
            showTip(wildText(hit.id), r.left + p.x * kx, r.top + p.y * kx);
            return;
        }
        if (hit?.kind === 'alarm') {
            hideTip();
            env.onAlarm?.();
            return;
        }
        if (hit && hit.kind === 'fold') {
            toggleFold(hit.sid);
            return;
        }
        if (hit && hit.kind === 'size')
            return; // it is dragged
        if (hit?.kind === 'job' && selected?.kind === 'job' && selected.id === hit.id && selected.sid === hit.sid) {
            hideTip();
            selected = null;
            renderCard();
            return;
        } // open: the same again closes it
        if (hit && hit.kind === 'procs') {
            if (hit.id === 'close') {
                procsOpen = false;
                boardHot = null;
            }
            return;
        }
        if (hit && hit.kind === 'control' && hit.act === 'board') {
            flyToBoard();
            return;
        }
        if (hit && hit.kind === 'control') {
            onAct(hit.act, hit.sid || null);
            return;
        }
        if (hit && hit.kind === 'board') {
            boardTap(hit, p);
            return;
        }
        // a double tap on a herald board's title puts it back over its island
        if (hit && hit.kind === 'flag') {
            const nowP = performance.now(), bn = banners.find((b) => b.sid === hit.sid);
            const onHead = bn && p.y <= bn.fold.y + bn.fold.h;
            if (onHead && lastHeadTap && lastHeadTap.sid === hit.sid && nowP - lastHeadTap.at < DOUBLE_TAP_MS) {
                lastHeadTap = null;
                resetBoard(hit.sid);
                return;
            }
            lastHeadTap = onHead ? { sid: hit.sid, at: nowP } : null;
        }
        select(hit);
        const t = hit && hit.kind === 'agent' ? selectedAgent(hit) : null;
        // tapped in the overview: frame that agent's country (the thought log takes part of the screen
        // on a phone, and the agent should stay big enough to see)
        if (t && mode === 'auto' && !flySid && countries.size > 1) {
            flySid = t.sid;
            setFocus(t.sid);
        }
        if (t)
            openThoughts(t.sid, t.aid);
    }
    /** A tap on a part of the in-world mainboard: a header flies to its country, the PCH opens the process list, the plate opens the full view, the rest names itself. */
    function boardTap(hit, p) {
        if (hit.id.startsWith('header:')) {
            boardHot = null;
            flyTo(hit.sid);
            return;
        }
        if (hit.id === 'pch' || hit.id === 'gpu') {
            procsOpen = !(procsOpen && panelKind === hit.id);
            panelKind = hit.id;
            boardHot = procsOpen ? hit.id : null;
            hideTip();
            return;
        }
        if (hit.id === 'full') {
            onAct('fullboard', null);
            return;
        }
        boardHot = boardHot === hit.id ? null : hit.id;
        const r = view.getBoundingClientRect(), kx = r.width ? r.width / view.width : 1;
        if (boardHot)
            showTip(tipFor(hit) || '', r.left + p.x * kx, r.top + p.y * kx);
        else
            hideTip();
    }
    function select(e) {
        if (e && (e.kind === 'flag' || (e.kind === 'landmark' && e.act === 'fly'))) {
            flyTo(e.sid);
        }
        selected = e;
        if (e)
            setFocus(sidOf(e));
        if (!e && mode === 'follow')
            mode = 'manual';
        renderCard();
    }
    function miniHit(p) {
        const m = miniRect();
        if (!m)
            return null;
        if (procsOpen && procsBox && p.x >= procsBox.x && p.y >= procsBox.y && p.x <= procsBox.x + procsBox.w && p.y <= procsBox.y + procsBox.h)
            return null; // the process panel is over it
        if (p.x < m.x || p.y < m.y || p.x > m.x + m.w || p.y > m.y + m.h)
            return null;
        return { x: ((p.x - m.x) / m.w) * world.w, y: ((p.y - m.y) / m.h) * world.h };
    }
    const within = (p, r) => !!r && p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;
    /** The island under a point of the canvas, by its board or its land, held where it was touched. */
    function grabbed(p) {
        const w = C.screenToWorld(cam, p.x, p.y, view.width), sid = boardAt(p)?.sid;
        const K = [...countries.values()].find((c) => c.wc && c.city && (sid ? c.sid === sid : within({ x: w.x - c.wc.x, y: w.y - c.wc.y }, c.city.land)));
        return K ? { K, x: w.x - K.wc.x, y: w.y - K.wc.y } : null;
    }
    /** An island follows the finger; `spot` = where there is room for it. */
    function carry(h, p) {
        const w = C.screenToWorld(cam, p.x, p.y, view.width), dc = world.dc, near = (v, mid) => Math.max(mid - PLACE_MAX, Math.min(mid + PLACE_MAX, v));
        h.at = { x: near(w.x - h.x, dc.core.x), y: near(w.y - h.y, dc.core.y) };
        h.spot = W.nearestSpot([dc, ...world.countries.filter((c) => c.sid !== h.K.sid)], h.K.wc, h.at);
    }
    /** It stays there, and all others where they are now. */
    function putDown({ K, spot }) {
        const core = world.dc?.core;
        if (!spot || !core || !countries.has(K.sid))
            return;
        for (const c of [...world.countries].sort((a, b) => Number(a.sid === K.sid) - Number(b.sid === K.sid))) {
            const { x, y } = c.sid === K.sid ? spot : c;
            choices.put(c.sid, c.key, { x: x - core.x, y: y - core.y });
        }
        choices.save();
        changed();
    }
    const boardAt = (p) => banners.find((b) => within(p, b));
    // One finger zooms too: tap, touch again and slide (or let go: a step closer). So a tap on the map waits a
    // moment for a second one before it counts; a tap on a button, a herald board or a panel does not.
    let tapped = null;
    const atOnce = (hit, p) => !!hit && (hit.ui || hit.kind === 'fold' || hit.kind === 'procs' || (hit.kind === 'flag' && !!boardAt(p)));
    /** The tap that waits was only that (`act`), or the start of something else. */
    function endTap(act) {
        const t = tapped;
        tapped = null;
        if (t && act)
            tapAt(t.p, t.hit);
    }
    view.addEventListener('pointerdown', (e) => {
        if (!active)
            return;
        try {
            view.setPointerCapture(e.pointerId);
        }
        catch { /* synthetic event */ }
        const at = local(e), zoom = !!tapped && e.pointerType !== 'mouse' && Math.hypot(tapped.p.x - at.x, tapped.p.y - at.y) < SECOND_TAP_SLOP * dpr();
        endTap(!zoom);
        const p = local(e); // a tap that counted may have resized the view
        pointers.set(e.pointerId, p);
        touchUI = e.pointerType !== 'mouse';
        if (pointers.size === 1) {
            drag = { start: p, cam0: cam && { ...cam }, moved: false, touch: e.pointerType !== 'mouse', long: false, zoom, timer: null };
            // pressed on a herald board, folded or not (a tap on its chevron folds it): a drag moves the board, not the camera
            const bn = !compassAt(p) && !(procsOpen && within(p, procsBox)) ? boardAt(p) : null;
            const BK = bn ? countries.get(bn.sid) : null;
            const at = zoom || compassAt(p) || (procsOpen && within(p, procsBox)) ? null : pick(p, drag.touch), sized = at?.kind === 'size' ? banners.find((b) => b.sid === at.sid) : null;
            const free = tool && !zoom && !at?.ui && !miniHit(p), who = free && tool === 'hand' ? personNear(p, drag.touch) : undefined;
            if (free && (who || tool === 'land' || tool === 'sea')) {
                drag.wild = { p: who?.id, tool: tool };
                if (!who) {
                    const g = toWild(p);
                    if (g)
                        wildAct({ tool: tool, ...g });
                }
            }
            else if (moving && !zoom)
                drag.island = at?.ui ? null : grabbed(p);
            else if (sized) {
                const K = countries.get(sized.sid), w = C.screenToWorld(cam, sized.x, sized.y, view.width);
                drag.size = { K, ...w, left: sized.x, top: sized.y, from: sizeOf(K), by: sized.w + sized.h };
            }
            else if (bn && BK && !zoom)
                drag.board = { K: BK, x: p.x - bn.x, y: p.y - bn.y - bn.h };
            // touch has no hover: holding still on an agent / building shows its tooltip (and no tap follows)
            if (drag.touch && !zoom) {
                const d = drag, cx = e.clientX, cy = e.clientY;
                d.timer = setTimeout(() => {
                    if (drag !== d || d.moved || pointers.size !== 1 || !active)
                        return;
                    const hit = pick(d.start, true);
                    const text = tipFor(hit);
                    if (!text)
                        return;
                    d.long = true;
                    hovered = hit;
                    showTip(text, cx, cy);
                }, LONG_PRESS_MS);
            }
        }
        if (pointers.size === 2) {
            const [a, b] = [...pointers.values()];
            pinch = { a0: a, b0: b, cam0: { ...cam } };
            endDrag();
        }
        hintUntil = 0;
    });
    view.addEventListener('pointermove', (e) => {
        if (!active)
            return;
        const p = local(e);
        if (pointers.has(e.pointerId))
            pointers.set(e.pointerId, p);
        if (pinch && pointers.size >= 2) {
            const [a, b] = [...pointers.values()];
            if (mode !== 'follow')
                mode = 'manual';
            const next = C.camPinch(pinch.cam0, pinch.a0, pinch.b0, a, b, view.width);
            cam = clamp(mode === 'follow' ? { ...cam, w: next.w } : next);
            return;
        }
        if (drag && pointers.size === 1 && drag.zoom && drag.cam0) {
            const { start, cam0 } = drag, dy = p.y - start.y;
            if (Math.abs(dy) > 5 * dpr())
                drag.moved = true;
            if (!drag.moved)
                return;
            if (mode !== 'follow')
                mode = 'manual';
            const next = C.camZoomAt(cam0, slideZoom(dy / dpr()), start.x / view.width, start.y / view.height, aspect());
            cam = clamp(mode === 'follow' ? { ...cam, w: next.w } : next);
            return;
        }
        if (drag && pointers.size === 1 && drag.size) {
            if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 5 * dpr()) {
                clearTimeout(drag.timer);
                drag.moved = true;
                hideTip();
            }
            if (drag.moved) {
                const { K, from, by } = drag.size, z = from * (1 + (p.x - drag.start.x + p.y - drag.start.y) / by);
                remember(boardSize, K, Math.round(Math.min(BOARD_MAX, Math.max(BOARD_MIN, z)) * 100) / 100);
            }
            return;
        }
        if (drag && pointers.size === 1 && drag.wild) {
            const h = drag.wild, who = h.p === undefined ? null : wild?.people.find((o) => o.id === h.p), g = toWild(p);
            if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 5 * dpr()) {
                clearTimeout(drag.timer);
                drag.moved = true;
                hideTip();
            }
            if (drag.moved && g) {
                if (h.p === undefined) {
                    const i = wild?.at(g.x, g.y);
                    if (i !== h.told) {
                        h.told = i;
                        wildAct({ tool: h.tool, ...g });
                    }
                } // once for each tile
                else if (who && now() - (h.told || 0) > 150) {
                    h.told = now();
                    wildAct({ hold: who.id, ...g });
                }
                else if (who) {
                    who.x = who.ox = g.x;
                    who.y = who.oy = g.y;
                }
            }
            return;
        }
        if (drag && pointers.size === 1 && drag.island) {
            if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 5 * dpr()) {
                clearTimeout(drag.timer);
                drag.moved = true;
                view.style.cursor = 'grabbing';
                hideTip();
            }
            if (drag.moved)
                carry(drag.island, p);
            return;
        }
        if (drag && pointers.size === 1 && drag.board) {
            const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
            if (!drag.moved && Math.hypot(dx, dy) > 5 * dpr()) {
                clearTimeout(drag.timer);
                drag.moved = true;
                view.style.cursor = 'grabbing';
                hideTip();
            }
            if (drag.moved) {
                const { K, x, y } = drag.board, w = C.screenToWorld(cam, p.x - x, p.y - y, view.width), L = K.city.land;
                remember(boardPos, K, [w.x - K.wc.x - L.x, w.y - K.wc.y - L.y + 8].map((v) => Math.round(v * 10) / 10));
            }
            return;
        }
        if (drag && pointers.size === 1 && drag.cam0) {
            const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
            if (!drag.moved && Math.hypot(dx, dy) > 5 * dpr()) {
                clearTimeout(drag.timer);
                drag.moved = true;
                mode = 'manual';
                followKey = null;
                view.style.cursor = 'grabbing';
                renderCard();
            }
            if (drag.moved) {
                const k = view.width / drag.cam0.w;
                cam = clamp({ x: drag.cam0.x - dx / k, y: drag.cam0.y - dy / k, w: drag.cam0.w });
            }
            return;
        }
        if (e.pointerType === 'mouse') {
            const h = miniHit(p) ? null : pick(p, false);
            hovered = h;
            view.style.cursor = miniHit(p) ? 'crosshair' : h?.kind === 'size' ? 'nwse-resize' : h ? 'pointer' : 'grab';
            hoverTip(h, e);
        }
    });
    const up = (e) => {
        if (!active)
            return;
        const p = local(e);
        const wasPinch = !!pinch;
        pointers.delete(e.pointerId);
        if (pointers.size < 2)
            pinch = null;
        if (drag?.island && drag.moved) {
            if (e.type === 'pointerup')
                putDown(drag.island);
        }
        else if (drag?.wild && drag.moved) { /* endDrag() lets go */ }
        else if (drag && (drag.board || drag.size) && drag.moved)
            saveDrag(drag); // a herald board was dragged: remember where, or how big
        else if (drag && drag.long && pointers.size === 0)
            hovered = null; // the long-press was not a tap
        else if (drag && !drag.moved && !wasPinch && e.type === 'pointerup') {
            const m = miniHit(p), hit = m ? null : pick(p, drag.touch);
            if (tool && !drag.zoom && !m && !hit?.ui) {
                const g = toWild(p);
                if (tool === 'hand') {
                    if (hit?.kind === 'wild')
                        tapAt(p, hit);
                }
                else if (g && !drag.wild)
                    wildAct({ tool, ...g });
            }
            else if (moving && !drag.zoom && !m && !hit?.ui) { /* only a drag counts */ }
            else if (drag.zoom)
                zoomBy(1.8, p.x / view.width, p.y / view.height);
            else if (m) {
                mode = 'manual';
                followKey = null;
                cam = clamp(C.camCenter(m, cam.w, aspect()));
                renderCard();
            }
            else if (drag.touch && !atOnce(hit, p))
                tapped = { p, hit, until: now() + SECOND_TAP_MS };
            else
                tapAt(p, hit);
        }
        if (pointers.size === 0) {
            endDrag();
            view.style.cursor = 'grab';
        }
    };
    function saveDrag(d) { if (d.board || d.size)
        saveBoardPos(); if (d.size)
        saveBoardSize(); }
    function endDrag() { if (drag) {
        clearTimeout(drag.timer);
        if (drag.wild?.p !== undefined && drag.moved) {
            const id = drag.wild.p, p = wild?.people.find((o) => o.id === id);
            if (p) {
                wildAct({ hold: id, x: p.x, y: p.y });
                wildAct({ drop: id });
            }
        }
        if (drag.moved)
            saveDrag(drag);
    } drag = null; }
    // mouse hover over a control (landmark or compass button): its tooltip, like a title attribute
    let hoverTipKey = '';
    function hoverTip(h, e) {
        const key = h && (['control', 'board', 'alarm', 'run', 'job', 'size', 'overflow', 'block', 'building', 'wild'].includes(h.kind) || (h.kind === 'agent' && countries.get(sidOf(h))?.node)) ? `${h.kind}/${h.sid || ''}/${h.id}/${h.act || ''}` : '';
        if (key === hoverTipKey)
            return;
        hoverTipKey = key;
        if (!key) {
            hideTip();
            return;
        }
        const text = tipFor(h);
        if (text)
            showTip(text, e.clientX, e.clientY);
    }
    const legendText = (id) => { const [name, meaning] = T.city.legend[id] || [id, '']; return meaning ? `${name} — ${meaning}` : name; };
    /** What the block of a computer node stands for: the word on it, what it means, and the id of that work. */
    function blockText(hit) {
        const board = countries.get(hit.sid)?.node, id = hit.id, work = board ? N.workOf(board, id) : id;
        return [T.island.stations[work], T.island.does[work], work];
    }
    /** Tooltip text for a picked entity: the same facts the hover highlight / info card show. */
    function tipFor(hit) {
        if (!hit)
            return '';
        if (hit.kind === 'wild')
            return wildText(hit.id);
        if (hit.kind === 'run') {
            const run = countries.get(hit.sid)?.wc?.runs?.visible.find(r => r.id === hit.id);
            if (!run)
                return '';
            const p = hit.act !== undefined ? run.phases[Number(hit.act)] : null;
            return [p ? p.name || T.runs.other : runTitle(run, T.runs), elapsed(p || run, now()), progress(p || run, T.runs)].join(' · ');
        }
        if (hit.kind === 'alarm')
            return env.alarmRings?.() ? T.sound.alarmOff : T.sound.alarmOn;
        if (hit.kind === 'size')
            return T.city.resize;
        if (hit.kind === 'job') {
            const j = jobOf(hit), t = now();
            return j ? `${j.label || T.jobs.title} — ${clock(j)} · ${lasted(j, t)} · ${jobLine(j, t, T)} · ${T.jobs.by} ${jobBy(getSession(hit.sid), j.aid)}` : '';
        }
        if (hit.kind === 'agent' || hit.kind === 'house') {
            const sid = hit.kind === 'agent' ? sidOf(hit) : hit.sid;
            const s = getSession(sid), names = getNames(sid);
            const K = countries.get(sid);
            const aid = selectedAgent(hit)?.aid;
            const ag = s && aid && (s.agents[aid] || archivedAgent(s, aid));
            if (!ag)
                return '';
            const name = ag.kind === 'head' ? headName(s, T.island.main) : names[ag.id] || ag.label || T.researcher;
            const st = effectiveStation(ag);
            const statusKey = ag.status === 'working' && st === 'coffee' ? 'idle' : ag.status;
            const doing = ag.status !== 'done' && st !== 'coffee' ? ` · ${(T.station[st] || st)}${ag.summary ? ' · ' + ag.summary : ''}` : '';
            return `${name} — ${ag.outcome ? T.runs[ag.outcome] : T.status[statusKey] || statusKey}${doing}`;
        }
        if (hit.kind === 'overflow')
            return T.island.more;
        if (hit.kind === 'building')
            return legendText(hit.id);
        if (hit.kind === 'block')
            return blockText(hit).slice(0, 2).join(' — ');
        if (hit.kind === 'amenity')
            return legendText(AMENITY_LEGEND[hit.id] || hit.id);
        if (hit.kind === 'control') {
            const act = (T.city.actTips && T.city.actTips[hit.act]) || (T.city.acts && T.city.acts[hit.act]) || hit.act;
            if (hit.ui)
                return act;
            const [name] = T.city.legend[LM_LEGEND[hit.id] || hit.id] || [hit.id];
            const b = hit.id === 'board' ? boardInfo() : null;
            return `${name} — ${act}${b && b.mode ? ' · ' + b.mode : ''}`;
        }
        if (hit.kind === 'landmark')
            return legendText(LM_LEGEND[hit.id] || hit.id);
        if (hit.kind === 'board') {
            const bd = env.board ? env.board() : null;
            const part = hit.id.split(':')[0];
            const tip = boardPartTip(part, bd ? bd.hist.last : null, part === 'header' ? boardCountries().find((k) => k.sid === hit.sid) : null, part === 'm2' ? Number(hit.sid) || 0 : 0);
            return part === 'header' ? `${tip} · ${T.city.flyHere}` : part === 'full' ? T.city.dc.fullTip : part === 'gpu' && bd && bd.hist.last && bd.hist.last.gpu.length ? `${tip} · ${T.city.dc.nvtopTip}` : tip;
        }
        if (hit.kind === 'procs')
            return hit.id === 'close' ? T.city.dc.close : '';
        if (hit.kind === 'repo') {
            const K = countries.get(hit.sid);
            const b = K && K.city.byId[hit.id];
            return b ? `${T.city.repo}: ${b.label}` : '';
        }
        if (hit.kind === 'fold') {
            const K = countries.get(hit.sid);
            return K ? (isFolded(K) ? T.city.unfold : T.city.fold) : '';
        }
        if (hit.kind === 'flag') {
            const K = countries.get(hit.sid);
            return K && K.wc ? `${K.wc.name}${K.sleeping ? ' · ' + T.city.asleep : ''}` : '';
        }
        if (hit.kind === 'quarter') {
            const K = countries.get(hit.sid);
            const q = K && K.city.quarters.find((x) => x.key === hit.id);
            return q ? quarterName(K, q) : '';
        }
        return '';
    }
    view.addEventListener('pointerup', up);
    view.addEventListener('pointercancel', up);
    view.addEventListener('pointerleave', () => { if (active) {
        hovered = null;
        hoverTip(null);
    } });
    view.addEventListener('wheel', (e) => {
        if (!active || !cam)
            return;
        e.preventDefault();
        const p = local(e);
        const f = Math.exp(-Math.max(-300, Math.min(300, e.deltaY * (e.deltaMode === 1 ? 33 : 1))) * 0.0016);
        zoomBy(f, p.x / view.width, p.y / view.height);
        hintUntil = 0;
    }, { passive: false });
    view.addEventListener('dblclick', (e) => {
        if (!active || touchUI)
            return; // two taps of a finger have been dealt with
        const p = local(e);
        // on a herald board: its title row puts it back over its island; the board itself never zooms the map
        const bn = boardAt(p);
        if (bn) {
            if (p.y <= bn.fold.y + bn.fold.h)
                resetBoard(bn.sid);
            return;
        }
        if (procsOpen && within(p, procsBox))
            return;
        zoomBy(1.8, p.x / view.width, p.y / view.height);
    });
    function onKey(e) {
        if (!active || e.ctrlKey || e.metaKey || e.altKey)
            return false;
        if (/^(INPUT|SELECT|TEXTAREA)$/.test((document.activeElement && document.activeElement.tagName)))
            return false;
        if (e.key === 'f' || e.key === 'F') {
            toggleFollow();
            return true;
        }
        if (e.key === '0' || e.key === 'Home') {
            overview();
            return true;
        }
        if (e.key === '+' || e.key === '=') {
            zoomBy(1.4);
            return true;
        }
        if (e.key === '-' || e.key === '_') {
            zoomBy(1 / 1.4);
            return true;
        }
        if (e.key === 'Escape' && moving) {
            setMoving(false);
            return true;
        }
        if (e.key === 'Escape' && !menu.hidden && env.islands) {
            openMenu(false);
            return true;
        }
        if (e.key === 'Escape' && procsOpen) {
            procsOpen = false;
            boardHot = null;
            return true;
        }
        if (e.key === 'Escape' && selected) {
            select(null);
            return true;
        }
        return false;
    }
    // ---------------------------------------------------------- render
    function poseOf(K, a) {
        if (a.walking)
            return 'walk';
        if (a.mode !== 'live')
            return 'stand';
        if (K.sleeping)
            return a.head ? 'stand' : 'sit';
        const st = a.shown;
        if (a.head && a.reading)
            return 'read';
        if (st === 'waiting')
            return 'raise';
        if (st === 'coffee')
            return a.dest && a.dest.sit ? 'sit' : 'sip';
        if (st === 'recycle')
            return 'sweep';
        if (st === 'summon' || st === 'talk' || (a.head && a.talkWith))
            return 'point';
        return 'work';
    }
    function groupColorOf(K, a) { const q = K.qOf.get(a.aid); return q && q.q.kind !== 'commons' ? q.s.color : null; }
    function houseMode(h, s) {
        const ag = s && s.agents[h.aid];
        if (ag?.outcome === 'failed')
            return 'failed';
        if (!ag || ag.status === 'done')
            return 'done';
        if (ag.status === 'waiting')
            return 'waiting';
        return effectiveStation(ag) === 'coffee' ? 'idle' : 'work';
    }
    const hl = (a) => (selected && selected.kind === 'agent' && selected.id === a.key) || (hovered && hovered.kind === 'agent' && hovered.id === a.key);
    /**
     * Static layers: one offscreen canvas per country (≤ C.STATIC_MAX px a side, scaled down if the
     * city is bigger), rebuilt only when its signature changes (geoSig); a sleeping country uses a
     * dimmed copy of the same size. Always drawn stretched to city.w × city.h.
     */
    function layerOf(K) {
        if (!K.staticLayer) {
            K.staticLayer = K.node ? NA.buildNodeStatic(K.city, K.node, skinOn(K)) : CA.buildCityStatic(K.city, C.STATIC_MAX);
            K.sleepLayer = null;
            K.layerBuilds = (K.layerBuilds || 0) + 1;
        }
        if (K.sleeping) {
            if (!K.sleepLayer)
                K.sleepLayer = CA.dimLayer(K.staticLayer);
            return K.sleepLayer;
        }
        return K.staticLayer;
    }
    /** The hour of a village, in steps of 0.05: noon 0, sunset 0.5, night 1. */
    const nightOf = (K) => (K.amb ? Math.round(K.amb.sky.night * 20) / 20 : 0);
    /** A village in the light of its hour, cached until the hour moves on. */
    function villageOf(K) {
        if (!K.staticLayer)
            layerOf(K);
        const base = K.staticLayer, night = nightOf(K);
        if (!night && !K.sleeping)
            return base;
        const key = K.sleeping ? 'asleep' : String(night);
        if (!K.hourLayer || K.hourLayer.key !== key || K.hourLayer.base !== base)
            K.hourLayer = { key, base, cv: CA.lightLayer(base, CA.lightOf(night, K.sleeping), K.sleeping ? 0 : Math.max(0, Math.min(1, (night - 0.4) / 0.45)), base.width / K.city.w) };
        return K.hourLayer.cv;
    }
    /**
     * The world map layer (1 px per terrain cell): rebuilt with the world, and repainted when a
     * country falls asleep / wakes up or its sky moves to another 0.05 step (the tint is blended in).
     */
    function terrainOf() {
        const looks = world.countries.map((c) => {
            const K = countries.get(c.sid);
            if (K && !K.node)
                return { color: c.color, shade: null, light: CA.lightOf(nightOf(K), K.sleeping) };
            return { color: c.color, shade: K && K.sleeping ? CA.SLEEP_SHADE : CA.skyShade(K && K.amb ? nightOf(K) : null) };
        });
        const sig = looks.map((l) => l.color + (l.light || l.shade || '')).join('|');
        if (!terrainLayer || sig !== terrainSig) {
            terrainLayer = CA.buildTerrainLayer(terrain, looks);
            terrainSig = sig;
        }
        return terrainLayer;
    }
    /** Everything that moves in one country, in its local coordinates (bctx is translated). */
    function drawCountry(K, t, nowMs, nowP, camL) {
        const city = K.city, s = getSession(K.sid), amb = K.amb, info = K.frameInfo;
        const asp = aspect();
        const vis = (r, m = 24) => C.inView(camL, r, m, asp);
        const sys = sysInfo(), still = reduced.matches;
        if (!K.sleeping) {
            for (const l of city.lots) {
                const w = workAt(K, l.id);
                if (w && w.n && l.id !== 'tavern' && vis(city.byId[l.id], 10))
                    CA.drawInUse(l.pts, w.color, !reduced.matches && !!NA.flicker(performance.now() - w.rang));
            }
            CA.drawCarts(city, t, amb && amb.hum);
            for (const b of city.buildings)
                if (vis(b, 60))
                    CA.drawBuildingFx(b, t, { n: info.n[b.id] || 0, res: K.results[b.id === 'colosseum' ? 'centrifuge' : b.id === 'teleport' ? 'tube' : ''] || null, now: nowMs, mail: b.id === 'gate' ? info.mail : null, summon: info.summon, recycle: info.recycle, reactor: amb && amb.reactor ? amb.reactor.level : null, ultra: !!(amb && amb.reactor && amb.reactor.ultra) }, K.fx);
            for (const b of city.repoBlocks)
                if (vis(b, 20))
                    CA.drawRepoFx(b, t, info.n[b.id] || 0);
            if (info.mail && !info.mail.opened) {
                const g = city.byId.gate.body;
                A.sourceIcon(g.x + g.w - 26, g.y + g.h - 24, info.mail.source);
            }
            if (amb)
                CA.drawVault(city.byId.citadel, t, amb.cost);
        }
        else
            CA.drawSleepLights(city, t);
        // the river shimmers, the amenities light up from real activity, the landing pad from the skyport
        if (city.river && !K.sleeping && vis({ x: 0, y: city.core.y, w: city.w, h: city.h - city.core.y }, 0))
            CA.drawRiverFx(CA.riverFlow(city), t);
        if (city.amenities.length) {
            const n = s ? agentCounts(s, nowMs) : { working: 0, idle: 0 };
            for (const am of city.amenities)
                if (vis(am, 30))
                    CA.drawAmenityFx(am, t, { working: n.working, idle: n.idle, cpu: sys && sys.on ? sys.cpu ?? null : null, sleeping: K.sleeping });
        }
        if (city.pad && vis(city.pad, 10))
            CA.drawPadFx(city.pad, t, !K.sleeping && (info.n.skyport || 0) > 0);
        // houses
        for (const q of city.quarters) {
            if (!vis(q))
                continue;
            for (const st of q.streets) {
                CA.r(q.x + 2, st.y + 2, 2, 12, st.color);
                CA.r(q.x + 4, st.y + 2, 6, 5, st.color); // street banner
                for (const h of st.houses)
                    if (vis(h)) {
                        CA.drawHouse(h);
                        CA.drawHouseFx(h, t, houseMode(h, s));
                    }
            }
        }
        // landmarks on the plaza
        const working = s ? agentCounts(s, nowMs).working : 0;
        for (const m of city.landmarks)
            if (vis(m, 30))
                CA.drawLandmark(m, t, { sys, conn: connState(), alarm: amb && amb.limits ? amb.limits.alarm : 'none', flag: K.wc && K.wc.flag, sleeping: K.sleeping, working, color: K.wc && K.wc.color });
        // the yard of the golems that see to the background jobs, also while the village sleeps
        if (city.yard && vis(city.yard, 40))
            for (const { job, box } of plates(K)) {
                G.setSun(K.sleeping ? 0.5 : Math.round((1 - 0.4 * nightOf(K)) * 20) / 20);
                const p = G.footOf(box), g = job && K.golems?.get(job.id), live = job?.state === 'running';
                G.drawPlate(bctx, p, job && colors[job.state], live && !still ? 0.5 + 0.5 * Math.sin(t * 2 + box.x) : 0.3);
                if (job && g)
                    G.drawGolem(bctx, p, job, t, nowP - g.from, nowP - g.over, still, K.fx, lastDt);
            }
        // cleaning golems (compaction)
        if (!K.sleeping && amb && amb.cleaning.crew)
            for (let i = 0; i < amb.cleaning.crew; i++) {
                const p = CA.golemPos(city, i, t);
                CA.drawGolem(p.x, p.y, t, p.dir);
            }
        const ring = K.circle, mid = circleAt(city);
        let open = 0;
        if (ring) {
            open = Math.min(1, (nowP - ring.from) / M.OPEN_MS) * Math.min(1, 1 - (nowP - ring.until) / M.CLOSE_MS);
            ring.power += ((nowP < ring.until && [...K.actors.values()].some((a) => rising(a, nowP)) ? 1 : 0.3) - ring.power) * Math.min(1, lastDt * 9);
            if (!still)
                ring.turn += lastDt * M.spinOf(ring.power);
            M.drawCircle(bctx, mid.x, mid.y, open, ring.power, ring.turn);
        }
        // people (depth-sorted): lab coat in the phase colour, the main agent in a pointed hat, visors on the crew
        const people = [...K.actors.values()].filter((a) => a.mode !== 'gone' && vis({ x: a.x - 10, y: a.y - 40, w: 20, h: 44 })).sort((p, q) => p.y - q.y);
        const kind = foreignAgent(getSession(K.sid)); // another agent than Claude Code: its colour on the hat + a badge
        for (const a of people) {
            const pose = poseOf(K, a);
            const gc = groupColorOf(K, a);
            const age = a.riseAt === undefined ? Infinity : nowP - a.riseAt, below = age < M.RISE_MS, lit = rising(a, nowP) && !still;
            if (age <= 0)
                continue; // still down there
            if (gc && !below)
                CA.drawFootRing(a.x, a.y, gc);
            if (hl(a))
                CA.drawSelectRing(a.x, a.y, t, a.head ? CA.CPAL.cyan : '#ffffff');
            if (!a.walking && a.dest && a.dest.home && a.mode === 'live' && pose === 'work')
                CA.drawHoloDesk(a.x, a.y - 1, t);
            if (lit) {
                M.drawRiseLight(bctx, a.x, a.y, age);
                if (Math.random() < 0.7)
                    M.rising(K.fx, a, 10, M.CIRCLE_SPARKS, 70);
                bctx.save();
                bctx.beginPath();
                bctx.rect(a.x - 20, a.y - 90, 40, 91);
                bctx.clip(); // the ground hides the rest
            }
            const face = a.walking || pose === 'sit' || pose === 'read' ? 'front' : (a.dest && a.dest.face) || 'front';
            A.drawPerson(a.x, a.y + (lit ? (1 - M.riseOf(age)) * 32 : 0), {
                t, pose: face === 'back' && pose === 'sip' ? 'work' : pose, facing: face, coat: a.head ? a.coat : gc || a.coat, skin: a.skin, hair: a.hair, head: a.head,
                hairStyle: a.head ? 'silver' : a.hairStyle, goggles: a.head ? null : a.goggles, hat: a.head ? 'wizard' : null, hatColor: kind ? kind.color : '#5a3e8a',
                visor: a.head ? null : CA.CPAL.cyan, clipboard: !a.head && a.scroll, alpha: still && below ? age / M.RISE_MS : 1, phase: a.phase,
            });
            if (lit)
                bctx.restore();
            if (kind && a.head && a.mode !== 'gone')
                CA.drawKindBadge(a.x, a.y, kind.color);
            if (pose === 'sip' || pose === 'sit')
                CA.drawMug(a.x, a.y - (pose === 'sit' ? 4 : 0));
        }
        if (ring)
            M.drawCircle(bctx, mid.x, mid.y, open, ring.power, ring.turn, true);
        // the harbour pier with its lighthouse (beam while a courier flies to / from here) and the river mouths
        if (K.coast) {
            const L = city.land, hb = city.harbour;
            if (city.river) {
                const rv = city.river;
                if (K.coast.south > 0 && vis({ x: rv.mouthS.x - 10, y: city.h, w: 20, h: K.coast.south }, 10))
                    CA.drawRiverMouth(rv.mouthS.x, city.h - 1, rv.mouthS.x, city.h + K.coast.south, rv.w);
                if (K.coast.west > 0 && vis({ x: -K.coast.west, y: rv.mouthW.y - 10, w: K.coast.west, h: 20 }, 10))
                    CA.drawRiverMouth(1, rv.mouthW.y, -K.coast.west, rv.mouthW.y, rv.w);
            }
            if (vis({ x: hb.x - 80, y: L.y + L.h, w: 160, h: K.coast.pier + 40 }, 10)) {
                const beam = !K.sleeping && messengers.some((m) => m.cross && (m.from.sid === K.sid || m.to.sid === K.sid));
                CA.drawPier(hb.x, L.y + L.h + 6, K.coast.pier, t, beam);
            }
        }
        const sky = city.byId.skyport;
        if (vis(sky, 240)) {
            const pad = M.padOf(sky), port = K.sleeping ? undefined : K.port, ms = port && port.charge !== null ? nowP - port.charge : 0;
            const shot = port?.shots.filter((x) => x.gone).at(-1), age = shot ? nowP - shot.at : 0, trip = shot?.ok ? M.tripOf(age) : undefined;
            if (ms)
                M.drawPadCharge(bctx, pad, ms, still);
            if (shot && !shot.ok)
                M.drawMisfire(bctx, pad, age, still);
            if (trip !== null && !(shot?.ok && age < M.LIFT_MS))
                CA.drawAirship(sky, t, K.fx, { ...trip, level: still ? 0 : M.chargeOf(ms), failed: !!shot && !shot.ok && age < 3000 });
            if (ms)
                M.drawGathering(bctx, pad, ms, still);
        }
        K.fx.step(Math.min(0.05, lastDt));
        K.fx.draw();
        if (!K.sleeping)
            for (const a of K.actors.values()) {
                if (a.flashAt && nowP - a.flashAt < FLASH_MS * 1.4)
                    CA.drawPortalFlash(a.x, a.y, (nowP - a.flashAt) / (FLASH_MS * 1.4));
                if (a.mode !== 'live' || rising(a, nowP) || !vis({ x: a.x - 12, y: a.y - 48, w: 24, h: 50 }))
                    continue;
                if (a.shown === 'waiting')
                    CA.drawBeacon(a.x, a.y, t);
                // the glyph says what someone is up to when the place does not: walking, at home, in a repo district
                else if (a.shown !== 'coffee' && !(a.head && a.reading) && (a.walking || !(a.dest && a.dest.district) || (a.dest && a.dest.repo) || hl(a)))
                    CA.drawGlyph(a.shown, a.x + 10, a.y - 25, a.walking ? 0.75 : 1);
            }
        if (amb && !K.sleeping)
            CA.drawFog(city.land, t, amb.haze, amb.lampDim);
    }
    /** The beams that stand in the sky, each with the pad that it comes from. */
    function beams(nowP) {
        const list = [];
        for (const K of countries.values())
            if (K.wc && K.city && !K.node && !K.sleeping)
                for (const x of K.port?.shots || []) {
                    const pad = M.padOf(K.city.byId.skyport), age = nowP - x.at;
                    if (x.ok && age >= 0 && age < M.BEAM_MS && C.inView(cam, { x: K.wc.x + pad.x - 90, y: K.wc.y + pad.y - M.BEAM_H, w: 180, h: M.BEAM_H + 60 }, 0, aspect()))
                        list.push({ K: K, pad, age });
                }
        return list;
    }
    const RIM = 18; // the lamps of a village shine a little beyond it
    let tallCv = null, lampCv = null;
    /** What the shader needs beside the picture (relief.ts): the same view at a half of its size, and at a quarter. */
    function reliefOf(bs, ix, iy, BW, BH, ch, nowMs, t) {
        tallCv ||= document.createElement('canvas');
        lampCv ||= document.createElement('canvas');
        const [tall, lamps] = [[tallCv, 2], [lampCv, 4]].map(([cv, less]) => {
            if (cv.width !== BW / less || cv.height !== BH / less) {
                cv.width = BW / less;
                cv.height = BH / less;
            }
            const g = cv.getContext('2d');
            g.setTransform(1, 0, 0, 1, 0, 0);
            g.fillStyle = '#000';
            g.fillRect(0, 0, cv.width, cv.height);
            return g;
        });
        const dark = hourAt(choices.light, nowMs / 1000).lamp > 0, wo = wildO(), dc = world.dc;
        const stand = (x, y) => { tall.setTransform(bs / 2, 0, 0, bs / 2, (x * bs - ix) / 2, (y * bs - iy) / 2); lamps.setTransform(bs / 4, 0, 0, bs / 4, (x * bs - ix) / 4, (y * bs - iy) / 4); };
        if (wo && wildArt) {
            stand(wo.x, wo.y);
            wildArt.relief(tall, dark ? lamps : null, { x: cam.x - wo.x, y: cam.y - wo.y, w: cam.w, h: ch }, reduced.matches ? 0 : t);
        }
        if (dc && dcB && C.inView(cam, dc, 90, aspect())) {
            stand(0, 0);
            drawTall(tall, [{ ...dcB, z: 14, cut: 6 }]);
            if (dark)
                drawLamps(lamps, [{ x: dcB.x + dcB.w / 2, y: dcB.y + dcB.h / 2, r: dcB.w * 0.85, c: '#3fd6a0', a: 0.6 }]);
        }
        for (const K of countries.values()) {
            if (!K.city || !K.wc || !countryInView(K, 90))
                continue;
            stand(K.wc.x, K.wc.y);
            if (K.node) {
                const board = boardOf(K), size = sizeNow(K), base = K.node.baseHeight;
                // on its way to another size: what hangs below moves with the edge, and what is not uncovered yet is not there
                const there = (list) => size ? list.flatMap((o) => o.y >= base ? [{ ...o, y: o.y + size.base - base }] : o.y > size.base - 50 ? [] : [o]) : list;
                drawTall(tall, there(NA.nodeTall(board)));
                const limit = limitOn(K, nowMs);
                if (dark)
                    drawLamps(lamps, [...there(NA.nodeLamps(K.node, nowMs, effectiveStation, restsNow(K, limit, nowMs), skinOn(K))), ...(limit ? limitLamps(board, limit, nowMs, reduced.matches) : [])]);
                continue;
            }
            if (!K.staticLayer)
                layerOf(K);
            if (K.relief?.base !== K.staticLayer) {
                const { cv, g } = newPicture(Math.ceil(K.city.w / 4) + 2 * RIM, Math.ceil(K.city.h / 4) + 2 * RIM);
                g.setTransform(0.25, 0, 0, 0.25, RIM, RIM);
                drawLamps(g, CA.lampsOf(K.city));
                K.relief = { base: K.staticLayer, tall: CA.buildCityRelief(K.city), lamps: cv };
            }
            const { w, h } = K.city;
            tall.globalCompositeOperation = 'lighten';
            tall.drawImage(K.relief.tall, 0, 0, w, h);
            tall.fillStyle = greyOf(24);
            for (const q of K.city.quarters)
                for (const st of q.streets)
                    for (const o of st.houses)
                        tall.fillRect(o.x, o.y + 3, 20, 29);
            tall.globalCompositeOperation = 'source-over';
            if (!dark)
                continue;
            lamps.globalCompositeOperation = 'lighter';
            lamps.globalAlpha = K.sleeping ? 0.25 : 1;
            lamps.drawImage(K.relief.lamps, -RIM * 4, -RIM * 4, K.relief.lamps.width * 4, K.relief.lamps.height * 4);
            lamps.globalAlpha = 1;
            lamps.globalCompositeOperation = 'source-over';
            const s = getSession(K.sid);
            drawLamps(lamps, K.city.quarters.flatMap((q) => q.streets.flatMap((st) => st.houses.map((o) => { const on = !K.sleeping && ['work', 'waiting'].includes(houseMode(o, s)); return { x: o.x + 10, y: o.y + 24, r: on ? 52 : 26, c: on ? '#ffc879' : '#c98d4a', a: on ? 0.9 : 0.35 }; }))));
        }
        return { tall: tallCv, lamps: lampCv };
    }
    let fadeCv = null;
    let restBs = 0; // the buffer scale of the last frame
    function draw(nowMs, nowP) {
        const t = tSec;
        const W0 = view.width, H0 = view.height;
        const k = W0 / cam.w;
        const ch = cam.w / aspect();
        // low-res buffer = the visible part of the world at bs buffer px per world px: 1 when zoomed in
        // (crisp pixel art, scaled up below), the display scale k when zoomed out (never more buffer
        // pixels than the canvas shows, whatever the size of the world)
        const bs = Math.min(1, k);
        const ix = Math.floor(cam.x * bs), iy = Math.floor(cam.y * bs);
        const bw = Math.ceil(cam.w * bs - 1e-6) + 2, bh = Math.ceil(ch * bs - 1e-6) + 2; // (float noise must not toggle the size)
        const BW = Math.ceil(bw / 64) * 64, BH = Math.ceil(bh / 64) * 64;
        if (buf.width !== BW || buf.height !== BH) {
            buf.width = BW;
            buf.height = BH;
        }
        bctx.imageSmoothingEnabled = false;
        CA.setCtx(bctx);
        A.setCtx(bctx);
        // the sea under everything, then the map of countries (land, beaches, borders) over it
        if (choices.light !== 'off')
            shader ||= createShader();
        const lit = choices.light !== 'off' && !!shader?.works;
        CA.drawSea(bctx, cam, ch, bs, ix, iy, BW, BH, t);
        const coast = terrainOf(), sea = shifting?.sea, e = shifting ? eased(nowP - shifting.at) : 1;
        if (sea && e < 1) { // from one coast to the other
            fadeCv ||= document.createElement('canvas');
            if (fadeCv.width !== BW || fadeCv.height !== BH) {
                fadeCv.width = BW;
                fadeCv.height = BH;
            }
            const g = fadeCv.getContext('2d');
            g.globalCompositeOperation = 'copy';
            g.imageSmoothingEnabled = false;
            g.globalAlpha = 1 - e;
            g.drawImage(sea.cv, sea.x * bs - ix, sea.y * bs - iy, sea.w * bs, sea.h * bs);
            g.globalCompositeOperation = 'lighter';
            g.globalAlpha = e;
            g.drawImage(coast, -ix, -iy, terrain.cols * terrain.cell * bs, terrain.rows * terrain.cell * bs);
            bctx.drawImage(fadeCv, 0, 0);
        }
        else
            bctx.drawImage(coast, -ix, -iy, terrain.cols * terrain.cell * bs, terrain.rows * terrain.cell * bs);
        const wo = wildO();
        if (wo && wildArt) {
            bctx.setTransform(bs, 0, 0, bs, wo.x * bs - ix, wo.y * bs - iy);
            wildArt.draw(bctx, { x: cam.x - wo.x, y: cam.y - wo.y, w: cam.w, h: ch }, t, k < 0.45 * dpr(), reduced.matches, wildPart);
        }
        const dc = world.dc;
        if (dc && dcB && C.inView(cam, dc, 40, aspect())) {
            bctx.setTransform(bs, 0, 0, bs, -ix, -iy);
            const sys = sysInfo();
            CA.drawDcPlinth(dcB, t, sys && sys.on ? sys.cpu || 0 : 0);
        }
        for (const K of countries.values()) {
            if (!K.city || !K.wc || !countryInView(K, 24))
                continue;
            const ox = K.wc.x * bs - ix, oy = K.wc.y * bs - iy;
            bctx.setTransform(1, 0, 0, 1, 0, 0);
            const size = sizeNow(K), layer = K.node ? layerOf(K) : villageOf(K), w = K.city.w * bs, h = K.city.h * bs;
            if (!K.node && bs < 1 && bs === restBs) { // seen from afar, and not zooming: soft instead of speckled, and scaled only once
                if (K.smallLayer?.src !== layer || K.smallLayer.cv.width !== Math.round(w))
                    K.smallLayer = { src: layer, cv: CA.smallLayer(layer, Math.round(w), Math.round(h)) };
                bctx.drawImage(K.smallLayer.cv, ox, oy);
            }
            else if (!size)
                bctx.drawImage(layer, ox, oy, w, h);
            bctx.setTransform(bs, 0, 0, bs, ox, oy);
            if (K.node) {
                const whole = { cv: layer, base: K.node.baseHeight, all: K.node.height, w: K.node.width }, power = reduced.matches ? undefined : env.power?.(K.sid);
                if (size) {
                    NA.drawSliding(bctx, K.resize.old, whole, size, skinOn(K));
                    bctx.save();
                    NA.withinBoard(bctx, size.base);
                }
                const limit = limitOn(K, nowMs), rests = restsNow(K, limit, nowMs), still = reduced.matches;
                NA.drawNode(bctx, K.node, nowMs, effectiveStation, still, rests);
                NA.drawTalk(bctx, K.node, nowMs, still, rests);
                NA.drawTools(bctx, K.node, nowMs, effectiveStation, still, rests);
                NA.drawFace(bctx, K.node, nowMs, effectiveStation, still, rests, skinOn(K), K.city.seed);
                if (power)
                    NA.drawPower(bctx, power.dark, nowMs - power.at);
                if (size)
                    bctx.restore();
                if (limit)
                    drawLimit(bctx, boardOf(K), limit, nowMs, still);
                continue;
            }
            CA.setLight(CA.lightOf(nightOf(K), K.sleeping));
            drawCountry(K, t, nowMs, nowP, { x: cam.x - K.wc.x, y: cam.y - K.wc.y, w: cam.w });
            CA.setLight();
        }
        restBs = bs;
        // over all the islands, because it is in the sky: the ley-lines, and what is sent off
        bctx.setTransform(bs, 0, 0, bs, -ix, -iy);
        const sys = sysInfo(), load = sys?.on ? { cpu: (sys.cpu || 0) / 100, down: sys.down || 0 } : { cpu: 0, down: 0 };
        for (const l of links) {
            const K = countries.get(l.sid);
            if (!l.ley || !K?.wc || !C.inView(cam, C.boundsOf(l.pts, 24), 0, aspect()))
                continue;
            M.drawLeyLine(bctx, l.path, t, {
                ...load, color: K.wc.color, sleeping: K.sleeping, working: boardCountries()[l.header]?.working ?? 0,
                messages: lineMessages(l.sid, nowP), flow: flowOf(l.sid), unit: Math.max(1, dpr() / k),
            }, reduced.matches);
        }
        for (const { K, pad, age } of beams(nowP)) {
            bctx.setTransform(bs, 0, 0, bs, K.wc.x * bs - ix, K.wc.y * bs - iy);
            M.drawBeam(bctx, pad, age, reduced.matches);
            if (!reduced.matches && age < 2000 && Math.random() < 0.8)
                M.rising(K.fx, pad, 16, M.BEAM_SPARKS, 190);
            if (age < M.LIFT_MS)
                CA.drawAirship(K.city.byId.skyport, t, K.fx, M.tripOf(age));
        }
        bctx.setTransform(bs, 0, 0, bs, -ix, -iy);
        if (wo && wildArt) {
            bctx.setTransform(bs, 0, 0, bs, wo.x * bs - ix, wo.y * bs - iy);
            wildArt.sky(bctx, { x: cam.x - wo.x, y: cam.y - wo.y, w: cam.w, h: ch }, t, k < 0.45 * dpr(), reduced.matches, wildPart);
            bctx.setTransform(bs, 0, 0, bs, -ix, -iy);
        }
        // messengers (world px)
        for (const m of messengers) {
            if (electronic(m)) {
                if (!m.cross && !reduced.matches)
                    NA.pulse(bctx, m.pts, CA.CPAL.amber, Math.min(1, (nowP - m.born) / m.dur), false);
                continue;
            }
            const p = messengerAt(m, nowP);
            if (p.alpha <= 0 || !C.inView(cam, { x: p.x - 12, y: p.y - 30, w: 24, h: 36 }, 0, aspect()))
                continue;
            bctx.globalAlpha = p.alpha;
            if (m.cross)
                CA.drawCourierShip(p.x, p.y - (p.flying ? 0 : 6), t, p.dir);
            else
                CA.drawCourierWalker(p.x, p.y, t, t * 12);
            bctx.globalAlpha = 1;
        }
        bctx.setTransform(1, 0, 0, 1, 0, 0);
        const falls = env.islands && sky0.clear < 1, dot = Math.max(1, Math.round((1.4 * dpr() * bs) / k));
        if (falls && !lit)
            drawWeather(bctx, sky0, { w: bw, h: bh, x: ix, y: iy, scale: bs, dot, near: nearness(cam.w, maxW()) }, nowMs / 1000, reduced.matches);
        vctx.setTransform(1, 0, 0, 1, 0, 0);
        vctx.imageSmoothingEnabled = false;
        vctx.fillStyle = CA.CPAL.void;
        vctx.fillRect(0, 0, W0, H0);
        const up = k / bs;
        // whole display px: a sub-pixel offset resamples the pixel art (a shimmer whenever it changes)
        if (lit) {
            const done = shader.draw(vctx, W0, H0, { from: buf, x: cam.x * bs - ix, y: cam.y * bs - iy, w: cam.w * bs, h: ch * bs, cam: { x: cam.x, y: cam.y, w: cam.w, h: ch },
                time: reduced.matches ? 0 : t, light: choices.light, clock: nowMs / 1000, weather: sky0, ...reliefOf(bs, ix, iy, BW, BH, ch, nowMs, t) });
            if (falls && done) {
                vctx.save();
                drawWeather(vctx, sky0, { w: W0, h: H0, x: cam.x * k, y: cam.y * k, scale: k, dot: Math.max(1, Math.round((dot * k) / bs)), near: nearness(cam.w, maxW()) }, nowMs / 1000, reduced.matches);
                vctx.restore();
            }
            vctx.imageSmoothingEnabled = false;
            if (done) {
                overlay(t, nowMs, k);
                return;
            }
        }
        vctx.drawImage(buf, 0, 0, bw, bh, -Math.round((cam.x * bs - ix) * up), -Math.round((cam.y * bs - iy) * up), bw * up, bh * up);
        overlay(t, nowMs, k);
    }
    // ---------------------------------------------------------- overlay (crisp text, display px)
    const font = (px, w = 600) => `${w} ${px}px "Leelawadee UI", "Noto Sans Thai", Tahoma, "Segoe UI", sans-serif`;
    const mono = (px) => `600 ${px}px Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace`;
    function rr(c, x, y, w, h, rad, fill, stroke, lw = 1) {
        c.beginPath();
        c.moveTo(x + rad, y);
        c.arcTo(x + w, y, x + w, y + h, rad);
        c.arcTo(x + w, y + h, x, y + h, rad);
        c.arcTo(x, y + h, x, y, rad);
        c.arcTo(x, y, x + w, y, rad);
        c.closePath();
        if (fill) {
            c.fillStyle = fill;
            c.fill();
        }
        if (stroke) {
            c.strokeStyle = stroke;
            c.lineWidth = lw;
            c.stroke();
        }
    }
    function clip(c, s, max) {
        if (c.measureText(s).width <= max)
            return s;
        let lo = 0, hi = s.length;
        while (lo < hi) {
            const m = (lo + hi + 1) >> 1;
            if (c.measureText(s.slice(0, m) + '…').width <= max)
                lo = m;
            else
                hi = m - 1;
        }
        return s.slice(0, lo) + '…';
    }
    const S = (wx, wy, k) => ({ x: (wx - cam.x) * k, y: (wy - cam.y) * k });
    const isHot = (kind, sid, id) => [hovered, selected].some((e) => e && e.kind === kind && e.sid === sid && e.id === id);
    /**
     * The mainboard on the Datacenter island, crisp in display px over the pixel-art world (its
     * static layer from a cached bitmap, only dies / LEDs / pulses / numbers drawn per frame; off
     * screen it is not drawn at all). Far away it is its parts and lights; close up every number.
     */
    function drawWorldBoard(c, k, D) {
        if (!dcB || !world.dc || !C.inView(cam, dcB, 54, aspect()))
            return;
        const { hist, info } = boardData();
        const p = S(dcB.x, dcB.y, k), s0 = dcB.s * k;
        renderBoardAt(c, { x: p.x, y: p.y, s: s0 }, dcB.L, hist, info, { cache: boardCache, minPx: 6 * D, lite: s0 < 0.22 * D, full: boardDetail() ? T.city.dc.full : '', hot: boardHot });
    }
    /** The process list (tap the PCH): a small panel with its own ✕, over the world. */
    function drawProcsPanel(c, D) {
        procsBox = procsX = null;
        if (!procsOpen)
            return;
        const W0 = view.width, H0 = view.height, narrow = W0 / D < 640;
        const top = compassBottom() + 8 * D;
        const box = narrow ? { x: 6 * D, y: Math.max(top, H0 * 0.38), w: W0 - 12 * D, h: H0 - Math.max(top, H0 * 0.38) - 6 * D }
            : { x: W0 - Math.min(560 * D, W0 * 0.44) - 8 * D, y: top, w: Math.min(560 * D, W0 * 0.44), h: Math.min(H0 - top - 8 * D, 440 * D) };
        const { hist, info } = boardData();
        const xs = (touchUI ? 36 : 26) * D;
        c.save();
        rr(c, box.x - 2 * D, box.y - 2 * D, box.w + 4 * D, box.h + 4 * D, 8 * D, 'rgba(4,6,12,0.96)', panelKind === 'gpu' ? 'rgba(255,159,128,0.85)' : 'rgba(255,79,216,0.8)', 1.5 * D);
        const head = xs + 8 * D;
        const gpuP = panelKind === 'gpu';
        c.font = font(Math.round(12 * D), 800);
        c.textAlign = 'left';
        c.textBaseline = 'middle';
        c.fillStyle = gpuP ? '#ff9f80' : '#ff9bea';
        c.fillText(clip(c, gpuP ? T.city.dc.nvtop : `PCH · ${T.city.dc.lists}`, box.w - head - 16 * D), box.x + 10 * D, box.y + head / 2);
        const lb = { x: box.x, y: box.y + head, w: box.w, h: box.h - head };
        if (gpuP)
            drawNvtop(c, lb, hist, D);
        else if (hist.last)
            drawBoardLists(c, lb, hist, info, null);
        else {
            c.fillStyle = '#7fb8a4';
            c.fillText(boardPartTip('cpu', null), lb.x + 10 * D, lb.y + 16 * D);
        }
        procsX = { x: box.x + box.w - xs - 6 * D, y: box.y + 4 * D, w: xs, h: xs };
        const cx = procsX.x + xs / 2, cy = procsX.y + xs / 2;
        c.fillStyle = 'rgba(20,24,40,0.95)';
        c.beginPath();
        c.arc(cx, cy, xs / 2, 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = panelKind === 'gpu' ? '#ff9f80' : '#ff9bea';
        c.lineWidth = 1.5 * D;
        c.stroke();
        c.font = font(Math.round(xs * 0.5), 800);
        c.textAlign = 'center';
        c.fillStyle = '#ffffff';
        c.fillText('✕', cx, cy + D * 0.5);
        c.restore();
        procsBox = box;
    }
    function overlay(t, nowMs, k) {
        const c = vctx, D = dpr();
        runHits = [];
        c.save();
        c.scale(k, k);
        c.translate(-cam.x, -cam.y);
        const signalTime = performance.now();
        for (const l of links) {
            const K = countries.get(l.sid);
            if (l.ley || !K?.wc || !C.inView(cam, C.boundsOf(l.path.pts, 24), 0, aspect()))
                continue;
            const messages = K.sleeping ? [] : lineMessages(l.sid, signalTime);
            const working = boardCountries()[l.header]?.working ?? 0;
            NA.fibre(c, l.path, K.wc.color, M.flowOn(flowOf(l.sid), t, K.sleeping ? 0 : working, 0.32), D / k, working, messages, reduced.matches, K.sleeping);
        }
        for (const { from, to, path, cable } of tethers) {
            const A0 = countries.get(from), B = countries.get(to);
            if (!A0?.wc || !B || !C.inView(cam, C.boundsOf(path.pts, 24), 0, aspect()))
                continue;
            const word = N.lastWord(from, to, getState().sessions, getState().links), age = nowMs - word.at, talk = age >= 0 && age < N.TALK_MS ? { age, back: word.back } : null;
            if (cable)
                NA.patchCable(c, path, A0.wc.color, t, D / k, B.sleeping, reduced.matches, talk);
            else
                M.drawTether(c, path, t, A0.wc.color, Math.max(1, D / k), B.sleeping, reduced.matches, NA.talking(talk, reduced.matches));
        }
        c.restore();
        wildNames(c, k, D);
        // the plug, or the crystal of a ley-line, covers the end of the line
        drawWorldBoard(c, k, D);
        const fs = Math.max(Math.round(10 * D), Math.round(k * 3.7));
        c.textBaseline = 'middle';
        c.textAlign = 'center';
        const shown = [...countries.values()].filter((K) => (K.city && K.wc && countryInView(K, 0)));
        // zoomed far out (overview of many countries): only the banners, plus agents that need you
        const far = tooFar(k);
        const plaques = [];
        for (const K of shown) {
            const ox = K.wc.x, oy = K.wc.y, city = K.city, s = getSession(K.sid);
            const inV = (r) => C.inView(cam, { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h }, 0, aspect());
            if (K.node) {
                c.save();
                c.translate((ox - cam.x) * k, (oy - cam.y) * k);
                c.scale(k, k);
                const size = sizeNow(K), below = () => { c.save(); if (size) {
                    c.beginPath();
                    c.rect(-20, size.base - 28, K.node.width + 40, size.all - size.base + 28);
                    c.clip();
                    c.translate(0, size.base - K.node.baseHeight);
                } };
                below();
                NA.drawExpansions(c, K.node, T.runs, nowMs, reduced.matches, K.sleeping);
                if (K.node.bay)
                    NA.drawBay(c, K.node.bay, T, (aid) => jobBy(s, aid), nowMs, reduced.matches, (id) => isHot('job', K.sid, id));
                c.restore();
                const limit = limitOn(K, nowMs);
                if (size) {
                    c.save();
                    NA.withinBoard(c, size.base);
                }
                NA.nodeLabels(c, K.node, T.island, headName(s, T.island.main), k, D, (kind, id) => kind === 'agent' ? isHot(kind, undefined, K.sid + '/' + id) : isHot(kind, K.sid, id), nowMs, restsNow(K, limit, nowMs), (sid) => countries.get(sid)?.wc?.name || getSession(sid)?.label || '');
                if (size)
                    c.restore();
                if (limit) {
                    const r = limitLabel(c, boardOf(K), limit, T.island.limit, nowMs, env.alarmRings?.());
                    runHits.push({ kind: 'alarm', id: limit.of, sid: K.sid, ui: true, x: (ox + r.x - cam.x) * k, y: (oy + r.y - cam.y) * k, w: r.w * k, h: r.h * k });
                }
                c.restore();
                continue;
            }
            // hovered / selected building outline
            for (const e of [hovered, selected]) {
                if (!e || e.sid !== K.sid || (e.kind !== 'building' && e.kind !== 'amenity' && e.kind !== 'repo' && e.kind !== 'landmark' && e.kind !== 'control'))
                    continue;
                const b = e.kind === 'landmark' || e.kind === 'control' ? city.landmarks.find((m) => m.id === e.id) : e.kind === 'amenity' ? city.amenities.find((a) => a.id === e.id) : city.byId[e.id];
                if (!b)
                    continue;
                const p = S(ox + b.x, oy + b.y, k);
                c.shadowColor = CA.CPAL.cyan;
                c.shadowBlur = 8 * D;
                rr(c, p.x, p.y, b.w * k, b.h * k, 6 * D, null, e === selected ? '#ffffff' : 'rgba(62,240,255,0.9)', 1.5 * D);
                c.shadowBlur = 0;
            }
            if (countries.size === 1 || C.BLOCK_W * k >= 32 * D) {
                houseSigns(c, K, k, D, plaques);
                quarterSigns(c, K, s, k, D, plaques);
            }
            boardPlaque(c, K, k, D, plaques);
            // Ding! at the gate
            const mail = K.frameInfo.mail;
            if (mail && mail.age > 850 && mail.age < 2200) {
                const g = city.byId.gate.body;
                const p = S(ox + g.x + g.w - 14, oy + g.y - (mail.age - 850) / 200, k), fs = Math.max(Math.round(12 * D), Math.round(k * 4));
                c.font = font(fs, 800);
                c.lineWidth = fs * 0.3;
                c.lineJoin = 'round';
                c.strokeStyle = 'rgba(10,16,34,0.9)'; // over the sign of the gate
                c.strokeText(T.mail.ding, p.x, p.y - fs * 2.2);
                c.fillStyle = '#9ff6ff';
                c.fillText(T.mail.ding, p.x, p.y - fs * 2.2);
            }
            // Zzz over a sleeping citadel
            if (K.sleeping) {
                const b = city.byId.citadel.body;
                c.font = font(Math.max(Math.round(12 * D), Math.round(k * 7)), 800);
                for (let i = 0; i < 3; i++) {
                    const ph = (t * 0.6 + i / 3) % 1;
                    const p = S(ox + b.x + b.w / 2 + 6 + ph * 14 + i * 4, oy + b.y - 10 - ph * 26, k);
                    c.globalAlpha = Math.sin(ph * Math.PI);
                    c.fillStyle = '#c9d4ff';
                    c.fillText(i === 2 ? 'Z' : 'z', p.x, p.y);
                }
                c.globalAlpha = 1;
            }
        }
        const dcBox = dcLabel(c, k, D);
        if (dcBox)
            plaques.push(dcBox);
        const flags = layoutBanners(c, k, D, nowMs);
        const placed = [...plaques, ...flags.map((b) => b.box)];
        for (const K of shown)
            if (!K.node && getSession(K.sid))
                agentLabels(c, t, nowMs, K, k, fs, D, placed, far);
        // zoomed out, a courier is a few px: a glowing scroll marker keeps it visible
        if (k < 1.2) {
            const nowP = performance.now();
            for (const m of messengers) {
                if (electronic(m))
                    continue;
                const p = messengerAt(m, nowP);
                if (p.alpha <= 0)
                    continue;
                const q = S(p.x, p.y - 8, k);
                c.globalAlpha = p.alpha;
                c.fillStyle = 'rgba(255,194,71,0.25)';
                c.beginPath();
                c.arc(q.x, q.y, 7 * D, 0, Math.PI * 2);
                c.fill();
                c.fillStyle = '#f4ecd0';
                c.fillRect(q.x - 4 * D, q.y - 2 * D, 8 * D, 4 * D);
                c.fillStyle = CA.CPAL.amber;
                c.fillRect(q.x - 5 * D, q.y - 2 * D, D, 4 * D);
                c.fillRect(q.x + 4 * D, q.y - 2 * D, D, 4 * D);
                c.globalAlpha = 1;
            }
        }
        drawBanners(c, D, flags);
        for (const { K, pad, age } of beams(performance.now())) { // and shines through a herald board in front of it
            const p = S(K.wc.x + pad.x, K.wc.y + pad.y, k), half = 75 * k, over = flags.filter(({ box: b }) => b.x < p.x + half && b.x + b.w > p.x - half && b.y < p.y && b.y + b.h > p.y - M.BEAM_H * k);
            if (!over.length)
                continue;
            c.save();
            c.beginPath();
            for (const { box: b } of over)
                c.rect(b.x, b.y, b.w, b.h);
            c.clip();
            c.translate(p.x - pad.x * k, p.y - pad.y * k);
            c.scale(k, k);
            M.drawBeam(c, pad, age, reduced.matches);
            c.restore();
        }
        if (moving)
            drawMoving(c, k, D);
        drawCompass(c);
        minimap(c, D);
        drawProcsPanel(c, D); // over the minimap (it has its own ✕)
        if (nowMs < hintUntil) {
            c.font = font(Math.round(11 * D), 600);
            c.textAlign = 'left';
            const mr = miniRect();
            // wrapped at the " · " breaks (never cut): on a phone the touch hint takes two or three lines
            const left = mr && mr.x < 10 * D ? mr.w + 16 * D : 8 * D;
            const lines = wrapHint(c, touchUI ? T.city.hintTouch : T.city.hint, view.width - (mr?.w || 0) - 36 * D);
            const lh = 16 * D;
            const w = Math.max(...lines.map((l) => c.measureText(l).width)) + 14 * D, h = lines.length * lh + 6 * D;
            rr(c, left, view.height - 8 * D - h, w, h, 6 * D, 'rgba(8,11,24,0.8)', 'rgba(62,240,255,0.5)', D);
            c.fillStyle = '#c7cfe8';
            lines.forEach((l, i) => c.fillText(l, left + 7 * D, view.height - 8 * D - h + 3 * D + lh * (i + 0.5)));
            c.textAlign = 'center';
        }
        if (!countries.size) {
            c.font = font(Math.round(13 * D));
            c.fillStyle = '#c7cfe8';
            c.fillText(T.empty, view.width / 2, view.height * 0.6);
        }
    }
    /** Every island that can be moved has a frame; the one in the hand is seen where it is held, over a frame where it will lie. */
    function drawMoving(c, k, D) {
        const held = drag?.moved ? drag.island : null;
        c.save();
        c.lineWidth = 2 * D;
        c.setLineDash([8 * D, 6 * D]);
        for (const K of countries.values()) {
            if (!K.wc || !K.city)
                continue;
            const L = K.city.land, mine = held?.K === K, p = S(K.wc.x + L.x, K.wc.y + L.y, k);
            c.strokeStyle = mine ? '#ffffff55' : A.hexA(K.wc.color, 0.9);
            c.strokeRect(p.x, p.y, L.w * k, L.h * k);
        }
        if (held?.at && held.spot && held.K.wc) {
            const { K, at, spot } = held, L = K.city.land, a = S(at.x, at.y, k), z = S(spot.x + L.x, spot.y + L.y, k);
            c.setLineDash([]);
            c.lineWidth = 3 * D;
            c.strokeStyle = '#7dffb2';
            c.fillStyle = '#7dffb226';
            c.fillRect(z.x, z.y, L.w * k, L.h * k);
            c.strokeRect(z.x, z.y, L.w * k, L.h * k);
            c.globalAlpha = 0.75;
            c.drawImage(K.node ? layerOf(K) : villageOf(K), a.x, a.y, K.city.w * k, K.city.h * k);
        }
        c.restore();
    }
    /** The work done in a house of a village: its colour, how many are at it, and when a call last reached it. */
    function workAt(K, id) {
        const b = K.city.byId[id];
        if (!b)
            return null; // an amenity
        const st = b.stations[0], repo = b.repo;
        return { b, st, repo, color: repo ? CA.repoColor(repo) : (NA.signs[st] || CA.PLACES[id]).color, n: K.frameInfo.n[id] || 0, rang: K.rang?.[id] ?? -Infinity };
    }
    const widths = new Map();
    function widthOf(c, s) {
        const key = c.font + s;
        let w = widths.get(key);
        if (w === undefined) {
            if (widths.size > 900)
                widths.clear();
            widths.set(key, w = c.measureText(s).width);
        }
        return w;
    }
    /**
     * The signs over the houses of a village: the words, pictures and colours of the stations of a
     * computer node, so both kinds of island read the same. A sign is lit while somebody works there and
     * blinks with every call. Close up, or pointed at, it also says what the house is.
     */
    function houseSigns(c, K, k, D, plaques) {
        const { city, wc } = K, dark = nightOf(K) > 0.6, nowP = performance.now(), names = T.city.legend, words = T.island;
        const fs = Math.round(Math.max(9.5 * D, Math.min(14 * k, 24 * D))), u = Math.max(1, Math.round(fs / 9)), h = Math.round(fs * 1.55), close = C.BLOCK_W * k > 200 * D;
        const board = (b, up, text, more, icon, color, n, blink, hot) => {
            if (!C.inView(cam, { x: wc.x + b.x - 20, y: wc.y + b.y - 60, w: b.w + 40, h: b.h + 60 }, 0, aspect()))
                return;
            const room = (b.w + 14) * k, iw = icon ? icon[0].length * u + fs * 0.4 : 0;
            c.font = font(fs, 800);
            if (n > 1)
                text += ` ×${n}`;
            if (more && (hot || (close && widthOf(c, `${text} · ${more}`) + iw + fs < b.w * k)))
                text += ` · ${more}`;
            else if (!hot && widthOf(c, text) > room - fs)
                text = clip(c, text.split(' · ')[0], Math.max(room - fs, 5 * fs)); // a repo without its branch
            const tw = widthOf(c, text), pic = icon && (hot || tw + iw + fs <= room) ? icon : null;
            const w = Math.round(tw + (pic ? iw : 0) + fs), p = S(wc.x + b.x + b.w / 2, wc.y + b.y + up, k), x = Math.round(p.x - w / 2), y = Math.round(p.y - h);
            const on = blink ?? n > 0;
            if (on) {
                c.shadowColor = color;
                c.shadowBlur = (dark ? 14 : 8) * D;
            }
            rr(c, x, y, w, h, fs * 0.3, on ? color : dark ? '#262b47' : '#fff3da', hot ? '#ffffff' : on ? (dark ? '#ffffff' : '#3a2a1c') : dark ? '#7b83ad' : '#9a6f49', Math.max(1, Math.round(1.25 * D)));
            c.shadowBlur = 0;
            const ink = on ? '#14202e' : dark ? '#f1ead9' : '#3a2a1c';
            let left = x + fs / 2;
            if (pic) {
                c.fillStyle = on ? ink : dark ? color : A.mixHex(color, '#3a2a1c', 0.45);
                const top = Math.round(y + (h - pic.length * u) / 2);
                pic.forEach((row, j) => { for (let i = 0; i < row.length; i++)
                    if (row[i] === '1')
                        c.fillRect(Math.round(left) + i * u, top + j * u, u, u); });
                left += iw;
            }
            c.textAlign = 'left';
            c.fillStyle = ink;
            c.fillText(text, left, y + h / 2 + fs * 0.04);
            c.textAlign = 'center';
            if (n || hot)
                plaques.push({ x, y, w, h });
            return { x: p.x, y, w: room, h };
        };
        if (city.yard)
            golemBoards(c, K, k, D, fs, dark, plaques, board);
        const running = (getSession(K.sid)?.background || []).filter((j) => j.endedAt === null);
        for (const b of [...city.buildings, ...city.repoBlocks]) {
            const w = workAt(K, b.id), repo = b.repo, hot = isHot(repo ? 'repo' : 'building', K.sid, b.id);
            const at = K.sleeping ? running.filter((j) => houseOf(K, j) === b.id).length : w.n;
            if (K.sleeping && !hot && !at)
                continue;
            const st = b.id === 'citadel' && K.frameInfo.recycle ? 'recycle' : b.stations[0];
            const text = repo ? b.label : words.places[b.id] || words.stations[st] || b.id;
            const icon = repo ? CA.PLACES.repo.icon : (NA.signs[b.stations[0]] || CA.PLACES[b.id]).icon;
            board(b, b.id === 'citadel' ? -20 : 5, text, repo ? '' : (names[b.id] || [''])[0], icon, w.color, at, reduced.matches ? null : NA.flicker(nowP - w.rang), hot);
        }
        // the market, the temple, the garden and the power plant do no work: their names on request, or close up
        for (const a of city.amenities) {
            const hot = isHot('amenity', K.sid, a.id);
            if (hot || (close && !K.sleeping))
                board(a, a.id === 'power' ? -4 : 5, (names[AMENITY_LEGEND[a.id] || a.id] || [a.id])[0], '', null, '#ffc247', 0, null, hot);
        }
    }
    /**
     * Below every golem a board of wood: what it works on, for how long and how far it is. From afar the time
     * over a bar, then the name too, and what the job wrote last on a strip of paper as soon as it can be read.
     */
    function golemBoards(c, K, k, D, fs, dark, plaques, sign) {
        const t = now(), all = plates(K), live = all.filter((p) => p.job?.state === 'running').length + (K.moreJobs || 0), yard = K.city.yard;
        if (live || !K.sleeping)
            sign(yard, 2, T.jobs.title, live ? '' : T.jobs.none, CA.PLACES.yard.icon, colors.running, live, null, false);
        const wood = dark ? '#3b3049' : '#e9cfa3', edge = dark ? '#8d7aa8' : '#8a5f3c', text = dark ? '#f6eedd' : '#33241a', soft = dark ? '#c3b8d6' : '#6d5440', paper = dark ? '#241d30' : '#fff8e6';
        const tint = (j) => (dark ? colors[j.state] : INKS[j.state]);
        for (const { job: j, box } of all) {
            if (!j || !C.inView(cam, { x: K.wc.x + box.x, y: K.wc.y + box.y, w: box.w, h: box.h + 30 }, 0, aspect()))
                continue;
            const w = Math.round(box.w * k - 2 * D), named = w > 7 * fs, out = w > 9 * fs ? lastOutput(j, t, T) : null, pad = fs * 0.5, bar = Math.max(3, Math.round(fs * 0.32));
            const h0 = Math.round(fs * (out ? 3.5 : named ? 2.5 : 1.8)), h = h0 + (named ? Math.round(fs * 1.05) : 0), p = S(K.wc.x + box.x + box.w / 2, K.wc.y + G.footOf(box).y + 7, k), x = Math.round(p.x - w / 2), y = Math.round(p.y), left = x + pad, right = x + w - pad;
            plaques.push({ x, y, w, h });
            runHits.push({ x, y, w, h, kind: 'job', sid: K.sid, id: j.id });
            for (const px of [x + w * 0.2, x + w * 0.8]) {
                c.fillStyle = edge;
                c.fillRect(Math.round(px), y - 4 * D, 2 * D, 4 * D);
            } // it hangs on two pegs
            rr(c, x, y, w, h, fs * 0.25, wood, isHot('job', K.sid, j.id) ? '#ffffff' : edge, Math.max(1, Math.round(1.25 * D)));
            c.fillStyle = tint(j);
            c.fillRect(x + D, y + fs * 0.25, Math.max(2, 2 * D), h - fs * 0.5);
            const time = lasted(j, t), line = y + fs * (named ? 0.85 : 0.75), low = y + h0 - fs * 0.75, far = share(j);
            c.font = font(fs * 0.88, 700);
            c.fillStyle = text;
            if (named) {
                c.textAlign = 'right';
                c.fillText(time, right, line);
                c.textAlign = 'left';
                c.font = font(fs * 0.92, 800);
                c.fillText(clip(c, j.label || T.jobs.title, right - left - widthOf(c, time) - pad), left + D, line);
            }
            else
                c.fillText(time, x + w / 2, line);
            if (named) {
                c.font = font(fs * 0.76, 700);
                c.textAlign = 'left';
                c.fillStyle = soft;
                c.fillText(clip(c, clock(j), right - left), left + D, y + h - fs * 0.72);
            } // from when to when
            const groove = (from, to, mid) => {
                const top = Math.round(mid - bar / 2), wide = to - from;
                if (wide < 2 * bar)
                    return;
                if (far !== null) {
                    rr(c, from, top, wide, bar, bar / 2, dark ? '#1d1728' : '#c4a273');
                    if (far > 0)
                        rr(c, from, top, Math.max(bar, wide * far), bar, bar / 2, tint(j));
                    return;
                }
                if (j.state !== 'running')
                    return;
                const n = Math.max(3, Math.floor(wide / (bar * 2.6))), at = reduced.matches ? 0 : (t / 260) % (n + 3); // a light walks along: it runs, and does not say how far it is
                for (let i = 0; i < n; i++) {
                    const near = Math.max(0, 1 - Math.abs(at - i - 1) / 2);
                    c.globalAlpha = 0.25 + 0.75 * near;
                    c.fillStyle = tint(j);
                    c.fillRect(Math.round(from + (i + 0.5) * wide / n - bar / 2), top, bar, bar);
                }
                c.globalAlpha = 1;
            };
            if (!named)
                groove(left, right, y + h - bar * 1.3);
            else if (out) {
                c.font = font(fs * 0.78, 600);
                c.textAlign = 'right';
                c.fillStyle = soft;
                const after = j.state === 'running' ? out.after : out.before, end = right - widthOf(c, after) - pad, tall = Math.round(fs * 1.5), top = Math.round(low - tall * 0.62);
                if (j.state !== 'running')
                    c.fillStyle = tint(j);
                c.fillText(after, right, top + tall / 2);
                rr(c, left + D, top, end - left - D, tall, 2 * D, paper, edge, Math.max(1, D * 0.75));
                c.font = mono(fs * 0.76);
                c.textAlign = 'left';
                c.fillStyle = text;
                c.fillText(clip(c, out.line, end - left - D - fs * 0.8), left + D + fs * 0.4, top + tall / 2 + D * 0.5);
            }
            else {
                c.font = font(fs * 0.8, 700);
                c.textAlign = 'right';
                c.fillStyle = j.state === 'running' ? soft : tint(j);
                const note = jobNote(j, t, T), short = clip(c, note, (right - left) * 0.75);
                c.fillText(short, right, low);
                groove(left + D, right - c.measureText(short).width - pad, low);
            }
            c.textAlign = 'center';
        }
        if (K.moreJobs) {
            const p = S(K.wc.x + yard.x + yard.w, K.wc.y + yard.y + 14, k);
            c.font = font(fs, 800);
            c.textAlign = 'right';
            c.lineWidth = 3 * D;
            c.strokeStyle = '#1a1626';
            const more = `+${K.moreJobs} ${T.jobs.more}`;
            c.strokeText(more, p.x, p.y);
            c.fillStyle = '#ffffff';
            c.fillText(more, p.x, p.y);
            c.textAlign = 'center';
        }
    }
    /** The Datacenter's name plate over its island (with the live CPU when the sample is fresh). */
    function dcLabel(c, k, D) {
        const dc = world.dc;
        if (!dc || !C.inView(cam, dc, 0, aspect()))
            return null;
        const sys = sysInfo();
        let name = T.city.dc.name + (sys && sys.on ? ` · CPU ${Math.round(sys.cpu || 0)}%` : '');
        const fs1 = Math.round((countries.size > 1 ? 12 : 11) * D);
        c.font = font(fs1, 800);
        let w = c.measureText(name).width + fs1 * 1.4;
        const h = fs1 * 1.6;
        // Keep the plaque off north-facing fibres. At close range the PCB has its own title.
        let x = dc.core.x;
        if (dcB?.L.ports.some(p => p.side === 'top')) {
            if (boardDetail())
                return null;
            const gap = dcB.L.ports.filter(p => p.side === 'top').map(p => p.x).sort((a, b) => a - b);
            const ends = [0, ...gap, dcB.L.BW];
            const safe = ends.slice(1).map((x, i) => ({ x: (ends[i] + x) / 2, w: x - ends[i] })).sort((a, b) => b.w - a.w)[0];
            if (safe.w * k * dcB.s < w + 24 * D) {
                name = T.city.dc.name;
                w = c.measureText(name).width + fs1 * 1.4;
                if (safe.w * k * dcB.s < w + 24 * D)
                    return null;
            }
            x = dcB.x + safe.x * dcB.s;
        }
        const p = S(x, dc.land.y - 8, k);
        const hot = isHot("control", undefined, "datacenter");
        const box = { x: p.x - w / 2, y: p.y - h, w, h };
        rr(c, box.x, box.y, w, h, h * 0.3, 'rgba(8,11,24,0.88)', hot ? '#ffffff' : CA.CPAL.cyan, D * 1.5);
        c.textAlign = 'center';
        c.fillStyle = '#9ff6ff';
        c.fillText(name, p.x, box.y + h / 2);
        return box;
    }
    /** Split a " · "-separated hint into lines no wider than max (a part wider than max is clipped). */
    function wrapHint(c, text, max) {
        const parts = String(text).split(' · ');
        const lines = [];
        let cur = '';
        for (const p of parts) {
            const next = cur ? cur + ' · ' + p : p;
            if (!cur || c.measureText(next).width <= max)
                cur = next;
            else {
                lines.push(cur);
                cur = p;
            }
        }
        if (cur)
            lines.push(cur);
        return lines.map((l) => clip(c, l, max));
    }
    function runOf(K, q) {
        return q.kind === 'workflow' ? K.wc?.runs?.visible.find(r => r.id === q.key.slice(3)) : undefined;
    }
    /** Looked up on every draw: the name of a run can arrive after its quarter was built. */
    const quarterName = (K, q) => runOf(K, q)?.name || q.label;
    // quarter signs + street plaques: the quarter sign goes first; a street
    // plaque that would cover it moves onto the sign's row, right of the sign
    function quarterSigns(c, K, s, k, D, plaques) {
        const ox = K.wc.x, oy = K.wc.y;
        const pfs = Math.round(Math.max(9.5 * D, Math.min(11 * k, 18 * D))), dark = nightOf(K) > 0.6;
        const signs = new Map();
        const at = now();
        const inV = (r) => C.inView(cam, { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h }, 0, aspect());
        c.textAlign = 'left';
        c.font = font(pfs, 800);
        for (const q of K.city.quarters) {
            if (!inV(q))
                continue;
            const run = runOf(K, q);
            const qt = run ? runPlaque(run, q.label, at, T.runs) : q.label;
            const qp = S(ox + q.x + 6, oy + q.y + C.QUARTER_HEAD / 2, k);
            if (run)
                qp.y -= Math.max(0, pfs * 1.3 + 2 * D - (C.QUARTER_HEAD / 2 + 4) * k);
            const qw = Math.min(c.measureText(qt).width + pfs, Math.max(160 * D, (q.w - 12) * k));
            if (run)
                qp.x = Math.max(2 * D, Math.min(qp.x, view.width - qw - 2 * D));
            const sign = { x: qp.x, y: qp.y - pfs * 0.65, w: qw, h: pfs * 1.3 };
            if (placeLabel(plaques, sign) === null)
                continue;
            signs.set(q, sign);
            if (run)
                runHits.push({ ...sign, kind: 'run', sid: K.sid, id: run.id });
            c.globalAlpha = run?.end != null ? 0.72 : 1;
            if (run)
                rr(c, sign.x, sign.y, qw, sign.h, pfs * 0.3, 'rgba(8,11,24,0.88)', 'rgba(155,123,255,0.9)', D);
            else
                rr(c, sign.x, sign.y, qw, sign.h, pfs * 0.3, dark ? '#262b47' : '#fff3da', dark ? '#7b83ad' : '#9a6f49', D);
            c.fillStyle = run ? colors[run.state] : dark ? '#f1ead9' : '#3a2a1c';
            c.fillText(qt, qp.x + pfs / 2, qp.y, qw - pfs);
            c.globalAlpha = 1;
        }
        for (const q of K.city.quarters) {
            if (!inV(q))
                continue;
            let first = true;
            const run = runOf(K, q);
            for (const [index, st] of q.streets.entries()) {
                const phase = run?.phases[index];
                if (!st.label && !phase)
                    continue;
                const done = st.houses.filter((h) => !s || !s.agents[h.aid] || s.agents[h.aid].status === 'done').length;
                const txt = phase ? (phase.name || T.runs.other).toUpperCase() + ' · ' + T.runs[phase.state]
                    + (phase.state === 'coming' ? '' : ' · ' + elapsed(phase, at) + ' · ' + progress(phase, T.runs))
                    : plaqueText(st.label.toUpperCase(), `${done}/${st.houses.length}`, (x) => c.measureText(x).width, Math.max(80 * D, 110 * k));
                const w = Math.min(c.measureText(txt).width + pfs, Math.max(160 * D, (q.w - 20) * k));
                let p = S(ox + q.x + 12, oy + st.y + 4, k);
                if (phase)
                    p.x = Math.max(2 * D, Math.min(p.x, view.width - w - 2 * D));
                let box = { x: p.x, y: p.y - pfs * 0.65, w, h: pfs * 1.3 };
                if (placeLabel(plaques, box) === null) {
                    const sg = first && signs.get(q);
                    if (!sg)
                        continue;
                    p = { x: sg.x + sg.w + 4 * D, y: sg.y + sg.h / 2 };
                    if (p.x + w > view.width)
                        p = { x: S(ox + q.x + 12, 0, k).x, y: sg.y + sg.h + 2 * D + pfs * 0.65 };
                    box = { x: p.x, y: p.y - pfs * 0.65, w, h: pfs * 1.3 };
                    if (placeLabel(plaques, box) === null)
                        continue;
                }
                first = false;
                rr(c, box.x, box.y, w, box.h, pfs * 0.3, 'rgba(8,11,24,0.88)', st.color, D);
                if (run)
                    runHits.push({ ...box, kind: 'run', sid: K.sid, id: run.id, act: String(index) });
                c.globalAlpha = run?.end != null ? 0.72 : 1;
                c.fillStyle = phase ? colors[phase.failed ? 'failed' : phase.state] : st.color;
                c.fillText(txt, p.x + pfs / 2, p.y, w - pfs);
                c.globalAlpha = 1;
            }
        }
        c.textAlign = 'center';
    }
    const crewColor = { working: '#ffe066', idle: '#7ff0e0', waiting: '#ffc247', done: '#8a93b8' }, crewIcon = { working: '⚒', idle: '☕', waiting: '✋', done: '✓' };
    /** A country's own status row (its banner): the main agent, its sub-agents working / idle / waiting, then ctx · cost · branch. */
    function statusSegs(K, nowMs) {
        const st = countryStatus(getSession(K.sid), nowMs), { main, subs } = crewStatus(getSession(K.sid), nowMs);
        const dash = '—', dim = '#8a93b8', sep = [' · ', '#5b6588'];
        const pc = st.ctx == null ? dim : st.ctx < 50 ? '#7dff9a' : st.ctx < 80 ? '#ffe066' : '#ff6b6b';
        // agents first (always known), then what the status line knows: unknown values are left out
        // here (the herald board shows them as "—"), so a narrow banner keeps what matters
        const kind = foreignAgent(getSession(K.sid));
        const out = [...(kind ? [[kind.name, kind.color], sep] : []), [T.monitor.mainShort + ' ', dim], main ? [crewIcon[main], crewColor[main]] : [dash, dim]];
        if (subs.total) {
            out.push(sep, [T.monitor.subShort + ' ', dim], [`⚒${subs.working}`, crewColor.working], [' ', dim], [`☕${subs.idle}`, crewColor.idle]);
            if (subs.waiting)
                out.push([' ', dim], [`✋${subs.waiting}`, crewColor.waiting]);
        }
        const jobs = getSession(K.sid)?.background?.filter((j) => j.endedAt === null).length;
        if (jobs)
            out.push([' ', dim], [`⚙${jobs}`, colors.running]);
        if (st.ultra)
            out.push(sep, ['⚡ULTRA', '#ff4fd8']);
        if (st.perm)
            out.push(sep, [permLabel(st.perm), permColor(st.perm)]);
        if (st.ctx != null)
            out.push(sep, [`${T.city.status.ctx} ${st.ctxEst ? '≈' : ''}${st.ctx}%`, pc]);
        if (st.cost != null)
            out.push(sep, [`${st.costEst ? '≈' : ''}$${st.cost.toFixed(2)}`, '#ffd479']);
        if (st.branch)
            out.push(sep, [`⎇ ${st.branch}`, '#e59cff']);
        if (st.ctx == null && st.cost == null && !st.branch)
            out.push(sep, [dash, dim]);
        return out;
    }
    const segsText = (segs) => segs.map(([x]) => x).join('');
    /** Sizes of the herald boards in px: `low` = the height of a folded one, `wide` × `tall` = room for a full
     * one, `text` = how long a name may get over an island of that width. */
    function boardSizes(D) {
        const bfs = Math.round((countries.size > 1 ? 12 : 11) * D), sfs = Math.round(bfs * 0.92), rowH = bfs * 1.6;
        const narrow = view.width / D < 700;
        return { bfs, sfs, rowH, narrow, low: rowH + sfs * 1.45, wide: Math.min(400 * D, view.width * (narrow ? 0.92 : 0.4)), tall: rowH + 129 * D,
            text: (land) => Math.max(80 * D, land - rowH - bfs * 2) };
    }
    /** Zoomed out this far, only banners (and the agents that need you) are worth their room. */
    const tooFar = (k) => countries.size > 1 && C.BLOCK_W * k < 40 * dpr();
    /** The lines that lie in the sea. A board keeps clear of them, while a ley-line passes behind it. */
    const fibres = () => links.filter((l) => !l.ley).map((l) => l.pts);
    let pins = {}, pinSig = '', worldK = 1;
    /** Where the boards stand on their coasts: settled for this world and this view, never for the camera. */
    function settleBoards(list, D) {
        const sig = [worldSig, view.width, view.height, D, ...list.map((K) => `${K.sid} ${isFolded(K) ? 'fold' : recall(boardFold, K) || ''}`)].join('|');
        if (sig === pinSig)
            return;
        pinSig = sig;
        const { bfs, rowH, low, wide, tall, text } = boardSizes(D), all = landRect();
        worldK = Math.min(view.width / all.w, (view.height * 0.85) / all.h);
        const found = W.pinBoards(list.map((K) => {
            const L = K.city.land;
            // on the map a banner is widest with the whole world in view, a full board as soon as it is unfolded
            const open = recall(boardFold, K) === 'open' ? worldK : Math.max(worldK, Math.min(view.width / L.w, (view.height * 0.7) / L.h));
            const banner = { w: Math.min(240 * D, text(L.w * worldK) + 2 * rowH + bfs * 1.4) / worldK, h: low / worldK };
            const full = { w: Math.max(banner.w, wide / open), h: Math.max(banner.h, tall / open) };
            return { x: K.wc.x + L.x, w: L.w, y: K.wc.y + L.y - 8, sizes: isFolded(K) ? [banner] : [full, banner] };
        }), fibres(), { x: all.x + (all.w - view.width / worldK) / 2, w: view.width / worldK }, (6 * D) / worldK);
        pins = Object.fromEntries(list.map((K, i) => [K.sid, found[i]]));
    }
    /**
     * Every country's herald board, over its island (tap = fly there; the chevron folds / unfolds it,
     * remembered per country): the flag and name, then that country's own status line, repos, agents
     * and phases, edged in the country colour. Folded (the default on a phone), zoomed far out, or
     * where it would cover another board, an island or a fibre, it is the compact banner: the name and
     * one status row (ctx · cost · branch · agents). A board stands on the map: it leaves the view with
     * its island and never slides after the camera. A hand can put it anywhere else on the map.
     */
    function layoutBanners(c, k, D, nowMs) {
        const list = [...countries.values()].filter((K) => !!(K.city && K.wc));
        if (!list.length)
            return [];
        const own = boardSizes(D), { low, tall, text } = own, gap = 3 * D;
        settleBoards(list, D);
        const compact = (b) => { b.lines = null; b.box.h = low; size(b); };
        function size(b) {
            // a banner has the size of the others, an open board the one that a hand gave it
            const z = b.lines ? sizeOf(b.K) : 1, narrow = own.narrow, px = z === 1 ? Math.round : (v) => Math.round(v * 10) / 10;
            const bfs = px(own.bfs * z), rowH = own.rowH * z, fw = rowH, wide = own.wide * z, sfs = own.sfs;
            Object.assign(b, { bfs, rowH, fw });
            c.font = font(bfs, 800);
            b.txt = clip(c, b.full, b.max * z);
            const titleW = fw + c.measureText(b.txt).width + bfs * 1.4 + rowH; // + the chevron
            if (b.lines) {
                let lf = px((narrow ? 9.5 : 10) * D * z);
                c.font = mono(lf);
                const natural = Math.max(...b.lines.map((segs) => c.measureText(segsText(segs)).width));
                if (natural + lf > wide) {
                    lf = Math.max(px(7 * D * z), Math.floor((lf * (wide - lf)) / natural));
                    c.font = mono(lf);
                }
                b.lf = lf;
                b.lh = lf * 1.35;
                const w = Math.max(...b.lines.map((segs) => c.measureText(segsText(segs)).width)) + lf * 1.5;
                b.box.w = Math.min(wide, Math.max(titleW, w));
                b.box.h = rowH + b.lines.length * b.lh + lf * 0.6;
            }
            else {
                c.font = font(sfs, 700);
                const sw = Math.min(b.max, c.measureText(segsText(b.status)).width) + bfs + rowH;
                b.box.w = Math.max(titleW, sw);
            }
        }
        /** In px of the whole map at this scale: the camera plays no part before the very end. */
        function place(b) {
            const { K, box } = b, L = K.city.land, at = pins[K.sid], held = drag?.moved && drag.size?.K === K && b.lines ? drag.size : null;
            // its size is being changed: the upper left corner stays, the lower one is what is remembered
            if (held)
                remember(boardPos, K, [held.x - K.wc.x - L.x, held.y + box.h / k - K.wc.y - L.y + 8].map((v) => Math.round(v * 10) / 10));
            const off = recall(boardPos, K);
            b.moved = !!off;
            box.x = off ? (K.wc.x + L.x + off[0]) * k : (K.wc.x + L.x + at * L.w) * k - at * box.w;
            box.y = (K.wc.y + L.y - 8 + (off ? off[1] : 0)) * k - box.h;
        }
        const inSea = fibres();
        const covers = ({ x, y, w, h }) => list.some((K) => K.node && x < (K.wc.x + K.wc.w) * k && x + w > K.wc.x * k
            && y < (K.wc.y + K.wc.h - 30) * k && y + h > (K.wc.y + 60) * k)
            || W.spansAt(inSea, y / k, (y + h) / k).some(([a, z]) => a * k < x + w && z * k > x);
        // the island that the camera frames (null = all of them)
        const solo = dcFly ? '' : countries.size === 1 ? list[0].sid : flySid;
        const starred = (K) => (choices.kept.has(foldKey(K)) ? '★ ' : '') + (starterOf(K.sid) ? '↳ ' : '') + K.wc.name;
        const byHand = (K) => recall(boardFold, K) === 'open';
        const out = list.map((K) => {
            const s = getSession(K.sid);
            const b = { K, box: { x: 0, y: 0, w: 0, h: low }, full: starred(K) + (K.sleeping ? ` · ${T.city.asleep}` : ''), name: starred(K), max: text(K.city.land.w * k), fw: 0, bfs: 0, status: statusSegs(K, nowMs), sfs: own.sfs, rowH: 0,
                lines: s && (byHand(K) || (!tooFar(k) && !isFolded(K))) ? boardLines(s, nowMs) : null, lf: 0, lh: 0, moved: false };
            size(b);
            place(b);
            if (b.lines)
                K.tall = b.box.h / sizeOf(K); // the camera does not make room for a bigger one
            if (b.lines && !b.moved && !byHand(K) && K.sid !== solo && covers(b.box)) {
                compact(b);
                place(b);
            }
            return b;
        });
        const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        // a full board that runs into another board (or banner) folds to its banner for now, unless it
        // was unfolded by hand
        for (let pass = 0; pass < 3; pass++) {
            let changed = false;
            for (let i = 0; i < out.length; i++) {
                const a = out[i];
                if (!a.lines || a.moved || byHand(a.K))
                    continue; // unfolded / moved by hand: it stays (others make room)
                if (out.some((b, j) => j !== i && hit(a.box, b.box) && (j < i || !b.lines))) {
                    compact(a);
                    place(a);
                    changed = true;
                }
            }
            if (!changed)
                break;
        }
        const banners0 = out.filter((b) => !b.lines), { bfs, rowH } = own, fw = rowH;
        const textW = (txt) => fw + c.measureText(txt).width + bfs * 1.4 + rowH;
        // left to right: a banner that would run into a later one on its row gets the room up to it
        const byX = banners0.slice().sort((a, b) => a.box.x - b.box.x);
        c.font = font(bfs, 800);
        for (let i = 0; i < byX.length; i++) {
            const a = byX[i];
            let room = Infinity;
            for (let j = i + 1; j < byX.length; j++) {
                const b = byX[j];
                if (b.box.y < a.box.y + a.box.h && a.box.y < b.box.y + b.box.h && b.box.x >= a.box.x + fw + bfs * 3)
                    room = Math.min(room, b.box.x - gap - a.box.x);
            }
            if (a.box.w <= room)
                continue;
            const avail = room - fw - bfs * 1.4 - rowH;
            a.txt = textW(a.name) <= room ? a.name : avail >= bfs * 2 ? clip(c, a.name, avail) : '';
            a.box.w = Math.max(fw + bfs + rowH, Math.min(room, a.box.w));
        }
        // still overlapping (stacked at the same spot): move down
        const byY = out.slice().sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
        for (let i = 1; i < byY.length; i++) {
            if (byY[i].moved)
                continue; // a board put somewhere by hand stays there
            const b = byY[i].box;
            for (let j = 0; j < i; j++) {
                const a = byY[j].box;
                if (hit(a, b))
                    b.y = a.y + a.h + gap;
            }
        }
        // what they take above the northernmost coast in the picture (also when dragged away: the map holds still then)
        const framed = solo === null ? out : out.filter((b) => b.K.sid === solo);
        const coast = (b) => (b.K.wc.y + b.K.city.land.y) * k, top = Math.min(...framed.map(coast));
        const full = (K) => !isFolded(K) && (byHand(K) || solo !== null || !tooFar(worldK));
        boardRoom = Math.max(0, ...framed.map((b) => (full(b.K) ? b.K.tall || tall : low) - coast(b) + top));
        for (const { box } of out) {
            box.x = Math.round(box.x - cam.x * k);
            box.y = Math.round(box.y - cam.y * k);
        }
        return out;
    }
    function drawBanners(c, D, list) {
        banners = [];
        c.textAlign = 'left';
        for (const { K, box, txt, fw, bfs, status, sfs, rowH, lines, lf, lh } of list) {
            const { w, h } = box;
            if (box.x > view.width || box.y > view.height || box.x + w < 0 || box.y + h < 0)
                continue;
            const fh = bfs * 1.1;
            c.font = font(bfs, 800);
            const hot = isHot('flag', K.sid, K.sid) || flySid === K.sid;
            rr(c, box.x, box.y, w, h, 0, lines ? 'rgba(3,10,14,0.86)' : 'rgba(8,11,24,0.88)', hot ? '#ffffff' : K.wc.color, D * 1.5);
            c.fillStyle = A.hexA(K.wc.color, 0.85);
            c.fillRect(box.x, box.y, 4 * D, h); // colour edge = whose status
            const fx0 = box.x + bfs * 0.5, fy0 = box.y + (rowH - fh) / 2;
            const bands = K.wc.flag ? K.wc.flag.bands : [K.wc.color, K.wc.color, K.wc.color];
            for (let i = 0; i < 3; i++) {
                c.fillStyle = bands[i];
                if (!K.wc.flag || K.wc.flag.pattern === 'h')
                    c.fillRect(fx0, fy0 + (fh / 3) * i, fw, fh / 3 + 0.5);
                else
                    c.fillRect(fx0 + (fw / 3) * i, fy0, fw / 3 + 0.5, fh);
            }
            if (K.wc.flag) {
                c.fillStyle = '#ffffff';
                c.textAlign = 'center';
                c.font = font(Math.round(bfs * 0.8), 800);
                c.fillText(K.wc.flag.rune, fx0 + fw / 2, fy0 + fh / 2);
                c.textAlign = 'left';
                c.font = font(bfs, 800);
            }
            if (txt) {
                c.globalAlpha = K.sleeping ? 0.7 : 1;
                c.fillStyle = '#ffffff';
                c.fillText(txt, fx0 + fw + bfs * 0.5, box.y + rowH / 2);
                c.globalAlpha = 1;
            }
            // the fold chevron (right end of the title row)
            const fold = { x: box.x + w - rowH, y: box.y, w: rowH, h: rowH };
            const fhot = hovered && hovered.kind === 'fold' && hovered.sid === K.sid;
            c.fillStyle = fhot ? '#ffffff' : A.hexA(K.wc.color, 0.95);
            const cx = fold.x + fold.w / 2, cy = fold.y + fold.h / 2, a = bfs * 0.32;
            c.beginPath();
            if (lines) {
                c.moveTo(cx - a, cy - a * 0.5);
                c.lineTo(cx + a, cy - a * 0.5);
                c.lineTo(cx, cy + a * 0.7);
            }
            else {
                c.moveTo(cx - a * 0.5, cy - a);
                c.lineTo(cx - a * 0.5, cy + a);
                c.lineTo(cx + a * 0.7, cy);
            }
            c.closePath();
            c.fill();
            c.save();
            c.beginPath();
            c.rect(box.x + 4 * D, box.y + rowH - D, w - 6 * D, h - rowH);
            c.clip();
            c.globalAlpha = K.sleeping ? 0.6 : 1;
            if (lines) {
                drawRows(c, lines, fx0, box.y + rowH, lf, lh);
                const rows = [...heraldJobs(K.sid).map((j) => ({ kind: 'job', id: j.id })), ...heraldRuns(K.sid).map((r) => ({ kind: 'run', id: r.id }))];
                rows.forEach((r, i) => runHits.push({ ...r, ui: true, sid: K.sid, x: box.x, w, h: lh, y: box.y + rowH + (lines.length - rows.length + i) * lh }));
            }
            else {
                // the status row, clipped to the banner
                c.font = font(sfs, 700);
                let x = fx0;
                const y = box.y + rowH + (h - rowH) / 2 - D;
                for (const [text, color] of status) {
                    c.fillStyle = color;
                    c.fillText(text, x, y);
                    x += c.measureText(text).width;
                }
            }
            c.globalAlpha = 1;
            c.restore();
            // the corner that makes it bigger or smaller: three short strokes
            const g = Math.min(rowH, 20 * D), grip = lines ? { x: box.x + w - g, y: box.y + h - g, w: g, h: g } : null;
            if (grip) {
                const held = drag?.size?.K === K || (hovered?.kind === 'size' && hovered.sid === K.sid);
                c.strokeStyle = held ? '#ffffff' : A.hexA(K.wc.color, 0.95);
                c.lineWidth = 1.5 * D;
                c.beginPath();
                for (const d of [0.25, 0.45, 0.65]) {
                    c.moveTo(box.x + w - g * d - 2 * D, box.y + h - 3 * D);
                    c.lineTo(box.x + w - 3 * D, box.y + h - g * d - 2 * D);
                }
                c.stroke();
            }
            banners.push({ sid: K.sid, ...box, fold, grip, open: !!lines });
        }
        c.textAlign = 'center';
    }
    function agentLabels(c, t, nowMs, K, k, fs, D, placed, far = false) {
        const s = getSession(K.sid); // the caller checked
        const names = getNames(K.sid);
        const ox = K.wc.x, oy = K.wc.y;
        const talk = s.talk && nowMs - s.talk.at < TALK_MS ? s.talk : null;
        const partnerId = talk ? (talk.from === 'main' ? talk.to : talk.from) : null;
        const nowP = performance.now();
        const vis = [...K.actors.values()].filter((a) => a.mode !== 'gone' && !(a.riseAt !== undefined && nowP < a.riseAt + M.RISE_MS * 0.6) && C.inView(cam, { x: ox + a.x - 10, y: oy + a.y - 40, w: 20, h: 44 }, 0, aspect()));
        const crowd = vis.filter((a) => !a.head).length;
        // a small team always gets full name tags; a crowd gets shorter ones (or none when zoomed out)
        const pol = labelPolicy({ n: crowd, k, dpr: D, pitchPx: crowd <= 8 ? Math.max(C.SPOT_DX * k * 3, 90 * D) : C.SPOT_DX * k * 1.6 });
        const entries = vis.map((a) => {
            const ag = a.agent;
            const failed = !!(ag.result && nowMs - ag.result.at < 2500 && ag.result.ok === false);
            const hot = hl(a);
            // far out the head is one of many: only what needs you (waiting, failed) or what you point at
            const urgent = (a.head && !K.sleeping && !far) || failed || (a.shown === 'waiting' && a.mode === 'live') || hot;
            const partner = talk && !a.head && ag.id === partnerId && !far;
            return { a, ag, failed, urgent, hot, partner, prio: hot ? 5 : a.head ? 4 : urgent ? 3 : partner ? 2 : a.walking ? 0 : 1 };
        }).sort((p, q) => q.prio - p.prio || q.a.y - p.a.y);
        for (const { a, ag, failed, urgent, hot, partner } of entries) {
            const sit = !a.walking && a.dest && a.dest.sit && a.shown === 'coffee' ? 4 : 0;
            const p = S(ox + a.x, oy + a.y - 31 - sit - (a.head ? 6 : 0), k);
            let topY = p.y;
            if (((pol.tag !== 'none' && !far) || urgent) && !(K.sleeping && !hot && k < 2.5)) {
                const name = a.head ? headName(s, T.island.main) : names[ag.id] || ag.label || T.researcher;
                c.font = font(fs, 700);
                const nm = clip(c, name, pol.tag === 'full' || urgent ? Math.max(k * 46, fs * 7) : Math.max(fs * 3, pol.clipPx - fs * 0.8));
                const nw = c.measureText(nm).width + fs * 0.8;
                const dy = placeLabel(placed, { x: p.x - nw / 2, y: topY - fs * 0.6, w: nw, h: fs * 1.2 }, { lifts: 2, step: fs * 1.3, keep: urgent });
                if (dy !== null) {
                    topY += dy;
                    const kind = a.head ? foreignAgent(s) : null;
                    const col = kind ? kind.color : a.head ? CA.CPAL.cyan : groupColorOf(K, a) || a.coat;
                    rr(c, p.x - nw / 2, topY - fs * 0.6, nw, fs * 1.2, fs * 0.3, 'rgba(10,16,34,0.82)', hot ? '#ffffff' : col, Math.max(1.25 * D, k * 0.4));
                    c.fillStyle = '#ffffff';
                    c.fillText(nm, p.x, topY);
                }
            }
            if (K.sleeping)
                continue;
            // bubbles: only what matters (the glyph shows the activity); everything when hovered / selected or a tiny team
            const text = speech(a, t, talk, partner, failed);
            const important = urgent || partner || (a.head && !far && (a.talkWith || a.reading));
            if (text && (important || (!far && crowd <= 4 && pol.bubbles === 'all'))) {
                c.font = font(fs, 600);
                const tx = clip(c, text, Math.max(k * 70, fs * 10));
                const tw = c.measureText(tx).width + fs;
                let by = topY - fs * 1.75;
                const dy = placeLabel(placed, { x: p.x - tw / 2, y: by - fs * 0.7, w: tw, h: fs * 1.75 }, { lifts: urgent ? 1 : 0, step: fs * 1.3, keep: urgent && !hot });
                if (dy !== null) {
                    by += dy;
                    const warn = (a.shown === 'waiting' && a.mode === 'live') || failed;
                    const fill = warn ? 'rgba(255,194,71,0.95)' : partner || a.talkWith ? 'rgba(201,255,236,0.95)' : 'rgba(240,244,255,0.93)';
                    rr(c, p.x - tw / 2, by - fs * 0.7, tw, fs * 1.4, fs * 0.45, fill, null);
                    c.beginPath();
                    c.moveTo(p.x - fs * 0.3, by + fs * 0.69);
                    c.lineTo(p.x + fs * 0.3, by + fs * 0.69);
                    c.lineTo(p.x, by + fs * 1.05);
                    c.fill();
                    c.fillStyle = warn ? '#2a1600' : '#141a30';
                    c.fillText(tx, p.x, by);
                }
            }
        }
    }
    function speech(a, t, talk, partner, failed) {
        const ag = a.agent;
        const turn = Math.floor(t * 1.4) % 2;
        if (a.mode === 'leave')
            return T.talk.report;
        if (a.head && a.reading)
            return T.mail.read;
        if (a.head && a.talkWith && talk)
            return turn ? '' : T.talk[talk.kind === 'report' ? 'reportAck' : 'task'];
        if (partner)
            return turn ? (talk.kind === 'report' ? T.talk.report : T.talk.taskAck) : '';
        if (a.scroll && a.walking)
            return T.talk.taskAck;
        if (a.walking)
            return '';
        const st = a.shown;
        if (st === 'waiting')
            return '! ' + (ag.summary || T.station.waiting);
        if (failed)
            return `${T.ev.fail}: ${ag.result.station === 'centrifuge' ? T.station.centrifuge : ag.summary || ''}`;
        if (st === 'coffee')
            return '';
        if (T.station[st])
            return `${T.station[st]}${ag.summary ? ' · ' + ag.summary : ''}`;
        return '';
    }
    /** The country the herald board / side panel show. */
    function hudSid() {
        if (focusSid && countries.has(focusSid))
            return focusSid;
        const d = env.defaultSid ? env.defaultSid() : null;
        if (d && countries.has(d))
            return d;
        return countries.size ? [...countries.keys()][0] : null;
    }
    /**
     * A country's herald board rows (under its title row): the same fields as its Claude Code status
     * line (folder · branch, model, ctx bar, 5h / 7d limits, cost · time · lines, repos), what its main
     * agent does, its sub-agents working / idle / total and its workflow phases.
     */
    function heraldRuns(sid) { return countries.get(sid)?.wc?.runs?.visible.slice(-4) || []; }
    const heraldJobs = (sid) => jobsNow(sid).slice(0, 3);
    function boardLines(s, nowMs) {
        const { lines: sl } = statusLines(s, s.agents.main, nowMs);
        const { main, subs } = crewStatus(s, nowMs);
        const G = '#7dff9a', Dm = '#3f8f57';
        const subRow = [[T.monitor.subs + ': ', G]];
        if (!subs.total)
            subRow.push([T.monitor.none, Dm]);
        else
            subRow.push([String(subs.working), crewColor.working], [' ' + T.monitor.working, G], [' · ', Dm], [String(subs.idle), crewColor.idle], [' ' + T.monitor.idle, G], [' · ', Dm], ...(subs.waiting ? [[String(subs.waiting), crewColor.waiting], [' ' + T.monitor.waiting, G], [' · ', Dm]] : []), [String(subs.total), '#ffffff'], [' ' + T.monitor.total, G]);
        const crewRows = [[[T.monitor.main + ': ', G], main ? [T.monitor[main], crewColor[main]] : ['—', Dm]], subRow];
        const lines = [...sl, ...crewRows];
        const jobs = heraldJobs(s.id), more = jobsNow(s.id).length - jobs.length, wide = Math.max(52, ...lines.map((l) => segsText(l).length));
        const cut = (x, max) => (x.length > max ? x.slice(0, max - 1).trimEnd() + '…' : x);
        jobs.forEach((j, i) => {
            const far = share(j), out = lastOutput(j, nowMs, T), time = lasted(j, nowMs), name = j.label || T.jobs.title, color = colors[j.state];
            // a bar of its own numbers, what it wrote last, or a row of lights
            const cells = out ? '' : far !== null ? '▓'.repeat(Math.round(far * 8)).padEnd(8, '░') : j.state === 'running' ? '▒'.repeat(8) : '';
            const note = !out ? jobNote(j, nowMs, T) : j.state === 'running' ? out.after : out.before, room = wide - 4 - time.length - cells.length - note.length;
            const line = out ? cut(out.line, Math.max(12, room - 2 - name.length)) : '';
            lines.push([['⚙ ' + cut(name, room - (line ? line.length + 2 : 0)) + ' ', color], [time + ' ', '#e8ecff'], ...(cells ? [[cells, color], [' ', Dm]] : []),
                ...(line ? [['[', Dm], [line, '#c9ffe2'], ['] ', Dm]] : []), [note, j.state === 'failed' ? colors.failed : Dm], ...(more && i === jobs.length - 1 ? [[` +${more}`, '#e8ecff']] : [])]);
        });
        for (const r of heraldRuns(s.id)) {
            lines.push([[runTitle(r, T.runs) + ' ', colors[r.state]], [elapsed(r, nowMs) + ' · ' + progress(r, T.runs), r.failed ? colors.failed : '#e8ecff']]);
        }
        return lines;
    }
    /** Draw mono status rows (▓░ runs become cells, ▒ runs lights) from (x, y0), one row per lh. */
    function drawRows(c, lines, x0, y0, lf, lh) {
        c.font = mono(lf);
        c.textAlign = 'left';
        lines.forEach((segs, i) => {
            let x = x0;
            const y = y0 + lh * (i + 0.5);
            for (const [text, color] of segs) {
                c.fillStyle = color;
                if (/^[▓▒░]+$/.test(text)) {
                    const cw = c.measureText('0').width, before = c.globalAlpha;
                    for (let j = 0; j < text.length; j++) {
                        const light = text[j] === '▒' ? led(i * 8 + j, reduced.matches ? 0 : now()) : null;
                        c.fillStyle = light ?? color;
                        c.globalAlpha = before * (light || text[j] === '▓' ? 1 : 0.35);
                        c.fillRect(x + j * cw + cw * 0.08, y - lf * 0.32, cw * 0.84, lf * 0.62);
                    }
                    c.globalAlpha = before;
                    x += cw * text.length;
                }
                else {
                    c.fillText(text, x, y);
                    x += c.measureText(text).width;
                }
            }
        });
    }
    // ---------------------------------------------------------- holo-compass (screen space, top left)
    // Three glyph buttons (btop, guide, panel), COMPASS_PX CSS px each, so the controls work from any
    // camera position, also when no landmark is on screen.
    function compassRects() {
        const D = dpr(), s = COMPASS_PX * D, g = 4 * D, x0 = 8 * D, y0 = 8 * D;
        return COMPASS_ACTS.map((act, i) => ({ act, x: x0 + i * (s + g), y: y0, w: s, h: s }));
    }
    function compassBox() { const r = compassRects(); const a = r[0], b = r[r.length - 1]; return { x: a.x, y: a.y, w: b.x + b.w - a.x, h: a.h }; }
    function compassBottom() { const b = compassBox(); return b.y + b.h; }
    /** The compass act under canvas point p, or null. */
    function compassAt(p) {
        if (!p)
            return null;
        for (const r of compassRects())
            if (p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h)
                return r.act;
        return null;
    }
    function drawCompass(c = vctx) {
        const D = dpr(), box = compassBox();
        const on = controlState() || {};
        const t = tSec;
        rr(c, box.x - 3 * D, box.y - 3 * D, box.w + 6 * D, box.h + 6 * D, 10 * D, 'rgba(6,10,26,0.72)', 'rgba(62,240,255,0.35)', D);
        for (const r of compassRects()) {
            const hot = hovered && hovered.kind === 'control' && hovered.ui && hovered.act === r.act;
            const col = GLYPH_COLOR[r.act];
            const cx = r.x + r.w / 2, cy = r.y + r.h / 2, rad = r.w / 2 - 2 * D;
            // holo ring with a slowly turning compass tick
            c.beginPath();
            c.arc(cx, cy, rad, 0, Math.PI * 2);
            c.fillStyle = on[r.act] ? A.hexA(col, 0.28) : 'rgba(18,26,46,0.9)';
            c.fill();
            c.strokeStyle = hot ? '#ffffff' : A.hexA(col, on[r.act] ? 0.95 : 0.6);
            c.lineWidth = (hot ? 2 : 1.4) * D;
            c.stroke();
            const ang = t * 0.6 + COMPASS_ACTS.indexOf(r.act) * 2.1;
            c.fillStyle = A.hexA(col, 0.8);
            c.fillRect(cx + Math.cos(ang) * rad - D, cy + Math.sin(ang) * rad - D, 2 * D, 2 * D);
            // the glyph sprite
            const rows = GLYPHS[r.act], cell = Math.max(1, Math.floor((r.w * 0.5) / rows[0].length));
            const gx = Math.round(cx - (rows[0].length * cell) / 2), gy = Math.round(cy - (rows.length * cell) / 2);
            c.fillStyle = hot || on[r.act] ? '#ffffff' : col;
            for (let j = 0; j < rows.length; j++)
                for (let i = 0; i < rows[j].length; i++)
                    if (rows[j][i] === '#')
                        c.fillRect(gx + i * cell, gy + j * cell, cell, cell);
        }
    }
    /** The mode / subtitle line on the notice board (the old page header), when the board is big enough. */
    function boardPlaque(c, K, k, D, plaques) {
        const m = K.city.landmarks.find((x) => x.id === 'board');
        const info = boardInfo();
        if (!m || !info || m.w * k < 90 * D)
            return;
        const face = { x: K.wc.x + m.base.x - 19, y: K.wc.y + m.base.y - 33, w: 38, h: 20 };
        if (!C.inView(cam, face, 0, aspect()))
            return;
        const p = S(face.x, face.y, k), w = face.w * k, h = face.h * k;
        const fs1 = Math.max(Math.round(8 * D), Math.min(Math.round(12 * D), Math.round(h / 3.2)));
        rr(c, p.x, p.y, w, h, 3 * D, 'rgba(20,12,8,0.86)', 'rgba(255,194,71,0.55)', D);
        c.textAlign = 'center';
        const lines = [[info.subtitle || '', '#ffe9c8', 700], [info.mode || '', '#9ff6ff', 600]].filter((x) => x[0]);
        lines.forEach(([txt, col, wt], i) => {
            c.font = font(fs1, wt);
            c.fillStyle = col;
            c.fillText(clip(c, txt, w - fs1), p.x + w / 2, p.y + (h * (i + 1)) / (lines.length + 1));
        });
        plaques.push({ x: p.x, y: p.y, w, h });
    }
    function miniRect() {
        const D = dpr();
        if (view.width / D < 300)
            return null;
        let w = Math.min(140 * D, view.width * 0.18);
        let h = (w * world.h) / world.w;
        const maxH = view.height * 0.3;
        if (h > maxH) {
            h = maxH;
            w = (h * world.w) / world.h;
        }
        const x = view.width - w - 8 * D, y = view.height - h - 8 * D;
        // Keep the minimap off the bottom rack. Its hit test uses this same rectangle.
        if (cam)
            for (const K of countries.values()) {
                if (!K.node || !K.wc)
                    continue;
                const k = view.width / cam.w, p = S(K.wc.x, K.wc.y, k);
                if (p.x < view.width && p.x + K.wc.w * k > x && p.y < view.height && p.y + K.wc.h * k > y)
                    return { x: 8 * D, y, w, h };
            }
        return { x, y, w, h };
    }
    function minimap(c, D) {
        const m = miniRect();
        if (!m)
            return;
        const sx = m.w / world.w;
        const sleepSig = [...countries.values()].map((K) => (K.sleeping ? 1 : 0)).join('') + terrainSig;
        if (!mini || mini.w !== Math.round(m.w) || mini.h !== Math.round(m.h) || mini.sig !== worldSig + sleepSig) {
            const cv = document.createElement('canvas');
            cv.width = Math.round(m.w);
            cv.height = Math.round(m.h);
            const g = cv.getContext('2d');
            g.imageSmoothingEnabled = true;
            g.fillStyle = CA.SEA.deep;
            g.fillRect(0, 0, cv.width, cv.height);
            g.drawImage(terrainOf(), 0, 0, terrain.cols * terrain.cell * sx, terrain.rows * terrain.cell * sx);
            for (const K of countries.values())
                if (K.city && K.wc)
                    g.drawImage(K.node ? layerOf(K) : villageOf(K), K.wc.x * sx, K.wc.y * sx, K.city.w * sx, K.city.h * sx);
            // the Datacenter and its lines
            if (world.dc) {
                g.lineWidth = Math.max(1, D * 0.8);
                for (const l of links) {
                    const K = countries.get(l.sid);
                    g.strokeStyle = K && K.wc ? A.hexA(K.wc.color, K.sleeping ? 0.3 : 0.75) : 'rgba(255,255,255,0.5)';
                    g.beginPath();
                    for (const p of l.path.pts)
                        g.lineTo(p.x * sx, p.y * sx);
                    g.stroke();
                }
                g.setLineDash([2 * D, 2 * D]);
                for (const l of tethers) {
                    g.strokeStyle = countries.get(l.from)?.wc?.color || '#ffffff';
                    g.beginPath();
                    for (const p of l.path.pts)
                        g.lineTo(p.x * sx, p.y * sx);
                    g.stroke();
                }
                g.setLineDash([]);
                const c0 = world.dc.core;
                g.fillStyle = CA.CPAL.cyan;
                g.fillRect(c0.x * sx - 2.5 * D, c0.y * sx - 2.5 * D, 5 * D, 5 * D);
                g.fillStyle = '#ffffff';
                g.fillRect(c0.x * sx - D, c0.y * sx - D, 2 * D, 2 * D);
            }
            mini = { cv, w: cv.width, h: cv.height, sig: worldSig + sleepSig };
        }
        c.globalAlpha = 0.9;
        c.drawImage(mini.cv, m.x, m.y, m.w, m.h);
        c.globalAlpha = 1;
        const wo = wildO();
        if (wo) {
            c.save();
            c.beginPath();
            c.rect(m.x, m.y, m.w, m.h);
            c.clip();
            wildArt.whole(c, sx, m.x + wo.x * sx, m.y + wo.y * sx);
            c.restore();
        }
        c.strokeStyle = 'rgba(155,123,255,0.8)';
        c.lineWidth = D;
        c.strokeRect(m.x, m.y, m.w, m.h);
        for (const K of countries.values()) {
            if (!K.wc)
                continue;
            for (const a of K.actors.values()) {
                if (a.mode === 'gone')
                    continue;
                c.fillStyle = a.head ? CA.CPAL.cyan : a.shown === 'waiting' ? CA.CPAL.amber : groupColorOf(K, a) || '#ffffff';
                const r = (a.head ? 3 : 2) * D;
                c.fillRect(m.x + (K.wc.x + a.x) * sx - r / 2, m.y + (K.wc.y + a.y) * sx - r / 2, r, r);
            }
        }
        const nowP = performance.now();
        for (const ms of messengers) {
            if (electronic(ms))
                continue;
            const p = messengerAt(ms, nowP);
            c.fillStyle = CA.CPAL.amber;
            c.fillRect(m.x + p.x * sx - D, m.y + p.y * sx - D, 2 * D, 2 * D);
        }
        c.strokeStyle = '#ffffff';
        c.lineWidth = D;
        c.strokeRect(m.x + Math.max(0, cam.x) * sx, m.y + Math.max(0, cam.y) * sx, Math.min(world.w, cam.w) * sx, Math.min(world.h, cam.w / aspect()) * sx);
    }
    // ---------------------------------------------------------- info card (DOM)
    const fmtDur = (ms) => { const s0 = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s0 / 3600), m = Math.floor((s0 % 3600) / 60), x = s0 % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
    const fmtTok = (n) => (!n ? '0' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
    // The card is rebuilt only when its content changes; the running time is written into its
    // text node, and nothing is rebuilt while a finger / button is down on the card.
    let cardSig = '', cardHeld = false;
    card.addEventListener('pointerdown', () => { cardHeld = true; });
    const unhold = () => { if (cardHeld)
        setTimeout(() => { cardHeld = false; }, 60); };
    window.addEventListener('pointerup', unhold, true);
    window.addEventListener('pointercancel', unhold, true);
    const closeX = () => `<button type="button" class="x-close" data-act="close" aria-label="${esc(T.city.close)}" title="${esc(T.city.close)}">✕</button>`;
    const repoRows = (s) => {
        if (!s || !s.repos)
            return '';
        const list = Object.entries(s.repos).map(([key, r]) => ({ key, ...r, home: key === s.homeRepo })).sort((a, b) => (b.home - a.home) || (b.at - a.at)).slice(0, 8);
        return list.map((r) => `<div class="sub"><i class="dot" style="background:${CA.repoColor(r.key)}"></i> ${esc(r.name)}${r.branch ? ' · ' + esc(r.branch) : ''}${r.home ? ` <span class="type">${esc(T.city.home)}</span>` : ''}</div>`).join('');
    };
    function archivedAgent(s, aid) {
        const row = s.retired?.findLast(a => a.id === aid);
        if (row)
            return { ...row, sid: s.id, kind: 'researcher', status: 'done', station: 'console', summary: '', tool: '',
                tools: {}, agentType: '', since: row.startedAt, lastAt: row.endedAt ?? row.startedAt, toolTotal: 0,
                tokens: { ctx: 0, out: 0 }, result: null, repo: '', waiting: false };
    }
    /** The colours for the board of a computer node: in the card of the island and in those of its blocks. */
    function skinRow(K) {
        if (!env.islands || !K.node)
            return '';
        const own = choices.ownSkin(K.sid, foldKey(K));
        return `<div class="island-options">${esc(T.map.skin)} <button type="button" data-skin="" aria-pressed="${!own}">${esc(T.map.skinOwn)}</button> ` + Object.entries(skins).map(([v, p]) => `<button type="button" class="swatch" data-skin="${v}" aria-pressed="${own === v}" aria-label="${esc(T.map.skins[v])}" title="${esc(T.map.skins[v])}" style="background:${p.base};border-color:${p.edge}"></button>`).join('') + '</div>';
    }
    function renderCard() {
        bar.querySelector('[data-act="overview"]').textContent = T.city.overview;
        if (!active || !selected) {
            card.hidden = true;
            cardSig = '';
            return;
        }
        if (cardHeld)
            return;
        const sid = sidOf(selected);
        const K = countries.get(sid);
        const s = getSession(sid);
        if (!K || !K.city) {
            selected = null;
            card.hidden = true;
            return;
        }
        let html = '', time = null;
        if (selected.kind === 'agent' || selected.kind === 'house') {
            const aid = selectedAgent()?.aid;
            const ag = s && aid && (s.agents[aid] || archivedAgent(s, aid));
            if (!ag) {
                selected = null;
                card.hidden = true;
                return;
            }
            const names = getNames(sid);
            const isHead = ag.kind === 'head';
            const st = effectiveStation(ag);
            const statusKey = ag.status === 'working' && st === 'coffee' ? 'idle' : ag.status;
            const q = K.qOf.get(ag.id);
            const tools = Object.entries(ag.tools || {}).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([x, v]) => `<span class="chip">${esc(x.startsWith('mcp__') ? 'MCP' : x)} ${v}</span>`).join(' ');
            const tok = ag.tokens && (ag.tokens.ctx || ag.tokens.out) ? `<span class="tok">${T.ctx} ${fmtTok(ag.tokens.ctx)} · ${T.out} ${fmtTok(ag.tokens.out)}</span>` : '';
            const rt = ag.status === 'done' ? null : rateInfo(now(), ag.rate, isHead && s.sl ? s.sl.rate : null);
            const rate = rt ? `<span class="tok${rt.live ? '' : ' old'}">${rt.text}</span>` : '';
            const pm = ag.status === 'done' ? null : agentPerm(s, ag);
            const perm = pm ? `<span class="chip" style="color:${permColor(pm)}">${esc(permLabel(pm))}</span>` : '';
            const where = K.node && ag.phase ? `<div class="sub">${esc(T.city.phase)}: ${esc(ag.phase)}</div>` : q ? `<div class="sub">${esc(T.city.quarter)}: ${esc(quarterName(K, q.q))}${q.s.label ? ` · ${esc(T.city.phase)}: <i class="dot" style="background:${q.s.color}"></i> ${esc(q.s.label)}` : ''}</div>` : '';
            const rp = ag.repo && s.repos && s.repos[ag.repo];
            const repo = rp ? `<div class="sub">${esc(T.city.repo)}: ${esc(rp.name)}${rp.branch ? ' · ' + esc(rp.branch) : ''}</div>` : '';
            const following = mode === 'follow' && followKey === selected.id;
            time = fmtDur((ag.endedAt || now()) - ag.startedAt);
            html = `<div class="row"><b>${esc(isHead ? headName(s, T.island.main) : names[ag.id] || ag.label || T.researcher)}</b>${!isHead && ag.agentType ? `<span class="type">${esc(ag.agentType)}</span>` : ''}<span class="time"></span>${closeX()}</div>
        <div class="sub">${esc(T.city.country)}: ${esc(K.wc.name)}</div>${startedBy(K.sid)}${where}${repo}
        <div class="sub"><span class="st">${esc(ag.outcome ? T.runs[ag.outcome] : T.status[statusKey] || statusKey)}</span>${ag.status !== 'done' && st !== 'coffee' ? ` · ${esc((T.station[st] || st) + (ag.summary ? ' · ' + ag.summary : ''))}` : ''}</div>
        ${perm || tools || tok || rate ? `<div class="chips">${perm} ${tools} ${tok} ${rate}</div>` : ''}
        <div class="btns"><button type="button" data-act="thoughts" title="${esc(T.thoughts.open)}">${esc(T.thoughts.button)}</button><button type="button" data-act="calls" title="${esc(T.thoughts.openCalls)}">${esc(T.thoughts.calls)}</button>${selected.kind === 'agent' ? `<button type="button" data-act="follow">${esc(following ? T.city.unfollow : T.city.follow)}</button>` : ''}</div>`;
        }
        else if (selected.kind === 'job') {
            const j = jobOf(selected);
            if (!j) {
                selected = null;
                card.hidden = true;
                return;
            }
            time = lasted(j, now());
            // with its output below there is no need for its last line here (nor for a text that changes every second)
            const [line, box] = jobHTML(j, now(), T), more = !!env.mountJob, plain = more && !(j.of || j.pct !== undefined);
            const state = plain ? jobState(j, T) : line, bar = plain ? '' : box;
            html = `<div class="row"><b>${esc(j.label || T.jobs.title)}</b><span class="time"></span>${closeX()}</div>
        <div class="sub">${esc(T.city.country)}: ${esc(K.wc.name)} · ${esc(T.jobs.title)}</div>
        <div class="sub st">${esc(state)}</div>${bar}
        <div class="sub">${esc(T.jobs.by)} ${esc(jobBy(s, j.aid))} · ${clock(j)}</div>${more ? '<div class="job-more"></div>' : ''}`;
        }
        else if (selected.kind === 'overflow' && K.node) {
            const board = K.node;
            html = `<div class="row"><b>${esc(T.island.more)} (${board.more.length})</b>${closeX()}</div>` +
                board.more.map(a => `<button type="button" data-aid="${esc(a.id)}">${esc(board.names[a.id] || a.label || a.id)} · ${esc(T.status[a.status])}</button>`).join(' ');
        }
        else if (selected.kind === 'building' || selected.kind === 'repo' || selected.kind === 'block') {
            const { kind, id } = selected, b = K.city.byId[id];
            if (kind === 'block' ? !K.node : !b) {
                selected = null;
                card.hidden = true;
                return;
            }
            const [name, meaning, work] = kind === 'block' ? blockText(selected) : kind === 'repo' ? [`${T.city.repo}: ${b.label}`, T.city.repoNote] : T.city.legend[id] || [id, ''];
            const names = getNames(sid);
            const here = kind === 'block' ? Object.values(s?.agents || {}).filter((a) => N.activeStation(a, effectiveStation(a)) === id)
                : [...K.actors.values()].filter((a) => a.mode === 'live' && !a.path.length && ((a.dest && a.dest.district === id) || (id === 'citadel' && a.head && (a.destKey === 'citadel' || a.destKey === 'well')) || (id === 'gate' && a.head && a.reading))).map((a) => a.agent);
            const who = here.slice(0, 8).map((a) => `<span class="chip">${esc(a.kind === 'head' ? headName(s, T.island.main) : names[a.id] || a.label || T.researcher)}</span>`).join(' ');
            const leg = kind === 'repo' ? null : kind === 'block' ? buildLegend().find((e) => e.id === work) : buildCityLegend().find((e) => e.id === id);
            const calls = leg ? leg.triggers.length ? leg.triggers : leg.tools : []; // a test is a shell command too: which ones says more
            const tools = calls.length ? `<div class="tools">${esc(leg.triggers.length ? T.guide.triggers : T.guide.tools)}: ${calls.slice(0, 8).map((x) => `<code>${esc(x)}</code>`).join(' ')}</div>` : '';
            html = `<div class="row"><b>${esc(name)}</b>${closeX()}</div><div class="sub">${esc(meaning)}</div>
        <div class="sub">${here.length ? `${esc(T.city.here)} (${here.length}): ${who}${here.length > 8 ? ` +${here.length - 8}` : ''}` : esc(T.city.nobody)}</div>${tools}${kind === 'block' ? skinRow(K) : ''}`;
        }
        else if (selected.kind === 'amenity') {
            const am = K.city.amenities.find((a) => a.id === selected.id);
            if (!am) {
                selected = null;
                card.hidden = true;
                return;
            }
            const [name, meaning] = T.city.legend[AMENITY_LEGEND[am.id] || am.id] || [am.id, ''];
            const n = s ? agentCounts(s, now()) : { working: 0, idle: 0, total: 0 };
            const sys = sysInfo();
            const live = am.id === 'market' ? `${T.city.amenity.lanterns}: ${Math.min(6, n.working)} (${n.working} ${T.monitor.working})`
                : am.id === 'temple' ? `${T.city.amenity.candles}: ${Math.min(5, n.idle)} (${n.idle} ${T.monitor.idle})`
                    : am.id === 'power' ? `${T.city.amenity.reactor}: ${sys && sys.on ? Math.round(sys.cpu || 0) + '% CPU' : '—'}` : '';
            html = `<div class="row"><b>${esc(name)}</b>${closeX()}</div><div class="sub">${esc(meaning)}</div>${live ? `<div class="sub">${esc(live)}</div>` : ''}`;
        }
        else if (selected.kind === 'quarter') {
            const q = K.city.quarters.find((x) => x.key === selected.id);
            if (!q) {
                selected = null;
                card.hidden = true;
                return;
            }
            const rows = q.streets.map((st) => {
                const done = st.houses.filter((h) => !s || !s.agents[h.aid] || s.agents[h.aid].status === 'done').length;
                return `<div class="sub"><i class="dot" style="background:${st.color}"></i> ${esc(st.label || quarterName(K, q))} · ${done}/${st.houses.length} ${esc(T.groups.done)}</div>`;
            }).join('');
            html = `<div class="row"><b>${esc(quarterName(K, q))}</b>${closeX()}</div>${rows}`;
        }
        else if (selected.kind === 'flag' || (selected.kind === 'landmark' && selected.act === 'fly')) {
            const st = countryStatus(s, now()), { main, subs } = crewStatus(s, now());
            const stTxt = `${T.city.status.ctx} ${st.ctx == null ? '—' : (st.ctxEst ? '≈' : '') + st.ctx + '%'} · ${st.cost == null ? '$—' : (st.costEst ? '≈' : '') + '$' + st.cost.toFixed(2)}${st.branch ? ' · ⎇ ' + st.branch : ''} · ${T.monitor.main}: ${main ? T.monitor[main] : '—'} · ${T.monitor.subs}: ${subs.total ? `${subs.working} ${T.monitor.working} · ${subs.idle} ${T.monitor.idle}${subs.waiting ? ` · ${subs.waiting} ${T.monitor.waiting}` : ''}` : T.monitor.none}`;
            html = `<div class="row"><i class="dot" style="background:${K.wc.color}"></i> <b>${esc(K.wc.name)}</b>${K.sleeping ? `<span class="type">${esc(T.city.asleep)}</span>` : ''}${closeX()}</div>
        ${startedBy(K.sid)}<div class="sub">${esc(T.city.status.title)}: ${esc(stTxt)}</div><div class="sub time"></div>
        <div class="sub">${esc(T.city.repos)}:</div>${repoRows(s) || `<div class="sub">${esc(T.city.noRepos)}</div>`}
        <div class="btns"><button type="button" data-act="fly">${esc(T.city.flyHere)}</button></div>`;
            // who called a tool last: the main agent may rest while one of its sub-agents makes the island blink
            const last = s && lastCaller(s);
            time = last ? `${T.calls.last}: ${jobBy(s, last.id)} · ${callText(last, now(), T)}` : '';
            if (env.islands) {
                html += skinRow(K);
                const star = choices.kept.has(foldKey(K));
                html += `<div class="island-options"><button type="button" data-act="keep" aria-pressed="${star}" title="${esc(T.map.keepTip)}">${star ? '★' : '☆'} ${esc(T.map.keep)}</button>
          <button type="button" data-act="hide" title="${esc(T.map.hideTip)}">${esc(T.map.hide)}</button></div>`;
                const value = overrides.get(K.sid) || 'random';
                html += `<div class="island-options">${esc(T.island.style)} ` +
                    ['city', 'node', 'random'].map(v => `<button type="button" data-style="${v}" aria-pressed="${value === v}"${policy !== 'mixed' ? ' disabled' : ''}>${esc(T.island[v])}</button>`).join(' ') + '</div>';
            }
        }
        else {
            selected = null;
            card.hidden = true;
            return;
        }
        if (html !== cardSig) {
            card.innerHTML = html;
            cardSig = html;
        }
        const more = selected.kind === 'job' && env.mountJob ? card.querySelector('.job-more') : null, job = more && jobOf(selected);
        if (more && job)
            env.mountJob(more, sid, job);
        if (time !== null) {
            const el = card.querySelector('.time');
            if (el && el.textContent !== time)
                el.textContent = time;
        }
        card.hidden = false;
    }
    setInterval(() => { if (active && selected)
        renderCard(); if (active)
        renderMenu(); }, 500);
    // ---------------------------------------------------------- frame
    let lastDt = 0.016, camWas = null;
    function simulate(dt, drawing) {
        lastDt = dt;
        tSec += dt;
        const nowMs = now(), nowP = performance.now();
        refreshWorld(nowMs);
        glide(nowP);
        weatherStep(nowMs);
        wildStep(nowMs);
        for (const K of countries.values()) {
            // on screen: every frame. Off screen (or under the btop view): sync + step at 4 Hz with the
            // time gathered since (sleeping countries do no pathing at all, see syncSleeping).
            K.acc += dt;
            const onScreen = !!(drawing && cam && countryInView(K, 64));
            if (onScreen || K.acc >= OFFSCREEN_STEP || !K.synced) {
                syncCountry(K, nowMs, nowP);
                K.synced = true;
                if (!K.node)
                    stepCountry(K, K.acc, nowP);
                K.acc = 0;
                K.steps = (K.steps || 0) + 1;
            }
        }
        syncMessengers(nowMs, nowP);
        return { nowMs, nowP };
    }
    return {
        repaint,
        frame(dt) {
            const { nowMs, nowP } = simulate(dt, true);
            if (tapped && nowMs >= tapped.until)
                endTap(true);
            // the board's height can change (another country, a status line more): glide, never jump
            const tf = uiTop();
            topFrac = Math.abs(tf - topFrac) < 0.002 ? tf : topFrac + (tf - topFrac) * Math.min(1, dt * 4);
            updateCam(dt);
            draw(nowMs, nowP);
        },
        /** Does the view move, by more than half a pixel in a picture? A slower glide looks the same with half the pictures. */
        stirs() {
            if (shifting || [...countries.values()].some((K) => { const p = K.node && env.power?.(K.sid); return K.resize || p && now() - p.at < BOOT.end; }))
                return true;
            const was = camWas, k = cam ? view.width / cam.w / 2 : 0;
            camWas = cam && { ...cam };
            return !!cam && (!was || Math.abs(cam.x - was.x) * k > 0.25 || Math.abs(cam.y - was.y) * k > 0.25 || Math.abs(cam.w - was.w) * k > 0.25);
        },
        /** Keep the crowds moving without drawing (the btop view covers the canvas). */
        step(dt) { simulate(dt, false); },
        setActive(on) {
            active = on;
            bar.hidden = !on;
            view.style.touchAction = on ? 'none' : '';
            view.style.cursor = on ? 'grab' : '';
            if (on) {
                hintUntil = now() + 9000;
                renderCard();
            }
            else {
                panel.close();
                setMoving(false);
                openMenu(false);
                card.hidden = true;
                pointers.clear();
                endDrag();
                endTap(false);
                pinch = null;
                hovered = null;
            }
        },
        reset() { panel.close(); endTap(false); listAt = -1e9; countries.clear(); worldSig = null; messengers.length = 0; selected = null; followKey = null; flySid = null; cam = null; mode = 'auto'; card.hidden = true; },
        onKey,
        flyTo, menu: renderMenu,
        flyToBoard,
        /** The view and what stands on the map, for the ambient sound (ambient.ts). `cpu` = its load, 0…1. */
        ears(cpu) {
            const lead = (sid) => mode === 'follow' ? followKey?.startsWith(sid + '/') : mode === 'auto' && dcFly ? !sid : mode === 'auto' && flySid ? flySid === sid : undefined;
            const places = world.dc ? [{ sid: '', kind: 'rack', ...world.dc.land, busy: cpu, lead: lead('') }] : [];
            for (const K of countries.values())
                if (K.wc && K.city) {
                    const { x, y, w, h } = K.city.land, s = getSession(K.sid), left = K.wc.x;
                    const open = K.node && s && !K.sleeping ? N.running(s, now()) : null;
                    places.push({ sid: K.sid, kind: K.node ? 'node' : 'city', x: left + x, y: K.wc.y + y, w, h, lead: lead(K.sid), night: K.sleeping ? 1 : K.amb?.sky.night,
                        work: open ? N.blocks.filter(b => open.has(b.id)).map(b => ({ station: b.id, x: left + N.centre(b).x, calls: open.get(b.id) })) : undefined });
                }
            const { n, age } = flash(now() / 1000);
            return [cam && { x: cam.x, y: cam.y, w: cam.w, h: cam.w / aspect() }, places, { mix: sky0, flash: !reduced.matches && sky0.storm > 0.3 && age >= 0 && age < 2 ? n : undefined }];
        },
        /** The camera is on the mainboard (close enough that its parts answer taps). */
        boardFocused() { return boardDetail(); },
        /** The holo-compass act under a pointer event (the app uses it while btop covers the canvas). */
        compassAtEvent(e) { return compassAt(local(e)); },
        /** Draw the holo-compass on top of whatever is on the canvas (the btop view). */
        drawCompass() { vctx.setTransform(1, 0, 0, 1, 0, 0); drawCompass(vctx); },
        /** Canvas px below the holo-compass (the btop view starts there). */
        compassBottom() { return compassBottom() + 3 * dpr(); },
        compassRight() { const b = compassBox(); return b.x + b.w + 3 * dpr(); },
        overview,
        get focusSid() { return focusSid; },
        /** What the viewer chose, and the sessions with its favourites: what else shows the islands goes by them too. */
        choices, get state() { return getState(); },
        /** Select (and follow) an agent from the side panel. */
        focusAgent(aid, sid = hudSid()) {
            const K = countries.get(sid);
            if (!K)
                return;
            const key = `${sid}/${aid}`;
            if (!agentPoint(key)) {
                selected = { kind: 'house', id: aid, sid: sid };
                renderCard();
                return;
            }
            selected = { kind: 'agent', id: key };
            mode = 'follow';
            followKey = key;
            if (cam && cam.w > FOLLOW_W)
                cam = clamp(C.camZoomAt(cam, cam.w / FOLLOW_W, 0.5, 0.5, aspect()));
            renderCard();
        },
        /** The map that all devices share: ask for it (no message), or what the stream said about it. */
        share(message) { if (message)
            shared?.hear(message, now());
        else
            void shared?.start(); },
        /** Select a background job from the side panel, and stay with its place while it has one. */
        focusJob(id, sid = hudSid()) {
            const K = countries.get(sid);
            if (!K)
                return;
            flyTo(sid);
            const box = jobBox(K, id), w = box && K.node ? Math.max(box.w + 60, Math.min(1100, (view.width / dpr()) * 1.6)) : FOLLOW_W;
            if (box) {
                mode = 'follow';
                followKey = `${sid}/${id}`;
                if (cam && cam.w > w)
                    cam = clamp(C.camZoomAt(cam, cam.w / w, 0.5, 0.5, aspect()));
            }
            selected = { kind: 'job', id, sid: sid };
            renderCard();
        },
        /** Camera kept across a dev live reload (lib/live.mjs encodeUiState). */
        get view() { return cam ? { x: cam.x, y: cam.y, w: cam.w, mode: mode === 'manual' ? 'manual' : 'auto' } : null; },
        set view(v) { if (!v)
            return; cam = { x: v.x, y: v.y, w: v.w }; mode = v.mode === 'manual' ? 'manual' : 'auto'; },
        get debug() {
            const actors = new Map();
            for (const K of countries.values())
                for (const [k, a] of K.actors)
                    actors.set(k, a);
            const first = countries.get(hudSid());
            return {
                wild, relief: { tall: tallCv, lamps: lampCv }, world, links, tethers, countries, actors, messengers, cam, mode, selected, hovered, followKey, flySid, focusSid, boardRoom, banners,
                board: dcB, dcFly, procsOpen, panelKind, procsBox, procsX, boardHot, boardCache, boardPos, boardDetail: boardDetail(), boardScale: boardScale(),
                buffer: { w: buf.width, h: buf.height },
                city: first ? first.city : null,
                /** Screen px of an actor's feet (world = country offset + local). */
                toScreen(key) { const p = agentPoint(key); return p && cam ? C.worldToScreen(cam, p.x, p.y, view.width) : null; },
                worldOf(sid, p) { const K = countries.get(sid); return K && K.wc ? { x: K.wc.x + p.x, y: K.wc.y + p.y } : null; },
            };
        },
    };
}
