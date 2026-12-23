// Sound settings the user imports in the page. Audio stays in this browser (IndexedDB).
export const kinds = ['main', 'sub', 'spawn', 'failed', 'quota', 'session'];
const audio = /\.(wav|mp3|ogg)$/i;
export const isAudio = (name) => audio.test(name);
export const maxFiles = 256;
export const maxBytes = 10 * 1024 * 1024;
export function record(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
export const imported = (take) => take.startsWith('import:');
export const takeName = (take) => imported(take) ? take.slice(take.indexOf('/') + 1) : take;
const clean = (path) => path.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
/** One path must end with the whole of the other. A bare name in two folders is
 * ambiguous unless one is nearer the top. */
export function findPicked(path, picked) {
    const want = '/' + clean(path).toLowerCase();
    const depth = (f) => clean(f.path).split('/').length;
    const hits = picked.filter(f => {
        const have = '/' + clean(f.path).toLowerCase();
        return have.endsWith(want) || want.endsWith(have);
    }).sort((a, b) => depth(a) - depth(b));
    return hits.length > 1 && depth(hits[0]) === depth(hits[1]) ? undefined : hits[0];
}
/** Path below /sounds/local/, or null. The static servers use the URL path literally. */
export function localPath(path) {
    const p = clean(path).replace(/^(.*\/)?sounds\/local\//i, '');
    return p.length <= 200 && audio.test(p) && p.split('/').every(s => /^[a-z0-9_~-][a-z0-9_.~-]*$/i.test(s) && !s.includes('..'))
        ? p : null;
}
/** Read a settings file. Nothing is imported unless every file it names is found. */
export async function resolveSettings(value, picked, take, hasLocal, hasOriginal) {
    if (!record(value) || !record(value.sounds))
        return null;
    const pack = { name: typeof value.name === 'string' ? value.name.trim().slice(0, 80) : '', sounds: {} };
    const missing = new Set();
    let count = 0;
    for (const [kind, entries] of Object.entries(value.sounds)) {
        if (!kinds.includes(kind) || !Array.isArray(entries))
            return null;
        const phrases = [];
        for (const entry of entries) {
            const group = typeof entry === 'string' ? { phrase: '', files: [entry] } : entry;
            if (!record(group) || !Array.isArray(group.files) || !group.files.length)
                return null;
            const files = [];
            for (const path of group.files) {
                if (typeof path !== 'string' || !path.trim() || ++count > maxFiles)
                    return null;
                if (path === 'original') {
                    if (hasOriginal(kind))
                        files.push('');
                    else
                        missing.add(`original (${kind})`);
                    continue;
                }
                const file = findPicked(path, picked);
                const local = file ? null : localPath(path);
                if (file)
                    files.push(take(file));
                else if (local && await hasLocal(local))
                    files.push(local);
                else
                    missing.add(path);
            }
            phrases.push({ phrase: typeof group.phrase === 'string' ? group.phrase.slice(0, 200) : '', files });
        }
        if (phrases.length)
            pack.sounds[kind] = phrases;
    }
    if (missing.size)
        return { missing: [...missing] };
    return Object.keys(pack.sounds).length ? { pack } : null;
}
/** The same shape resolveSettings reads. Imported audio is listed by name, not included. */
export function exportSettings(pack) {
    const sounds = Object.fromEntries(kinds.flatMap(k => pack.sounds[k] ? [[k, pack.sounds[k].map(p => ({
                phrase: p.phrase, files: p.files.map(f => f ? takeName(f) : 'original'),
            }))]] : []));
    return JSON.stringify({ name: pack.name, sounds }, null, 2) + '\n';
}
export function withoutTake(pack, kind, take) {
    const left = (pack.sounds[kind] ?? []).map(p => ({ ...p, files: p.files.filter(f => f !== take) })).filter(p => p.files.length);
    const sounds = { ...pack.sounds, [kind]: left };
    if (!left.length)
        delete sounds[kind];
    return { ...pack, sounds };
}
function open() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('agentlab.sounds', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('sounds');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}
async function get(key) {
    const db = await open();
    try {
        return await new Promise((resolve, reject) => {
            const request = db.transaction('sounds').objectStore('sounds').get(key);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }
    finally {
        db.close();
    }
}
export const readPack = async () => (await get('pack') ?? null);
export async function readAudio(take) {
    const blob = await get(take);
    if (!(blob instanceof Blob))
        throw Error('missing');
    return blob.arrayBuffer();
}
/** Save the pack with its new audio and drop audio it no longer uses, in one transaction. */
export async function writePack(pack, added = new Map()) {
    const used = new Set(Object.values(pack?.sounds ?? {}).flatMap(groups => groups.flatMap(p => p.files)));
    const db = await open();
    try {
        await new Promise((resolve, reject) => {
            const tx = db.transaction('sounds', 'readwrite');
            const store = tx.objectStore('sounds');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            for (const [take, blob] of added)
                if (used.has(take))
                    store.put(blob, take);
            if (pack)
                store.put(pack, 'pack');
            else
                store.delete('pack');
            const keys = store.getAllKeys();
            keys.onsuccess = () => { for (const key of keys.result)
                if (key !== 'pack' && !used.has(String(key)))
                    store.delete(key); };
        });
    }
    finally {
        db.close();
    }
}
