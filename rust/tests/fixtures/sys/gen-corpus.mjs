// Parity cases for the Rust sysparse port (owner: sys). Runs the real lib/sysparse.mjs and writes
// sysparse.json next to this file: [{fn, input: [args...], output}] with Maps as entry arrays.
// Regenerate: node rust/tests/fixtures/sys/gen-corpus.mjs
// Not covered: fractional pids ("1.5 (x) ..."): the Rust PidStat keeps pids as i64.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sp from '../../../../lib/sysparse.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let seed = 0x5eed;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (n) => Math.floor(rnd() * n);

const cases = [];
const add = (fn, input, output) => cases.push({ fn, input, output: JSON.parse(JSON.stringify(output ?? null)) });
const call = (fn, ...args) => add(fn, args, sp[fn](...args));
const entries = (m) => [...m.entries()];

const TOK = ['0', '1', '42', '1e3', '0x1f', '-5', '1.5', '.5', '7.', 'abc', '', 'Infinity', '-Infinity', 'NaN', '99999999999', '\u00a012', '0b101', '0o17', '+3', '1e', '--1'];
const WS = [' ', '  ', '\t', ' \u00a0', '\u3000', '\r'];
const line = (head, n) => [head, ...Array.from({ length: n }, () => pick(TOK))].join(pick(WS));

// /proc/stat
for (let i = 0; i < 40; i++) {
  const ls = [];
  for (let j = 0; j < 1 + int(5); j++) ls.push(line(pick(['cpu', 'cpu0', 'cpu1', 'cpu12', 'cpux', 'intr', 'btime']), int(11)));
  if (rnd() < 0.5) ls.push('btime ' + pick(TOK));
  call('parseProcStat', ls.join(pick(['\n', '\r\n'])));
}
call('parseProcStat', '');
call('parseProcStat', null);
// cpuPercents
for (let i = 0; i < 40; i++) {
  const mk = () => Array.from({ length: int(4) }, (_, k) => ({ id: k ? 'cpu' + (k - 1) : 'cpu', total: int(1000) + (rnd() < 0.1 ? 0.5 : 0), idle: int(1200) }));
  call('cpuPercents', rnd() < 0.2 ? null : mk(), mk());
}
// meminfo
const MK = ['MemTotal', 'MemFree', 'MemAvailable', 'Buffers', 'Cached', 'SwapTotal', 'SwapFree', 'Active(anon)', 'Bad Key', 'Hugepagesize'];
for (let i = 0; i < 40; i++) {
  const ls = [];
  for (let j = 0; j < int(9); j++) ls.push(`${pick(MK)}:${pick(WS)}${pick(['0', '10', '16000000', '123456789', 'x', ''])} kB`);
  call('parseMeminfo', ls.join('\n'));
}
// loadavg
for (let i = 0; i < 30; i++) call('parseLoadavg', Array.from({ length: int(6) }, () => pick([...TOK, '0.52', '1.10', '3/1920'])).join(pick(WS)) + pick(['', '\n']));
// net/dev
const IF = ['lo', 'eth0', 'enp5s0', 'docker0', 'docker', 'br-abc', 'veth1', 'virbr0', 'wlan0', ' lo2', 'tun0', ''];
for (let i = 0; i < 40; i++) {
  const ls = ['Inter-|   Receive', ' face |bytes'];
  for (let j = 0; j < int(5); j++) ls.push(`${pick(IF)}:${Array.from({ length: int(18) }, () => pick(['0', '1000', '77', 'x', '1e3'])).join(pick(WS))}`);
  call('parseNetDev', ls.join('\n'));
}
// diskstats
const DEV = ['sda', 'sda1', 'nvme0n1', 'nvme0n1p1', 'loop0', 'mmcblk0', 'mmcblk0p1', 'vdb', 'xvda', 'hdc', 'ram0', 'dm-0'];
for (let i = 0; i < 40; i++) {
  const ls = [];
  for (let j = 0; j < int(5); j++) ls.push(`  ${int(300)} ${int(9)} ${pick(DEV)} ${Array.from({ length: int(16) }, () => pick(['0', '100', '2000', 'x', '5'])).join(' ')}`);
  call('parseDiskstats', ls.join('\n'));
}
// rate
for (let i = 0; i < 30; i++) call('rate', pick([0, 1000, 3000, 1, null]), pick([0, 1000, 3000, 2999, null]), pick([0, 1000, 2000, -5, 333, null]));
// pid stat
const COMM = ['bash', 'npm test (x)', 'node-MainThread', 'a)b', '(', '', 'kworker/u48:9-a', 'Web Content', 'é名前', 'claude'];
for (let i = 0; i < 40; i++) {
  const n = int(30);
  const rest = Array.from({ length: n }, () => pick(['S', '0', '1', '100', '-1', 'x', '763940']));
  call('parsePidStat', `${pick(['4242', ' 7 ', 'x', '', '0x10'])} (${pick(COMM)})${pick([' ', '', 'é', '  '])}${rest.join(' ')}`);
}
call('parsePidStat', 'garbage');
call('parsePidStat', ')(');
// names / tests / claude
const NAMES = ['node-MainThread', 'npm test --token=abc', '  ', 'kworker/u48:9-a', 'claude', 'node', 'flutter_tester', 'attestd', 'Test', 'my-tests', 'x_jest_y', 'vitestx', 'a/pytest', 'é名前x', 'averyveryverylongprocessname', 'python3.12', 'a\u00a0b', 'node-MainThread-MainThread'];
for (const n of NAMES) { call('procName', n); call('looksLikeTest', n); }
const CMD = ['node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'node server.mjs', 'node /x/claude', 'node /x/claude.mjs --y', 'node C:\\x\\claude.js', 'node /x/claudex', 'node @anthropic-ai/claude', ''];
for (const c of CMD) for (const n of ['node', 'claude', 'bash']) call('isClaudeProc', n, c);
// cmdMatches
const SUM = ['git push', 'npm test', 'node', '', 'pytest', 'a.b', 'c++ x', 'npm  run dev', 'git status | x', 'npm:run'];
const CMDL = ['bash -c "git -C x push" ; git push origin', 'bash -c "npm install"', 'bash -c "nodemon x"', '/bin/bash -c pytest', 'bash -c npm test', "bash -c 'npm run dev'", 'x/a.b|y', 'axb', 'c++ x', 'npm:run&', ''];
for (const s of SUM) for (const c of CMDL) call('cmdMatches', s, c);
// classifyProcs
for (let i = 0; i < 40; i++) {
  const n = 2 + int(12);
  const procs = Array.from({ length: n }, (_, k) => ({ pid: 10 + k, ppid: rnd() < 0.2 ? 0 : 10 + int(n), comm: pick(['bash', 'npm test', 'node', 'sleep', 'chromium', 'jest', 'sshd', 'cargo']), claude: rnd() < 0.15 }));
  add('classifyProcs', [procs], entries(sp.classifyProcs(procs)));
}
// linkShells
for (let i = 0; i < 60; i++) {
  const agents = Array.from({ length: int(5) }, (_, k) => ({ sid: pick(['S', 'T']), aid: 'a' + k, tool: pick(['Bash', 'Read', 'Edit']), station: pick(['flask', 'centrifuge', 'rocket', 'computer']), status: pick(['working', 'working', 'done', 'idle']), since: pick([0, 5000, 5000, 10_000, 60_000]), summary: pick(['npm test', 'git status', 'flutter analyze', '']) }));
  const shells = Array.from({ length: int(5) }, (_, k) => ({ shell: 100 + k, root: pick([0, 1, 7]), startMs: pick([0, 4990, 5010, 5050, 7000, 9000, 12_000, 60_100]), cmd: pick(['bash -c npm test', 'bash -c git status', 'bash -c flutter analyze', 'bash -c ls', '']) }));
  const sidRoot = new Map(rnd() < 0.5 ? [['S', 1], ['T', 7]] : []);
  const sticky = new Map(rnd() < 0.4 && shells.length ? [[shells[0].shell, { sid: 'S', aid: 'a0', at: 5000 }], [999, { sid: 'T', aid: 'x', at: 1 }]] : []);
  const opts = { sidRoot: entries(sidRoot), sticky: entries(sticky) };
  const out = sp.linkShells(shells, agents, { sidRoot, sticky });
  add('linkShells', [shells, agents, opts], { out: entries(out), sticky: entries(sticky) });
}
// pickProcs
for (let i = 0; i < 30; i++) {
  const rows = Array.from({ length: int(40) }, (_, k) => ({ pid: 1 + int(60), name: 'p' + k, cpu: pick([0, 0.1, 0.5, 3, 50, 99.9]), role: pick(['', '', 'agent', 'claude', 'runner']), test: rnd() < 0.3, link: rnd() < 0.2 ? { sid: 'S', aid: 'a' } : null }));
  call('pickProcs', rows, pick([{}, { top: 5, max: 8 }, { top: 2, max: 30, minAgentCpu: 0 }]));
}
// parseGpu
const GV = [null, '7\n', '', ' ', '1024', 'x', '0x10', 'Infinity', '-3'];
for (let i = 0; i < 30; i++) call('parseGpu', 'card' + i, { busy: pick(GV), vramUsed: pick(GV), vramTotal: pick(GV) });

// GPU (nvtop view): random sysfs / hwmon / fdinfo / pci.ids / nvidia-smi text
const HV = [null, '50000\n', '0', ' 41500 ', 'x', '', '1e3', '-5000', '255', '128\n', '1951000000'];
const LB = [null, 'edge', 'junction\n', 'mem', 'hotspot', 'Memory', 'sclk', 'mclk', 'other', ''];
const DPM = [null, '', '0: 500Mhz \n1: 1955Mhz *\n2: 2740Mhz \n', '0: 96Mhz\n', 'S: 1Mhz *\n3: 9MHZ *', 'junk'];
const UE = [null, '', 'DRIVER=amdgpu\nPCI_ID=1002:7590\nPCI_SLOT_NAME=0000:03:00.0', 'DRIVER=xe', 'DRIVER=nvidia\nPCI_ID=10DE:2204', '=\nDRIVER'];
for (let i = 0; i < 40; i++) {
  const hw = rnd() < 0.2 ? null : Object.fromEntries(sp.HWMON_FILES.map((k) => [k, k.endsWith('_label') ? pick(LB) : pick(HV)]).filter(() => rnd() < 0.7));
  call('parseGpu', 'card' + i, { busy: pick(GV), vramUsed: pick(GV), vramTotal: pick(GV), memBusy: pick(GV), gttUsed: pick(GV), gttTotal: pick(GV), vcn: pick(GV), sclk: pick(DPM), mclk: pick(DPM), uevent: pick(UE), model: pick([null, '', ' AMD X ', 'Y']), hwmon: hw });
}
for (const t of UE) call('parseUevent', t);
for (const t of DPM) call('parseDpm', t);
const ENG = ['gfx', 'compute', 'dec', 'enc', 'enc_1', 'vcn_unified', 'jpeg', 'sdma', 'render', 'video', 'copy', 'capacity-gfx', 'ccs'];
const SZ = ['0', '12 KiB', '4 MiB', '1 GiB', '7', 'x KiB', '3 TiB', '5  KiB'];
const fdText = () => {
  const lines = [];
  if (rnd() < 0.9) lines.push('drm-client-id:\t' + pick(['1', '20', '', ' 7 ']));
  if (rnd() < 0.8) lines.push('drm-pdev:\t' + pick(['0000:03:00.0', '0000:0A:00.0', '']));
  if (rnd() < 0.5) lines.push('drm-driver:\t' + pick(['amdgpu', 'i915']));
  for (const k of ['drm-memory-vram', 'drm-resident-vram', 'drm-total-vram', 'drm-memory-gtt', 'drm-resident-gtt', 'drm-total-gtt']) if (rnd() < 0.3) lines.push(k + ':\t' + pick(SZ));
  for (let j = int(5); j > 0; j--) lines.push('drm-engine-' + pick(ENG) + ':\t' + pick(['0 ns', '123456789 ns', '67098079526 ns', 'x ns', '5']));
  return lines.join('\n') + (rnd() < 0.5 ? '\n' : '');
};
for (let i = 0; i < 40; i++) call('parseFdinfo', fdText());
const IDS = '1002  AMD\n\t7590  Navi 44 [Radeon RX 9060 XT]\n\t1111  Plain\n10de  NVIDIA\n\t2204  GA102 [GeForce RTX 3090]\n';
for (const [v, d] of [['1002', '7590'], ['1002', '1111'], ['10DE', '2204'], ['8086', '0001'], ['10de', '7590'], [null, null]]) call('pciName', IDS, v, d);
for (let i = 0; i < 30; i++) {
  const clients = Array.from({ length: int(8) }, () => ({ card: pick(['card0', 'card1']), pid: 1 + int(6), name: pick(['a', 'b']), vram: pick([null, 0, 1024, 5e8]), gtt: pick([null, 0, 4096]), gpuNs: pick([null, 0, 1e9, 3e9]), mediaNs: pick([null, 0, 1e6]), prev: rnd() < 0.3 ? null : { gpuNs: pick([null, 0, 5e8, 2e9, 4e9]), mediaNs: pick([null, 0]), at: pick([0, 1000, 2000, 3000]) } }));
  call('gpuProcRows', clients, pick([2000, 3000, 4500.5]), pick([1, 2, 16]));
}
const NV = ['0, RTX, 37, 12, 2048, 24576, 61, 123.45, 350.00, 30, 1710, 9751, 2100, 9751, 00000000:01:00.0', '1, T4, [N/A], 0, 10, 100, 40, [N/A], 70, [N/A], 300, 5000, 1590, 5001, 00000000:02:00.0, 4, 5', 'short, line'];
const NA = ['1, /a/b, 10, 00000000:01:00.0', '2, c, [N/A], 00000000:01:00.0', '3, /x/, 5, 00000000:02:00.0', 'q, w, e, r'];
for (let i = 0; i < 12; i++) call('nvidiaGpus', NV.filter(() => rnd() < 0.7).join('\n'), NA.filter(() => rnd() < 0.7).join('\n'), pick([1, 16]));

// RAM rows: meminfo parts, swaps, zram, cpuinfo, hwmon / cpufreq numbers, per-interface net, top RAM, dmidecode slots
const MK2 = ['MemTotal', 'MemFree', 'Buffers', 'Cached', 'SReclaimable', 'Shmem', 'SUnreclaim', 'KernelStack', 'PageTables', 'HugePages_Total', 'HugePages_Free', 'Hugepagesize', 'toString', 'Bad(x)'];
for (let i = 0; i < 50; i++) {
  const ls = [];
  for (let j = 0; j < int(14); j++) ls.push(`${pick(MK2)}:${pick(WS)}${pick(['0', '10', '2048', '16000000', '48958272', '9'.repeat(400), 'x', ''])}${pick([' kB', ''])}`);
  call('parseMemParts', ls.join(pick(['\n', '\r\n'])));
}
call('parseMemParts', null);
const SWN = ['/dev/zram0', '/dev/zram12', '/dev/nvme0n1p3', '/swap\\040file', '/swapfile', 'Filename', '/dev/zramx', ''];
for (let i = 0; i < 40; i++) {
  const ls = rnd() < 0.5 ? ['Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority'] : [];
  for (let j = 0; j < int(4); j++) ls.push([pick(SWN), pick(['partition', 'file', 'x']), pick(TOK), pick(TOK), pick(TOK), ...(rnd() < 0.2 ? [] : [])].slice(0, 2 + int(4)).join(pick(WS)));
  call('parseSwaps', ls.join('\n'));
}
for (let i = 0; i < 30; i++) call('parseMmStat', Array.from({ length: int(10) }, () => pick(TOK)).join(pick(WS)) + pick(['', '\n']));
for (const t of [null, '', 'lzo-rle lzo lz4 lz4hc [zstd] deflate 842\n', '[lz4]', 'lzo [ ] x', '[a b] [c]', 'zstd', '[]']) call('parseCompAlgo', t);
for (const t of [null, '', 'processor\t: 0\nmodel name\t: AMD Ryzen 5 7500F 6-Core Processor\n', 'Model\t\t: Raspberry Pi 4 Model B Rev 1.4', 'model name :   \nmodel name : Intel(R)   Core(TM)  i7\r\n', 'model name\t: x\r', 'cpu model : y', 'Model:z  w']) call('parseCpuModel', t);
for (const t of [...HV, '69375', '-1500']) { call('milliC', t); call('cpuMhz', t); }
call('milliC', null); call('cpuMhz', null);
for (let i = 0; i < 30; i++) {
  const ls = ['Inter-|   Receive', ' face |bytes'];
  for (let j = 0; j < int(6); j++) ls.push(`${pick(IF)}:${Array.from({ length: int(18) }, () => pick(['0', '1000', '77', 'x', '1e3'])).join(pick(WS))}`);
  call('parseNetList', ls.join('\n'));
}
for (let i = 0; i < 30; i++) {
  const mk = () => Array.from({ length: int(4) }, () => ({ name: pick(['eth0', 'wlan0', 'tun0', 'enp5s0']), rx: pick([0, 1000, 5000, null, 1e15]), tx: pick([0, 700, 9000]) }));
  call('netRates', rnd() < 0.2 ? null : mk(), mk(), pick([0, 1000, 2000, -5, 333, null]));
}
for (const t of [null, '', 'Inter-| sta-|   Quality        |   Discarded packets               | Missed | WE\n face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22\nwlp11s0: 0000   60.  -50.  -256        0      0      0      0      0        0\n', 'wlan0: 0 1 . 3', 'wlan0: 0 1', 'a|b: 1 2 3', 'wlan0: 0 1 -x. 2', 'w: 0 70 -61 0\nx: 1 2 3.. 4']) call('parseWireless', t);
for (let i = 0; i < 30; i++) {
  const procs = Array.from({ length: int(12) }, () => ({ pid: 1 + int(40), comm: pick(COMM), rss: pick([0, 1, 568, 236000, 236000, null, -3]) }));
  call('memTopRows', procs, pick([1, 3, 5]));
}
const DK = ['Size', 'Locator', 'Bank Locator', 'Type', 'Speed', 'Configured Memory Speed', 'Configured Clock Speed', 'Manufacturer', 'Part Number', 'Rank', 'Configured Voltage', 'Serial Number', 'toString'];
const DVAL = ['16 GiB', '8192 MB', 'No Module Installed', '1.5 TB', '512 kB', 'DIMM 0', 'P0 CHANNEL A', 'DDR5', '5200 MT/s', '3600 MHz', 'Unknown', 'Not Specified', 'Team Group Inc', 'UD5-5200      ', '1', '1.1 V', '', 'x', 'none', '  a   b  '];
for (let i = 0; i < 40; i++) {
  const blocks = [];
  for (let b = 0; b < int(5); b++) {
    const ls = [`Handle 0x00${b}, DMI type ${pick(['16', '17'])}, 92 bytes`, pick(['Memory Device', 'Physical Memory Array', ' Memory Device ', 'memory device'])];
    for (let j = 0; j < int(12); j++) ls.push(`${pick(['\t', '\t', '  ', '\t\t'])}${pick(DK)}:${pick([' ', '', '\t'])}${pick(DVAL)}`);
    blocks.push(ls.join('\n'));
  }
  call('parseDimms', blocks.join(pick(['\n\n', '\n \n', '\n\t\n', '\n'])));
}
call('parseDimms', fs.readFileSync(path.join(here, '../../../../test/fixtures/dimm-3sticks.txt'), 'utf8'));
call('parseDimms', null);
for (const t of DVAL) call('dmiSize', t);

fs.writeFileSync(path.join(here, 'sysparse.json'), JSON.stringify(cases, null, 0).replace(/\},\{"fn"/g, '},\n{"fn"') + '\n');
console.log(`${cases.length} cases`);
