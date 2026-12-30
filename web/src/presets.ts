// The user's own sounds. A preset is a folder below sounds/ of the server: preset.json says which files belong to
// which alert, the files lie beside it. Audio is kept before preset.json names it and goes after preset.json has
// dropped it, so that a preset never names a file that is not there.
import { openKeep, type Keep } from './keep.js';
import { unzip, zip, type Packed } from './zip.js';

export const kinds = ['main', 'rest', 'sub', 'spawn', 'failed', 'quota', 'week', 'session'] as const;
export type Kind = typeof kinds[number];
/** One thing to say, in one or more takes: files of the preset. */
export type Phrase = { phrase: string; files: string[] };
export type Preset = { id: string; name: string; sounds: Partial<Record<Kind, Phrase[]>> };
/** New files of a preset, by their name in its folder. */
export type Files = Map<string, Blob>;

export const maxBytes = 10 * 1024 * 1024;
export const isAudio = (name: string) => /\.(?:wav|mp3|ogg)$/i.test(name);
const list = 'preset.json';

/** What the user should know when nothing was changed: a text of the menu, and which file it is about. */
export class Refused extends Error {
  why: 'missing' | 'tooBig' | 'notAudio' | 'badZip';
  constructor(why: Refused['why'], files: string[] = []) {
    super(files.slice(0, 5).join(', ') + (files.length > 5 ? ` +${files.length - 5}` : ''));
    this.why = why;
  }
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Read a preset.json. `take` gives the file that a name in it stands for; a name without one is left out. */
export function parsePreset(id: string, value: unknown, take: (name: string) => string | undefined): Preset | null {
  if (!record(value) || !record(value.sounds)) return null;
  const preset: Preset = { id, name: (typeof value.name === 'string' && value.name.trim().slice(0, 80)) || id, sounds: {} };
  for (const kind of kinds) {
    const phrases = value.sounds[kind];
    if (!Array.isArray(phrases)) continue;
    const kept = phrases.flatMap((entry): Phrase[] => {
      const { phrase, files } = record(entry) ? entry : { phrase: '', files: [entry] };
      const takes = (Array.isArray(files) ? files : []).flatMap(name => (typeof name === 'string' && take(name)) || []);
      return takes.length ? [{ phrase: typeof phrase === 'string' ? phrase.slice(0, 200) : '', files: takes }] : [];
    });
    if (kept.length) preset.sounds[kind] = kept;
  }
  return preset;
}

/** The same, to be read by people too: a sound without a phrase is just its name. */
function written({ name, sounds }: Preset): string {
  const short = (p: Phrase) => p.phrase || p.files.length > 1 ? p : p.files[0];
  return JSON.stringify({ name, sounds: Object.fromEntries(kinds.flatMap(k => sounds[k] ? [[k, sounds[k].map(short)]] : [])) }, null, 2) + '\n';
}

/** What an alert can play. Without a sound it is silent. */
export const takesOf = (preset: Preset | undefined, kind: Kind): Phrase[] => preset?.sounds[kind] ?? [];

const filesOf = (preset: Preset) => new Set(kinds.flatMap(k => takesOf(preset, k)).flatMap(p => p.files));

/** `name`, or the first of "name 2", "name 3" … that is not taken (also not in other letters: Windows). */
function free(name: string, taken: Iterable<string>, gap = ' ', end = ''): string {
  const all = new Set([...taken].map(t => t.toLowerCase()));
  let is = name + end;
  for (let n = 2; all.has(is.toLowerCase()); n++) is = name + gap + n + end;
  return is;
}

/** A name that every system can keep (the rule of lib/sound-files.mjs). */
function tidy(name: string): string {
  let is = name.normalize('NFC').replace(/[\x00-\x1f\x7f/\\:*?"<>|]+/g, '-');
  while (new TextEncoder().encode(is).length > 180) is = [...is].slice(0, -1).join('');
  is = is.replace(/^[. ]+|[. ]+$/g, '') || 'sound';
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(is) ? '_' + is : is;
}
const last = (path: string) => path.slice(path.lastIndexOf('/') + 1);
function fileName(path: string, taken: Iterable<string>): string {
  const name = last(path), dot = name.lastIndexOf('.');
  return free(tidy(name.slice(0, dot)), taken, '-', name.slice(dot));
}

/** An empty preset. Its name and its folder are none of the `others`, and none of those that cannot be read. */
export function newPreset(wish: string, others: Preset[], unread: string[] = []): Preset {
  const name = free(wish, [...others.map(p => p.name), ...unread]);
  return { id: free(tidy(name), [...others.map(p => p.id), ...unread]), name, sounds: {} };
}

/** The preset with more sounds for an alert, beside those that it has now. */
export function withSounds(preset: Preset, kind: Kind, chosen: File[]): [Preset, Files] {
  const added: Files = new Map(), taken = filesOf(preset);
  for (const file of chosen) {
    const name = fileName(file.name, [...taken, ...added.keys()]);
    added.set(name, file);
  }
  const more = [...added.keys()].map(name => ({ phrase: '', files: [name] }));
  return [{ ...preset, sounds: { ...preset.sounds, [kind]: [...takesOf(preset, kind), ...more] } }, added];
}

/** The preset without this take in an alert. */
export function without(preset: Preset, kind: Kind, take: string): Preset {
  const { [kind]: phrases = [], ...sounds } = preset.sounds;
  const left = phrases.map(p => ({ ...p, files: p.files.filter(f => f !== take) })).filter(p => p.files.length);
  return { ...preset, sounds: left.length ? { ...sounds, [kind]: left } : sounds };
}

/* ---- the server ---- */

export const soundUrl = (id: string, file: string) => `/sounds/${encodeURIComponent(id)}/${encodeURIComponent(file)}`;

const folderUrl = (id: string) => `/sounds/${encodeURIComponent(id)}`;

/** On another device: where its own sounds are kept. Null = the server keeps them (or nobody may change them). */
let keep: Keep | null = null;
/** The presets that the server has, whatever this device made of them. */
let served = new Set<string>();

async function send(method: 'PUT' | 'DELETE', id: string, file = '', body?: Blob | string) {
  if (keep) {
    const changes = new Map<string, unknown>();
    if (method === 'PUT') changes.set(soundUrl(id, file), typeof body === 'string' ? body : await body!.arrayBuffer());
    else if (file) changes.set(soundUrl(id, file), undefined);
    else {
      for (const name of (await keep.all()).keys()) if (name.startsWith(folderUrl(id) + '/')) changes.set(name, undefined);
      // A preset of the server is only hidden here.
      if (served.has(id)) changes.set(soundUrl(id, list), null);
    }
    return keep.put(changes);
  }
  const answer = await fetch(file ? soundUrl(id, file) : folderUrl(id), { method, body });
  // What is gone already need not be deleted.
  if (!answer.ok && !(method === 'DELETE' && answer.status === 404)) throw Error(`${method} ${id}/${file}: ${answer.status}`);
}

/** The audio of a file of a preset: of this device, or of the server. Null = there is none. */
export async function soundData(url: string): Promise<ArrayBuffer | null> {
  const own = await keep?.get(url);
  if (own instanceof ArrayBuffer) return own;
  const answer = await fetch(url);
  return answer.ok ? answer.arrayBuffer() : null;
}

/**
 * Every preset, the folders whose preset.json cannot be read, and whether this browser may change them: those of the
 * server on the computer that runs it (`here`), on another device (`own`) only what this device hears.
 */
export async function readPresets(open: () => Promise<Keep | null> = openKeep): Promise<{ here: boolean; edit: boolean; own: boolean; settings: unknown; presets: Preset[]; unread: string[] }> {
  const answer = await fetch('/api/sounds');
  if (!answer.ok) throw Error(String(answer.status));
  const { edit, settings, presets } = await answer.json() as { edit: boolean; settings: unknown; presets: { id: string; preset: unknown }[] };
  const found = new Map(presets.map(({ id, preset }) => [id, preset]));
  served = new Set(found.keys());
  keep = edit ? null : keep ?? await open();
  if (keep) for (const [url, text] of await keep.all()) {
    const [, , folder, file] = url.split('/'), id = decodeURIComponent(folder);
    if (file !== list) continue;
    if (typeof text !== 'string') found.delete(id);
    else try { found.set(id, JSON.parse(text)); } catch { /* the one of the server */ }
  }
  const read = [...found].map(([id, preset]) => parsePreset(id, preset, name => isAudio(name) ? name : undefined) ?? id);
  return { here: edit, settings, edit: edit || !!keep, own: !!keep, presets: read.filter(p => typeof p !== 'string'), unread: read.filter(p => typeof p === 'string') };
}

/** What plays and how loud, for every device that has no settings of its own. Only the computer itself may say that. */
export const saveSettings = (settings: object) => fetch('/api/sounds', { method: 'PUT', body: JSON.stringify(settings), keepalive: true });

/** This device changes a preset of the server: from now on it has all of it, whatever becomes of the other one. */
async function takeOver(preset: Preset, added: Files) {
  if (!keep || !served.has(preset.id) || typeof await keep.get(soundUrl(preset.id, list)) === 'string') return;
  const files = new Map<string, unknown>();
  for (const name of filesOf(preset)) if (!added.has(name)) {
    const data = await soundData(soundUrl(preset.id, name));
    if (data) files.set(soundUrl(preset.id, name), data);
  }
  await keep.put(files);
}

/** Keep a preset with its new files. If that fails, the server has what it had before. `fresh`: it is a new one. */
export async function savePreset(preset: Preset, added: Files = new Map(), fresh = false) {
  try {
    await takeOver(preset, added);
    for (const [file, data] of added) await send('PUT', preset.id, file, data);
    await send('PUT', preset.id, list, written(preset));
  } catch (error) {
    for (const file of fresh ? [''] : added.keys()) await send('DELETE', preset.id, file).catch(() => {});
    throw error;
  }
}

export const deletePreset = (preset: Preset) => send('DELETE', preset.id);

/** Take a sound from an alert. Its file goes too, unless another alert plays it. */
export async function deleteSound(preset: Preset, kind: Kind, take: string) {
  const next = without(preset, kind, take);
  await savePreset(next);
  // Whatever becomes of the file, the alert has dropped it.
  if (!filesOf(next).has(take)) await send('DELETE', preset.id, take).catch(() => {});
}

/** What goes into a zip for a preset: preset.json and every sound that it names. */
async function filesFor(preset: Preset, folder: string) {
  const files = await Promise.all([...filesOf(preset)].map(async name => {
    const data = await soundData(soundUrl(preset.id, name));
    if (!data) throw new Refused('missing', [name]);
    return { name: `${folder}/${name}`, data: new Uint8Array(data) };
  }));
  return [{ name: `${folder}/${list}`, data: new TextEncoder().encode(written(preset)) }, ...files];
}
/** A preset as a zip: its folder. */
export const packPreset = async (preset: Preset): Promise<Blob> => zip(await filesFor(preset, tidy(preset.name)));

/** Everything that was set up, for another computer: all presets, the settings of the sounds, and the map. */
export type Setup = { settings: Record<string, unknown>; choices: Record<string, unknown> | null; world: string | null };
const setupFile = 'agent-lab.json';
const mapUrl = '/api/map';

/** All of it as one zip. `playing`: the preset that is chosen. */
export async function packAll(presets: Preset[], playing: Preset | undefined, settings: object): Promise<Blob> {
  const answer = await fetch(mapUrl), map = answer.ok ? await answer.json() as { choices?: unknown; world?: unknown } : {};
  const folders = new Map<Preset, string>(), files = [];
  for (const preset of presets) {
    folders.set(preset, free(tidy(preset.name), folders.values()));
    files.push(...await filesFor(preset, folders.get(preset)!));
  }
  const all = { agentLab: 1, preset: playing ? folders.get(playing) : '', settings, choices: map.choices ?? null, world: map.world ?? null };
  return zip([{ name: setupFile, data: new TextEncoder().encode(JSON.stringify(all)) }, ...files]);
}

/** Keep a preset out of a zip of everything, unless the very same one is here. The folder that it has here. */
async function settle([preset, added]: [Preset, Files], others: Preset[], unread: string[]): Promise<string> {
  const twin = others.find(p => p.name === preset.name && written(p) === written(preset));
  if (twin) {
    const same = await Promise.all([...added].map(async ([file, data]) => {
      const [a, b] = [await soundData(soundUrl(twin.id, file)), await data.arrayBuffer()].map(d => d && new Uint8Array(d));
      return !!a && !!b && a.length === b.length && a.every((byte, i) => byte === b[i]);
    }));
    if (same.every(Boolean)) return twin.id;
  }
  const { id, name } = newPreset(preset.name, others, unread), fresh = { ...preset, id, name };
  await savePreset(fresh, added, true);
  others.push(fresh);
  return id;
}

/**
 * Take over a zip of everything. Null = it is none (a single preset perhaps). `check` looks at the sounds before
 * anything is kept. `map` = false: this device may not change the map.
 */
export async function openAll(packed: Blob, others: Preset[], unread: string[], check: (files: Files) => Promise<void>): Promise<{ settings: Record<string, unknown>; map: boolean } | null> {
  let setup: Setup, playing: unknown, all: Packed[];
  try {
    all = unzip(new Uint8Array(await packed.arrayBuffer()));
    const file = all.find(f => f.name === setupFile);
    if (!file || file.size > 2 * 1024 * 1024) return null;
    const j: unknown = JSON.parse(new TextDecoder().decode(await file.read()));
    if (!record(j) || j.agentLab !== 1) return null;
    playing = j.preset;
    const choices = record(j.choices) ? Object.fromEntries(Object.entries(j.choices).filter(([k, v]) => k.startsWith('agentlab.') && record(v))) : null;
    setup = { settings: record(j.settings) ? j.settings : {}, choices, world: typeof j.world === 'string' ? j.world : null };
  } catch { return null; }
  const found: [string, [Preset, Files]][] = [];
  for (const f of all) {
    const [folder, name, more] = f.name.split('/');
    if (name === list && more === undefined) found.push([folder, await readPacked(all.filter(o => o.name.startsWith(folder + '/')), folder)]);
  }
  for (const [, [, added]] of found) await check(added);
  const ids = new Map<string, string>(), here = [...others];
  for (const [folder, one] of found) ids.set(folder, await settle(one, here, unread));
  let map = true;
  // Not from a page by name: this one has to hear of it too.
  for (const what of [{ choices: setup.choices }, { world: setup.world }]) if (Object.values(what)[0] !== null) {
    map = (await fetch(mapUrl, { method: 'PUT', body: JSON.stringify(what) })).ok && map;
  }
  return { settings: { ...setup.settings, preset: ids.get(String(playing)) ?? '' }, map };
}

/** A preset from a zip, with a name that none of the `others` has. */
export async function openPreset(packed: Blob, others: Preset[], unread?: string[]): Promise<[Preset, Files]> {
  let all: Packed[];
  try { all = unzip(new Uint8Array(await packed.arrayBuffer())); } catch { throw new Refused('badZip'); }
  const [preset, added] = await readPacked(all, packedName(packed)), { id, name } = newPreset(preset.name, others, unread);
  return [{ ...preset, id, name }, added];
}
/** The preset among packed files, called `otherwise` when it has no name. Everything that it names has to be there. */
async function readPacked(packed: Packed[], otherwise: string): Promise<[Preset, Files]> {
  const same = (a: string, b: string) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
  const missing = new Set<string>(), found = new Map<Packed, string>();
  let preset: Preset | null = null;
  try {
    // macOS packs hidden files beside the real ones.
    const all = packed.filter(f => !/(?:^|\/)(?:\.|__MACOSX\/)/.test(f.name));
    const lists = all.filter(f => /\.json$/i.test(f.name));
    const json = lists.find(f => same(last(f.name), list)) ?? (lists.length === 1 ? lists[0] : null);
    if (json && json.size <= 128 * 1024) {
      const folder = json.name.slice(0, -last(json.name).length), text = new TextDecoder().decode(await json.read());
      preset = parsePreset('', JSON.parse(text), name => {
        // Where the name points to, or the only file that is called so.
        const path = name.replaceAll('\\', '/').replace(/^(?:\.\/)+/, ''), alike = all.filter(f => same(last(f.name), last(path)));
        const file = all.find(f => same(f.name, folder + path)) ?? (alike.length === 1 ? alike[0] : null);
        if (!file || !isAudio(file.name)) { missing.add(name); return; }
        if (!found.has(file)) found.set(file, fileName(file.name, found.values()));
        return found.get(file);
      });
    }
  } catch { /* damaged, or no JSON */ }
  if (!preset) throw new Refused('badZip');
  if (missing.size) throw new Refused('missing', [...missing]);
  const large = [...found.keys()].filter(f => f.size > maxBytes);
  if (large.length) throw new Refused('tooBig', large.map(f => last(f.name)));
  const added: Files = new Map();
  for (const [file, name] of found) {
    try { added.set(name, new Blob([await file.read()])); } catch { throw new Refused('notAudio', [last(file.name)]); }
  }
  return [{ ...preset, name: preset.name || otherwise }, added];
}
const packedName = (packed: Blob) => (packed instanceof File && packed.name.replace(/\.zip$/i, '')) || 'Sounds';
