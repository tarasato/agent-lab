import { createAmbience, hear } from './ambient.js';
import { chime } from './chimes.js';
import { RATE } from './machines.js';
import { Refused, builtIn, deletePreset, deleteSound, hasBuiltIn, isAudio, kinds, maxBytes, newPreset, openPreset, packPreset, readPresets, savePreset, soundUrl, takesOf, withBuiltIn, withSounds } from './presets.js';
const priority = { failed: 5, quota: 4, main: 3, sub: 2, session: 1, spawn: 0 };
const storageKey = 'agentlab.sounds';
/** Give each eligible phrase equal weight, regardless of how many takes it has. */
export function pickTake(phrases, previous, random = Math.random) {
    const choose = (items) => items[Math.floor(random() * items.length)];
    const eligible = phrases.filter(p => p.files.some(f => f !== previous));
    if (!eligible.length)
        return phrases[0].files[0];
    return choose(choose(eligible).files.filter(f => f !== previous));
}
/** The sound of a take. If its file cannot be played, the built-in sound of the alert steps in. */
export async function loadTake(kind, take, load, fellBack) {
    try {
        return await load(take);
    }
    catch (error) {
        if (take === builtIn || !hasBuiltIn(kind))
            throw error;
        fellBack();
        return load(builtIn);
    }
}
export function readSettings() {
    const prefs = { muted: false, main: true, sub: true, spawn: true, failed: true, quota: true, session: true, volume: 65,
        // '' = the built-in sounds, null = nothing chosen yet: the first preset, if there is one
        preset: null, ambient: false, notes: true, ambientVolume: 50 };
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
        for (const k of ['muted', 'ambient', 'notes', ...kinds])
            if (typeof saved[k] === 'boolean')
                prefs[k] = saved[k];
        if (typeof saved.preset === 'string')
            prefs.preset = saved.preset;
        for (const k of ['volume', 'ambientVolume'])
            if (Number.isFinite(saved[k]))
                prefs[k] = Math.max(0, Math.min(100, saved[k]));
    }
    catch { /* storage may be unavailable or corrupt */ }
    return prefs;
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
    const windows = new Map();
    function observe(sl, now) {
        let crossed = false;
        for (const limit of ['five', 'seven']) {
            const sample = sl[limit];
            if (!sample || !Number.isFinite(sample.pct))
                continue;
            const resets = sample.resets ?? 0;
            const previous = windows.get(limit);
            if ((resets && resets * 1000 <= now) || (previous && resets < previous.resets))
                continue;
            const full = sample.pct >= 100;
            // A first sample (even 100%) establishes a baseline. Never rearm on a
            // lower reading from another session in the same window.
            if (previous?.resets === resets) {
                if (previous.full)
                    continue;
                if (full)
                    crossed = true;
            }
            windows.set(limit, { resets, full });
        }
        return crossed;
    }
    return {
        /** Happening now: not a replay, not from before this page connected. */
        live: (ev) => !ev.silent && ev.ts > since,
        reset(serverNow, sessions = {}) {
            since = serverNow;
            // Keep already-reached windows across reconnects, but require a fresh baseline.
            for (const [limit, window] of windows)
                if (!window.full)
                    windows.delete(limit);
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
                return !ev.silent && ev.ts > since && ev.sl && observe(ev.sl, ev.ts) ? 'quota' : null;
            }
            return soundFor(ev, session, since);
        },
    };
}
/** Collect simultaneous alerts for a short interval and play only the highest priority. */
export function soundQueue(play) {
    let next = null;
    let timer;
    let readyAt = 0;
    let playing = 0;
    return {
        push(kind) {
            // A quiet period after each alert, which a more important one may break.
            if (performance.now() < readyAt && priority[kind] <= playing)
                return;
            if (!next || priority[kind] > priority[next])
                next = kind;
            timer ??= setTimeout(() => {
                timer = undefined;
                readyAt = performance.now() + 1500;
                if (next) {
                    playing = priority[next];
                    play(next);
                }
                next = null;
            }, 160);
        },
        clear() { clearTimeout(timer); timer = undefined; next = null; },
    };
}
export function mountSounds(bar, labels) {
    const prefs = readSettings();
    const events = soundEvents();
    let presets = [], unread = [];
    let mayEdit = false;
    const last = {};
    const chosen = () => prefs.preset === null ? presets[0] : presets.find(p => p.id === prefs.preset);
    const available = (kind) => takesOf(chosen(), kind).length > 0;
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
    panel.innerHTML = `<header><h2 id="sound-heading">${labels.title}</h2>
    <button type="button" aria-label="${labels.close}" class="x-close">✕</button></header>
    <div role="status"></div>
    <label hidden>${labels.preset}<select></select></label>
    <div class="preset-name" hidden><label>${labels.name}<input type="text" maxlength="80" autocomplete="off"></label>
      <button type="button" aria-label="${labels.deletePreset}" title="${labels.deletePreset}">${labels.remove}</button></div>
    <label class="mute"><input type="checkbox" role="switch" data-pref="muted">${labels.muted}</label>
    ${kinds.map(k => `<div class="sound-row">
      <button type="button" data-files="${k}" aria-expanded="false" aria-controls="sound-files-${k}" aria-label="${labels.files} ${labels[k]}" title="${labels.files}">▸</button>
      <label><input type="checkbox" role="switch" data-pref="${k}">${labels[k]}</label>
      <button type="button" data-play="${k}" aria-label="${labels.play} ${labels[k]}"><span aria-hidden="true">▶</span> ${labels.play}</button>
    </div><div class="sound-files" id="sound-files-${k}" hidden></div>`).join('')}
    <label class="volume">${labels.volume}<input type="range" min="0" max="100" data-volume="volume"><output></output></label>
    <label class="ambient"><input type="checkbox" role="switch" data-pref="ambient">${labels.ambient}</label>
    <label data-ambient><input type="checkbox" role="switch" data-pref="notes">${labels.notes}</label>
    <label data-ambient>${labels.ambientVolume}<input type="range" min="0" max="100" data-volume="ambientVolume"><output></output></label>
    <div class="sound-import"><button type="button">${labels.importZip}</button>
      <button type="button">${labels.exportZip}</button><p></p></div>
    <input type="file" hidden>`;
    bar.after(panel);
    const status = panel.querySelector('[role=status]');
    const select = panel.querySelector('select');
    const previews = panel.querySelectorAll('[data-play]');
    const volumes = panel.querySelectorAll('[data-volume]');
    const expanders = panel.querySelectorAll('[data-files]');
    const picker = panel.querySelector('input[type=file]');
    const nameRow = panel.querySelector('.preset-name');
    const name = nameRow.querySelector('input');
    const [importer, exporter] = panel.querySelectorAll('.sound-import button');
    const hint = panel.querySelector('.sound-import p');
    const toggles = panel.querySelectorAll('[data-pref]');
    let context;
    let gain;
    let source;
    let ambience;
    let heard;
    const clips = new Map();
    let generation = 0;
    function render() {
        const muted = prefs.muted || !(prefs.ambient && prefs.ambientVolume) && (!prefs.volume || !kinds.some(k => available(k) && prefs[k]));
        const preset = chosen();
        select.parentElement.hidden = !presets.length && !unread.length;
        select.value = preset?.id ?? '';
        nameRow.hidden = !preset || !mayEdit;
        importer.hidden = !mayEdit;
        exporter.disabled = !preset;
        hint.textContent = mayEdit ? labels.hint : `${labels.onlyHere} http://localhost${location.port && ':' + location.port}`;
        for (const b of previews)
            b.disabled = !available(b.dataset.play);
        button.classList.toggle('muted', muted);
        button.title = muted ? labels.off : labels.title;
        button.setAttribute('aria-label', button.title);
        status.textContent = message || (context?.state === 'running' ? '' : labels.blocked);
        for (const range of volumes) {
            const v = prefs[range.dataset.volume];
            range.value = String(v);
            range.nextElementSibling.value = v + '%';
        }
        for (const row of panel.querySelectorAll('[data-ambient]'))
            row.hidden = !prefs.ambient;
        if (gain)
            gain.gain.value = prefs.volume / 100;
        renderAmbience();
    }
    /** Start, stop or adjust the ambient sound. It goes on in a background tab, but not on a phone that was put away. */
    function renderAmbience() {
        const on = prefs.ambient && !prefs.muted && prefs.ambientVolume && context?.state === 'running'
            && !(document.hidden && matchMedia('(pointer: coarse)').matches);
        if (!on) {
            ambience?.stop();
            ambience = undefined;
            return;
        }
        if (ambience)
            return ambience.volume(prefs.ambientVolume / 100);
        ambience = createAmbience(context, context.destination, prefs.ambientVolume / 100);
        if (heard)
            ambience.set(heard, 0.1);
    }
    document.addEventListener('visibilitychange', renderAmbience);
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
            const open = b.getAttribute('aria-expanded') === 'true';
            list.hidden = !open;
            b.textContent = open ? '▾' : '▸';
            if (!open) {
                list.replaceChildren();
                continue;
            }
            const phrases = takesOf(preset, kind), takes = phrases.flatMap(p => p.files);
            // The list is made again: the focus goes to what stays.
            const change = (act) => void edit(async () => { await act(); b.focus(); });
            const line = (take, phrase = '') => {
                const row = document.createElement('div');
                const what = document.createElement('span');
                what.textContent = take === builtIn ? labels.builtIn : take;
                if (phrase)
                    what.append(Object.assign(document.createElement('small'), { textContent: phrase }));
                const listen = document.createElement('button');
                listen.type = 'button';
                listen.textContent = '▶';
                listen.setAttribute('aria-label', `${labels.play} ${what.firstChild.textContent}`);
                listen.onclick = () => { queue.clear(); void play(kind, true, take); };
                row.append(listen, what);
                if (!mayEdit || !preset)
                    return row;
                if (take !== builtIn) {
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.textContent = '✕';
                    remove.setAttribute('aria-label', `${labels.remove} ${take}`);
                    askFirst(remove, () => change(() => deleteSound(preset, kind, take)));
                    row.append(remove);
                }
                else if (takes.some(f => f !== builtIn)) {
                    // It can only be off beside others.
                    const on = document.createElement('input');
                    on.type = 'checkbox';
                    on.setAttribute('role', 'switch');
                    on.setAttribute('aria-label', labels.builtIn);
                    on.checked = takes.includes(builtIn);
                    on.onchange = () => change(() => on.checked ? savePreset(withBuiltIn(preset, kind)) : deleteSound(preset, kind, take));
                    row.append(on);
                }
                return row;
            };
            const rows = phrases.flatMap(p => p.files.filter(f => f !== builtIn).map(f => line(f, p.phrase)));
            if (hasBuiltIn(kind) && (mayEdit || takes.includes(builtIn)))
                rows.unshift(line(builtIn));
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
    /** What the server has now. */
    async function reload() {
        try {
            ({ edit: mayEdit, presets, unread } = await readPresets());
        }
        catch {
            return;
        }
        clips.clear();
        select.replaceChildren(new Option(labels.builtInAll, ''), ...presets.map(p => new Option(p.name, p.id)), ...unread.map(id => Object.assign(new Option(`${id}: ${labels.unread}`), { disabled: true })));
        render();
        renderPreset();
    }
    void reload();
    let editing = false;
    let message = '';
    /** One change at a time. After it the menu shows what the server has. */
    async function edit(change) {
        if (editing)
            return;
        editing = true;
        queue.clear();
        stop();
        try {
            message = await change() ?? '';
        }
        catch (error) {
            message = error instanceof Refused ? `${labels[error.why]} ${error.message}` : labels.failedToSave;
        }
        await reload();
        save();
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
        // Sounds beside the built-in ones make a preset of their own.
        const now = chosen(), [preset, added] = withSounds(now ?? newPreset(labels.mine, presets, unread), kind, files);
        await check(added);
        await savePreset(preset, added, !now);
        prefs.preset = preset.id;
        return `${labels.added} ${files.length}`;
    }
    async function importZip(file) {
        const [preset, added] = await openPreset(file, presets, unread);
        await check(added);
        await savePreset(preset, added, true);
        prefs.preset = preset.id;
        return `${labels.imported} ${preset.name}`;
    }
    async function exportZip(preset) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(await packPreset(preset));
        link.download = `${preset.name}.zip`;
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
        void edit(() => exportZip(preset)); };
    name.onchange = () => {
        const preset = chosen(), to = name.value.trim();
        if (preset && to && to !== preset.name)
            void edit(() => savePreset({ ...preset, name: to }));
        else
            name.value = preset?.name ?? '';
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
    function clip(ctx, url) {
        const cached = clips.get(url);
        if (cached)
            return cached;
        // Keep decoded audio bounded even for presets with many takes.
        if (clips.size >= 16)
            clips.delete(clips.keys().next().value);
        const pending = fetch(url).then(r => {
            if (!r.ok)
                throw Error();
            return r.arrayBuffer();
        }).then(data => ctx.decodeAudioData(data)).catch(error => {
            if (clips.get(url) === pending)
                clips.delete(url);
            throw error;
        });
        clips.set(url, pending);
        return pending;
    }
    function painted(ctx, kind) {
        const wave = chime(kind), buffer = ctx.createBuffer(1, wave.length, RATE);
        buffer.copyToChannel(wave, 0);
        return buffer;
    }
    async function play(kind, preview = false, only) {
        const ctx = context, preset = chosen(), phrases = takesOf(preset, kind);
        if (!phrases.length || !ctx || !gain || (!preview && (ctx.state !== 'running' || !prefs[kind] || prefs.muted || !prefs.volume)))
            return;
        if (preview)
            message = '';
        stop();
        const request = generation;
        const take = last[kind] = only ?? pickTake(phrases, last[kind]);
        try {
            if (preview && ctx.state !== 'running')
                await ctx.resume();
            let fellBack = false;
            const buffer = await loadTake(kind, take, t => t === builtIn ? painted(ctx, kind) : clip(ctx, soundUrl(preset.id, t)), () => { fellBack = true; });
            if (request !== generation || ctx.state !== 'running')
                return;
            source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(gain);
            source.start();
            ambience?.duck(buffer.duration);
            render();
            if (fellBack)
                status.textContent = labels.fellBack;
        }
        catch {
            if (request === generation)
                status.textContent = ctx.state === 'running' ? labels.error : labels.blocked;
        }
    }
    const queue = soundQueue(kind => void play(kind));
    function save() {
        try {
            localStorage.setItem(storageKey, JSON.stringify(prefs));
        }
        catch { /* keep in memory */ }
        render();
    }
    select.onchange = () => {
        prefs.preset = select.value;
        message = '';
        queue.clear();
        stop();
        save();
        renderPreset();
    };
    for (const toggle of toggles) {
        const k = toggle.dataset.pref;
        toggle.checked = prefs[k];
        toggle.onchange = () => {
            prefs[k] = toggle.checked;
            queue.clear();
            stop();
            save();
        };
    }
    for (const range of volumes)
        range.oninput = () => { prefs[range.dataset.volume] = range.valueAsNumber; save(); };
    for (const b of previews) {
        b.onclick = () => { queue.clear(); void play(b.dataset.play, true); };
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
        close,
        reset(serverNow, sessions) { events.reset(serverNow, sessions); queue.clear(); stop(); },
        /** Where the camera is, for the ambient sound. */
        place(view, places) {
            if (!prefs.ambient)
                return;
            heard = hear(view, places);
            ambience?.set(heard);
        },
        /** A trace of a computer node blinks: a beep for every flash. */
        beep(sid, flashes, failed) { if (prefs.notes)
            ambience?.beep(sid, flashes, failed); },
        event(ev, session) {
            if (ev.type === 'tool_start' && prefs.notes && events.live(ev))
                ambience?.note(ev.station, ev.sid);
            const kind = events.event(ev, session);
            if (context?.state !== 'running' || prefs.muted || !prefs.volume)
                return;
            if (kind && available(kind) && prefs[kind])
                queue.push(kind);
        },
    };
}
