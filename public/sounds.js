import { ambientParts, beds, createAmbience, hear } from './ambient.js';
import { callParts, createCalls } from './calls.js';
import { message as morseMessage } from './morse.js';
import { FALL_S, isAlarm, powerDown, ring, siren } from './siren.js';
import { bootUp, goesOut } from './power-sounds.js';
import { Refused, deletePreset, deleteSound, isAudio, kinds, maxBytes, newPreset, openAll, openPreset, packAll, packPreset, readPresets, savePreset, saveSettings, soundData, soundUrl, takesOf, withSounds } from './presets.js';
const priority = { failed: 7, week: 6, quota: 5, main: 4, sub: 3, session: 2, spawn: 1, rest: 0 };
const storageKey = 'agentlab.sounds';
/** On another device: only what differs there from the computer that runs Agent Lab. */
const ownKey = 'agentlab.sounds.own';
/** The sounds of the map: three groups, each with a switch and a volume, and so has every sound in it. */
const layers = ['alarm', 'ambient', 'calls'];
/** What is heard at a used up limit, beside the words (those are the alerts `quota` and `week`): each by itself. */
const alarmParts = ['horn5', 'horn7', 'outSub', 'outJob', 'outRun', 'fall', 'boot'];
const layerParts = { alarm: alarmParts, ambient: ambientParts, calls: callParts };
const parts = [...alarmParts, ...ambientParts, ...callParts];
const hornPart = { quota: 'horn5', week: 'horn7' }, outPart = { sub: 'outSub', job: 'outJob', run: 'outRun', boot: 'boot' };
/** 100 = as loud as it was made. Any sound can be made twice as loud. */
const LOUDEST = 200;
/** Give each eligible phrase equal weight, regardless of how many takes it has. */
export function pickTake(phrases, previous, random = Math.random) {
    const choose = (items) => items[Math.floor(random() * items.length)];
    // Draw from all of them, and again after a repeat: with the same numbers every device comes to the same take,
    // also one that has heard something else before.
    for (let i = 0; i < 8; i++) {
        const take = choose(choose(phrases).files);
        if (take !== previous)
            return take;
    }
    const eligible = phrases.filter(p => p.files.some(f => f !== previous));
    if (!eligible.length)
        return phrases[0].files[0];
    return choose(choose(eligible).files.filter(f => f !== previous));
}
/** The same row of random numbers on every device that sees this event. */
export function drawsOf(event) {
    let seed = 2166136261;
    for (let i = 0; i < event.length; i++)
        seed = Math.imul(seed ^ event.charCodeAt(i), 16777619);
    return () => {
        seed = seed + 0x6d2b79f5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}
const stored = (key) => { try {
    const is = JSON.parse(localStorage.getItem(key));
    return is && typeof is === 'object' ? is : null;
}
catch {
    return null;
} };
/**
 * The settings of this browser. `computer` = those of the computer that runs Agent Lab, for everything that is not
 * changed here (on that computer: `own` false, nothing is). Muting is up to each device.
 */
export function readSettings(computer, own = true) {
    // No preset chosen = the first one.
    const prefs = { muted: false, main: true, rest: true, sub: true, spawn: true, failed: true, quota: true, week: true, session: true, volume: 65,
        preset: '', alarm: true, alarmVolume: 65, ambient: false, ambientVolume: 50, calls: false, callsVolume: 50,
        on: Object.fromEntries(parts.map(p => [p, true])),
        levels: Object.fromEntries([...kinds, ...parts].map(k => [k, 100])) };
    /** `whole`: all the settings, not only what another device has changed. */
    const take = (saved, whole = true) => {
        // Until the alarm of a limit had a place of its own, it was a part of the alert.
        if (whole && !('alarmVolume' in saved)) {
            if ('quota' in saved && Number.isFinite(saved.volume))
                prefs.alarmVolume = Math.max(0, Math.min(100, saved.volume));
            for (const k of ['quota', 'week'])
                if (saved[k] === false)
                    prefs.on[hornPart[k]] = false;
        }
        for (const k of ['muted', ...layers, ...kinds])
            if (typeof saved[k] === 'boolean')
                prefs[k] = saved[k];
        if (typeof saved.preset === 'string')
            prefs.preset = saved.preset;
        for (const k of ['volume', 'alarmVolume', 'ambientVolume', 'callsVolume'])
            if (Number.isFinite(saved[k]))
                prefs[k] = Math.max(0, Math.min(100, saved[k]));
        for (const p of parts)
            if (typeof saved.on?.[p] === 'boolean')
                prefs.on[p] = saved.on[p];
        for (const k of [...kinds, ...parts])
            if (Number.isFinite(saved.levels?.[k]))
                prefs.levels[k] = Math.max(0, Math.min(LOUDEST, saved.levels[k]));
    };
    const saved = stored(storageKey);
    if (computer !== undefined) {
        if (computer && typeof computer === 'object')
            take(computer);
        prefs.muted = saved?.muted === true;
        if (own)
            take(stored(ownKey) ?? {}, false);
    }
    else if (saved) {
        // Until the tool calls had a switch of their own, they were a part of the ambient sound.
        if (!('calls' in saved)) {
            saved.calls = saved.ambient && saved.notes !== false;
            saved.callsVolume = saved.ambientVolume;
        }
        take(saved);
    }
    return prefs;
}
/** What a device has changed: only that is kept there. */
export function changedFrom(computer, prefs) {
    const other = (a, b) => Object.fromEntries(Object.entries(b).flatMap(([k, v]) => {
        if (typeof v !== 'object')
            return v === a[k] ? [] : [[k, v]];
        const inner = other(a[k], v);
        return Object.keys(inner).length ? [[k, inner]] : [];
    }));
    return { ...other(computer, prefs), muted: prefs.muted };
}
/** Inspect the previous state, before the reducer makes the agent idle or done.
 * The server clock at the most recent snapshot also excludes late transcript replay. */
export function soundFor(ev, session, since) {
    if (ev.silent || !(ev.ts > since))
        return null;
    if (ev.type === 'tool_end' && ev.ok === false && (ev.tool === 'Agent' || ev.tool === 'Task'))
        return 'failed';
    const main = ev.aid === 'main';
    // Hook and transcript can both report the same start: only the first is new.
    if (ev.type === 'agent_start')
        return main || session?.agents[ev.aid] ? null : 'spawn';
    // An ordinary session close has no outcome. One-shot runs finish with an explicit ok.
    const turnEnd = ev.type === 'stop' || (ev.type === 'session_end' && ev.ok !== undefined);
    if (main ? !turnEnd : ev.type !== 'agent_stop')
        return null;
    const previous = session?.agents[ev.aid];
    if (!previous || previous.status === 'done' || (main && previous.status === 'idle'))
        return null;
    if (ev.ok === false)
        return 'failed';
    // A watch ran out and was set again: the agent still waits, nothing is finished.
    if (previous.watch === 'again')
        return null;
    return main ? 'main' : 'sub';
}
/** Track live edges even while muted, before audio unlock or while the manifest is loading. */
export function soundEvents() {
    let since = Infinity;
    const started = new Set();
    /** Sub-agents of which only the repository or the usage is known so far: their start can be told after it. */
    const early = new Set();
    const windows = new Map();
    function observe(sl, now) {
        let crossed = null;
        for (const limit of ['five', 'seven']) {
            const sample = sl[limit];
            if (!sample || !Number.isFinite(sample.pct))
                continue;
            const resets = sample.resets ?? 0;
            const window = `${limit}|${resets}`, previous = windows.get(window); // two accounts have a window each
            if (resets && resets * 1000 <= now)
                continue;
            const full = Math.round(sample.pct) >= 100; // what the card calls 100 %
            // A first sample (even 100%) establishes a baseline. Never rearm on a
            // lower reading from another session in the same window.
            if (previous) {
                if (previous.full)
                    continue;
                if (full)
                    crossed = limit === 'seven' ? 'week' : 'quota';
            }
            windows.set(window, { resets, full });
            for (const [key, w] of windows)
                if (w.resets && w.resets * 1000 <= now)
                    windows.delete(key);
        }
        return crossed;
    }
    return {
        /** Happening now: not a replay, not from before this page connected. */
        live: (ev) => !ev.silent && ev.ts > since,
        reset(serverNow, sessions = {}) {
            since = serverNow;
            // Keep already-reached windows across reconnects, but require a fresh baseline.
            for (const [key, window] of windows)
                if (!window.full)
                    windows.delete(key);
            for (const s of Object.values(sessions)) {
                started.add(s.id);
                if (s.sl)
                    observe(s.sl, since);
            }
        },
        event(ev, session) {
            // SessionStart is normalized to "session". Repo metadata may have
            // created a shell for this same start immediately before the hook.
            if (ev.type === 'session') {
                const known = started.has(ev.sid) || session?.hasActivity || session?.ended;
                started.add(ev.sid);
                return !known && !ev.silent && ev.ts > since && ev.aid === 'main'
                    && (!ev.summary || ev.summary === 'start' || ev.summary === 'startup') ? 'session' : null;
            }
            if (ev.type === 'statusline') {
                return !ev.silent && ev.ts > since && ev.sl ? observe(ev.sl, ev.ts) : null;
            }
            const who = ev.sid + ' ' + ev.aid;
            if ((ev.type === 'repo' || ev.type === 'usage') && !session?.agents[ev.aid])
                early.add(who);
            return soundFor(ev, ev.type === 'agent_start' && early.delete(who) ? undefined : session, since);
        },
    };
}
/** Collect simultaneous alerts for a short interval and play only the highest priority. */
export function soundQueue(play) {
    let next = null, of = '';
    let timer;
    let readyAt = 0;
    let playing = 0;
    return {
        push(kind, event = '') {
            // A quiet period after each alert, which a more important one may break.
            if (performance.now() < readyAt && priority[kind] <= playing)
                return;
            if (!next || priority[kind] > priority[next]) {
                next = kind;
                of = event;
            }
            timer ??= setTimeout(() => {
                timer = undefined;
                readyAt = performance.now() + 1500;
                if (next) {
                    playing = priority[next];
                    play(next, of);
                }
                next = null;
            }, 160);
        },
        clear() { clearTimeout(timer); timer = undefined; next = null; },
    };
}
/** One sound for each of them, one close after the other: the more there are, the faster. */
export function soundRow(play) {
    const row = [];
    let timer;
    const next = () => {
        timer = row.length ? setTimeout(next, Math.max(100, 300 - 10 * row.length)) : undefined;
        if (timer)
            play(row.shift());
    };
    return {
        push(event) { row.push(event); if (!timer)
            next(); },
        clear() { clearTimeout(timer); timer = undefined; row.length = 0; },
    };
}
export function mountSounds(bar, labels) {
    const prefs = readSettings();
    const events = soundEvents();
    let presets = [], unread = [];
    let mayEdit = false, own = false;
    /** Is this the computer that runs Agent Lab? Unknown until it has answered. */
    let here, computer, seen = '', sending;
    const last = {};
    const chosen = () => presets.find(p => p.id === prefs.preset) ?? presets[0];
    /** What an alert says. A preset without words for the week says there what it says for the five hours. */
    const phrasesOf = (kind) => { const own = takesOf(chosen(), kind); return own.length || kind !== 'week' ? own : takesOf(chosen(), 'quota'); };
    const available = (kind) => phrasesOf(kind).length > 0;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'sound-button';
    button.setAttribute('aria-controls', 'sound-panel');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path d="M3 9h4l6-5v16l-6-5H3z" fill="currentColor"/>
    <path class="waves" d="M16 8q4 4 0 8M19 5q7 7 0 14"/><path class="slash" d="M16 9l6 6m0-6-6 6"/>
  </svg>`;
    bar.append(button);
    const panel = document.createElement('section');
    panel.id = 'sound-panel';
    panel.setAttribute('aria-labelledby', 'sound-heading');
    panel.hidden = true;
    const level = (k) => `<label class="level" data-level-of="${k}">${labels.volume}<input type="range" min="0" max="${LOUDEST}" step="5" data-level="${k}" aria-label="${labels[k]}: ${labels.volume}"><output></output></label>`;
    panel.innerHTML = `<header><h2 id="sound-heading">${labels.title}</h2>
    <button type="button" aria-label="${labels.close}" class="x-close">✕</button></header>
    <div role="status"></div>
    <div class="preset-row" hidden><label>${labels.preset}<select></select></label>
      <button type="button" aria-label="${labels.newPreset}" title="${labels.newPreset}">${labels.fresh}</button></div>
    <div class="preset-row" hidden><label>${labels.name}<input type="text" maxlength="80" autocomplete="off"></label>
      <button type="button" aria-label="${labels.deletePreset}" title="${labels.deletePreset}">${labels.remove}</button></div>
    <p class="sound-none" hidden>${labels.none}</p>
    <label class="mute"><input type="checkbox" role="switch" data-pref="muted">${labels.muted}</label>
    ${kinds.map(k => `<div class="sound-row">
      <button type="button" data-files="${k}" aria-expanded="false" aria-controls="sound-files-${k}" aria-label="${labels.files} ${labels[k]}" title="${labels.files}">▸</button>
      <label><input type="checkbox" role="switch" data-pref="${k}">${labels[k]}</label>
      <button type="button" data-play="${k}" aria-label="${labels.play} ${labels[k]}"><span aria-hidden="true">▶</span> ${labels.play}</button>
    </div><div class="sound-files" id="sound-files-${k}" hidden></div>${level(k)}`).join('')}
    <label>${labels.allAlerts}<input type="range" min="0" max="100" data-volume="volume"><output></output></label>
    ${layers.map(k => `<label class="layer"><input type="checkbox" role="switch" data-pref="${k}">${labels[k]}</label>
    <label data-of="${k}">${labels.volume}<input type="range" min="0" max="100" data-volume="${k}Volume" aria-label="${labels[k]}: ${labels.volume}"><output></output></label>
    <div class="parts" data-parts="${k}">${layerParts[k].map(p => `<div class="sound-row">
      <label><input type="checkbox" role="switch" data-part="${p}">${labels[p]}</label>
      <button type="button" data-try="${p}" aria-label="${labels.play} ${labels[p]}"><span aria-hidden="true">▶</span> ${labels.play}</button>
    </div>${level(p)}`).join('')}</div>`).join('')}
    <div class="sound-import"><button type="button">${labels.importZip}</button>
      <button type="button">${labels.exportZip}</button><button type="button">${labels.exportAll}</button><p></p><p>${labels.allHint}</p></div>
    <input type="file" hidden>`;
    bar.after(panel);
    const status = panel.querySelector('[role=status]');
    const select = panel.querySelector('select');
    const previews = panel.querySelectorAll('[data-play]');
    const volumes = panel.querySelectorAll('[data-volume]');
    const expanders = panel.querySelectorAll('[data-files]');
    const picker = panel.querySelector('input[type=file]');
    const [presetRow, nameRow] = panel.querySelectorAll('.preset-row');
    const fresh = presetRow.querySelector('button');
    const name = nameRow.querySelector('input');
    const none = panel.querySelector('.sound-none');
    const [importer, exporter, everything] = panel.querySelectorAll('.sound-import button');
    const hint = panel.querySelector('.sound-import p');
    const levels = panel.querySelectorAll('[data-level]');
    const switches = panel.querySelectorAll('[data-part]');
    const toggles = panel.querySelectorAll('[data-pref]');
    let context;
    let gain, alarmGain;
    let source;
    let ambience, calls;
    let heard;
    const clips = new Map();
    let generation = 0;
    const partLevel = (p) => prefs.on[p] ? prefs.levels[p] / 100 : 0;
    function render() {
        const muted = prefs.muted || !layers.some(k => prefs[k] && prefs[`${k}Volume`] && layerParts[k].some(p => partLevel(p))) && !(prefs.volume && kinds.some(k => available(k) && prefs[k] && prefs.levels[k]));
        const preset = chosen();
        presetRow.hidden = !presets.length && !unread.length;
        if (preset)
            select.value = preset.id;
        else
            select.selectedIndex = 0;
        fresh.hidden = !mayEdit;
        nameRow.hidden = !preset || !mayEdit;
        none.hidden = !!preset || !mayEdit;
        importer.hidden = !mayEdit;
        exporter.disabled = !preset;
        hint.textContent = mayEdit ? own ? labels.ownHint : labels.hint : `${labels.onlyHere} http://localhost${location.port && ':' + location.port}`;
        for (const b of previews)
            b.disabled = !available(b.dataset.play);
        button.classList.toggle('muted', muted);
        button.title = muted ? labels.off : labels.title;
        button.setAttribute('aria-label', button.title);
        status.textContent = message || (context?.state === 'running' ? '' : labels.blocked);
        for (const toggle of toggles)
            toggle.checked = prefs[toggle.dataset.pref];
        for (const toggle of switches)
            toggle.checked = prefs.on[toggle.dataset.part];
        for (const range of volumes) {
            const v = prefs[range.dataset.volume];
            range.value = String(v);
            range.nextElementSibling.value = v + '%';
        }
        for (const range of levels) {
            const k = range.dataset.level, v = prefs.levels[k];
            range.value = String(v);
            range.nextElementSibling.value = v + '%';
            range.parentElement.hidden = !(k in prefs.on ? prefs.on[k] : prefs[k]);
        }
        for (const k of layers)
            for (const box of panel.querySelectorAll(`[data-of=${k}], [data-parts=${k}]`))
                box.hidden = !prefs[k];
        if (gain)
            gain.gain.value = prefs.volume / 100;
        if (alarmGain)
            alarmGain.gain.value = prefs.alarm ? prefs.alarmVolume / 100 : 0;
        renderLayers();
    }
    /** Start, stop or adjust the sounds of the map. They go on in a background tab, but not on a phone that was put away. */
    function renderLayers() {
        const on = !prefs.muted && context?.state === 'running' && !(document.hidden && matchMedia('(pointer: coarse)').matches);
        const at = (layer, k, create) => {
            const level = on && prefs[k] ? prefs[`${k}Volume`] / 100 : 0;
            if (!level) {
                layer?.stop();
                return;
            }
            const each = Object.fromEntries(layerParts[k].map(p => [p, partLevel(p)]));
            if (layer) {
                layer.volume(level);
                layer.parts(each);
            }
            else {
                layer = create(context, context.destination, level);
                layer.parts(each);
                if (heard)
                    layer.set(heard, 0.1);
            }
            return layer;
        };
        ambience = at(ambience, 'ambient', createAmbience);
        calls = at(calls, 'calls', createCalls);
    }
    document.addEventListener('visibilitychange', renderLayers);
    let trial, trialEnd;
    /** Hear one sound of the map at its volume, wherever the camera is. */
    async function tryPart(part) {
        const ctx = context;
        if (!ctx)
            return;
        try {
            if (ctx.state !== 'running')
                await ctx.resume();
        }
        catch {
            return render();
        }
        trial?.stop();
        clearTimeout(trialEnd);
        if (alarmParts.includes(part)) {
            silence();
            tryAlarm(ctx, part);
            return render();
        }
        const k = part in Object.fromEntries(callParts.map(p => [p, 1])) ? 'calls' : 'ambient', volume = prefs[`${k}Volume`] / 100;
        const none = () => Object.fromEntries(beds.map(b => [b, 0])), mix = { gain: none(), pan: none(), busy: none(), at: {} };
        const only = Object.fromEntries(layerParts[k].map(p => [p, p === part ? prefs.levels[p] / 100 : 0]));
        if (k === 'ambient') {
            const layer = trial = createAmbience(ctx, ctx.destination, 0);
            layer.parts(only);
            layer.volume(volume);
            if (part === 'weather') {
                mix.gain.rain = 1;
                mix.gain.gale = 0.7;
                mix.busy.rain = mix.busy.gale = 0.7;
                mix.flash = 0;
            }
            else
                mix.gain[part] = 1;
            layer.set(mix, 0.3);
        }
        else {
            const layer = createCalls(ctx, ctx.destination, 0), at = (kind, station) => { mix.at = { try: { gain: 1, pan: 0, kind, work: station ? [{ station, pan: 0, calls: 1 }] : [] } }; layer.set(mix); };
            trial = layer;
            layer.parts(only);
            layer.volume(volume);
            at(part === 'bells' ? 'city' : 'node', part === 'machines' ? 'microscope' : undefined);
            if (part === 'machines')
                setTimeout(() => { if (trial === layer)
                    at('node', 'computer'); }, 2000);
            if (part === 'bells')
                ['microscope', 'computer', 'antenna'].forEach((station, i) => setTimeout(() => { if (trial === layer)
                    layer.note(station, 'try'); }, 350 * i));
            if (part === 'beeps')
                layer.beep('try', [[0, 130], [240, 400], [510, 640], [750, 950]]);
            if (part === 'morse')
                layer.morse('try', morseMessage('OP', 'K'));
        }
        trialEnd = setTimeout(() => { trial?.stop(); trial = undefined; }, k === 'ambient' ? 6000 : 4000);
        render();
    }
    /** A button that asks before it acts: the first press only changes what it says. A double click is one press. */
    function askFirst(b, act) {
        const text = b.textContent, label = b.getAttribute('aria-label');
        let asked;
        const say = (sure) => {
            clearTimeout(asked);
            asked = sure ? setTimeout(say, 4000, false) : undefined;
            b.textContent = sure ? labels.sure : text;
            b.setAttribute('aria-label', sure ? `${labels.sure} ${label}` : label);
            b.classList.toggle('sure', sure);
        };
        b.onclick = e => {
            if (e.detail > 1)
                return;
            const sure = !!asked;
            say(!sure);
            if (sure)
                act();
        };
        b.onblur = () => say(false);
    }
    /** The preset: its name, and the files of every alert that is open. */
    function renderPreset() {
        const preset = chosen();
        name.value = preset?.name ?? '';
        for (const b of expanders) {
            const kind = b.dataset.files;
            const list = b.parentElement.nextElementSibling;
            // Without a sound there is only something to see for those who may add one.
            b.disabled = !mayEdit && !takesOf(preset, kind).length;
            const open = !b.disabled && b.getAttribute('aria-expanded') === 'true';
            list.hidden = !open;
            b.textContent = open ? '▾' : '▸';
            if (!open) {
                list.replaceChildren();
                continue;
            }
            const line = (take, phrase) => {
                const row = document.createElement('div');
                const what = document.createElement('span');
                what.textContent = take;
                if (phrase)
                    what.append(Object.assign(document.createElement('small'), { textContent: phrase }));
                const listen = document.createElement('button');
                listen.type = 'button';
                listen.textContent = '▶';
                listen.setAttribute('aria-label', `${labels.play} ${take}`);
                listen.onclick = () => { silence(); void play(kind, true, take); };
                row.append(listen, what);
                if (!mayEdit || !preset)
                    return row;
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.textContent = '✕';
                remove.setAttribute('aria-label', `${labels.remove} ${take}`);
                // The list is made again: the focus goes to what stays.
                askFirst(remove, () => void edit(async () => { await deleteSound(preset, kind, take); b.focus(); }));
                row.append(remove);
                return row;
            };
            const rows = takesOf(preset, kind).flatMap(p => p.files.map(f => line(f, p.phrase)));
            if (mayEdit) {
                const add = document.createElement('button');
                add.type = 'button';
                add.textContent = '+ ' + labels.add;
                add.onclick = () => pick(kind);
                rows.push(add);
            }
            list.replaceChildren(...rows);
        }
    }
    /** What the server has now. `quietly`: do nothing while that is what the menu shows already. */
    async function reload(quietly = false) {
        let now;
        try {
            now = await readPresets();
        }
        catch {
            return;
        }
        const text = JSON.stringify(now);
        if (quietly && (text === seen || editing || !panel.hidden))
            return;
        seen = text;
        ({ here, edit: mayEdit, own, presets, unread } = now);
        // Not over a change that is still on its way there.
        if (!sending) {
            computer = now.settings;
            if (!here || computer)
                Object.assign(prefs, readSettings(computer ?? null, !here));
            // The computer had settings before it shared them.
            else if (stored(storageKey))
                save();
        }
        clips.clear();
        select.replaceChildren(...presets.map(p => new Option(p.name, p.id)), ...unread.map(id => Object.assign(new Option(`${id}: ${labels.unread}`), { disabled: true })));
        render();
        renderPreset();
    }
    void reload();
    // Another device, or another window of this computer, follows what is changed there.
    setInterval(() => { if (!document.hidden)
        void reload(true); }, 10_000);
    let editing = false;
    let message = '';
    /** One change at a time. After it the menu shows what the server has. */
    async function edit(change) {
        if (editing)
            return;
        editing = true;
        silence();
        try {
            message = await change() ?? '';
        }
        catch (error) {
            message = error instanceof Refused ? `${labels[error.why]} ${error.message}` : labels.failedToSave;
        }
        save();
        await reload();
        editing = false;
    }
    /** Nothing is kept that is too large or cannot be played. */
    async function check(files) {
        const decoder = new OfflineAudioContext(1, 1, 44100);
        for (const [file, data] of files) {
            if (data.size > maxBytes)
                throw new Refused('tooBig', [file]);
            try {
                await decoder.decodeAudioData(await data.arrayBuffer());
            }
            catch {
                throw new Refused('notAudio', [file]);
            }
        }
    }
    async function addFiles(kind, files) {
        const other = files.filter(f => !isAudio(f.name));
        if (other.length)
            throw new Refused('notAudio', other.map(f => f.name));
        // The first sound makes the first preset.
        const now = chosen(), [preset, added] = withSounds(now ?? newPreset(labels.mine, presets, unread), kind, files);
        await check(added);
        await savePreset(preset, added, !now);
        prefs.preset = preset.id;
        return `${labels.added} ${files.length}`;
    }
    async function importZip(file) {
        const all = await openAll(file, presets, unread, check);
        if (all) {
            const { muted } = prefs;
            Object.assign(prefs, readSettings(all.settings, false), { muted });
            return all.map ? labels.importedAll : labels.importedSounds;
        }
        const [preset, added] = await openPreset(file, presets, unread);
        await check(added);
        await savePreset(preset, added, true);
        prefs.preset = preset.id;
        return `${labels.imported} ${preset.name}`;
    }
    async function download(name, packed) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(await packed);
        link.download = `${name}.zip`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    }
    let target = null;
    /** Choose sounds for an alert, or a zip. */
    function pick(kind) {
        target = kind;
        picker.multiple = !!kind;
        picker.accept = kind ? '.wav,.mp3,.ogg' : '.zip';
        picker.value = '';
        picker.click();
    }
    picker.onchange = () => {
        const files = [...picker.files ?? []], kind = target;
        if (files.length)
            void edit(() => kind ? addFiles(kind, files) : importZip(files[0]));
    };
    importer.onclick = () => pick(null);
    exporter.onclick = () => { const preset = chosen(); if (preset)
        void edit(() => download(preset.name, packPreset(preset))); };
    everything.onclick = () => void edit(() => { const { muted, ...settings } = prefs; return download('agent-lab', packAll(presets, chosen(), settings)); });
    name.onchange = () => {
        const preset = chosen(), to = name.value.trim();
        if (preset && to && to !== preset.name)
            void edit(() => savePreset({ ...preset, name: to }));
        else
            name.value = preset?.name ?? '';
    };
    fresh.onclick = async (e) => {
        if (e.detail > 1)
            return; // a double click is one press
        const preset = newPreset(labels.mine, presets, unread);
        await edit(async () => { await savePreset(preset, undefined, true); prefs.preset = preset.id; });
        if (chosen()?.id === preset.id) {
            name.focus();
            name.select();
        }
    };
    askFirst(nameRow.querySelector('button'), () => {
        const preset = chosen();
        if (preset)
            void edit(async () => { await deletePreset(preset); prefs.preset = ''; toggles[0].focus(); });
    });
    for (const b of expanders)
        b.onclick = () => {
            b.setAttribute('aria-expanded', String(b.getAttribute('aria-expanded') !== 'true'));
            renderPreset();
        };
    // AudioContext construction and resume both happen inside a trusted gesture.
    function unlock() {
        if (context?.state === 'running')
            return;
        try {
            if (!context) {
                context = new AudioContext();
                gain = context.createGain();
                gain.connect(context.destination);
                alarmGain = context.createGain();
                alarmGain.connect(context.destination);
                context.onstatechange = render;
            }
            void context.resume().then(render, render);
        }
        catch {
            render();
        }
    }
    for (const event of ['pointerdown', 'pointerup', 'keydown', 'click']) {
        document.addEventListener(event, unlock, { capture: true, passive: true });
    }
    function stop() {
        generation++;
        source?.stop();
        source = undefined;
    }
    /** Sounds that ring on beside the others, and how often they were all stopped. */
    const ringing = new Set();
    let silenced = 0;
    /** Nothing is heard any more, and nothing is still to come. */
    function silence() {
        queue.clear();
        births.clear();
        stop();
        silenced++;
        for (const s of ringing)
            s.stop();
        ringing.clear();
    }
    function clip(ctx, url) {
        const cached = clips.get(url);
        if (cached)
            return cached;
        // Keep decoded audio bounded even for presets with many takes.
        if (clips.size >= 16)
            clips.delete(clips.keys().next().value);
        const pending = soundData(url).then(data => {
            if (!data)
                throw Error();
            // Decoding takes the data away.
            return ctx.decodeAudioData(data.slice(0));
        }).catch(error => {
            if (clips.get(url) === pending)
                clips.delete(url);
            throw error;
        });
        clips.set(url, pending);
        return pending;
    }
    /** `beside`: it neither stops another sound nor is stopped by one. */
    async function play(kind, preview = false, only, random, beside = false) {
        const ctx = context, preset = chosen(), phrases = phrasesOf(kind);
        if (!phrases.length || !ctx || !gain || (!preview && (ctx.state !== 'running' || !prefs[kind] || prefs.muted || !prefs.volume || !prefs.levels[kind])))
            return;
        if (preview)
            message = '';
        if (!beside)
            stop();
        const request = beside ? silenced : generation, over = () => request !== (beside ? silenced : generation);
        const take = only ?? pickTake(phrases, last[kind], random);
        last[kind] = take;
        try {
            if (preview && ctx.state !== 'running')
                await ctx.resume();
            const buffer = await clip(ctx, soundUrl(preset.id, take));
            if (over() || ctx.state !== 'running')
                return;
            const own = ctx.createGain(), playing = ctx.createBufferSource();
            playing.buffer = buffer;
            if (beside)
                ringing.add(playing);
            else
                source = playing;
            if (beside && isAlarm(kind))
                saying = playing;
            own.gain.value = prefs.levels[kind] / 100;
            playing.connect(own);
            own.connect(gain);
            playing.onended = () => { own.disconnect(); ringing.delete(playing); if (saying === playing)
                saying = undefined; };
            playing.start();
            for (const layer of [ambience, calls])
                layer?.duck(buffer.duration);
            render();
        }
        catch {
            if (!over())
                status.textContent = ctx.state === 'running' ? labels.error : labels.blocked;
        }
    }
    /* ---- the alarm of a limit: it goes on until somebody turns it off, for that limit until its reset ---- */
    const offKey = 'agentlab.alarm.off';
    const alarmButton = document.createElement('button');
    alarmButton.type = 'button';
    alarmButton.id = 'alarm-button';
    alarmButton.hidden = true;
    alarmButton.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path d="M7 18v-6a5 5 0 0 1 10 0v6z" fill="currentColor"/><path d="M4 21h16"/><path class="waves" d="M12 2v2M4 5l2 2M20 5l-2 2M2 12h2M20 12h2"/><path class="slash" d="M4 3l16 16"/></svg>`;
    button.after(alarmButton);
    const waves = new Map();
    /** The words of the alarm: again and again while it rings, this long from one start to the next (ms). */
    const SAY_MS = 5000;
    let saying, sayAt = Infinity;
    let fall, falling, fell = -Infinity;
    const pieces = new Map();
    let small = [], nextAt = 0, warm = false;
    function pieceOf(ctx, what) {
        let wave = pieces.get(what);
        if (!wave) {
            const made = what === 'boot' ? bootUp(24000) : goesOut(what, 24000);
            wave = ctx.createBuffer(1, made.length, 24000);
            wave.copyToChannel(made, 0);
            pieces.set(what, wave);
        }
        return wave;
    }
    function hornOf(ctx, kind) {
        let wave = waves.get(kind);
        if (!wave) {
            const made = siren(kind, ctx.sampleRate);
            wave = ctx.createBuffer(1, made.length, ctx.sampleRate);
            wave.copyToChannel(made, 0);
            waves.set(kind, wave);
        }
        return wave;
    }
    function fallOf(ctx) {
        if (!fall) {
            const [l, r] = powerDown(16000);
            fall = ctx.createBuffer(2, l.length, 16000);
            fall.copyToChannel(l, 0);
            fall.copyToChannel(r, 1);
        }
        return fall;
    }
    /** Close to a limit all of this is made, one after the other: at the limit itself the picture would stand still for it. */
    function warmUp() {
        const ctx = context;
        if (warm || ctx?.state !== 'running')
            return;
        warm = true;
        const todo = [() => fallOf(ctx), () => hornOf(ctx, 'quota'), () => hornOf(ctx, 'week'), ...['sub', 'job', 'run', 'boot'].map(what => () => pieceOf(ctx, what))];
        const next = () => { todo.shift()?.(); if (todo.length)
            setTimeout(next, 60); };
        setTimeout(next, 60);
    }
    /** One thing goes out, or all of it comes back, `at` = when (audio clock). */
    function piece(what, at, loud = partLevel(outPart[what])) {
        const ctx = context, own = ctx.createGain(), source = ctx.createBufferSource();
        source.buffer = pieceOf(ctx, what);
        own.gain.value = 0.8 * loud;
        source.connect(own);
        own.connect(alarmGain);
        ringing.add(source);
        small.push(source);
        source.onended = () => { own.disconnect(); ringing.delete(source); small = small.filter(s => s !== source); };
        source.start(at);
    }
    /** What went out at a used up limit is heard one after the other, the main agent last, unless its alarm is turned off. */
    function power(news) {
        if (context?.state !== 'running' || prefs.muted || !prefs.alarm || !prefs.alarmVolume)
            return;
        readOff();
        let down = false, up = false;
        for (const n of [...news].sort((a, b) => Number(a.what === 'main') - Number(b.what === 'main'))) {
            const at = Math.max(context.currentTime + 0.02, nextAt);
            if (!partLevel(n.what === 'main' ? 'fall' : outPart[n.what]) || !n.lifted && turnedOff.includes(nameOf(n.limit)))
                continue;
            if (n.what === 'boot') {
                if (up)
                    continue; // all the islands of an account at once
                up = true;
                falling?.stop();
                for (const s of small)
                    s.stop();
                piece('boot', context.currentTime + 0.02);
            }
            else if (n.what === 'main') {
                if (!down)
                    powerFails(at);
                down = true;
            }
            else if (at - context.currentTime < 3) {
                piece(n.what, at);
                nextAt = at + 0.24;
                if (performance.now() - since < 1000)
                    ringer?.comeUp();
            }
        }
    }
    /** The power goes, at the moment when the last one stops at a used up limit. */
    function powerFails(at = 0) {
        const ctx = context, own = ctx.createGain();
        falling?.stop();
        const source = falling = ctx.createBufferSource();
        source.buffer = fallOf(ctx);
        own.gain.value = 0.8 * partLevel('fall');
        source.connect(own);
        own.connect(alarmGain); // the horns come on top
        ringing.add(source);
        source.onended = () => { own.disconnect(); ringing.delete(source); if (falling === source)
            falling = undefined; };
        source.start(at);
        fell = performance.now();
        ringer?.comeUp();
        if (rings && fell - since < 1000)
            sayAt = Math.max(sayAt, fell + 6000);
        for (const layer of [ambience, calls])
            layer?.duck(FALL_S / 2);
    }
    let limits = [], ringer, rings = null, since = 0, clock = () => Date.now();
    const nameOf = (l) => `${l.of}|${l.resets ?? ''}`, kindOf = (l) => l.of === 'seven' ? 'week' : 'quota';
    let turnedOff = [];
    const readOff = () => { try {
        const is = JSON.parse(localStorage.getItem(offKey));
        if (Array.isArray(is))
            turnedOff = is;
    }
    catch { /* as it was here */ } };
    function ringOn() {
        readOff(); // another window may have turned it off
        const horn = (k) => prefs.alarm && prefs.alarmVolume ? partLevel(hornPart[k]) : 0, speaks = (k) => prefs[k] && prefs.volume > 0 && prefs.levels[k] > 0 && phrasesOf(k).length > 0;
        const open = limits.filter(l => !turnedOff.includes(nameOf(l)) && (horn(kindOf(l)) || speaks(kindOf(l))));
        const kind = prefs.muted || context?.state !== 'running' || !open.length ? null : open.some(l => l.of === 'seven') ? 'week' : 'quota';
        if (kind !== rings) {
            ringer?.stop();
            ringer = undefined;
            rings = kind;
            since = performance.now();
            saying?.stop();
            sayAt = since + (since - fell < 1000 ? 6000 : 1000); // when the power is gone
        }
        const loud = kind ? horn(kind) : 0;
        if (!loud) {
            ringer?.stop();
            ringer = undefined;
        }
        else
            (ringer ??= ring(context, alarmGain, hornOf(context, kind), performance.now() - fell < 1000)).follow(clock(), loud);
        if (kind && !saying && performance.now() >= sayAt) {
            sayAt = performance.now() + SAY_MS;
            void play(kind, false, undefined, drawsOf(`${kind}|${Math.round(clock() / SAY_MS)}`), true);
        }
        alarmButton.hidden = !limits.length;
        alarmButton.classList.toggle('muted', !kind);
        alarmButton.classList.toggle('week', limits.some(l => l.of === 'seven'));
        alarmButton.title = kind ? labels.alarmOff : labels.alarmOn;
        alarmButton.setAttribute('aria-label', alarmButton.title);
    }
    /** Hear one of them alone. */
    function tryAlarm(ctx, part) {
        if (part === 'fall')
            return powerFails();
        const what = Object.keys(outPart).find(k => outPart[k] === part), level = prefs.levels[part] / 100;
        if (what)
            return piece(what, 0, level);
        const own = ctx.createGain(), playing = ctx.createBufferSource();
        playing.buffer = hornOf(ctx, part === 'horn7' ? 'week' : 'quota');
        own.gain.value = level;
        playing.connect(own);
        own.connect(alarmGain);
        ringing.add(playing);
        playing.onended = () => { own.disconnect(); ringing.delete(playing); };
        playing.start();
    }
    function pressAlarm() {
        // The press itself may have unlocked the sound: that one turns nothing off.
        const off = !!rings && performance.now() - since > 500;
        if (off) {
            falling?.stop();
            for (const s of small)
                s.stop();
        }
        turnedOff = off ? limits.map(nameOf) : [];
        try {
            localStorage.setItem(offKey, JSON.stringify(turnedOff));
        }
        catch { /* keep in memory */ }
        ringOn();
        // Everything is muted, or this alert is off: show where.
        if (!off && !rings && context?.state === 'running' && panel.hidden)
            button.click();
    }
    alarmButton.onclick = pressAlarm;
    const queue = soundQueue((kind, event) => void play(kind, false, undefined, drawsOf(event)));
    // Every new sub-agent is heard, also when many of them start at once.
    const births = soundRow(event => void play('spawn', false, undefined, drawsOf(event), true));
    function save() {
        const own = here === false;
        try {
            localStorage.setItem(own ? ownKey : storageKey, JSON.stringify(own ? changedFrom(readSettings(computer ?? null, false), prefs) : prefs));
        }
        catch { /* keep in memory */ }
        if (here) {
            const { muted, ...shared } = prefs;
            clearTimeout(sending);
            // A slider that moves saves many times.
            const mine = sending = setTimeout(() => void saveSettings(shared).catch(() => { }).then(() => { if (sending === mine)
                sending = undefined; }), 250);
        }
        render();
    }
    select.onchange = () => {
        prefs.preset = select.value;
        message = '';
        silence();
        save();
        renderPreset();
    };
    for (const toggle of toggles) {
        const k = toggle.dataset.pref;
        toggle.onchange = () => {
            prefs[k] = toggle.checked;
            silence();
            save();
        };
    }
    for (const range of volumes)
        range.oninput = () => { prefs[range.dataset.volume] = range.valueAsNumber; save(); };
    for (const range of levels)
        range.oninput = () => { prefs.levels[range.dataset.level] = range.valueAsNumber; save(); };
    for (const toggle of switches) {
        const p = toggle.dataset.part;
        toggle.onchange = () => { prefs.on[p] = toggle.checked; save(); };
    }
    for (const b of panel.querySelectorAll('[data-try]'))
        b.onclick = () => void tryPart(b.dataset.try);
    for (const b of previews) {
        b.onclick = () => { silence(); void play(b.dataset.play, true); };
    }
    function close(restore = false) {
        panel.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        if (restore)
            button.focus();
    }
    button.onclick = () => {
        if (!panel.hidden)
            return close();
        panel.hidden = false;
        message = '';
        void reload();
        button.setAttribute('aria-expanded', 'true');
        toggles[0].focus({ preventScroll: true });
    };
    panel.querySelector('button').onclick = () => close(true);
    for (const event of ['pointerdown', 'focusin'])
        document.addEventListener(event, e => {
            if (!panel.hidden && !panel.contains(e.target) && !button.contains(e.target))
                close();
        });
    document.addEventListener('keydown', e => {
        if (panel.hidden)
            return;
        if (e.key === 'Escape') {
            e.preventDefault();
            close(true);
        }
        e.stopPropagation();
    });
    render();
    return {
        close, pressAlarm,
        alarmRings: () => !!rings, power,
        /** The limits that are used up now, and the clock that the lights follow. Asked for several times a second. */
        alarm(now, at) { limits = now; clock = at; ringOn(); },
        reset(serverNow, sessions) { events.reset(serverNow, sessions); silence(); },
        /** Where the camera is, for the sounds of the map. */
        place(view, places, sky) {
            heard = hear(view, places, sky);
            for (const layer of [ambience, calls])
                layer?.set(heard);
        },
        /** A trace of a computer node blinks: a beep for every flash. */
        beep(sid, flashes, failed) { calls?.beep(sid, flashes, failed); },
        /** Somebody talks at a computer node. */
        morse(sid, strokes, delay) { calls?.morse(sid, strokes, delay); },
        /** Nothing is left to do anywhere. `event`: the same name on every device, so that all of them pick the same take. */
        allDone(event) {
            if (context?.state === 'running' && !prefs.muted && prefs.volume && prefs.rest && prefs.levels.rest && phrasesOf('rest').length)
                queue.push('rest', event);
        },
        event(ev, session) {
            if (ev.type === 'tool_start' && events.live(ev))
                calls?.note(ev.station, ev.sid);
            const kind = events.event(ev, session);
            if (ev.sl && [ev.sl.five, ev.sl.seven].some(w => w && w.pct >= 90))
                warmUp();
            if (context?.state !== 'running' || prefs.muted || !prefs.volume)
                return;
            if (!kind || !phrasesOf(kind).length || !prefs[kind] || !prefs.levels[kind])
                return;
            const which = `${ev.sid}|${ev.aid}|${ev.ts}`;
            if (kind === 'spawn')
                births.push(which);
            else if (isAlarm(kind))
                return; // it rings and speaks by itself (`alarm`)
            else
                queue.push(kind, which);
        },
    };
}
