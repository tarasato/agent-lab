import { createAmbience, hear } from './ambient.js';
import { exportSettings, imported, isAudio, kinds, maxBytes, maxFiles, readAudio, readPack, record, resolveSettings, takeName, withoutTake, writePack } from './sound-import.js';
const originals = { main: 'main-success.mp3', sub: 'success.mp3', failed: 'failed.mp3' };
const priority = { failed: 5, quota: 4, main: 3, sub: 2, session: 1, spawn: 0 };
const storageKey = 'agentlab.sounds';
const local = '/sounds/local/';
// Both static servers use the URL path literally. Keep names to URL-safe basenames.
export function validatePack(value) {
    if (!record(value) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80
        || !record(value.sounds) || !Object.keys(value.sounds).length)
        return null;
    const sounds = {};
    let count = 0;
    for (const [kind, groups] of Object.entries(value.sounds)) {
        if (!kinds.includes(kind) || !Array.isArray(groups) || !groups.length || groups.length > 64)
            return null;
        const phrases = [];
        for (const group of groups) {
            if (!record(group) || typeof group.phrase !== 'string' || !group.phrase.trim() || group.phrase.length > 200
                || !Array.isArray(group.files) || !group.files.length || group.files.length > 32)
                return null;
            count += group.files.length;
            if (count > 256 || !group.files.every(f => typeof f === 'string' && f.length <= 128
                && !f.includes('..') && /^[a-z0-9_~-][a-z0-9_.~-]*\.(wav|mp3|ogg)$/i.test(f)))
                return null;
            phrases.push({ phrase: group.phrase, files: group.files });
        }
        sounds[kind] = phrases;
    }
    return { name: value.name.trim(), sounds };
}
/** Give each eligible phrase equal weight, regardless of how many takes it has. */
export function pickTake(phrases, previous, random = Math.random) {
    const choose = (items) => items[Math.floor(random() * items.length)];
    const eligible = phrases.filter(p => p.files.some(f => f !== previous));
    if (!eligible.length)
        return phrases[0].files[0];
    return choose(choose(eligible).files.filter(f => f !== previous));
}
/** Mix: the original sound is one more phrase beside the pack's. Its take is '' (no pack file). */
export function takesFor(kind, choice, pack) {
    const takes = choice === 'original' ? undefined : pack?.sounds[kind];
    return takes && choice === 'mix' && originals[kind] ? [...takes, { phrase: 'original', files: [''] }] : takes;
}
export async function loadSound(kind, take, load, fellBack) {
    if (take) {
        try {
            return await load(imported(take) ? take : local + take);
        }
        catch (error) {
            if (!originals[kind])
                throw error;
            fellBack?.();
        }
    }
    if (originals[kind])
        return load('/sounds/' + originals[kind]);
}
export function readSettings() {
    const prefs = { muted: false, main: true, sub: true, spawn: true, failed: true, quota: true, session: true, volume: 65, pack: 'local',
        ambient: false, notes: true, ambientVolume: 50 };
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
        for (const k of ['muted', 'ambient', 'notes', ...kinds])
            if (typeof saved[k] === 'boolean')
                prefs[k] = saved[k];
        if (['original', 'mix', 'custom'].includes(saved.pack))
            prefs.pack = saved.pack;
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
    let pack = null;
    let custom = null;
    const last = {};
    const phrases = (kind) => takesFor(kind, prefs.pack, prefs.pack === 'custom' ? custom : pack);
    const available = (kind) => !!(originals[kind] || phrases(kind));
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
    <label hidden>${labels.pack}<select><option value="local"></option><option value="mix"></option><option value="original">${labels.original}</option><option value="custom"></option></select></label>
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
    <div class="sound-import"><button type="button" data-do="files">${labels.importFiles}</button>
      <button type="button" data-do="folder">${labels.importFolder}</button>
      <button type="button" data-do="export">${labels.export}</button><p>${labels.importHint}</p></div>
    <input type="file" multiple hidden>`;
    bar.after(panel);
    const status = panel.querySelector('[role=status]');
    const select = panel.querySelector('select');
    const previews = panel.querySelectorAll('[data-play]');
    const volumes = panel.querySelectorAll('[data-volume]');
    const expanders = panel.querySelectorAll('[data-files]');
    const picker = panel.querySelector('input[type=file]');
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
        select.parentElement.hidden = !pack && !custom;
        for (const option of select.options) {
            option.hidden = option.disabled = option.value === 'custom' ? !custom : option.value !== 'original' && !pack;
        }
        select.value = select.querySelector(`option[value="${prefs.pack}"]`)?.disabled ? 'original' : prefs.pack;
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
    /** The takes an alert can play now, as phrases. */
    const current = (kind) => phrases(kind) ?? (originals[kind] ? [{ phrase: '', files: [''] }] : []);
    function renderFiles() {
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
            const rows = current(kind).flatMap(p => p.files.map(take => {
                const row = document.createElement('div');
                const name = document.createElement('span');
                name.textContent = take ? takeName(take) : originals[kind];
                const where = document.createElement('small');
                where.textContent = [p.phrase, !take ? labels.original : imported(take) ? labels.inBrowser : 'sounds/local'].filter(Boolean).join(' · ');
                name.append(where);
                const listen = document.createElement('button');
                listen.type = 'button';
                listen.textContent = '▶';
                listen.setAttribute('aria-label', `${labels.play} ${name.firstChild.textContent}`);
                listen.onclick = () => { queue.clear(); void play(kind, true, take); };
                row.append(listen, name);
                if (prefs.pack === 'custom' && custom?.sounds[kind]) {
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.textContent = '✕';
                    remove.setAttribute('aria-label', `${labels.remove} ${name.firstChild.textContent}`);
                    remove.onclick = () => void edit(async () => {
                        const base = await readPack();
                        if (!base)
                            return;
                        const next = withoutTake(base, kind, take);
                        await useCustom(Object.keys(next.sounds).length ? next : null);
                        b.focus();
                    });
                    row.append(remove);
                }
                return row;
            }));
            const add = document.createElement('button');
            add.type = 'button';
            add.textContent = '+ ' + labels.add;
            add.onclick = () => pick(kind);
            list.replaceChildren(...rows, add);
        }
    }
    async function useCustom(next, added) {
        await writePack(next, added);
        custom = next;
        prefs.pack = next ? 'custom' : pack ? 'local' : 'original';
        queue.clear();
        stop();
        nameCustom();
        save();
        renderFiles();
    }
    function nameCustom() {
        const option = select.querySelector('[value=custom]');
        option.textContent = custom?.name || labels.mine;
    }
    let editing = false;
    let message = '';
    async function edit(change) {
        if (editing)
            return;
        editing = true;
        try {
            message = await change() ?? '';
        }
        catch {
            message = labels.importFailed;
        }
        editing = false;
        render();
    }
    let target = null;
    function pick(kind, folder = false) {
        target = kind;
        picker.webkitdirectory = folder;
        picker.accept = folder ? '' : (kind ? '' : '.json,') + '.wav,.mp3,.ogg';
        picker.value = '';
        picker.click();
    }
    /** Reject oversized or undecodable audio before it replaces anything. */
    async function check(files) {
        const decoder = new OfflineAudioContext(1, 1, 44100);
        for (const file of files) {
            if (file.size > maxBytes)
                return `${labels.tooBig} ${file.name}`;
            try {
                await decoder.decodeAudioData(await file.arrayBuffer());
            }
            catch {
                return `${labels.notAudio} ${file.name}`;
            }
        }
    }
    const newTake = (file) => `import:${Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('')}/${file.name}`;
    async function addFiles(kind, chosen) {
        const files = chosen.filter(f => isAudio(f.name));
        if (!files.length)
            return labels.notAudio;
        const bad = await check(files);
        if (bad)
            return bad;
        // Start from what plays now, so adding one sound does not silence the rest.
        const base = await readPack() ?? { name: '', sounds: Object.fromEntries(kinds.flatMap(k => phrases(k) ? [[k, phrases(k)]] : [])) };
        const added = new Map(files.map(f => [newTake(f), f]));
        const before = base.sounds[kind] ?? (originals[kind] ? [{ phrase: '', files: [''] }] : []);
        const groups = [...before, ...[...added.keys()].map(take => ({ phrase: '', files: [take] }))];
        if (Object.values({ ...base.sounds, [kind]: groups }).flatMap(g => g.flatMap(p => p.files)).length > maxFiles)
            return labels.importFailed;
        await useCustom({ ...base, sounds: { ...base.sounds, [kind]: groups } }, added);
        return `${labels.added} ${files.length}`;
    }
    async function importSettings(chosen) {
        const jsons = chosen.filter(f => /\.json$/i.test(f.name));
        if (jsons.length !== 1 || jsons[0].size > 128 * 1024)
            return labels.oneSettings;
        let value;
        try {
            value = JSON.parse(await jsons[0].text());
        }
        catch {
            return labels.badSettings;
        }
        const takes = new Map();
        const picked = chosen.filter(f => isAudio(f.name)).map(f => ({ name: f.name, path: f.webkitRelativePath || f.name, file: f }));
        const result = await resolveSettings(value, picked, ({ file }) => {
            if (!takes.has(file))
                takes.set(file, newTake(file));
            return takes.get(file);
        }, async (path) => {
            const r = await fetch(local + path);
            await r.body?.cancel();
            return r.ok;
        }, kind => !!originals[kind]);
        if (!result)
            return labels.badSettings;
        if ('missing' in result) {
            const more = result.missing.length - 5;
            return `${labels.missing} ${result.missing.slice(0, 5).join(', ')}${more > 0 ? ` +${more}` : ''}`;
        }
        const bad = await check([...takes.keys()]);
        if (bad)
            return bad;
        await useCustom(result.pack, new Map([...takes].map(([file, take]) => [take, file])));
        return labels.importedOk;
    }
    picker.onchange = () => {
        const files = [...picker.files ?? []];
        const kind = target;
        if (files.length)
            void edit(() => kind ? addFiles(kind, files) : importSettings(files));
    };
    for (const b of expanders)
        b.onclick = () => {
            b.setAttribute('aria-expanded', String(b.getAttribute('aria-expanded') !== 'true'));
            renderFiles();
        };
    for (const b of panel.querySelectorAll('[data-do]'))
        b.onclick = () => {
            if (b.dataset.do !== 'export')
                return pick(null, b.dataset.do === 'folder');
            const name = prefs.pack === 'custom' ? custom?.name : prefs.pack === 'original' ? '' : pack?.name;
            const sounds = Object.fromEntries(kinds.flatMap(k => current(k).length ? [[k, current(k)]] : []));
            const link = document.createElement('a');
            link.href = URL.createObjectURL(new Blob([exportSettings({ name: name || labels.mine, sounds })], { type: 'application/json' }));
            link.download = 'agent-lab-sounds.json';
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        };
    void readPack().then(saved => {
        if (!saved || custom)
            return;
        custom = saved;
        nameCustom();
        render();
        renderFiles();
    }, () => { });
    async function discoverPack() {
        try {
            const response = await fetch(local + 'pack.json');
            if (!response.ok)
                return;
            const text = await response.text();
            if (text.length > 128 * 1024)
                return;
            pack = validatePack(JSON.parse(text));
            if (pack) {
                select.options[0].textContent = pack.name;
                select.options[1].textContent = `${pack.name} + ${labels.original}`;
                render();
                renderFiles();
            }
        }
        catch { /* optional local pack */ }
    }
    void discoverPack();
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
        // Keep decoded audio bounded even for packs with many takes.
        if (clips.size >= 16)
            clips.delete(clips.keys().next().value);
        const bytes = imported(url) ? readAudio(url) : fetch(url).then(r => {
            if (!r.ok)
                throw Error();
            return r.arrayBuffer();
        });
        const pending = bytes.then(data => ctx.decodeAudioData(data)).catch(error => {
            if (clips.get(url) === pending)
                clips.delete(url);
            throw error;
        });
        clips.set(url, pending);
        return pending;
    }
    async function play(kind, preview = false, only) {
        const ctx = context;
        if (!available(kind) || !ctx || !gain || (!preview && (ctx.state !== 'running' || !prefs[kind] || prefs.muted || !prefs.volume)))
            return;
        if (preview)
            message = '';
        stop();
        const request = generation;
        const groups = phrases(kind);
        const take = only ?? (groups && pickTake(groups, last[kind]));
        if (take !== undefined)
            last[kind] = take;
        try {
            if (preview && ctx.state !== 'running')
                await ctx.resume();
            let packFailed = false;
            const buffer = await loadSound(kind, take, url => clip(ctx, url), () => { packFailed = true; });
            if (!buffer || request !== generation || ctx.state !== 'running')
                return;
            source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(gain);
            source.start();
            ambience?.duck(buffer.duration);
            render();
            if (packFailed)
                status.textContent = labels.packError;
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
        prefs.pack = select.value;
        message = '';
        queue.clear();
        stop();
        save();
        renderFiles();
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
