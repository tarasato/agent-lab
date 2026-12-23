const kinds = ['main', 'sub', 'failed'];
const files = { main: 'main-success', sub: 'success', failed: 'failed' };
const storageKey = 'agentlab.sounds';
export function readSettings() {
    const prefs = { muted: false, main: true, sub: true, failed: true, volume: 65 };
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
        for (const k of ['muted', ...kinds])
            if (typeof saved[k] === 'boolean')
                prefs[k] = saved[k];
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
/** Collect simultaneous finishes for a short interval. A failure wins the batch, then the main agent. */
export function soundQueue(play) {
    let next = null;
    let timer;
    let readyAt = 0;
    return {
        push(kind) {
            if (performance.now() < readyAt)
                return;
            if (!next || kind === 'failed' || (kind === 'main' && next === 'sub'))
                next = kind;
            timer ??= setTimeout(() => {
                timer = undefined;
                readyAt = performance.now() + 1500;
                if (next)
                    play(next);
                next = null;
            }, 160);
        },
        clear() { clearTimeout(timer); timer = undefined; next = null; },
    };
}
export function mountSounds(bar, labels) {
    const prefs = readSettings();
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
    <label class="mute"><input type="checkbox" role="switch" data-pref="muted">${labels.muted}</label>
    ${kinds.map(k => `<div class="sound-row">
      <label><input type="checkbox" role="switch" data-pref="${k}">${labels[k]}</label>
      <button type="button" data-play="${k}" aria-label="${labels.play} ${labels[k]}"><span aria-hidden="true">▶</span> ${labels.play}</button>
    </div>`).join('')}
    <label class="volume">${labels.volume}<input type="range" min="0" max="100"><output></output></label>`;
    bar.after(panel);
    const status = panel.querySelector('[role=status]');
    const volume = panel.querySelector('input[type=range]');
    const output = panel.querySelector('output');
    const toggles = panel.querySelectorAll('[data-pref]');
    let context;
    let gain;
    let source;
    const clips = new Map();
    let generation = 0;
    let since = Infinity;
    function render() {
        const muted = prefs.muted || !prefs.volume || !kinds.some(k => prefs[k]);
        button.classList.toggle('muted', muted);
        button.title = muted ? labels.off : labels.title;
        button.setAttribute('aria-label', button.title);
        status.textContent = context?.state === 'running' ? '' : labels.blocked;
        volume.value = String(prefs.volume);
        output.value = prefs.volume + '%';
        if (gain)
            gain.gain.value = prefs.volume / 100;
    }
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
    async function play(kind, preview = false) {
        const ctx = context;
        if (!ctx || !gain || (!preview && (ctx.state !== 'running' || !prefs[kind] || prefs.muted || !prefs.volume)))
            return;
        stop();
        const request = generation;
        const url = `/sounds/${files[kind]}.mp3`;
        try {
            if (preview && ctx.state !== 'running')
                await ctx.resume();
            if (!clips.has(url))
                clips.set(url, fetch(url).then(r => r.arrayBuffer()).then(data => ctx.decodeAudioData(data)));
            const buffer = await clips.get(url);
            if (request !== generation || ctx.state !== 'running')
                return;
            source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(gain);
            source.start();
            render();
        }
        catch {
            clips.delete(url);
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
    for (const b of panel.querySelectorAll('[data-play]')) {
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
        reset(serverNow) { since = serverNow; queue.clear(); stop(); },
        event(ev, session) {
            if (context?.state !== 'running' || prefs.muted || !prefs.volume)
                return;
            const kind = soundFor(ev, session, since);
            if (kind && prefs[kind])
                queue.push(kind);
        },
    };
}
