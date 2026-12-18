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

fs.writeFileSync(path.join(here, 'sysparse.json'), JSON.stringify(cases, null, 0).replace(/\},\{"fn"/g, '},\n{"fn"') + '\n');
console.log(`${cases.length} cases`);
