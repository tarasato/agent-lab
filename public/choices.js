// What the viewer chose for the map: islands that are hidden, favourites, places set by hand, the skins of the
// computer nodes and the weather. It stays in this browser, and shared.ts gives it to the other devices.
import { countryKey } from '/lib/world.mjs';
import { skins } from './skins.js';
import { modes } from './weather.js';
import { lights } from './shader.js';
const STORE = 'agentlab.map', MANY = 200;
/** `on` = false: nothing is read or written, and nothing is chosen. `saved`: something was. */
export function createChoices(on, saved) {
    const rows = (list) => (Array.isArray(list) ? list.filter((r) => Array.isArray(r) && typeof r[0] === 'string' && r[1]) : []);
    const isSkin = (v) => typeof v === 'string' && Object.hasOwn(skins, v);
    const hidden = new Set(), kept = new Map(), own = new Map();
    /** From the centre of the Datacenter to the corner of the island, by session and by country key. */
    const places = new Map();
    let all = '', weather = 'clear', light = 'off', wild = false;
    function read() {
        if (!on)
            return;
        let kv = {};
        try {
            kv = JSON.parse(localStorage.getItem(STORE) || '{}') || {};
        }
        catch { /* private mode */ }
        for (const m of [hidden, kept, places, own])
            m.clear();
        if (Array.isArray(kv.hidden))
            for (const s of kv.hidden)
                if (typeof s === 'string')
                    hidden.add(s);
        for (const [key, k] of rows(kv.kept))
            if (typeof k.sid === 'string' && typeof k.name === 'string')
                kept.set(key, k);
        for (const [key, p] of rows(kv.places))
            if (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
                places.set(key, p);
        for (const [key, skin] of rows(kv.skins))
            if (isSkin(skin))
                own.set(key, skin);
        all = isSkin(kv.skin) ? kv.skin : '';
        weather = modes.includes(kv.weather) ? kv.weather : 'random';
        light = lights.includes(kv.light) ? kv.light : 'off';
        wild = kv.wild !== false;
    }
    read();
    const asleep = new Map();
    function save() {
        if (!on)
            return;
        // the oldest go first: a session that is gone never comes back under its id
        for (const m of [hidden, places, own])
            for (const k of m.keys()) {
                if (m.size <= MANY)
                    break;
                m.delete(k);
            }
        try {
            localStorage.setItem(STORE, JSON.stringify({ hidden: [...hidden], kept: [...kept], places: [...places], skin: all, skins: [...own], weather, light, wild }));
        }
        catch { /* private mode */ }
        saved?.();
    }
    /** A favourite that the server no longer knows (it was started again, or had too many sessions): asleep, under its name. */
    function sleeper(key, { sid, name }) {
        let s = asleep.get(key);
        if (!s || s.id !== sid) {
            const main = { id: 'main', sid, kind: 'head', label: '', agentType: '', phase: '', batch: '', status: 'idle', station: 'coffee', summary: '', tool: '', since: 0, startedAt: 0, endedAt: null, lastAt: 0,
                tools: {}, toolTotal: 0, tokens: { ctx: 0, out: 0 }, result: null, repo: '', waiting: false };
            s = { id: sid, label: name, startedAt: 0, lastAt: 0, ended: true, hasActivity: true, agents: { main }, pendingLabels: [], spawns: {}, talk: null, mail: null,
                status: { model: '', branch: '', add: 0, del: 0 }, sl: null, repos: {}, homeRepo: '', country: { name, key } };
            asleep.set(key, s);
        }
        return s;
    }
    return {
        hidden, kept, save,
        /** What is chosen came from elsewhere: read it again. */
        read,
        /** The state with the favourites that are missing from it. */
        complete(state) {
            if (!kept.size)
                return state;
            const there = new Set(Object.values(state.sessions || {}).filter((s) => s.hasActivity).map(countryKey)), more = {};
            for (const [key, k] of kept)
                if (!there.has(key) && !state.sessions[k.sid])
                    more[k.sid] = sleeper(key, k);
            return Object.keys(more).length ? { ...state, sessions: { ...more, ...state.sessions } } : state;
        },
        hide(sid, yes) { hidden.delete(sid); if (yes)
            hidden.add(sid); save(); },
        keep(key, as) { kept.delete(key); if (as)
            kept.set(key, as); save(); },
        /** A finder of the places set by hand: each one is given away once, first to the session that was put there. */
        placer(list) {
            // an island that has a place of its own does not leave that of its folder to another one of the folder
            const used = new Set(list.filter((c) => places.has(c.sid)).map((c) => c.key));
            return (sid, key) => {
                const p = places.get(sid) || (used.has(key) ? undefined : places.get(key));
                if (!p)
                    return;
                used.add(key);
                return { x: p[0], y: p[1] };
            };
        },
        put(sid, key, at) { for (const k of [key, sid]) {
            places.delete(k);
            places.set(k, [Math.round(at.x), Math.round(at.y)]);
        } },
        get placed() { return places.size > 0; },
        unplace() { places.clear(); save(); },
        /** An island has its own skin; the next session in its folder gets the same. */
        skinOf: (sid, key) => own.get(sid) || own.get(key) || all,
        ownSkin: (sid, key) => own.get(sid) || own.get(key) || '',
        /** The skin of all islands without their own. '' = each the colour that it comes with. */
        setAll(skin) { all = isSkin(skin) ? skin : ''; save(); },
        /** The skin of one island. `twins`: the other islands of its folder, which stay as they are. */
        setSkin(sid, key, skin, twins = []) {
            const v = isSkin(skin) ? skin : '';
            for (const t of twins) {
                const was = own.get(t) || own.get(key);
                if (was)
                    own.set(t, was);
            }
            for (const k of [key, sid]) {
                own.delete(k);
                if (v)
                    own.set(k, v);
            }
            if (twins.length)
                own.delete(key);
            save();
        },
        get skin() { return all; },
        get weather() { return weather; },
        set weather(v) { weather = v; save(); },
        /** Are there wild islanders in the sea? */
        get wild() { return wild; },
        set wild(v) { wild = v; save(); },
        get light() { return light; },
        set light(v) { light = v; save(); },
    };
}
