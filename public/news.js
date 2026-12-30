// "A newer version is out": the page asks GitHub once a day for the version of the repository and says so when that is
// newer. Only on the computer that runs Agent Lab, for only there it can be updated. One public file is read and
// nothing is told; "Don't look again" in the message ends it for this browser.
import { VERSION } from './version.js';
const FILE = 'https://raw.githubusercontent.com/tarasato/agent-lab/main/.claude-plugin/plugin.json', NOTES = 'https://github.com/tarasato/agent-lab/releases';
const STORE = 'agentlab.update', DAY = 24 * 3600_000;
/** Is version a newer than b? What is no version is not. */
export function newer(a, b) {
    if (typeof a !== 'string' || !/^\d{1,6}(?:\.\d{1,6}){0,3}$/.test(a))
        return false;
    const [x, y] = [a, b].map((v) => v.split('.').map(Number));
    for (let i = 0; i < 4; i++)
        if ((x[i] || 0) !== (y[i] || 0))
            return (x[i] || 0) > (y[i] || 0);
    return false;
}
/** What to tell, or null. Asks when the last time is a day ago. */
export async function news(now, store, get = fetch, version = VERSION) {
    let kept = {};
    try {
        const is = JSON.parse(store.getItem(STORE) || '{}');
        if (is && typeof is === 'object')
            kept = is;
    }
    catch { /* as if new */ }
    if (kept.off)
        return null;
    if (!(now - (kept.asked ?? -Infinity) < DAY && now >= kept.asked)) {
        kept.asked = now;
        // noted first: without a network it is not asked again at every reload
        store.setItem(STORE, JSON.stringify(kept));
        try {
            const answer = await get(FILE, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
            if (answer.ok) {
                kept.latest = String((await answer.json()).version);
                store.setItem(STORE, JSON.stringify(kept));
            }
        }
        catch { /* tomorrow */ }
    }
    return newer(kept.latest, version) && kept.latest !== kept.seen ? kept.latest : null;
}
export function mountNews(into, T) {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
        return;
    const note = (what) => { try {
        localStorage.setItem(STORE, JSON.stringify({ ...JSON.parse(localStorage.getItem(STORE) || '{}'), ...what }));
    }
    catch { /* private mode */ } };
    let box = null;
    async function look() {
        let latest = null;
        try {
            latest = await news(Date.now(), localStorage);
        }
        catch { /* private mode: never asked */ }
        if (!latest || box)
            return;
        box = document.createElement('div');
        box.id = 'update-note';
        box.setAttribute('role', 'status');
        const text = document.createElement('span'), how = document.createElement('code'), notes = document.createElement('a');
        text.append(Object.assign(document.createElement('b'), { textContent: `Agent Lab ${latest} ${T.out}` }), ` ${T.have.replace('{}', VERSION)} ${T.how} `, how);
        how.textContent = '/agent-lab:lab update';
        Object.assign(notes, { textContent: T.notes, href: NOTES, target: '_blank', rel: 'noreferrer' });
        const button = (label, act) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = () => { note(act); box?.remove(); box = null; }; return b; };
        box.append(text, notes, button(T.later, { seen: latest }), button(T.never, { off: true }));
        into.append(box);
    }
    void look();
    // a page that stays open for days
    setInterval(() => void look(), 3600_000);
}
