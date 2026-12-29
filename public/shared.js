/** The one who leads tells the world this often (ms), and at once (`SOON`) after somebody did something to it. */
export const TELL = 10_000, SOON = 400;
/** Nobody has told it for this long: somebody else has to. */
export const SILENT = 25_000;
export function createShared(env, fetcher = (url, init) => fetch(url, init)) {
    const { by } = env, patience = SILENT + Math.random() * 3000;
    let acts = 0, live = false, edit = false, lead = false, heard = -Infinity, told = -Infinity, soon = false, asked = 0;
    const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
    async function put(what) {
        if (!live || !edit)
            return;
        try {
            await fetcher('/api/map', { method: 'PUT', body: JSON.stringify({ by, ...what }) });
        }
        catch { /* the stream says when the server is back */ }
    }
    return {
        get live() { return live; },
        /** Ask for all of it: when the page opens, and when the stream comes back. */
        async start() {
            const ask = ++asked;
            try {
                const answer = await fetcher('/api/map');
                if (!answer.ok) {
                    live = false;
                    return;
                }
                const all = await answer.json();
                if (ask !== asked)
                    return;
                live = true;
                edit = !!all.edit;
                if (isObject(all.choices))
                    env.onChoices(all.choices);
                else {
                    const own = env.choices();
                    if (own)
                        void put({ choices: own });
                }
                if (typeof all.world === 'string')
                    env.onWorld(all.world);
            }
            catch { /* later */ }
        },
        /** A message of the stream. */
        hear(m, now) {
            if (!live || m.by === by)
                return;
            if (isObject(m.choices))
                env.onChoices(m.choices);
            if (isObject(m.act)) {
                env.onAct(m.act);
                soon = true;
            }
            if (typeof m.world === 'string') {
                // two that lead: the one whose name comes first goes on
                if (lead && now - told < SILENT && by < (m.by || '')) {
                    soon = true;
                    return;
                }
                lead = false;
                heard = now;
                env.onWorld(m.world);
            }
        },
        choose(choices) { void put({ choices }); },
        act(act) { act.name = `${by} ${++acts}`; soon = true; void put({ act }); },
        /** Has this page to say how the world is? */
        due(now) {
            if (!live || !edit)
                return false;
            if (heard === -Infinity)
                heard = now - patience + 1500; // a page that has just opened listens first
            if (!lead && now - heard > patience) {
                lead = true;
                told = -Infinity;
            }
            return lead && now - told > (soon ? SOON : TELL);
        },
        tell(world, now) { told = now; soon = false; void put({ world }); },
    };
}
