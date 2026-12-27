// The user's own sounds. A preset is a folder below sounds/ of the server: preset.json says which files belong to
// which alert, the files lie beside it. Audio is kept before preset.json names it and goes after preset.json has
// dropped it, so that a preset never names a file that is not there.
import { chimes } from './chimes.js';
import { unzip, zip } from './zip.js';
export const kinds = ['main', 'sub', 'spawn', 'failed', 'quota', 'session'];
/** The take that is no file: the sound that Agent Lab has of its own. */
export const builtIn = 'built-in';
export const hasBuiltIn = (kind) => kind in chimes;
export const maxBytes = 10 * 1024 * 1024;
export const isAudio = (name) => /\.(?:wav|mp3|ogg)$/i.test(name);
const list = 'preset.json';
/** What the user should know when nothing was changed: a text of the menu, and which file it is about. */
export class Refused extends Error {
    why;
    constructor(why, files = []) {
        super(files.slice(0, 5).join(', ') + (files.length > 5 ? ` +${files.length - 5}` : ''));
        this.why = why;
    }
}
const record = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
/** Read a preset.json. `take` gives the file that a name in it stands for; a name without one is left out. */
export function parsePreset(id, value, take) {
    if (!record(value) || !record(value.sounds))
        return null;
    const preset = { id, name: (typeof value.name === 'string' && value.name.trim().slice(0, 80)) || id, sounds: {} };
    for (const kind of kinds) {
        const phrases = value.sounds[kind];
        if (!Array.isArray(phrases))
            continue;
        const kept = phrases.flatMap((entry) => {
            const { phrase, files } = record(entry) ? entry : { phrase: '', files: [entry] };
            const takes = (Array.isArray(files) ? files : []).flatMap(name => (typeof name === 'string' && take(name, kind)) || []);
            return takes.length ? [{ phrase: typeof phrase === 'string' ? phrase.slice(0, 200) : '', files: takes }] : [];
        });
        if (kept.length)
            preset.sounds[kind] = kept;
    }
    return preset;
}
/** The same, to be read by people too: a sound without a phrase is just its name. */
function written({ name, sounds }) {
    const short = (p) => p.phrase || p.files.length > 1 ? p : p.files[0];
    return JSON.stringify({ name, sounds: Object.fromEntries(kinds.flatMap(k => sounds[k] ? [[k, sounds[k].map(short)]] : [])) }, null, 2) + '\n';
}
/** The takes of an alert. Without any of its own it has the built-in sound. */
export const takesOf = (preset, kind) => preset?.sounds[kind] ?? (hasBuiltIn(kind) ? [{ phrase: '', files: [builtIn] }] : []);
const filesOf = (preset) => new Set(kinds.flatMap(k => preset.sounds[k] ?? []).flatMap(p => p.files).filter(f => f !== builtIn));
/** `name`, or the first of "name 2", "name 3" … that is not taken (also not in other letters: Windows). */
function free(name, taken, gap = ' ', end = '') {
    const all = new Set([...taken].map(t => t.toLowerCase()));
    let is = name + end;
    for (let n = 2; all.has(is.toLowerCase()); n++)
        is = name + gap + n + end;
    return is;
}
/** A name that every system can keep (the rule of lib/sound-files.mjs). */
function tidy(name) {
    let is = name.normalize('NFC').replace(/[\x00-\x1f\x7f/\\:*?"<>|]+/g, '-');
    while (new TextEncoder().encode(is).length > 180)
        is = [...is].slice(0, -1).join('');
    is = is.replace(/^[. ]+|[. ]+$/g, '') || 'sound';
    return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(is) ? '_' + is : is;
}
const last = (path) => path.slice(path.lastIndexOf('/') + 1);
function fileName(path, taken) {
    const name = last(path), dot = name.lastIndexOf('.');
    return free(tidy(name.slice(0, dot)), taken, '-', name.slice(dot));
}
/** An empty preset. Its name and its folder are none of the `others`, and none of those that cannot be read. */
export function newPreset(wish, others, unread = []) {
    const name = free(wish, [...others.map(p => p.name), ...unread]);
    return { id: free(tidy(name), [...others.map(p => p.id), ...unread]), name, sounds: {} };
}
/** The preset with more sounds for an alert, beside those that it has now. */
export function withSounds(preset, kind, chosen) {
    const added = new Map(), taken = filesOf(preset);
    for (const file of chosen) {
        const name = fileName(file.name, [...taken, ...added.keys()]);
        added.set(name, file);
    }
    const more = [...added.keys()].map(name => ({ phrase: '', files: [name] }));
    return [{ ...preset, sounds: { ...preset.sounds, [kind]: [...takesOf(preset, kind), ...more] } }, added];
}
/** The same preset, where the built-in sound of an alert plays too. */
export const withBuiltIn = (preset, kind) => ({ ...preset, sounds: { ...preset.sounds, [kind]: [{ phrase: '', files: [builtIn] }, ...preset.sounds[kind] ?? []] } });
/** The preset without this take in an alert. An alert without takes has its built-in sound again. */
export function without(preset, kind, take) {
    const { [kind]: phrases = [], ...sounds } = preset.sounds;
    const left = phrases.map(p => ({ ...p, files: p.files.filter(f => f !== take) })).filter(p => p.files.length);
    return { ...preset, sounds: left.length ? { ...sounds, [kind]: left } : sounds };
}
/* ---- the server ---- */
export const soundUrl = (id, file) => `/sounds/${encodeURIComponent(id)}/${encodeURIComponent(file)}`;
async function send(method, id, file = '', body) {
    const answer = await fetch(file ? soundUrl(id, file) : `/sounds/${encodeURIComponent(id)}`, { method, body });
    // What is gone already need not be deleted.
    if (!answer.ok && !(method === 'DELETE' && answer.status === 404))
        throw Error(`${method} ${id}/${file}: ${answer.status}`);
}
/** Every preset, the folders whose preset.json cannot be read, and whether this browser may change them. */
export async function readPresets() {
    const answer = await fetch('/api/sounds');
    if (!answer.ok)
        return { edit: false, presets: [], unread: [] };
    const { edit, presets } = await answer.json();
    const take = (name, kind) => (name === builtIn ? hasBuiltIn(kind) : isAudio(name)) ? name : undefined;
    const read = presets.map(({ id, preset }) => parsePreset(id, preset, take) ?? id);
    return { edit, presets: read.filter(p => typeof p !== 'string'), unread: read.filter(p => typeof p === 'string') };
}
/** Keep a preset with its new files. If that fails, the server has what it had before. `fresh`: it is a new one. */
export async function savePreset(preset, added = new Map(), fresh = false) {
    try {
        for (const [file, data] of added)
            await send('PUT', preset.id, file, data);
        await send('PUT', preset.id, list, written(preset));
    }
    catch (error) {
        for (const file of fresh ? [''] : added.keys())
            await send('DELETE', preset.id, file).catch(() => { });
        throw error;
    }
}
export const deletePreset = (preset) => send('DELETE', preset.id);
/** Take a sound from an alert. Its file goes too, unless another alert plays it. */
export async function deleteSound(preset, kind, take) {
    const next = without(preset, kind, take);
    await savePreset(next);
    // Whatever becomes of the file, the alert has dropped it.
    if (take !== builtIn && !filesOf(next).has(take))
        await send('DELETE', preset.id, take).catch(() => { });
}
/** A preset as a zip: its folder, with preset.json and every sound that it names. */
export async function packPreset(preset) {
    const folder = tidy(preset.name);
    const files = await Promise.all([...filesOf(preset)].map(async (name) => {
        const answer = await fetch(soundUrl(preset.id, name));
        if (!answer.ok)
            throw new Refused('missing', [name]);
        return { name: `${folder}/${name}`, data: new Uint8Array(await answer.arrayBuffer()) };
    }));
    return zip([{ name: `${folder}/${list}`, data: new TextEncoder().encode(written(preset)) }, ...files]);
}
/** A preset from a zip, with a name that none of the `others` has. Everything that it names has to be there. */
export async function openPreset(packed, others, unread) {
    const same = (a, b) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
    const missing = new Set(), found = new Map();
    let preset = null;
    try {
        // macOS packs hidden files beside the real ones.
        const all = unzip(new Uint8Array(await packed.arrayBuffer())).filter(f => !/(?:^|\/)(?:\.|__MACOSX\/)/.test(f.name));
        const lists = all.filter(f => /\.json$/i.test(f.name));
        const json = lists.find(f => same(last(f.name), list)) ?? (lists.length === 1 ? lists[0] : null);
        if (json && json.size <= 128 * 1024) {
            const folder = json.name.slice(0, -last(json.name).length), text = new TextDecoder().decode(await json.read());
            preset = parsePreset('', JSON.parse(text), (name, kind) => {
                if (name === builtIn)
                    return hasBuiltIn(kind) ? name : undefined;
                // Where the name points to, or the only file that is called so.
                const path = name.replaceAll('\\', '/').replace(/^(?:\.\/)+/, ''), alike = all.filter(f => same(last(f.name), last(path)));
                const file = all.find(f => same(f.name, folder + path)) ?? (alike.length === 1 ? alike[0] : null);
                if (!file || !isAudio(file.name)) {
                    missing.add(name);
                    return;
                }
                if (!found.has(file))
                    found.set(file, fileName(file.name, found.values()));
                return found.get(file);
            });
        }
    }
    catch { /* not a zip, or no JSON */ }
    if (!preset)
        throw new Refused('badZip');
    if (missing.size)
        throw new Refused('missing', [...missing]);
    const large = [...found.keys()].filter(f => f.size > maxBytes);
    if (large.length)
        throw new Refused('tooBig', large.map(f => last(f.name)));
    const added = new Map();
    for (const [file, name] of found) {
        try {
            added.set(name, new Blob([await file.read()]));
        }
        catch {
            throw new Refused('notAudio', [last(file.name)]);
        }
    }
    const { id, name } = newPreset(preset.name || packedName(packed), others, unread);
    return [{ ...preset, id, name }, added];
}
const packedName = (packed) => (packed instanceof File && packed.name.replace(/\.zip$/i, '')) || 'Sounds';
