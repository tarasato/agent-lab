import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLabServer } from '../server.mjs';
import { builtIn, deletePreset, deleteSound, newPreset, openPreset, packPreset, parsePreset, readPresets, savePreset,
  takesOf, withBuiltIn, withSounds, without } from '../public/presets.js';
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
  const take = (name) => name.endsWith('.wav') || name === builtIn ? name : undefined;
  const read = (value) => parsePreset('folder', value, take);
  assert.deepEqual(read({ name: ' Studio ', sounds: {
    main: ['done.wav', builtIn], failed: [{ phrase: 'Lost', files: ['a.wav', 'b.exe', 7] }, { files: ['c.wav'] }, { phrase: 'x' }, null, 3],
    sub: [], quota: 'q.wav', typo: ['x.wav'], spawn: ['x.exe'],
  } }), { id: 'folder', name: 'Studio', sounds: {
    main: [{ phrase: '', files: ['done.wav'] }, { phrase: '', files: [builtIn] }],
    failed: [{ phrase: 'Lost', files: ['a.wav'] }, { phrase: '', files: ['c.wav'] }],
  } });
  assert.equal(read({ sounds: {} }).name, 'folder', 'without a name: that of the folder');
  assert.equal(read({ name: 'n'.repeat(99), sounds: {} }).name.length, 80);
  for (const bad of [null, [], 'x', {}, { sounds: [] }, { name: 'x' }]) assert.equal(read(bad), null, JSON.stringify(bad));
});

test('an alert without sounds of its own has the built-in one, if there is one', () => {
  const own = preset({ main: ['done.wav'] });
  assert.deepEqual(takesOf(own, 'main'), [{ phrase: '', files: ['done.wav'] }]);
  assert.deepEqual(takesOf(own, 'sub'), [{ phrase: '', files: [builtIn] }]);
  assert.deepEqual(takesOf(undefined, 'failed'), [{ phrase: '', files: [builtIn] }]);
  assert.deepEqual(takesOf(own, 'spawn'), []);
  const both = withBuiltIn(own, 'main');
  assert.deepEqual(both.sounds.main.map((p) => p.files[0]), [builtIn, 'done.wav']);
  assert.deepEqual(without(both, 'main', builtIn), own);
  assert.deepEqual(without(own, 'main', 'done.wav').sounds, {}, 'the last one: the built-in one is back');
});

test('new sounds stand beside what plays now, under names that every system can keep', () => {
  const add = (base, ...names) => { const [next, added] = withSounds(base, 'main', names.map((n) => sound(n))); return [takesOf(next, 'main').flatMap((p) => p.files), [...added.keys()]]; };
  assert.deepEqual(add(preset({}), 'ding.wav'), [[builtIn, 'ding.wav'], ['ding.wav']]);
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
  assert.deepEqual(await readPresets(), { edit: true, presets: [], unread: [] });
  await savePreset(...withSounds(newPreset('เสียง 1', []), 'main', [sound('ding.wav'), sound('dong 50%.mp3')]), true);
  assert.deepEqual(files(), ['เสียง 1/ding.wav', 'เสียง 1/dong 50%.mp3', 'เสียง 1/preset.json']);
  assert.equal(read('เสียง 1/preset.json'), `{
  "name": "เสียง 1",
  "sounds": {
    "main": [
      "built-in",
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
  await deleteSound(now, 'main', builtIn);
  assert.deepEqual(files(), ['เสียง 1/ding-2.wav', 'เสียง 1/dong 50%.mp3', 'เสียง 1/preset.json']);
  await deletePreset(now);
  assert.deepEqual([files(), await list()], [[], []]);
  await deletePreset(now); // gone already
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
  const sounds = { main: [builtIn, 'done 1.wav'], failed: [{ phrase: 'Oh no', files: ['no-1.wav', 'no-2.ogg'] }], quota: ['done 1.wav'] };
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
