import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createLabServer } from '../server.mjs';
import { listPresets, soundTarget } from '../lib/sound-files.mjs';

async function lab(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-sounds-')), sounds = path.join(dir, 'sounds');
  const server = createLabServer({ port: 0, projectsRoot: dir, sounds, sysmon: false, ...opts }), { port } = await server.listen();
  t.after(async () => { await server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const ask = (method, at, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port, method, path: at, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });
  const status = async (...args) => (await ask(...args)).status;
  return { dir, sounds, port, ask, status };
}

test('a path names a preset or a file in it, and nothing else', () => {
  assert.deepEqual(soundTarget('/sounds/My%20sounds'), { id: 'My sounds', file: undefined });
  assert.deepEqual(soundTarget('/sounds/a/preset.json'), { id: 'a', file: 'preset.json' });
  assert.deepEqual(soundTarget(`/sounds/${encodeURIComponent('เสียง 1')}/50%25%20ding.WAV`), { id: 'เสียง 1', file: '50% ding.WAV' });
  for (const name of ['', '.', '..', '.git', '%2e%2e', 'a%2Fb', 'a%5Cb', 'C%3A', 'a%00', 'a.', 'a%20', 'con', 'Aux.x', 'lpt1', '%', '%ff', 'n'.repeat(201)]) {
    assert.equal(soundTarget(`/sounds/${name}`), null, name);
    assert.equal(soundTarget(`/sounds/${name}/a.wav`), null, name);
  }
  for (const file of ['a.exe', 'preset.json.bak', 'x.json', 'wav', 'a.wav/', 'b/a.wav', '..%2Fa.wav', '.a.wav', '.wav', 'con.wav', 'AUX.ogg', `${'n'.repeat(197)}.wav`]) assert.equal(soundTarget(`/sounds/a/${file}`), null, file);
  for (const at of ['/sounds', '/sounds/', '/sounds//a.wav', '/x/sounds/a']) assert.equal(soundTarget(at), null, at);
});

test('a preset is kept, served and deleted as a folder', async (t) => {
  const { sounds, ask, status } = await lab(t);
  assert.deepEqual(JSON.parse((await ask('GET', '/api/sounds')).body), { edit: true, settings: null, presets: [] });
  assert.equal(await status('PUT', '/sounds/My%20set/ding.wav', 'RIFF'), 204);
  assert.deepEqual(JSON.parse((await ask('GET', '/api/sounds')).body).presets, [{ id: 'My set', preset: null }], 'not a preset before its preset.json');
  const preset = { name: 'ชุด 1', sounds: { main: ['ding.wav'] } };
  assert.equal(await status('PUT', '/sounds/My%20set/preset.json', JSON.stringify(preset)), 204);
  assert.deepEqual(JSON.parse((await ask('GET', '/api/sounds')).body), { edit: true, settings: null, presets: [{ id: 'My set', preset }] });
  assert.deepEqual(fs.readdirSync(path.join(sounds, 'My set')).sort(), ['ding.wav', 'preset.json']);
  for (const [file, type] of [['ding.wav', 'audio/wav'], ['A.MP3', 'audio/mpeg'], ['b.ogg', 'audio/ogg'], ['preset.json', 'application/json; charset=utf-8']]) {
    if (/^[Ab]/.test(file)) assert.equal(await status('PUT', `/sounds/My%20set/${file}`, 'data'), 204);
    const { headers, ...res } = await ask('GET', `/sounds/My%20set/${file}`);
    assert.deepEqual([res.status, headers['content-type'], headers['x-content-type-options'], headers['cache-control']], [200, type, 'nosniff', 'no-cache'], file);
  }
  assert.equal(await status('PUT', '/sounds/My%20set/ding.wav', 'new'), 204);
  assert.equal((await ask('GET', '/sounds/My%20set/ding.wav')).body, 'new');
  assert.equal(await status('DELETE', '/sounds/My%20set/ding.wav'), 204);
  assert.deepEqual([await status('DELETE', '/sounds/My%20set/ding.wav'), await status('GET', '/sounds/My%20set/ding.wav')], [404, 404]);

  // What Agent Lab did not put there is not deleted.
  fs.writeFileSync(path.join(sounds, 'My set', 'notes.txt'), 'mine');
  assert.equal(await status('DELETE', '/sounds/My%20set'), 204);
  assert.deepEqual(fs.readdirSync(path.join(sounds, 'My set')), ['notes.txt']);
  await ask('PUT', '/sounds/b/a.wav', 'x');
  assert.equal(await status('DELETE', '/sounds/b'), 204);
  assert.deepEqual([fs.existsSync(path.join(sounds, 'b')), await status('DELETE', '/sounds/b')], [false, 404]);
});

test('what cannot be kept is refused and changes nothing', async (t) => {
  const { sounds, ask, status } = await lab(t);
  await ask('PUT', '/sounds/a/a.wav', 'x');
  await ask('PUT', '/sounds/a/preset.json', '{}');
  const files = () => fs.readdirSync(sounds, { recursive: true }).sort();
  const before = files();
  for (const at of ['/sounds/a/a.exe', '/sounds/..%2Fa/a.wav', '/sounds/a/b/c.wav', '/sounds/.a/a.wav', '/sounds/']) {
    assert.deepEqual([await status('PUT', at, 'x'), await status('GET', at), await status('DELETE', at)], [400, 404, 400], at);
  }
  assert.equal(await status('PUT', '/sounds/a/preset.json', '{'), 400);
  assert.equal(await status('PUT', '/sounds/a/preset.json', ' '.repeat(128 * 1024) + '{}'), 413);
  assert.equal(await status('PUT', '/sounds/a/b.wav', Buffer.alloc(10 * 1024 * 1024 + 1)), 413);
  assert.equal(await status('PUT', '/sounds/a/big.wav', Buffer.alloc(10 * 1024 * 1024)), 204);
  await ask('DELETE', '/sounds/a/big.wav');
  for (const [method, at] of [['POST', '/sounds/a/a.wav'], ['HEAD', '/sounds/a/a.wav'], ['PUT', '/sounds/a'], ['POST', '/api/sounds'], ['DELETE', '/api/sounds']]) {
    assert.equal(await status(method, at, method === 'HEAD' ? undefined : 'x'), 405, `${method} ${at}`);
  }
  assert.deepEqual(files(), before);
  assert.equal((await ask('GET', '/sounds/a/preset.json')).body, '{}');
});

test('other devices and other pages hear the sounds, but never change them', async (t) => {
  const { sounds, port, ask, status } = await lab(t, { lan: true });
  await ask('PUT', '/sounds/a/a.wav', 'x');
  await ask('PUT', '/sounds/a/preset.json', '{}');
  assert.deepEqual([await status('PUT', '/api/sounds', '{'), await status('PUT', '/api/sounds', '{"volume":40}')], [400, 204]);
  const phone = { Host: `192.168.1.5:${port}` };
  assert.deepEqual(JSON.parse((await ask('GET', '/api/sounds', undefined, phone)).body), { edit: false, settings: { volume: 40 }, presets: [{ id: 'a', preset: {} }] });
  assert.equal(await status('GET', '/sounds/a/a.wav', undefined, phone), 200);
  for (const headers of [phone, { Origin: 'http://evil.example' }, { Origin: 'null' }, { Origin: `http://localhost:${port + 1}` }]) {
    assert.equal(await status('PUT', '/sounds/a/b.wav', 'x', headers), 403);
    assert.equal(await status('PUT', '/api/sounds', '{}', headers), 403);
    assert.equal(await status('PUT', '/sounds/a/preset.json', '{"x":1}', headers), 403);
    assert.equal(await status('DELETE', '/sounds/a/a.wav', undefined, headers), 403);
    assert.equal(await status('DELETE', '/sounds/a', undefined, headers), 403);
  }
  assert.equal(await status('PUT', '/sounds/a/b.wav', 'x', { Origin: `http://localhost:${port}` }), 204);
  assert.deepEqual(fs.readdirSync(path.join(sounds, 'a')).sort(), ['a.wav', 'b.wav', 'preset.json']);
});

test('every folder is listed, with null for a preset.json that cannot be read', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlab-presets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (id, text) => { fs.mkdirSync(path.join(dir, id)); if (text !== undefined) fs.writeFileSync(path.join(dir, id, 'preset.json'), text); };
  put('b', '\uFEFF{"name":"B"}');
  put('B', '[]');
  put('ก', '1');
  put('a', '{"name":"A"}');
  put('.hidden', '{}');
  put('empty');
  put('broken', '{');
  put('large', ' '.repeat(128 * 1024) + '{}');
  fs.writeFileSync(path.join(dir, 'file'), '{}');
  assert.deepEqual(listPresets(dir).map((p) => [p.id, p.preset]), [['B', []], ['a', { name: 'A' }], ['b', { name: 'B' }], ['broken', null], ['empty', null], ['large', null], ['ก', 1]]);
  assert.deepEqual(listPresets(path.join(dir, 'none')), []);
});

test('a link in the folder of sounds is not followed when a preset is deleted', { skip: process.platform === 'win32' && 'links need rights there' }, async (t) => {
  const { dir, sounds, status, ask } = await lab(t);
  const elsewhere = path.join(dir, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(sounds);
  fs.writeFileSync(path.join(elsewhere, 'preset.json'), '{}');
  fs.writeFileSync(path.join(elsewhere, 'a.wav'), 'x');
  fs.symlinkSync(elsewhere, path.join(sounds, 'link'));
  assert.deepEqual(JSON.parse((await ask('GET', '/api/sounds')).body).presets, []);
  assert.equal(await status('DELETE', '/sounds/link'), 404);
  assert.deepEqual(fs.readdirSync(elsewhere).sort(), ['a.wav', 'preset.json']);
});
