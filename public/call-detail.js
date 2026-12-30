// One tool call in full, for whoever opens it in the thought log: everything that the tool was given and what came
// back, read on demand from GET /api/agent/:sid/:aid/call (as private as the thought log, never in the stream).
// Every string goes in with textContent, never as HTML.
/** While the tool runs its answer is asked for this often. */
export const CALL_POLL_MS = 2000;
const INLINE = 90;
const TONE = { old_string: 'removed', new_string: 'added', content: 'added' };
export const callUrl = (sid, aid, line, id) => `/api/agent/${encodeURIComponent(sid)}/${encodeURIComponent(aid)}/call?line=${line}&id=${encodeURIComponent(id)}`;
/** How long it took: 340 ms, 2.4 s, 3 min 05 s. */
export function took(ms) {
    if (ms < 1000)
        return `${Math.max(0, Math.round(ms))} ms`;
    if (ms < 60_000)
        return `${(ms / 1000).toFixed(1)} s`;
    const s = Math.round(ms / 1000);
    return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}
/** Put the call into `host` and keep it up to date until it has its answer or is taken out of the page. */
export function openCall(host, url, { T, fetch, later = (fn, ms) => { setTimeout(fn, ms); } }) {
    const el = document.createElement('div'), C = T.thoughts.call;
    el.className = 'job-detail call-detail';
    host.appendChild(el);
    let shown = '';
    const add = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; e.textContent = text; el.appendChild(e); return e; };
    const part = (title, cls, text, note = '') => {
        const h = add('h5', '', title), short = !cls && !text.includes('\n') && text.length <= INLINE;
        if (short || note) {
            const n = document.createElement('code');
            n.textContent = short ? text : note;
            h.appendChild(n);
        }
        if (!short)
            add('pre', cls, text);
    };
    const say = (text) => { if (shown)
        return; el.textContent = ''; add('p', 'job-note', text); };
    function draw(d) {
        const sig = JSON.stringify(d);
        if (sig === shown)
            return;
        shown = sig;
        el.textContent = '';
        for (const f of d.fields)
            part(C.fields[f.name] || f.name, f.name === 'command' ? 'command' : TONE[f.name] || '', f.text);
        const time = d.at !== null && d.endedAt !== null ? ' · ' + took(d.endedAt - d.at) : '';
        if (d.ok === null)
            add('p', 'job-note', C.running);
        else
            part(C.output, d.ok ? 'output' : 'output bad', d.output || C.silent, (d.ok ? T.thoughts.ok : T.thoughts.fail) + time);
    }
    async function load() {
        let again = true;
        try {
            const r = await fetch(url, { cache: 'no-store' });
            if (r.ok) {
                const d = await r.json();
                draw(d);
                again = d.ok === null;
            }
            else if (r.status !== 429) {
                again = r.status >= 500;
                say(r.status === 403 ? T.thoughts.local : r.status === 404 ? C.missing : T.jobs.error);
            }
        }
        catch {
            say(T.jobs.error);
        }
        if (again)
            later(() => { if (el.isConnected)
                void load(); }, CALL_POLL_MS);
    }
    say(T.jobs.loading);
    void load();
    return el;
}
