import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { exportSettings, findPicked, localPath, resolveSettings, withoutTake } from '../public/sound-import.js';
import { validatePack } from '../public/sounds.js';

const file = path => ({ name: path.split('/').pop(), path });
const resolve = (value, paths = [], locals = []) => resolveSettings(value, paths.map(file), f => 'import:1/' + f.path,
  async p => locals.includes(p), kind => ['main', 'sub', 'failed'].includes(kind));

test('a path matches picked files by its whole tail, never by a different folder', () => {
  const picked = ['set/a/done.wav', 'set/b/done.wav', 'set/lost.wav'].map(file);
  const at = p => findPicked(p, picked)?.path;
  assert.equal(at('a/done.wav'), 'set/a/done.wav');
  assert.equal(at('.\\b\\DONE.wav'), 'set/b/done.wav');
  assert.equal(at('C:\\sounds\\set\\lost.wav'), 'set/lost.wav');
  assert.equal(at('done.wav'), undefined, 'ambiguous');
  assert.equal(at('c/done.wav'), undefined);
  assert.equal(findPicked('voices/done.wav', [file('done.wav')]).path, 'done.wav');
  assert.equal(findPicked('one.wav', [file('phone.wav')]), undefined);
});

test('server paths stay below sounds/local', () => {
  assert.equal(localPath('public/sounds/local/studio/a.wav'), 'studio/a.wav');
  assert.equal(localPath('a.wav'), 'a.wav');
  for (const bad of ['../a.wav', 'x/../a.wav', 'C:/a.wav', '/a.wav', 'a b.wav', '%2e%2e/a.wav', 'a.exe', 'x//a.wav']) assert.equal(localPath(bad), null, bad);
});

test('settings use picked files, then local files, then the original', async () => {
  const value = { name: ' Mine ', sounds: { main: ['voices/done.wav', 'original'], quota: [{ phrase: 'Funds', files: ['x.wav'] }], sub: [] } };
  assert.deepEqual(await resolve(value, ['done.wav'], ['x.wav']), { pack: { name: 'Mine', sounds: {
    main: [{ phrase: '', files: ['import:1/done.wav'] }, { phrase: '', files: [''] }], quota: [{ phrase: 'Funds', files: ['x.wav'] }],
  } } });
  assert.deepEqual(await resolve({ sounds: { main: ['gone.wav', 'done.wav'], spawn: ['original'] } }, ['done.wav']),
    { missing: ['gone.wav', 'original (spawn)'] });
  for (const bad of [null, [], {}, { sounds: {} }, { sounds: { typo: ['done.wav'] } }, { sounds: { main: 'done.wav' } },
    { sounds: { main: [1] } }, { sounds: { main: [{ files: [] }] } }, { sounds: { main: Array(257).fill('done.wav') } }]) {
    assert.equal(await resolve(bad, ['done.wav']), null, JSON.stringify(bad)?.slice(0, 60));
  }
});

test('an export imports again, and removing the last take removes the alert', async () => {
  const { pack } = await resolve({ name: 'M', sounds: { main: ['done.wav', 'original'], failed: ['lost.wav'] } }, ['done.wav'], ['lost.wav']);
  const again = JSON.parse(exportSettings(pack));
  assert.deepEqual(again.sounds.main.map(p => p.files), [['done.wav'], ['original']]);
  assert.deepEqual(await resolve(again, ['done.wav'], ['lost.wav']), { pack });
  assert.deepEqual(Object.keys(withoutTake(pack, 'failed', 'lost.wav').sounds), ['main']);
  assert.equal(withoutTake(pack, 'main', '').sounds.main.length, 1);
});

test('the example settings file is valid', async () => {
  const example = JSON.parse(fs.readFileSync(new URL('../docs/sound-settings.example.json', import.meta.url), 'utf8'));
  const names = Object.values(example.sounds).flat().flatMap(p => p.files).filter(f => f !== 'original');
  assert.ok((await resolve(example, [], names)).pack);
  assert.ok(validatePack({ ...example, sounds: { spawn: example.sounds.spawn } }));
});
