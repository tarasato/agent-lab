import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLabServer } from '../server.mjs';
import { soundData, soundUrl, deletePreset, deleteSound, newPreset, openAll, openPreset, packAll, packPreset, parsePreset, readPresets, savePreset, takesOf, withSounds,
  without } from '../public/presets.js';
import { zip } from '../public/zip.js';

const any = (name) => name;
const preset = (sounds, name = 'Studio', id = name) => parsePreset(id, { name, sounds }, any);
const sound = (name, text = name) => new File([text], name);
const packed = (files) => zip(Object.entries(files).map(([name, text]) => ({ name, data: new TextEncoder().encode(text) })));

/** A server with an empty folder for sounds, and this process as its browser. */
async function lab(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-sounds-')), sounds = path.join(dir, 'sounds');
  const server = createLabServer({ port: 0, projectsRoot: dir, sounds, sysmon: false }), { port } = await server.listen();
  const { fetch } = globalThis, failing = new Set();
  globalThis.fetch = (url, init = {}) => failing.has(`${init.method} ${url}`) ? Promise.reject(Error('lost')) : fetch(`http://127.0.0.1:${port}${url}`, init);
  t.after(async () => { globalThis.fetch = fetch; await server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const files = () => fs.existsSync(sounds) ? fs.readdirSync(sounds, { recursive: true }).filter((f) => fs.statSync(path.join(sounds, f)).isFile()).map((f) => f.replaceAll('\\', '/')).sort() : [];
  const read = (file) => fs.readFileSync(path.join(sounds, file), 'utf8');
  return { sounds, files, read, failing, list: async () => (await readPresets()).presets };
}

test('a preset.json: short and long entries, and what cannot be read is left out', () => {
  const take = (name) => name.endsWith('.wav') ? name : undefined;
  const read = (value) => parsePreset('folder', value, take);
  assert.deepEqual(read({ name: ' Studio ', sounds: {
    main: ['done.wav', 'again.wav'], failed: [{ phrase: 'Lost', files: ['a.wav', 'b.exe', 7] }, { files: ['c.wav'] }, { phrase: 'x' }, null, 3],
    sub: [], quota: 'q.wav', typo: ['x.wav'], spawn: ['x.exe'],
  } }), { id: 'folder', name: 'Studio', sounds: {
    main: [{ phrase: '', files: ['done.wav'] }, { phrase: '', files: ['again.wav'] }],
    failed: [{ phrase: 'Lost', files: ['a.wav'] }, { phrase: '', files: ['c.wav'] }],
  } });
  assert.equal(read({ sounds: {} }).name, 'folder', 'without a name: that of the folder');
  assert.equal(read({ name: 'n'.repeat(99), sounds: {} }).name.length, 80);
  for (const bad of [null, [], 'x', {}, { sounds: [] }, { name: 'x' }]) assert.equal(read(bad), null, JSON.stringify(bad));
});

test('an alert plays only sounds of the preset, without any it is silent', () => {
  const own = preset({ main: ['done.wav', { phrase: 'Done', files: ['a.wav', 'b.wav'] }] });
  assert.deepEqual(takesOf(own, 'main').map((p) => p.files), [['done.wav'], ['a.wav', 'b.wav']]);
  assert.deepEqual([takesOf(own, 'sub'), takesOf(undefined, 'failed')], [[], []]);
  const less = without(own, 'main', 'a.wav');
  assert.deepEqual(less.sounds.main.map((p) => p.files), [['done.wav'], ['b.wav']]);
  assert.deepEqual(without(without(less, 'main', 'b.wav'), 'main', 'done.wav').sounds, {}, 'the last one is gone');
});

test('new sounds stand beside what plays now, under names that every system can keep', () => {
  const add = (base, ...names) => { const [next, added] = withSounds(base, 'main', names.map((n) => sound(n))); return [takesOf(next, 'main').flatMap((p) => p.files), [...added.keys()]]; };
  assert.deepEqual(add(preset({}), 'ding.wav'), [['ding.wav'], ['ding.wav']]);
  assert.deepEqual(add(preset({ main: ['ding.wav'], quota: ['Dong.ogg'] }), 'Ding.WAV', 'dong.ogg', 'ding.wav'),
    [['ding.wav', 'Ding-2.WAV', 'dong-2.ogg', 'ding-3.wav'], ['Ding-2.WAV', 'dong-2.ogg', 'ding-3.wav']]);
  const [, names] = add(preset({}), 'เสียงดี 1.wav', 'a/b:c?.mp3', '..hidden .ogg', 'CON.wav', 'cafe\u0301.wav', `${'ก'.repeat(99)}.wav`, '.wav');
  assert.deepEqual(names.slice(0, 5), ['เสียงดี 1.wav', 'b-c-.mp3', 'hidden.ogg', '_CON.wav', 'caf\u00e9.wav']);
  assert.equal(Buffer.byteLength(names[5]), 184);
  assert.equal(names[6], 'sound.wav');
  assert.deepEqual(newPreset('My sounds', [preset({}, 'Other', 'my sounds')]), { id: 'My sounds 2', name: 'My sounds', sounds: {} });
  assert.deepEqual(newPreset('A/B', [preset({}, 'a/b', 'x')]), { id: 'A-B 2', name: 'A/B 2', sounds: {} });
  assert.equal(newPreset('My sounds', [], ['My sounds']).id, 'My sounds 2');
});

test('sounds that are added become a folder on the server, and go with it', async (t) => {
  const { files, read, list } = await lab(t);
  assert.deepEqual(await readPresets(), { here: true, settings: null, edit: true, own: false, presets: [], unread: [] });
  await savePreset(...withSounds(newPreset('เสียง 1', []), 'main', [sound('ding.wav'), sound('dong 50%.mp3')]), true);
  assert.deepEqual(files(), ['เสียง 1/ding.wav', 'เสียง 1/dong 50%.mp3', 'เสียง 1/preset.json']);
  assert.equal(read('เสียง 1/preset.json'), `{
  "name": "เสียง 1",
  "sounds": {
    "main": [
      "ding.wav",
      "dong 50%.mp3"
    ]
  }
}
`);
  let [now] = await list();
  await savePreset(...withSounds({ ...now, name: 'Renamed' }, 'quota', [sound('ding.wav', 'another')]));
  [now] = await list();
  assert.deepEqual([now.id, now.name, takesOf(now, 'quota')[0].files], ['เสียง 1', 'Renamed', ['ding-2.wav']], 'the folder keeps its name');
  assert.equal(read('เสียง 1/ding-2.wav'), 'another');

  await savePreset({ ...now, sounds: { ...now.sounds, failed: [{ phrase: '', files: ['ding.wav'] }] } });
  [now] = await list();
  await deleteSound(now, 'main', 'ding.wav');
  assert.ok(files().includes('เสียง 1/ding.wav'), 'another alert plays it');
  [now] = await list();
  await deleteSound(now, 'failed', 'ding.wav');
  assert.deepEqual(files(), ['เสียง 1/ding-2.wav', 'เสียง 1/dong 50%.mp3', 'เสียง 1/preset.json']);
  await deletePreset(now);
  assert.deepEqual([files(), await list()], [[], []]);
  await deletePreset(now); // gone already

  await savePreset(newPreset('Empty', []), undefined, true);
  assert.deepEqual(await list(), [{ id: 'Empty', name: 'Empty', sounds: {} }], 'a new one starts without a sound');
});

test('a preset.json with a mistake in it is not lost: new sounds go to another folder', async (t) => {
  const { sounds, files, read } = await lab(t);
  fs.mkdirSync(path.join(sounds, 'My sounds'), { recursive: true });
  fs.writeFileSync(path.join(sounds, 'My sounds', 'preset.json'), '{ "name": "My sounds", }');
  const { presets, unread } = await readPresets();
  assert.deepEqual([presets, unread], [[], ['My sounds']]);
  await savePreset(...withSounds(newPreset('My sounds', presets, unread), 'main', [sound('ding.wav')]), true);
  assert.deepEqual(files(), ['My sounds 2/ding.wav', 'My sounds 2/preset.json', 'My sounds/preset.json']);
  assert.equal(read('My sounds/preset.json'), '{ "name": "My sounds", }');
});

test('when something cannot be kept, the server has what it had before', async (t) => {
  const { files, read, failing } = await lab(t);
  const [first, sounds] = withSounds(newPreset('A', []), 'main', [sound('1.wav'), sound('2.wav')]);
  failing.add('PUT /sounds/A/2.wav');
  await assert.rejects(savePreset(first, sounds, true));
  assert.deepEqual(files(), []);
  failing.clear();
  await savePreset(first, sounds, true);
  const before = read('A/preset.json');
  failing.add('PUT /sounds/A/preset.json');
  await assert.rejects(savePreset(...withSounds(first, 'main', [sound('3.wav')])));
  assert.deepEqual([files(), read('A/preset.json')], [['A/1.wav', 'A/2.wav', 'A/preset.json'], before]);
});

test('a preset goes out as a zip and comes in again beside the first', async (t) => {
  const { files, read, list } = await lab(t);
  const sounds = { main: ['done 1.wav'], failed: [{ phrase: 'Oh no', files: ['no-1.wav', 'no-2.ogg'] }], quota: ['done 1.wav'] };
  const own = preset(sounds, 'Studio: เล็ก', 'studio');
  await savePreset(own, new Map(['done 1.wav', 'no-1.wav', 'no-2.ogg'].map((n) => [n, new Blob([n])])));
  const file = await packPreset(own);
  await savePreset(...await openPreset(file, await list()), true);
  assert.deepEqual(files().filter((f) => !f.startsWith('studio/')), ['done 1.wav', 'no-1.wav', 'no-2.ogg', 'preset.json'].map((f) => `Studio- เล็ก 2/${f}`));
  const [again] = (await list()).filter((p) => p.id !== 'studio');
  assert.deepEqual(again, { ...own, id: 'Studio- เล็ก 2', name: 'Studio: เล็ก 2' });
  assert.equal(read('Studio- เล็ก 2/no-2.ogg'), 'no-2.ogg');
  await assert.rejects(packPreset({ ...own, sounds: { main: [{ phrase: '', files: ['gone.wav'] }] } }), { why: 'missing', message: 'gone.wav' });
});

test('zips made by hand: files in folders, another name for the list, nothing taken unless all is there', async () => {
  const open = async (contents, name = 'My set.zip', others = []) => {
    const [is, added] = await openPreset(new File([packed(contents)], name), others);
    return [is.name, is.id, is.sounds, await Promise.all([...added].map(async ([n, b]) => [n, await b.text()]))];
  };
  const list = (sounds, name) => JSON.stringify({ name, sounds });
  assert.deepEqual(await open({ 'x/a/done.wav': 'A', 'x/b/done.wav': 'B', 'x/deep/er/lost.WAV': 'L', 'x/unused.wav': '', 'x/preset.json': list({ main: ['a/done.wav', '.\\B\\done.wav'], failed: ['lost.wav'] }) }),
    ['My set', 'My set', { main: [{ phrase: '', files: ['done.wav'] }, { phrase: '', files: ['done-2.wav'] }], failed: [{ phrase: '', files: ['lost.WAV'] }] },
      [['done.wav', 'A'], ['done-2.wav', 'B'], ['lost.WAV', 'L']]]);
  assert.equal((await open({ 'pack.json': `\uFEFF${list({ main: ['a.wav'] }, 'Pack')}`, 'a.wav': '', '__MACOSX/._a.wav': '', '.DS_Store': '' }, 'x.zip', [preset({}, 'pack')]))[0], 'Pack 2');
  const refused = (contents, why, message = '') => assert.rejects(open(contents), { why, message });
  await refused({ 'preset.json': list({ main: ['a.wav', 'x.exe'], quota: ['done.wav'] }), 'a/done.wav': '', 'b/done.wav': '', 'x.exe': '' }, 'missing', 'a.wav, x.exe, done.wav');
  await refused({ 'preset.json': list({ main: [1, 2, 3, 4, 5, 6, 7].map((n) => `${n}.wav`) }) }, 'missing', '1.wav, 2.wav, 3.wav, 4.wav, 5.wav +2');
  for (const contents of [{}, { 'a.wav': '' }, { 'preset.json': '{' }, { 'preset.json': '{}' }, { 'a.json': '{}', 'b.json': list({}) }, { 'preset.json': ' '.repeat(2e5) + list({}) }]) await refused(contents, 'badZip');
  await assert.rejects(openPreset(new Blob(['no zip']), []), { why: 'badZip' });
  const big = zip([{ name: 'preset.json', data: new TextEncoder().encode(list({ main: ['a.wav'] })) }, { name: 'a.wav', data: new Uint8Array(10 * 1024 * 1024 + 1) }]);
  await assert.rejects(openPreset(big, []), { why: 'tooBig', message: 'a.wav' });
});

test('another device changes sounds for itself alone', async (t) => {
  const { fetch } = globalThis, asked = [];
  const files = { 'done.wav': 'done', 'oh.wav': 'oh' };
  const studio = { id: 'Studio', preset: { name: 'Studio', sounds: { main: ['done.wav'], failed: ['oh.wav'] } } };
  let presets = [studio, { id: 'Other', preset: { name: 'Other', sounds: {} } }];
  globalThis.fetch = async (url, { method = 'GET' } = {}) => {
    asked.push(method);
    if (url === '/api/sounds') return Response.json({ edit: false, settings: null, presets });
    const file = files[url.split('/').at(-1)];
    return new Response(file ?? null, { status: file ? 200 : 404 });
  };
  t.after(() => { globalThis.fetch = fetch; });
  assert.deepEqual([(await readPresets(async () => null)).edit], [false], 'a browser that keeps nothing changes nothing');
  const kept = new Map(), keep = { all: async () => new Map(kept), get: async (n) => kept.get(n),
    put: async (changes) => { for (const [n, v] of changes) if (v === undefined) kept.delete(n); else kept.set(n, v); } };
  const look = async () => { const r = await readPresets(async () => keep); assert.ok(r.edit && r.own); return r.presets; };
  const text = async (id, file) => { const d = await soundData(soundUrl(id, file)); return d && new TextDecoder().decode(d); };

  let [mine] = await look();
  const [more, added] = withSounds(mine, 'sub', [sound('new one.wav', 'new')]);
  await savePreset(more, added);
  [mine] = await look();
  assert.deepEqual(takesOf(mine, 'sub').flatMap((p) => p.files), ['new one.wav']);
  assert.equal(await text('Studio', 'new one.wav'), 'new');
  // The computer deletes a sound, or the whole preset: this device goes on with what it has.
  delete files['done.wav']; presets = presets.slice(1);
  assert.equal(await text('Studio', 'done.wav'), 'done');
  assert.equal((await look()).length, 2);
  assert.equal((await packPreset(mine)).size > 0, true);
  await deleteSound(mine, 'main', 'done.wav');
  assert.equal(await text('Studio', 'done.wav'), null);

  // Deleting hides a preset of the computer here, and takes one of this device away.
  presets = [studio, ...presets];
  for (const p of await look()) await deletePreset(p);
  assert.deepEqual(await look(), []);
  const fresh = newPreset('My sounds', []);
  await savePreset(fresh, undefined, true);
  assert.deepEqual((await look()).map((p) => p.name), ['My sounds']);
  await deletePreset(fresh);
  assert.deepEqual([...kept.values()], [null, null], 'only what is hidden is remembered');
  assert.ok(asked.every((m) => m === 'GET'), 'the computer was never asked to change anything');
});

test('everything goes to another computer in one file: presets, settings and the map', async (t) => {
  const map = (body) => fetch('/api/map', { method: 'PUT', body: JSON.stringify(body) });
  let file;
  await t.test('export', async (t) => {
    const { list } = await lab(t);
    for (const [name, text] of [['Studio', 'one'], ['Mine', 'two']]) await savePreset(...withSounds(newPreset(name, await list()), 'main', [sound('done.wav', text)]), true);
    await map({ choices: { 'agentlab.map': { hidden: ['s1'] } } }); await map({ world: 'the sea' });
    const all = await list();
    file = await packAll(all, all.find((p) => p.name === 'Studio'), { volume: 30, preset: 'Studio' });
  });
  const { files, read, list } = await lab(t);
  // another preset has the name already
  await savePreset(...withSounds(newPreset('Studio', []), 'sub', [sound('other.wav')]), true);
  const seen = [], check = async (added) => { seen.push(...added.keys()); };
  assert.deepEqual(await openAll(file, await list(), [], check), { settings: { volume: 30, preset: 'Studio 2' }, map: true });
  assert.deepEqual(seen, ['done.wav', 'done.wav']);
  assert.equal(read('Studio 2/done.wav'), 'one');
  assert.deepEqual([JSON.parse(read('map.json')), JSON.parse(read('world.json'))], [{ 'agentlab.map': { hidden: ['s1'] } }, 'the sea']);
  const before = files();
  // the renamed one has another name here, the other is the very same
  await openAll(file, await list(), [], check);
  assert.deepEqual(files().filter((f) => !before.includes(f)), ['Studio 3/done.wav', 'Studio 3/preset.json']);

  assert.equal(await openAll(await packPreset((await list())[0]), [], [], check), null, 'a single preset is not everything');
  assert.equal(await openAll(new Blob(['x']), [], [], check), null);
  const now = files();
  await assert.rejects(openAll(file, await list(), [], async () => { throw Error('no sound'); }), /no sound/);
  assert.deepEqual(files(), now, 'nothing is kept when a sound cannot be played');
});
