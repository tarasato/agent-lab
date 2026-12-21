import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWinSnap, winComm, winDimmSlot, PAGE_BYTES } from '../lib/sysparse.mjs';
import { createSampler, claudeAncestorIn } from '../lib/sysmon.mjs';
import { createWinHelper, winHelperSpawnArgs, WIN_BOOT } from '../lib/winsys.mjs';

const FIX = fileURLToPath(new URL('./fixtures/winsnap.json', import.meta.url));
const LINE = fs.readFileSync(FIX, 'utf8').trim();
const GIB = 1024 ** 3;

test('parseWinSnap: processes in the /proc shape, command lines kept apart, bad rows dropped', () => {
  const s = parseWinSnap(LINE, 16 * GIB);
  assert.equal(s.t, 1797823598305);
  assert.equal(s.quick, false);
  assert.deepEqual(s.procs.map((p) => [p.pid, p.ppid, p.comm]), [[4, 0, 'System'], [700, 600, 'claude'], [710, 700, 'bash'], [720, 710, 'node'], [800, 600, 'node'], [810, 800, 'bash']]);
  const n = s.procs.find((p) => p.pid === 720);
  assert.equal(n.ticks, 3000, '300000000 × 100 ns = 30 s = 3000 ticks of 10 ms');
  assert.equal(n.rss, 81920000 / PAGE_BYTES);
  assert.equal(n.startMs, 1797823591000);
  assert.equal(s.cmds.get(800), 'C:\\nodejs\\node.exe C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js');
  assert.equal(s.cmds.size, 4);
  assert.equal(parseWinSnap('not json'), null);
  assert.equal(parseWinSnap('{"v":1}'), null);
  assert.equal(parseWinSnap('{"v":1,"quick":1,"t":5,"procs":[],"cmd":[]}').quick, true);
});

test('parseWinSnap: disks (bus → slot kind, drive letters), network (virtual / idle adapters), CPU, RAM parts, page file, slots, nvidia', () => {
  const s = parseWinSnap(LINE, 16 * GIB);
  assert.deepEqual(s.disks, [
    { name: 'disk0', read: 4096000, write: 8192000, rio: 100, wio: 200, kind: 'nvme', model: 'Phison 512GB', mount: 'C:', size: 512110190592 },
    { name: 'disk1', read: 10, write: 20, rio: 1, wio: 2, kind: 'sata', model: 'WD Blue SA510', mount: 'D: E:', size: 1000204886016 },
  ]);
  assert.deepEqual(s.nets.map((x) => [x.name, x.kind, x.up, x.speed]), [['Wi-Fi', 'wifi', true, 1922], ['Ethernet', 'eth', false, null], ['vEthernet (WSL (Hyper-V firewall))', 'virtual', true, 10000]],
    'an idle Wi-Fi Direct adapter is left out; real adapters first');
  assert.equal(s.cpuModel, '13th Gen Intel(R) Core(TM) i5-13420H');
  assert.deepEqual(s.freq, [3843, 3990]);
  const m = s.memParts;
  assert.equal(m.free, 60000000);
  assert.equal(m.cache, 6150000000);
  assert.equal(m.kernel, 1600000000);
  assert.equal(m.apps + m.free + m.cache + m.kernel, 16 * GIB, 'the parts add up to the total');
  assert.equal(parseWinSnap(LINE, 0).memParts, null, 'no total: no parts');
  assert.deepEqual(s.swaps, [{ name: 'C:\\pagefile.sys', kind: 'file', size: 27648 * 1048576, used: 228 * 1048576, prio: 0 }]);
  assert.equal(s.dimms.length, 4, '2 sticks + 2 empty slots');
  assert.deepEqual(s.dimms[0], { locator: 'DIMM 0', bank: 'MC0 CH A', size: 8 * GIB, type: 'DDR4', speed: 3200, conf: 3200, maker: 'Samsung', part: 'M471A1K43EB1-CWE', rank: 1, volt: 1.2 });
  assert.deepEqual(s.dimms[1], { locator: 'ChannelB-DIMM1', bank: 'BANK 2', size: 16 * GIB, type: 'DDR5', speed: 5600, conf: null, maker: null, part: null, rank: null, volt: null });
  assert.deepEqual(s.dimms[3], { locator: 'DIMM 3', bank: null, size: null, type: null, speed: null, conf: null, maker: null, part: null, rank: null, volt: null });
  assert.match(s.nv, /RTX 4050/);
  assert.equal(s.nvApps, '');
});

test('winComm / winDimmSlot', () => {
  assert.equal(winComm('node.exe'), 'node');
  assert.equal(winComm('Claude.EXE'), 'Claude');
  assert.equal(winComm('Memory Compression'), 'Memory Compression');
  assert.deepEqual(winDimmSlot('Controller1-ChannelB-DIMM1', 'BANK 0'), { locator: 'DIMM 1', bank: 'MC1 CH B' });
  assert.deepEqual(winDimmSlot('  ', ''), { locator: '?', bank: null });
});

/** A helper stand-in: poll() hands out the given lines, one per call. */
function fakeHelper(lines) {
  let i = 0, seq = 0, latest = null;
  return { poll() { if (i < lines.length) latest = { seq: ++seq, line: lines[i++] }; return latest; }, quick: async () => null, stop() {}, running: () => true };
}

test('Windows sampler: process CPU % over the snapshots\' own interval, Claude Code tree, shell links, disk / net rates', () => {
  const a = JSON.parse(LINE);
  const b = structuredClone(a);
  b.t = a.t + 2000;
  b.procs.find((p) => p[0] === 720)[3] += 20000000; // +2 s CPU over 2 s = 100 %
  b.disks.find((d) => d.id === '0 C:').wb += 4000000;
  b.nics.find((n) => n.name === 'Wi-Fi').rx += 2000;
  const agents = [{ sid: 'S', aid: 'a1', tool: 'Bash', station: 'flask', status: 'working', since: 1797823590500, summary: 'npm test' }];
  const s = createSampler({ platform: 'win32', winHelper: fakeHelper([JSON.stringify(a), JSON.stringify(b)]), getAgents: () => agents });
  assert.equal(s.sample(1000), null, 'baseline');
  s.sample(2000);
  const d = s.sample(3000);
  assert.equal(d.platform, 'win32');
  const node = d.procs.find((p) => p.pid === 720);
  assert.equal(node.cpu, 100);
  assert.equal(node.role, 'agent');
  assert.deepEqual(node.link, { sid: 'S', aid: 'a1' });
  assert.equal(d.procs.find((p) => p.pid === 700).role, 'claude');
  assert.equal(d.procs.find((p) => p.pid === 800).role, 'claude', 'node running the claude-code package');
  assert.equal(d.disk.write, 2000000);
  assert.equal(d.disk.disks[0].write, 2000000);
  assert.equal(d.net.rx, 1000, 'virtual adapters are not in the totals');
  assert.equal(d.net.ifaces[0].rx, 1000);
  assert.equal(d.nproc, 6);
  assert.equal(d.cpuHw.model, '13th Gen Intel(R) Core(TM) i5-13420H');
  assert.equal(d.cpuHw.temp, null);
  assert.equal(d.mem.swaps[0].zram, null);
  assert.equal(d.dimms.length, 4);
  assert.equal(d.gpu[0].model, 'NVIDIA GeForce RTX 4050 Laptop GPU');
  assert.equal(d.memTop[0].name, 'claude');
  s.stop();
});

test('Windows sampler before the first snapshot: CPU + memory, the rest empty (no crash)', () => {
  const s = createSampler({ platform: 'win32', winHelper: fakeHelper([]) });
  s.sample(0);
  const d = s.sample(1000);
  assert.deepEqual([d.procs, d.gpu, d.net, d.disk], [[], [], null, null]);
  assert.ok(d.mem.total > 0);
});

test('claudeAncestorIn walks a Windows process table up to Claude Code', () => {
  const s = parseWinSnap(LINE);
  const table = new Map(s.procs.map((x) => [x.pid, { ppid: x.ppid, comm: x.comm, cmd: s.cmds.get(x.pid) || '' }]));
  assert.equal(claudeAncestorIn(720, table), 700);
  assert.equal(claudeAncestorIn(810, table), 800);
  assert.equal(claudeAncestorIn(4, table), 0);
  assert.equal(claudeAncestorIn(9999, table), 0);
  assert.equal(claudeAncestorIn(720, null), 0);
});

test('helper command line: the script rides in the environment (no execution policy), nvidia queries from sysparse', () => {
  assert.equal(Buffer.from(WIN_BOOT, 'base64').toString('utf16le'), 'iex $env:ALAB_WIN_PS');
  const { cmd, args, env } = winHelperSpawnArgs('# x', 2500, {});
  assert.equal(cmd, 'powershell.exe');
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.equal(env.ALAB_WIN_PS, '# x');
  assert.equal(env.ALAB_WIN_EVERY, '2500');
  assert.match(env.ALAB_NV_QUERY_MEDIA, /utilization\.encoder/);
  const ps = fs.readFileSync(path.join(path.dirname(FIX), '..', '..', 'lib', 'winsys.ps1'), 'utf8');
  assert.ok(ps.length < 30000, 'fits in one environment variable');
  assert.ok(!ps.includes('\r'), 'LF only');
});

test('the real helper on Windows: a snapshot with this process in it, quick snapshots, stop', { skip: process.platform !== 'win32' && 'Windows only', timeout: 60000 }, async () => {
  const h = createWinHelper({ everyMs: 1000 });
  try {
    let got = null;
    for (let i = 0; i < 400 && !got; i++) { got = h.poll(); if (!got) await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(got, 'a snapshot within 40 s');
    const s = parseWinSnap(got.line, 1);
    const me = s.procs.find((p) => p.pid === process.pid);
    assert.ok(me, 'this node process is listed');
    assert.equal(me.comm, 'node');
    assert.equal(me.ppid, process.ppid);
    assert.ok(s.cmds.get(process.pid).includes('node'), 'node command lines are read');
    const q = await h.quick(5000);
    assert.ok(q && parseWinSnap(q).procs.length > 10);
  } finally { h.stop(); }
  assert.equal(h.running(), false);
});
