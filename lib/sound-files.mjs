// The sounds that a user adds: one folder per preset below sounds/, with preset.json (its name, and which file
// belongs to which alert) and the audio files. The page puts and deletes single files.
// Same rules as rust/src/sound_files.rs.
import fs from 'node:fs';
import path from 'node:path';

export const PRESET = 'preset.json';
/** Which preset plays, what is on and how loud: beside the presets, for every device that has nothing of its own. */
export const SETTINGS = { id: '', file: 'settings.json' };
/** The map that all devices share: what was chosen for it, and the world of the wild islanders (a text of the page). */
export const MAP = { choices: { id: '', file: 'map.json' }, world: { id: '', file: 'world.json' } };
/** The most bytes that a change of the map may have. */
export const MAP_MAX = 512 * 1024;
export const isList = (file) => file === PRESET || file === SETTINGS.file;
const AUDIO = /\.(?:wav|mp3|ogg)$/i;
/** The most bytes that a file of this name may have. */
export const maxBytes = (file) => (isList(file) ? 128 * 1024 : 10 * 1024 * 1024);

/** Can every system keep something of this name? No path, nothing hidden, none of the device names of Windows. */
const safeName = (s) => !!s && Buffer.byteLength(s) <= 200
  && !/[\x00-\x1f\x7f/\\:*?"<>|]|^\.|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s);

/** The preset (and the file in it) that the path /sounds/<preset>[/<file>] names, or null. */
export function soundTarget(pathname) {
  const m = /^\/sounds\/([^/]+)(?:\/([^/]+))?$/.exec(pathname);
  if (!m) return null;
  try {
    const id = decodeURIComponent(m[1]), file = m[2] && decodeURIComponent(m[2]);
    return safeName(id) && (!file || file === PRESET || (safeName(file) && AUDIO.test(file))) ? { id, file } : null;
  } catch { return null; }
}

/** What a preset.json or the settings say: null when that cannot be read. */
export function readList(dir, { id, file }, max = maxBytes(PRESET)) {
  try {
    const f = path.join(dir, id, file);
    return fs.statSync(f).size > max ? null : JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return null; }
}

/** Every folder with what its preset.json says (the page checks that): null when it cannot be read. */
export function listPresets(dir) {
  try {
    const folders = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && safeName(d.name));
    return folders.map((d) => d.name).sort().map((id) => ({ id, preset: readList(dir, { id, file: PRESET }) }));
  } catch { return []; }
}

/** Keep a file of a preset. Its folder comes with the first one, and a crash never leaves half a file. */
export function saveSound(dir, { id, file }, data) {
  const folder = path.join(dir, id), part = path.join(folder, `.${file}.part`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(part, data);
  fs.renameSync(part, path.join(folder, file));
}

/** Delete one file, or a preset with all its sounds. The folder goes too, unless something else is left in it. */
export function removeSound(dir, { id, file }) {
  const folder = path.join(dir, id);
  if (file) fs.unlinkSync(path.join(folder, file));
  else {
    if (!fs.lstatSync(folder).isDirectory()) throw Error('not a preset');
    // preset.json first: whatever happens then, the preset is gone from the list
    const files = fs.readdirSync(folder).filter((f) => AUDIO.test(f) || f.endsWith('.part'));
    fs.rmSync(path.join(folder, PRESET), { force: true });
    for (const f of files) fs.unlinkSync(path.join(folder, f));
  }
  try { fs.rmdirSync(folder); } catch { /* not empty */ }
}
