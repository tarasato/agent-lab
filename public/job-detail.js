// What a background job is, for whoever opens its box: how it was called, the script that it runs and the
// end of its output, read on demand from GET /api/job/:sid/:id (as private as the thought log, never in the
// stream). Every string goes in with textContent, never as HTML.
//
// A list of the page is written anew all the time, so each box keeps one element that is put back into it.
export const POLL_MS = 2000;
const FORGET_MS = 60_000;
export function createJobDetails({ T, fetch, now = Date.now }) {
    const boxes = new Map();
    function draw(b, d) {
        const sig = JSON.stringify([b.status, d]);
        if (sig === b.shown)
            return;
        b.shown = sig;
        const add = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; e.textContent = text; b.el.appendChild(e); return e; };
        // where each part was scrolled to; the output follows its end until one scrolls up
        const old = new Map([...b.tops].map(([e, top]) => [e.dataset.part, top]));
        b.el.innerHTML = '';
        b.tops.clear();
        if (!d) {
            add('p', 'job-note', b.status === 'ready' ? T.jobs.missing : T.jobs[b.status]);
            return;
        }
        const part = (key, title, note, text) => {
            const h = add('h5', '', title);
            if (note) {
                const n = document.createElement('code');
                n.textContent = note;
                h.appendChild(n);
            }
            const pre = add('pre', key, text);
            pre.dataset.part = key;
            b.tops.set(pre, old.get(key) ?? (key === 'output' ? Infinity : 0));
            pre.addEventListener('scroll', () => { b.tops.set(pre, key === 'output' && pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4 ? Infinity : pre.scrollTop); });
        };
        part('command', T.jobs.how, d.cwd, d.command || '—');
        if (d.script)
            part('script', T.jobs.script, d.script.name, d.script.text);
        part('output', T.jobs.output, '', d.output || T.jobs.silent);
        settle(b);
    }
    /** An element that was taken out of the page has lost where it was scrolled to. */
    function settle(b) { for (const [e, top] of b.tops)
        e.scrollTop = top === Infinity ? e.scrollHeight : top; }
    async function load(b) {
        if (b.busy)
            return;
        b.busy = true;
        const over = b.over;
        try {
            const r = await fetch(b.url);
            if (r.status === 429)
                return; // the next round
            if (r.ok) {
                b.status = 'ready';
                draw(b, await r.json());
                b.settled = over;
                return;
            }
            if (b.status !== 'ready')
                b.status = r.status === 403 ? 'local' : r.status === 404 ? 'missing' : 'error'; // what was read stays
            b.settled = r.status === 403 || (r.status === 404 && over);
            if (b.status !== 'ready')
                draw(b, null);
        }
        catch {
            if (b.status !== 'ready') {
                b.status = 'error';
                draw(b, null);
            }
        }
        finally {
            b.busy = false;
        }
    }
    return {
        /** Put the details of a job into `host`; `place` tells two boxes of the same job apart. */
        mount(host, place, sid, job) {
            const key = `${place}/${sid}/${job.id}`, over = job.endedAt !== null;
            let b = boxes.get(key);
            if (!b) {
                const el = document.createElement('div');
                el.className = 'job-detail';
                boxes.set(key, b = { el, url: `/api/job/${encodeURIComponent(sid)}/${encodeURIComponent(job.id)}`, over, busy: false, settled: false, used: 0, tops: new Map(), status: 'loading', shown: '' });
                draw(b, null);
            }
            if (over && !b.over) {
                b.over = true;
                b.settled = false;
            } // its last words
            const back = now() - b.used > POLL_MS * 2;
            b.used = now();
            if (b.el.parentNode !== host) {
                host.appendChild(b.el);
                const box = b;
                if (b.el.isConnected)
                    settle(b);
                else
                    queueMicrotask(() => settle(box)); // a list is put into the page when it is complete
            }
            if (back)
                void load(b);
        },
        /** Every POLL_MS: news of the boxes that are in the page. */
        poll() {
            for (const [key, b] of boxes) {
                if (b.el.isConnected) {
                    b.used = now();
                    if (!b.settled)
                        void load(b);
                }
                else if (now() - b.used > FORGET_MS)
                    boxes.delete(key);
            }
        },
    };
}
