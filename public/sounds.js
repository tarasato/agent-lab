const kinds = ['main', 'sub', 'spawn', 'failed', 'quota', 'session'];
const originals = { main: 'main-success.mp3', sub: 'success.mp3', failed: 'failed.mp3' };
const priority = { failed: 5, quota: 4, main: 3, sub: 2, session: 1, spawn: 0 };
const storageKey = 'agentlab.sounds';
const local = '/sounds/local/';
function record(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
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
            return await load(local + take);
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
    const prefs = { muted: false, main: true, sub: true, spawn: true, failed: true, quota: true, session: true, volume: 65, pack: 'local' };
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
        for (const k of ['muted', ...kinds])
            if (typeof saved[k] === 'boolean')
                prefs[k] = saved[k];
        if (saved.pack === 'original' || saved.pack === 'mix')
            prefs.pack = saved.pack;
        if (Number.isFinite(saved.volume))
            prefs.volume = Math.max(0, Math.min(100, saved.volume));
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
    const last = {};
    const phrases = (kind) => takesFor(kind, prefs.pack, pack);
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
    <label hidden>${labels.pack}<select><option value="local"></option><option value="mix"></option><option value="original">${labels.original}</option></select></label>
    <label class="mute"><input type="checkbox" role="switch" data-pref="muted">${labels.muted}</label>
    ${kinds.map(k => `<div class="sound-row">
      <label><input type="checkbox" role="switch" data-pref="${k}">${labels[k]}</label>
      <button type="button" data-play="${k}" aria-label="${labels.play} ${labels[k]}"><span aria-hidden="true">▶</span> ${labels.play}</button>
    </div>`).join('')}
    <label class="volume">${labels.volume}<input type="range" min="0" max="100"><output></output></label>`;
    bar.after(panel);
    const status = panel.querySelector('[role=status]');
    const select = panel.querySelector('select');
    const previews = panel.querySelectorAll('[data-play]');
    const volume = panel.querySelector('input[type=range]');
    const output = panel.querySelector('output');
    const toggles = panel.querySelectorAll('[data-pref]');
    let context;
    let gain;
    let source;
    const clips = new Map();
    let generation = 0;
    function render() {
        const muted = prefs.muted || !prefs.volume || !kinds.some(k => available(k) && prefs[k]);
        select.parentElement.hidden = !pack;
        select.value = prefs.pack;
        for (const b of previews)
            b.parentElement.hidden = !available(b.dataset.play);
        button.classList.toggle('muted', muted);
        button.title = muted ? labels.off : labels.title;
        button.setAttribute('aria-label', button.title);
        status.textContent = context?.state === 'running' ? '' : labels.blocked;
        volume.value = String(prefs.volume);
        output.value = prefs.volume + '%';
        if (gain)
            gain.gain.value = prefs.volume / 100;
    }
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
    async function play(kind, preview = false) {
        const ctx = context;
        if (!available(kind) || !ctx || !gain || (!preview && (ctx.state !== 'running' || !prefs[kind] || prefs.muted || !prefs.volume)))
            return;
        stop();
        const request = generation;
        const groups = phrases(kind);
        const take = groups && pickTake(groups, last[kind]);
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
        queue.clear();
        stop();
        save();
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
    volume.oninput = () => { prefs.volume = volume.valueAsNumber; save(); };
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
        event(ev, session) {
            const kind = events.event(ev, session);
            if (context?.state !== 'running' || prefs.muted || !prefs.volume)
                return;
            if (kind && available(kind) && prefs[kind])
                queue.push(kind);
        },
    };
}
