// As much of the zip format as a preset of sounds needs. Written without compression (sounds hardly shrink),
// read as other programs pack it: stored or deflated.

export interface Packed { name: string; size: number; read(): Promise<Uint8Array<ArrayBuffer>> }

const utf8 = new TextEncoder();
const FILE = 0x04034b50, ENTRY = 0x02014b50, END = 0x06054b50;
/** What a file header and its entry in the directory have in common begins here. */
const inFile = 4, inEntry = 6;

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const byte of data) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

export function zip(files: { name: string; data: Uint8Array<ArrayBuffer> }[], now = new Date()): Blob {
  const parts: Uint8Array<ArrayBuffer>[] = [], directory: Uint8Array<ArrayBuffer>[] = [];
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
  const day = now.getFullYear() - 1980 << 9 | now.getMonth() + 1 << 5 | now.getDate();
  const bytes = (list: Uint8Array[]) => list.reduce((sum, part) => sum + part.length, 0);
  for (const { name, data } of files) {
    const path = utf8.encode(name), crc = crc32(data), start = bytes(parts);
    const header = (size: number, mark: number, at: number) => {
      const view = new DataView(new ArrayBuffer(size));
      view.setUint32(0, mark, true);
      // version 2.0, names in UTF-8, stored, when
      [20, 0x800, 0, time, day].forEach((v, i) => view.setUint16(at + 2 * i, v, true));
      [crc, data.length, data.length].forEach((v, i) => view.setUint32(at + 10 + 4 * i, v, true));
      view.setUint16(at + 22, path.length, true);
      return view;
    };
    const entry = header(46, ENTRY, inEntry);
    entry.setUint16(4, 20, true);
    entry.setUint32(42, start, true);
    parts.push(new Uint8Array(header(30, FILE, inFile).buffer), path, data);
    directory.push(new Uint8Array(entry.buffer), path);
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, END, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, bytes(directory), true);
  end.setUint32(16, bytes(parts), true);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}

async function inflate(data: Uint8Array<ArrayBuffer>, size: number) {
  const out = new Uint8Array(size), reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  let at = 0;
  // More than the directory says does not fit: set() throws.
  for (let part = await reader.read(); !part.done; part = await reader.read()) { out.set(part.value, at); at += part.value.length; }
  return out.subarray(0, at);
}

/** What is in a zip. Throws when it is none, and read() when the file is damaged or packed in another way. */
export function unzip(data: Uint8Array<ArrayBuffer>): Packed[] {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  // The directory is named at the very end, before a comment of at most 64 kB.
  let end = data.length - 22;
  while (view.getUint32(end, true) !== END) if (--end < data.length - 65557) throw Error('not a zip');
  const files: Packed[] = [];
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n; n--) {
    if (view.getUint32(at, true) !== ENTRY) throw Error('not a zip');
    const method = view.getUint16(at + inEntry + 4, true), start = view.getUint32(at + 42, true);
    const [crc, packed, size] = [10, 14, 18].map(i => view.getUint32(at + inEntry + i, true));
    const [path, extra, comment] = [22, 24, 26].map(i => view.getUint16(at + inEntry + i, true));
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + path)).replaceAll('\\', '/');
    at += 46 + path + extra + comment;
    if (!name.endsWith('/')) files.push({ name, size, async read() {
      const from = start + 30 + view.getUint16(start + inFile + 22, true) + view.getUint16(start + inFile + 24, true);
      const raw = data.subarray(from, from + packed), file = method === 8 ? await inflate(raw, size) : raw;
      if (file.length !== size || crc32(file) !== crc) throw Error('damaged');
      return file;
    } });
  }
  return files;
}
