import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { unzip, zip } from '../public/zip.js';

const bytes = (text) => new TextEncoder().encode(text);
const packed = async (files) => new Uint8Array(await zip(files).arrayBuffer());
const read = (data) => Promise.all(unzip(data).map(async (f) => [f.name, f.size, new TextDecoder().decode(await f.read())]));

/** A zip as other programs write it: deflated, with extra fields, a folder and a comment at the end. */
function foreign(files, comment = '') {
  const parts = [], directory = [];
  let at = 0;
  const put = (list, size, ...fields) => {
    const b = Buffer.alloc(size);
    for (const [offset, value, width = 2] of fields) b.writeUIntLE(value, offset, width);
    list.push(b);
    return b.length;
  };
  for (const [name, text, { crc, size = text.length, method = 8 } = {}] of files) {
    const path = bytes(name), data = method === 8 ? deflateRawSync(text) : Buffer.from(text), start = at;
    const sum = crc ?? crc32(text), common = [[0, 20], [4, method], [10, sum, 4], [14, data.length, 4], [18, size, 4], [22, path.length]];
    at += put(parts, 30, [0, 0x04034b50, 4], ...common.map(([o, ...v]) => [o + 4, ...v]), [28, 5]);
    parts.push(path, Buffer.from('extra'), data);
    at += path.length + 5 + data.length;
    put(directory, 46, [0, 0x02014b50, 4], ...common.map(([o, ...v]) => [o + 6, ...v]), [30, 3], [32, 2], [42, start, 4]);
    directory.push(path, Buffer.from('xyzhi'));
  }
  put(directory, 22, [0, 0x06054b50, 4], [8, files.length], [10, files.length], [12, Buffer.concat(directory).length, 4], [16, at, 4], [20, comment.length]);
  return new Uint8Array(Buffer.concat([...parts, ...directory, Buffer.from(comment)]));
}
function crc32(text) {
  let crc = ~0;
  for (const byte of Buffer.from(text)) { crc ^= byte; for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; }
  return ~crc >>> 0;
}

test('what was zipped comes out again, also names that are not ASCII and empty files', async () => {
  const files = [['Studio/preset.json', '{}'], ['Studio/เสียง ñ.wav', 'RIFF…'], ['Studio/empty.ogg', '']];
  const data = await packed(files.map(([name, text]) => ({ name, data: bytes(text) })));
  assert.deepEqual(await read(data), files.map(([name, text]) => [name, bytes(text).length, text]));
  assert.deepEqual(unzip(await packed([])), []);
  // a part of a larger buffer, as a file that was read in pieces
  const shifted = new Uint8Array(data.length + 7);
  shifted.set(data, 7);
  assert.equal((await read(shifted.subarray(7)))[1][2], 'RIFF…');
});

test('zips of other programs: deflated or stored, folders, extra fields, a comment', async () => {
  const text = 'tone '.repeat(500);
  const data = foreign([['set/', '', { method: 0 }], ['set\\tone.wav', text], ['set/raw.wav', 'raw', { method: 0 }]], 'made by hand PK');
  assert.deepEqual(await read(data), [['set/tone.wav', 2500, text], ['set/raw.wav', 3, 'raw']]);
});

test('what is no zip, damaged or larger than it says is refused', async () => {
  for (const data of [new Uint8Array(), bytes('x'), bytes('no zip at all, but long enough to look for the end of one'), new Uint8Array(70000)]) {
    assert.throws(() => unzip(data));
  }
  const cut = foreign([['a.wav', 'tone']]);
  assert.throws(() => unzip(cut.subarray(0, cut.length - 30)));
  const failing = [{ crc: 1 }, { size: 3 }, { size: 5 }, { size: 3, method: 0 }];
  for (const bad of failing) await assert.rejects(unzip(foreign([['a.wav', 'tone', bad]]))[0].read(), JSON.stringify(bad));
});
