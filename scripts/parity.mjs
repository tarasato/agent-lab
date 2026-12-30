#!/usr/bin/env node
// L2 parity harness (owner: core): runs the same scenarios against the Node reference server and
// the Rust port on virtual time, and diffs what a browser would see.
//
//   node scripts/parity.mjs            Node vs Rust (rust/target/release/agent-lab, build it first)
//   node scripts/parity.mjs --self     Node vs Node (self-check of the harness)
//   node scripts/parity.mjs --only 2,5 a subset of the scenarios
//   PARITY_DUMP=dir                    also write every recording to dir/<scenario>-<i>-<kind>.json
//   AGENT_LAB_PARITY_PORT=6870 node scripts/parity.mjs --hook-checks
//                                      the hook checks of test/server.test.mjs against an already
//                                      running server on that port (e.g. the Rust one)
//
// Both servers get the same tmp --projects-root, fixture --proc-root / --sys-root and the same
// virtual start ($AGENT_LAB_TEST_EPOCH); time moves only through `advance <ms>` lines on stdin
// (parity/fake-clock.mjs for Node, --test-clock for Rust). Per scenario the harness collects every
// SSE frame (heartbeats dropped), the HTTP results of each step and GET /api/state after each step,
// normalising only `boot`. Frames are compared as an ordered list of (event, parsed data);
// /api/state with record keys sorted, plus an exact key-order check of sessions, agents, spawns
// and tools. The first diff of each scenario is printed; exit 1 on any diff.
// Both servers run each step in lockstep; a step's `fs` change to the shared fixture (journal
// results, new workflow runs, growing transcripts) is applied once, before either server runs it.
// The /proc + /sys fixture has an AMD card (sysfs, hwmon, pci.ids) and a process with DRM fdinfo
// (scenario 1 grows its engine time: the nvtop GPU % per process).
// Scenarios 12-13 use a fixture with a main transcript, plain sub-agents and workflow runs
// (journal.jsonl + workflows/<run>.json), in hook mode (backfill / sync / sweep) and in --tail mode.
// Scenarios 16-21 (world fixture: real git checkouts made with the git CLI — repo, submodule,
// linked worktree, detached HEAD — and three sessions in three projects): --demo=world, repo events
// from hook `paths`, cross-session links (scanner: SendMessage / peer hand-backs / cross-session
// tags; hook SendMessage / _xto) and countries, the same in --tail mode, the thought log from
// loopback (paging, cursors, the 64 KB cap, redaction, peers, ids, Host variants) and, with --lan,
// from the first non-internal IPv4 address (403; skipped when the machine has none).
// Not covered here: the hook client itself (hooks/agent-lab-hook.mjs is shared JS and stamps events
// with the real clock; --hook-checks runs it against one server instead).
// Ports: 6860-6899 only (never 6767). Only the processes started here are stopped.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUST_BIN = process.env.AGENT_LAB_RUST_BIN || path.join(ROOT, 'rust', 'target', 'release', process.platform === 'win32' ? 'agent-lab.exe' : 'agent-lab');
const HOOK = path.join(ROOT, 'hooks', 'agent-lab-hook.mjs');
const PORTS = [6860, 6899];
const SETTLE_MS = Number(process.env.PARITY_SETTLE_MS) || 80; // real time for SSE frames to arrive

// ---------------------------------------------------------------------------------------------
// fixtures

const STAT_A = 'cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\nbtime 1700000000\n';

/** /proc/diskstats with k MB read from nvme1n1 and k first writes to sda. */
const DISKSTATS = (k) => ` 259 0 nvme0n1 100 0 800 0 50 0 400 0 0 0 0\n 259 1 nvme0n1p1 10 0 80 0 0 0 0 0 0 0 0\n 259 2 nvme0n1p2 90 0 720 0 50 0 400 0 0 0 0\n 259 3 nvme1n1 ${10 + k * 8} 0 ${80 + k * 2048} 0 5 0 40 0 0 0 0\n 8 0 sda 3 0 24 0 ${k} 0 ${k * 8} 0 0 0 0\n 253 0 zram0 9 0 72 0 9 0 72 0 0 0 0\n 7 0 loop0 5 0 999 0 0 0 0 0 0 0 0\n`;

/** /proc/net/dev with k KB received on eth0 and k KB sent on wlan0 (lo / docker left out). */
const NETDEV = (k) => `h\nh\n    lo: 999 0 0 0 0 0 0 0 999 0 0 0 0 0 0 0\n  eth0: ${100 + k * 1024} 0 0 0 0 0 0 0 200 0 0 0 0 0 0 0\n wlan0: 50 0 0 0 0 0 0 0 ${70 + k * 1024} 0 0 0 0 0 0 0\n  tun0: 5 0 0 0 0 0 0 0 5 0 0 0 0 0 0 0\n  eno2: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\ndocker0: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n`;

/** /proc + /sys fixture (shape of test/sysmon.test.mjs): Claude Code 100 with a hook shell 150 and a Bash shell 200. */
function fakeProc(root) {
  const proc = path.join(root, 'proc'), sys = path.join(root, 'sys');
  fs.mkdirSync(path.join(proc, 'net'), { recursive: true });
  fs.writeFileSync(path.join(proc, 'stat'), STAT_A);
  // RAM rows: meminfo categories, a zram swap + a swap file, huge pages, the memory slots (udev's
  // database under <root>/run/udev), CPU model / k10temp / cpufreq,
  // interfaces with sysfs link state and Wi-Fi signal
  fs.writeFileSync(path.join(proc, 'meminfo'), 'MemTotal: 48958272 kB\nMemFree: 11136868 kB\nMemAvailable: 33693116 kB\nBuffers: 120048 kB\nCached: 24861188 kB\nSwapTotal: 4195324 kB\nSwapFree: 10000 kB\nShmem: 3265596 kB\nSReclaimable: 1438868 kB\nSUnreclaim: 537084 kB\nKernelStack: 37404 kB\nPageTables: 136768 kB\nHugePages_Total: 16\nHugePages_Free: 4\nHugepagesize: 2048 kB\n');
  fs.writeFileSync(path.join(proc, 'swaps'), 'Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n/dev/zram0                              partition\t4194300\t\t4185280\t\t100\n/swap\\040file file 1024 44 -2\n');
  fs.mkdirSync(path.join(sys, 'block', 'zram0'), { recursive: true });
  fs.writeFileSync(path.join(sys, 'block', 'zram0', 'mm_stat'), '4171395072 1979971718 2010451968        0 2513215488    20593    27128   210703   454646\n');
  fs.writeFileSync(path.join(sys, 'block', 'zram0', 'comp_algorithm'), 'lzo-rle lzo lz4 lz4hc [zstd] deflate 842\n');
  fs.mkdirSync(path.join(root, 'run', 'udev', 'data'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'test', 'fixtures', 'udev-dmi.txt'), path.join(root, 'run', 'udev', 'data', '+dmi:id'));
  fs.writeFileSync(path.join(proc, 'cpuinfo'), 'processor\t: 0\nmodel name\t: AMD Ryzen 5 7500F 6-Core Processor\nprocessor\t: 1\nmodel name\t: AMD Ryzen 5 7500F 6-Core Processor\n');
  for (const [n, name, t] of [['hwmon0', 'nvme', '41850'], ['hwmon5', 'k10temp', '69375']]) {
    fs.mkdirSync(path.join(sys, 'class', 'hwmon', n), { recursive: true });
    fs.writeFileSync(path.join(sys, 'class', 'hwmon', n, 'name'), name + '\n'); fs.writeFileSync(path.join(sys, 'class', 'hwmon', n, 'temp1_input'), t + '\n');
  }
  for (const [c, f] of [['cpu0', '5037242'], ['cpu1', '3600000']]) {
    fs.mkdirSync(path.join(sys, 'devices', 'system', 'cpu', c, 'cpufreq'), { recursive: true });
    fs.writeFileSync(path.join(sys, 'devices', 'system', 'cpu', c, 'cpufreq', 'scaling_cur_freq'), f + '\n');
  }
  const ifs = { eth0: { device: true, operstate: 'up', speed: '1000' }, wlan0: { device: true, wireless: true, operstate: 'up', speed: '' }, tun0: { operstate: 'unknown', carrier: '1' }, eno2: { device: true, operstate: 'down' } };
  for (const [n, o] of Object.entries(ifs)) {
    const b = path.join(sys, 'class', 'net', n);
    fs.mkdirSync(b, { recursive: true });
    if (o.device) fs.mkdirSync(path.join(b, 'device'));
    if (o.wireless) fs.mkdirSync(path.join(b, 'wireless'));
    for (const k of ['operstate', 'carrier', 'speed']) if (o[k] != null) fs.writeFileSync(path.join(b, k), o[k] + '\n');
  }
  fs.writeFileSync(path.join(proc, 'net', 'wireless'), 'Inter-| sta-|   Quality        |   Discarded packets               | Missed | WE\n face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22\n wlan0: 0000   60.  -50.  -256        0      0      0      0      0        0\n');
  fs.writeFileSync(path.join(proc, 'loadavg'), '1.00 0.50 0.25 1/100 9\n');
  fs.writeFileSync(path.join(proc, 'uptime'), '1000.00 0.50\n');
  fs.writeFileSync(path.join(proc, 'net', 'dev'), NETDEV(0));
  // disks: an NVMe with partitions (root + a whole-disk mount elsewhere), a SATA disk never
  // written to, zram swap and a loop device (not disks); models / sizes in /sys/block
  fs.writeFileSync(path.join(proc, 'diskstats'), DISKSTATS(0));
  fs.writeFileSync(path.join(proc, 'mounts'), '/dev/nvme0n1p2 /home btrfs rw 0 0\n/dev/nvme0n1p2 / btrfs rw 0 0\n/dev/nvme0n1p1 /boot/efi vfat rw 0 0\n/dev/nvme1n1 /mnt/Big\\040Disk ext4 rw 0 0\nproc /proc proc rw 0 0\n');
  for (const [n, model, size] of [['nvme0n1', 'PNY CS2241 500GB SSD          ', '976773168'], ['nvme1n1', 'WDS100T3X0C-00SJG0', '1953525168'], ['sda', null, '1953525168']]) {
    fs.mkdirSync(path.join(sys, 'block', n, 'device'), { recursive: true });
    if (model) fs.writeFileSync(path.join(sys, 'block', n, 'device', 'model'), model + '\n');
    fs.writeFileSync(path.join(sys, 'block', n, 'size'), size + '\n');
  }
  const procs = [
    { pid: 100, ppid: 1, comm: 'claude', start: 10 },
    { pid: 150, ppid: 100, comm: 'sh', start: 9000 },
    { pid: 200, ppid: 100, comm: 'bash', cmdline: 'bash\0-c\0npm test', start: 10000 },
    { pid: 201, ppid: 200, comm: 'npm test', start: 10001 },
    { pid: 500, ppid: 1, comm: 'chromium', start: 50, rss: 236000 },
  ];
  for (const p of procs) {
    fs.mkdirSync(path.join(proc, String(p.pid)), { recursive: true });
    fs.writeFileSync(path.join(proc, String(p.pid), 'stat'), `${p.pid} (${p.comm}) S ${p.ppid} 1 1 0 -1 0 0 0 0 0 7 3 0 0 20 0 1 0 ${p.start} 0 ${p.rss || 0}`);
    fs.writeFileSync(path.join(proc, String(p.pid), 'cmdline'), p.cmdline || p.comm);
  }
  // an AMD card (nvtop view): sysfs + hwmon + pci.ids, chromium 500 with two fds on one DRM client
  // (+ a second client), and card1 without amdgpu files (no row)
  const dev = path.join(sys, 'class', 'drm', 'card0', 'device');
  fs.mkdirSync(path.join(dev, 'hwmon', 'hwmon3'), { recursive: true });
  fs.mkdirSync(path.join(sys, 'class', 'drm', 'card1', 'device'), { recursive: true });
  const files = {
    gpu_busy_percent: '42\n', mem_busy_percent: '8\n', mem_info_vram_used: '1858142208\n', mem_info_vram_total: '8539602944\n',
    mem_info_gtt_used: '316735488\n', mem_info_gtt_total: '25066635264\n', vcn_busy_percent: '3\n',
    pp_dpm_sclk: '0: 500Mhz \n1: 1955Mhz *\n2: 2740Mhz \n', pp_dpm_mclk: '0: 96Mhz \n1: 1258Mhz *\n',
    uevent: 'DRIVER=amdgpu\nPCI_ID=1002:7590\nPCI_SLOT_NAME=0000:03:00.0\n',
  };
  for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(dev, f), v);
  const hw = { temp1_input: '50000\n', temp1_label: 'edge\n', temp2_input: '53000\n', temp2_label: 'junction\n', power1_average: '45000000\n', power1_cap: '175000000\n', fan1_input: '900\n', fan1_max: '3600\n', pwm1: '64\n', pwm1_max: '255\n', freq1_input: '1951000000\n', freq1_label: 'sclk\n' };
  for (const [f, v] of Object.entries(hw)) fs.writeFileSync(path.join(dev, 'hwmon', 'hwmon3', f), v);
  fs.writeFileSync(path.join(sys, 'pci.ids'), '1002  Advanced Micro Devices, Inc. [AMD/ATI]\n\t7590  Navi 44 [Radeon RX 9050 / 9060 XT]\n');
  const fd = path.join(proc, '500', 'fd'), info = path.join(proc, '500', 'fdinfo');
  fs.mkdirSync(fd, { recursive: true }); fs.mkdirSync(info, { recursive: true });
  for (const [n, target] of [['5', '/dev/dri/renderD128'], ['6', '/dev/dri/renderD128'], ['12', '/dev/dri/card0'], ['3', '/tmp/x']]) fs.symlinkSync(target, path.join(fd, n));
  const client = (id, vram, ns) => `drm-driver:\tamdgpu\ndrm-client-id:\t${id}\ndrm-pdev:\t0000:03:00.0\ndrm-memory-vram:\t${vram} KiB\ndrm-memory-gtt: \t6152 KiB\ndrm-engine-gfx:\t${ns} ns\ndrm-engine-dec:\t0 ns\n`;
  fs.writeFileSync(path.join(info, '5'), client(20, 95168, 67098079526));
  fs.writeFileSync(path.join(info, '6'), client(20, 95168, 67098079526));
  fs.writeFileSync(path.join(info, '12'), client(24, 12, 1000));
  fs.writeFileSync(path.join(info, '3'), 'pos:\t0\n');
  return { proc, sys };
}

const L = (o) => JSON.stringify(o);
const SID_T = '7f6e5d4c-aaaa-4bbb-8ccc-000011112222';

/** A project with one recent transcript (+ a running plain sub-agent) for backfill / hookUsage / sync. */
function fakeProjects(root, withTranscript) {
  const projects = path.join(root, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  if (!withTranscript) return { projects, transcript: null };
  const proj = path.join(projects, '-home-u-demo');
  const sub = path.join(proj, SID_T, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const transcript = path.join(proj, `${SID_T}.jsonl`);
  const usage = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 90, output_tokens: 42 };
  fs.writeFileSync(transcript, [
    L({ type: 'user', cwd: '/home/u/demo-app', message: { role: 'user', content: 'go' } }),
    L({ type: 'assistant', gitBranch: 'feat/x', cwd: '/home/u/demo-app', message: { id: 'm1', model: 'claude-opus-5-5', usage, content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'Look around' } }] } }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), L({ description: 'Look around', agentType: 'Explore', toolUseId: 't1', finished: false }));
  fs.writeFileSync(path.join(sub, 'agent-abc.jsonl'), L({ type: 'assistant', message: { id: 'x', usage, content: [{ type: 'tool_use', id: 'g', name: 'Grep', input: { pattern: 'x' } }] } }) + '\n');
  return { projects, transcript };
}

const SID_W = '0a1b2c3d-wwww-4fff-8eee-000000000001';
const iso = (ms) => new Date(ms).toISOString();

/**
 * A session with a main transcript, plain sub-agents (one running, one finished with an end_turn
 * reply) and two workflow runs: wf_r1 (journal: w1 result, w2 / w3 started; w3's transcript ends
 * with a toolEndsTurn record) and wf_r2 (run file says completed). Record times are before `E`.
 */
function wfProjects(root, E) {
  const projects = path.join(root, 'projects');
  const proj = path.join(projects, '-home-u-wf');
  const ses = path.join(proj, SID_W);
  const sub = path.join(ses, 'subagents');
  const r1 = path.join(sub, 'workflows', 'wf_r1'), r2 = path.join(sub, 'workflows', 'wf_r2');
  for (const d of [r1, r2, path.join(ses, 'workflows')]) fs.mkdirSync(d, { recursive: true });
  const usage = (n) => ({ input_tokens: 5, cache_read_input_tokens: 2000 + n, cache_creation_input_tokens: 10, output_tokens: 20 + n });
  const transcript = path.join(proj, `${SID_W}.jsonl`);
  fs.writeFileSync(transcript, [
    L({ type: 'user', timestamp: iso(E - 60000), cwd: '/home/u/wf-app', message: { role: 'user', content: 'run the review workflow' } }),
    L({ type: 'assistant', timestamp: iso(E - 59000), gitBranch: 'feat/wf', cwd: '/home/u/wf-app', message: { id: 'wm1', model: 'claude-opus-5-5', usage: usage(1), content: [{ type: 'thinking', thinking: 'plan' }, { type: 'tool_use', id: 'tA', name: 'Agent', input: { description: 'Scan the repo', subagent_type: 'Explore' } }] } }),
    L({ type: 'assistant', timestamp: iso(E - 58000), cwd: '/home/u/wf-app', message: { id: 'wm2', model: 'claude-opus-5-5', usage: usage(2), content: [{ type: 'tool_use', id: 'tW', name: 'Workflow', input: { description: 'Review pipeline' } }] } }),
  ].join('\n') + '\n');
  const agent = (dir, aid, meta, lines) => {
    fs.writeFileSync(path.join(dir, `agent-${aid}.meta.json`), L(meta));
    fs.writeFileSync(path.join(dir, `agent-${aid}.jsonl`), lines.map(L).join('\n') + '\n');
  };
  const work = (id, t, tool, input) => ({ type: 'assistant', timestamp: iso(t), message: { id, usage: usage(3), content: [{ type: 'tool_use', id: `${id}-tu`, name: tool, input }] } });
  agent(sub, 'p1', { description: 'Scan the repo', agentType: 'Explore', toolUseId: 'tA' }, [work('p1a', E - 57000, 'Grep', { pattern: 'TODO' })]);
  agent(sub, 'p2', { description: 'Old helper', agentType: 'general-purpose', toolUseId: 'tOld' }, [work('p2a', E - 57500, 'Read', { file_path: '/x/a.ts' }), { type: 'assistant', timestamp: iso(E - 57400), message: { id: 'p2b', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }]);
  const wmeta = (d, phase) => ({ description: d, agentType: 'workflow-subagent', workflowPhase: phase });
  agent(r1, 'w1', wmeta('Review auth', 'Review'), [work('w1a', E - 50000, 'Read', { file_path: '/src/auth.ts' })]);
  agent(r1, 'w2', wmeta('Review billing', 'Review'), [work('w2a', E - 49000, 'Grep', { pattern: 'charge' })]);
  agent(r1, 'w3', wmeta('Review search', 'Review'), [work('w3a', E - 48000, 'Read', { file_path: '/src/q.ts' }), { type: 'user', timestamp: iso(E - 47000), toolEndsTurn: true, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w3a-tu', content: 'ok' }] } }]);
  agent(r1, 'w7', wmeta('Write the report', 'Report phase with a long name over 24'), [work('w7a', E - 46000, 'Edit', { file_path: '/docs/r.md', old_string: 'a', new_string: 'b\nc' })]);
  fs.writeFileSync(path.join(r1, 'journal.jsonl'), ['w1', 'w2', 'w3', 'w7'].map((a) => L({ type: 'started', agentId: a, label: `label ${a}`, phase: 'Review' })).join('\n') + '\n' + L({ type: 'result', agentId: 'w1' }) + '\n');
  agent(r2, 'w4', wmeta('Build docs', 'Build'), [work('w4a', E - 45000, 'Bash', { command: 'npm run build' })]);
  fs.writeFileSync(path.join(r2, 'journal.jsonl'), L({ type: 'started', agentId: 'w4', label: 'Build docs', phase: 'Build' }) + '\n');
  fs.writeFileSync(path.join(ses, 'workflows', 'wf_r2.json'), L({ status: 'completed' }));
  return { projects, transcript, wf: { proj, ses, sub, r1, usage, work, agent, wmeta } };
}

/** Changes to the workflow fixture while a scenario runs (applied once, before both servers step). */
const wfFs = {
  w2Result: (c) => fs.appendFileSync(path.join(c.wf.r1, 'journal.jsonl'), L({ type: 'result', agentId: 'w2' }) + '\n'),
  p1Ends: (c) => fs.appendFileSync(path.join(c.wf.sub, 'agent-p1.jsonl'), L({ type: 'assistant', timestamp: iso(c.epoch + 1000), message: { id: 'p1z', stop_reason: 'end_turn', content: [{ type: 'text', text: 'found it' }] } }) + '\n'),
  newRun: (c) => {
    const r3 = path.join(c.wf.sub, 'workflows', 'wf_r3');
    fs.mkdirSync(r3, { recursive: true });
    c.wf.agent(r3, 'w5', c.wf.wmeta('Fix lint', 'Fix'), [c.wf.work('w5a', c.epoch + 2000, 'Edit', { file_path: '/src/l.ts', old_string: 'x', new_string: 'y' })]);
    c.wf.agent(r3, 'w6', c.wf.wmeta('Fix types', 'Fix'), [c.wf.work('w6a', c.epoch + 2100, 'Bash', { command: 'npx tsc --noEmit' })]);
    fs.writeFileSync(path.join(r3, 'journal.jsonl'), ['w5', 'w6'].map((a) => L({ type: 'started', agentId: a, label: a, phase: 'Fix' })).join('\n') + '\n');
    fs.mkdirSync(path.join(c.wf.ses, 'workflows', 'scripts'));
    fs.writeFileSync(path.join(c.wf.ses, 'workflows', 'scripts', 'fix-checks-wf_r3.js'), // names the run and its steps
      "export const meta = {\n  name: 'fix-checks',\n  phases: [{ title: 'Find', detail: 'x' }, { title: 'Fix' }, { title: 'Verify' }],\n}\nphase('Find')\n");
  },
  w5Works: (c) => fs.appendFileSync(path.join(c.wf.sub, 'workflows', 'wf_r3', 'agent-w5.jsonl'), [
    L({ type: 'user', timestamp: iso(c.epoch + 3000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w5a-tu', content: 'ok' }] } }),
    L(c.wf.work('w5b', c.epoch + 3100, 'Grep', { pattern: 'any' })),
  ].join('\n') + '\n'),
  mainWorks: (c) => fs.appendFileSync(c.transcript, [
    L({ type: 'user', timestamp: iso(c.epoch + 4000), cwd: '/home/u/wf-app', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tW', content: 'started' }] } }),
    L({ type: 'assistant', timestamp: iso(c.epoch + 4100), gitBranch: 'feat/wf', cwd: '/home/u/wf-app', message: { id: 'wm3', model: 'claude-opus-5-5', usage: c.wf.usage(9), content: [{ type: 'tool_use', id: 'tB', name: 'Bash', input: { command: 'git push --token=secret123 origin' } }] } }),
    L({ type: 'system', timestamp: iso(c.epoch + 4200), subtype: 'compact_boundary' }),
  ].join('\n') + '\n'),
  r3Done: (c) => fs.writeFileSync(path.join(c.wf.ses, 'workflows', 'wf_r3.json'), L({ status: 'Completed' })),
  // wf_r3 goes on under the same id: the run file stays, a new agent works later than the file
  r3Resumed: (c) => {
    const r3 = path.join(c.wf.sub, 'workflows', 'wf_r3');
    c.wf.agent(r3, 'w8', c.wf.wmeta('Fix tests', 'Fix'), [c.wf.work('w8a', c.epoch + 5000, 'Bash', { command: 'npm test' })]);
    const later = fs.statSync(path.join(c.wf.ses, 'workflows', 'wf_r3.json')).mtimeMs / 1000 + 60;
    fs.utimesSync(path.join(r3, 'agent-w8.jsonl'), later, later);
  },
};

// ---------------------------------------------------------------------------------------------
// world fixture (scenarios 16-21): git checkouts (repo / submodule / linked worktree / detached
// HEAD / plain dir) made with the git CLI, and three sessions in three projects with names,
// cross-session traffic and thought-log material (secrets, long and non-ASCII text, peers)

const SID_A = 'a1a1a1a1-0000-4000-8000-00000000000a';
const SID_B = 'b2b2b2b2-0000-4000-8000-00000000000b';
const SID_C = 'c3c3c3c3-0000-4000-8000-00000000000c';

function git(cwd, ...args) {
  const cfg = ['user.name=parity', 'user.email=parity@example.invalid', 'commit.gpgsign=false', 'init.defaultBranch=main', 'protocol.file.allow=always', 'core.hooksPath=/dev/null', 'advice.detachedHead=false'];
  const r = spawnSync('git', [...cfg.flatMap((c) => ['-c', c]), ...args], {
    cwd, encoding: 'utf8',
    env: { ...process.env, HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.error || '').toString().trim()}`);
  return r.stdout.trim();
}

function gitCheckouts(root) {
  const g = path.join(root, 'git');
  const P = { repoA: path.join(g, 'alpha-app'), libB: path.join(g, 'lib-b'), wtA: path.join(g, 'alpha-wt'), repoC: path.join(g, 'gamma'), nogit: path.join(g, 'plain') };
  for (const d of [P.repoA, P.libB, P.repoC, P.nogit]) fs.mkdirSync(d, { recursive: true });
  for (const r of [P.libB, P.repoA, P.repoC]) {
    git(r, 'init', '-q');
    fs.writeFileSync(path.join(r, 'README.md'), 'x\n');
    git(r, 'add', '.');
    git(r, 'commit', '-qm', 'init');
  }
  git(P.repoA, 'submodule', 'add', '-q', P.libB, 'lib/b');
  git(P.repoA, 'commit', '-qm', 'submodule');
  git(P.repoA, 'worktree', 'add', '-q', '-b', 'feat/wt', P.wtA);
  git(P.repoC, 'checkout', '-q', '--detach');
  fs.writeFileSync(path.join(P.nogit, 'f.txt'), 'x\n');
  P.sub = path.join(P.repoA, 'lib', 'b');
  return P;
}

/** Deterministic long text: words, Thai, emoji (surrogate pairs) and secrets mixed in. */
function longText(n, seed) {
  const words = ['alpha', 'ข้อมูล', '🙂', 'token=abc123def456ghi789', 'beta', 'การทดสอบ', '👩‍💻', 'sk-ant-api03-ZZZZZZZZZZ', 'gamma\n', 'HKDF_SALT=s3cr3tvalue'];
  let s = '', i = seed;
  while (s.length < n) { s += words[i % words.length] + ' '; i = (i * 7 + 3) % 101; }
  // whole code points only: a lone surrogate in the file is a known difference (Rust reads it as U+FFFD)
  return /[\ud800-\udbff]$/.test(s.slice(0, n)) ? s.slice(0, n - 1) : s.slice(0, n);
}

function worldProjects(root, E) {
  const P = gitCheckouts(root);
  const projects = path.join(root, 'projects');
  const dirA = path.join(projects, '-home-u-alpha'), dirB = path.join(projects, '-home-u-beta'), dirC = path.join(projects, '-home-u-gamma-app');
  for (const d of [dirA, dirB, dirC]) fs.mkdirSync(d, { recursive: true });
  const usage = { input_tokens: 4, cache_read_input_tokens: 3000, cache_creation_input_tokens: 20, output_tokens: 12 };
  let n = 0;
  const t = () => iso(E - 600000 + (n++) * 1000);
  const asst = (content, extra = {}) => ({ type: 'assistant', timestamp: t(), cwd: P.repoA, gitBranch: 'main', ...extra, message: { id: `am${n}`, model: 'claude-opus-5-5', usage, content } });
  const user = (content, extra = {}) => ({ type: 'user', timestamp: t(), cwd: P.repoA, uuid: `ua-${n}`, ...extra, message: { role: 'user', content } });
  const recsA = [
    { type: 'agent-name', agentName: 'Alpha' },
    user('please fix the login bug: ใช้ token=abcd1234efgh5678 ด้วย และ password: hunter2hunter2'),
    user('<channel source="plugin:telegram:telegram" chat_id="1">hello from the phone 👋 AKIAABCDEFGHIJKLMNOP</channel>'),
    asst([{ type: 'thinking', thinking: 'I should check auth first. DB_PASS=correcthorse and Bearer abcdefghijklmnop123456' }, { type: 'text', text: 'Looking at it. key sk-ant-api03-AAAAAAAAAAAAAAAAAAAA' }, { type: 'tool_use', id: 'tb1', name: 'Bash', input: { command: 'curl -u admin:pa55word -H "Authorization: Bearer abcdefghijklmnop123456" https://user:pw@example.com/x --token=zzz', description: 'call the api' } }]),
    user([{ type: 'tool_result', tool_use_id: 'tb1', is_error: true, content: '<system-reminder>hidden reminder</system-reminder>failed: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' }]),
    asst([{ type: 'redacted_thinking', data: 'xx' }, { type: 'thinking', thinking: '' }, { type: 'tool_use', id: 'tr1', name: 'Read', input: { file_path: path.join(P.sub, 'README.md') } }]),
    user([{ type: 'tool_result', tool_use_id: 'tr1', content: 'x' }]),
    user('<command-name>/clear</command-name>', { isMeta: true }),
    user('<task-notification>agent done</task-notification>', { origin: { kind: 'task-notification' } }),
    user('<agent-message from="Beta Team">done with it</agent-message>', { origin: { kind: 'peer', from: SID_B, name: 'Beta Team', handback: true } }),
    user('ignored raw', { origin: { kind: 'peer', from: 'helper-x', name: 'helper', body: 'hi there <agent-message from="x">quoted</agent-message> secret=abc' } }),
    user('ignored raw 2', { origin: { kind: 'peer', name: 'reporter', handback: true, handbackReportText: 'report text with sk-live-abcdefgh12345678' } }),
    user(`<cross-session-message session="${SID_C}" from="gamma">hello from gamma</cross-session-message>`),
    user(`quoting <cross-session-message session="${SID_C}"> is not a message`),
    asst([{ type: 'tool_use', id: 'ts1', name: 'SendMessage', input: { to: 'Beta Team', message: 'please review' } }, { type: 'tool_use', id: 'ts2', name: 'SendMessage', input: { recipient: SID_B.slice(0, 8), message: 'x' } }, { type: 'tool_use', id: 'ts3', name: 'SendMessage', input: { to: 'main', message: 'x' } }]),
    asst([{ type: 'text', text: longText(70000, 1) }]),
    asst([{ type: 'text', text: 'x'.repeat(1998) + '🙂🙂 tail' }, { type: 'text', text: '   ' }]),
    ...Array.from({ length: 45 }, (_, i) => asst([{ type: 'text', text: longText(1900, i + 2) }])),
    { ...asst([{ type: 'text', text: 'a sidechain line' }]), isSidechain: true },
    asst([{ type: 'tool_use', id: 'te1', name: 'Edit', input: { file_path: path.join(P.wtA, 'src.ts'), old_string: 'a', new_string: 'b' } }]),
  ];
  const fileA = path.join(dirA, `${SID_A}.jsonl`);
  const offA = [];
  let pos = 0;
  const textA = recsA.map((r) => { const l = L(r) + '\n'; offA.push(pos); pos += Buffer.byteLength(l); return l; }).join('');
  fs.writeFileSync(fileA, textA);
  // sub-agent + workflow agent of A
  const subA = path.join(dirA, SID_A, 'subagents'), wfA = path.join(subA, 'workflows', 'wf_x');
  fs.mkdirSync(wfA, { recursive: true });
  fs.writeFileSync(path.join(subA, 'agent-sub00001.meta.json'), L({ description: 'Helper', agentType: 'general-purpose', toolUseId: 'tsub' }));
  fs.writeFileSync(path.join(subA, 'agent-sub00001.jsonl'), [
    user('the task prompt with token=abcdefabcdef123'),
    asst([{ type: 'thinking', thinking: 'sub thinks' }, { type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'TODO', path: P.repoA } }]),
    user([{ type: 'tool_result', tool_use_id: 'g1', content: 'ok' }]),
    asst([{ type: 'tool_use', id: 'sm1', name: 'SendMessage', input: { to: SID_B, message: 'hi B' } }]),
  ].map(L).join('\n') + '\n');
  fs.writeFileSync(path.join(wfA, 'agent-wfa0001.meta.json'), L({ description: 'Review', agentType: 'workflow-subagent', workflowPhase: 'Review' }));
  fs.writeFileSync(path.join(wfA, 'agent-wfa0001.jsonl'), L(asst([{ type: 'text', text: 'workflow agent says hi' }])) + '\n');
  fs.writeFileSync(path.join(wfA, 'journal.jsonl'), L({ type: 'started', agentId: 'wfa0001', label: 'Review', phase: 'Review' }) + '\n');
  // B (custom title) and C (no names: the country comes from the project folder)
  const fileB = path.join(dirB, `${SID_B}.jsonl`), fileC = path.join(dirC, `${SID_C}.jsonl`);
  fs.writeFileSync(fileB, [
    { type: 'custom-title', customTitle: 'Beta Team' },
    { ...user('beta work'), cwd: '/home/u/beta' },
    { ...asst([{ type: 'text', text: 'ok' }]), cwd: '/home/u/beta' },
  ].map(L).join('\n') + '\n');
  fs.writeFileSync(fileC, [{ ...user('gamma work'), cwd: '/home/u/gamma-app' }, { ...asst([{ type: 'text', text: 'ok' }]), cwd: '/home/u/gamma-app' }].map(L).join('\n') + '\n');
  return { projects, transcript: fileA, git: P, files: { A: fileA, B: fileB, C: fileC }, offA, endA: pos, mk: { user, asst } };
}

const append = (file, recs) => fs.appendFileSync(file, recs.map((r) => (typeof r === 'string' ? r : L(r) + '\n')).join(''));
const worldFs = {
  aSends: (c) => append(c.files.A, [
    c.mk.asst([{ type: 'tool_use', id: 'x-ts1', name: 'SendMessage', input: { to: 'Beta Team', message: 'review please' } }]),
    c.mk.asst([{ type: 'tool_use', id: 'x-ts2', name: 'SendMessage', input: { recipient: SID_B.slice(0, 8), message: 'x' } }]),
    c.mk.asst([{ type: 'tool_use', id: 'x-ts3', name: 'SendMessage', input: { to: 'main', message: 'x' } }, { type: 'tool_use', id: 'x-ts4', name: 'SendMessage', input: { to: 'nobody-known', message: 'x' } }]),
    c.mk.asst([{ type: 'tool_use', id: 'x-tr2', name: 'Read', input: { file_path: path.join(c.git.sub, 'README.md') } }]),
  ]),
  bReceives: (c) => append(c.files.B, [
    c.mk.user('<agent-message>done</agent-message>', { uuid: 'ub-peer-1', origin: { kind: 'peer', from: SID_A, handback: true } }),
    c.mk.user(`<cross-session-message session="${SID_C}" from="gamma" name="x">hi</cross-session-message>`, { uuid: 'ub-xs-1' }),
    { ...c.mk.user(`<cross-session-message session="${SID_A}">side</cross-session-message>`, { uuid: 'ub-side' }), isSidechain: true },
    c.mk.user('a task note', { uuid: 'ub-tn', origin: { kind: 'task-notification', from: SID_A } }),
    c.mk.user('from a custom origin', { uuid: 'ub-custom', origin: { kind: 'relay', from: 'Alpha' } }),
  ]),
  bAgain: (c) => append(c.files.B, [c.mk.user('<agent-message>done</agent-message>', { uuid: 'ub-peer-1', origin: { kind: 'peer', from: SID_A, handback: true } })]),
  cNamed: (c) => append(c.files.C, [{ type: 'agent-name', agentName: 'Cinder' }]),
  aToCinder: (c) => append(c.files.A, [c.mk.asst([{ type: 'tool_use', id: 'x-ts5', name: 'SendMessage', input: { to: 'cinder', message: 'x' } }])]),
  aPartial: (c) => append(c.files.A, ['{"type":"assistant","timestamp":"' + iso(c.epoch) + '","message":{"id":"late","content":[{"type":"text","text":"late api_key=']),
  aComplete: (c) => append(c.files.A, ['qwertyuiop1234567890 done"}]}}\n', c.mk.asst([{ type: 'thinking', thinking: 'new thought, secret: s3cr3t-value-123' }])]),
  aStarts: (c) => append(c.files.A, [{ ...c.mk.user([{ type: 'tool_result', tool_use_id: 'x-start', content: '' }]), toolUseResult: { stdout: ['first', SID_C, SID_B, SID_A].map((sid, i) => (i ? `{"id":"cli:agent:${sid === SID_B ? 'prompt' : 'start'}","result":{"agent":{"agent_session":{"kind":"id","value":"${sid}"}${sid === SID_C ? ',"name":"tide-reader"' : ''},"terminal_id":"t${i}"}},"type":"agent_started"}}` : sid)).join('\n') } }]),
  headSwitch: (c) => fs.writeFileSync(path.join(c.git.repoA, '.git', 'HEAD'), 'ref: refs/heads/feat/switched\n'),
};

/** worldProjects, and calls with their answers at the end of session C: { line, id } of each in ctx.calls. */
function worldCalls(root, E) {
  const c = worldProjects(root, E), calls = {};
  const call = (id, name, input) => { calls[id] = `?line=${fs.statSync(c.files.C).size}&id=${id}`; append(c.files.C, [c.mk.asst([{ type: 'tool_use', id, name, input }])]); };
  const answer = (id, content, more = {}) => append(c.files.C, [c.mk.user([{ type: 'tool_result', tool_use_id: id, content, ...more }])]);
  call('k-bash', 'Bash', { command: 'cd ~/code &&\n  DB_PASS=correcthorse npm test', description: 'Run the tests', timeout: 60000, run_in_background: false });
  call('k-edit', 'Edit', { file_path: '/home/u/gamma-app/src/a-rather-long-folder-name/and-another-one/main.ts', old_string: '  one\n    two  \n', new_string: '' });
  answer('k-edit', [{ type: 'text', text: 'done <system-reminder>hidden</system-reminder>' }, { type: 'image', source: {} }, { text: 'untyped' }]);
  answer('k-bash', '\u001b[31mred\u001b[0m\n{"password": "hunter2 and more", "note": "{\\"api_key\\":\\"hunter3\\"}", "open": "yes"}\n', { is_error: true });
  call('k-mcp', 'mcp__chat__send', { password: 'hunter4', to: { name: 'Ann', token: 'hunter5', tags: ['a', 2, null, 1.5, [], {}], deep: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } } }, list: [{ a: 1, b: 'x\ny' }, 'z'] });
  answer('k-mcp', 'line of words 12\n'.repeat(1500));
  call('k-write', 'Write', { file_path: 'notes.md', content: 'some words here\n'.repeat(6000), ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['f' + i, i])) });
  answer('k-write', 'x'.repeat(70000));
  call('k-open', 'Read', { file_path: 'a.md' });
  append(c.files.C, ['{"half": "k-open']);
  return { ...c, calls };
}

const thoughts = (sid, aid, q = '', extra = {}) => ({ path: `/api/agent/${sid}/${aid}/thoughts${q}`, ...extra });
const lanIp = () => {
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) return n.address;
  return null;
};

// ---------------------------------------------------------------------------------------------
// processes

async function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

const usedPorts = new Set();
async function freePort() {
  for (let p = PORTS[0]; p <= PORTS[1]; p++) {
    if (usedPorts.has(p)) continue;
    if (await portFree(p)) { usedPorts.add(p); return p; }
  }
  throw new Error('no free port in 6860-6899');
}

const children = new Set();
function killAll() {
  for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } }
}
process.on('exit', killAll);
process.on('SIGINT', () => { killAll(); process.exit(130); });

/** Start one server; resolves once it answers GET /api/state. */
async function startServer(kind, { port, projects, proc, sys, sounds, epoch, extra = [] }) {
  const common = ['--port', String(port), '--projects-root', projects, '--proc-root', proc, '--sys-root', sys, '--sounds', sounds, ...extra];
  const env = { ...process.env, AGENT_LAB_TEST_EPOCH: String(epoch), AGENT_LAB_PORT: '' };
  const child = kind === 'rust'
    ? spawn(RUST_BIN, ['--test-clock', '--root', ROOT, ...common], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(process.execPath, ['--import', path.join(ROOT, 'parity', 'fake-clock.mjs'), path.join(ROOT, 'parity', 'node-server.mjs'), ...common], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  const srv = { kind, port, child, out: '', err: '', waiters: [], exited: null };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    srv.out += d;
    let i;
    while ((i = srv.out.indexOf('\n')) >= 0) {
      const line = srv.out.slice(0, i);
      srv.out = srv.out.slice(i + 1);
      const m = /^clock (\S+)$/.exec(line);
      if (m && srv.waiters.length) srv.waiters.shift()(Number(m[1]));
    }
  });
  child.stderr.on('data', (d) => { srv.err += d; });
  child.on('exit', (c, sig) => { srv.exited = sig || c; children.delete(child); for (const w of srv.waiters.splice(0)) w(NaN); });
  const t0 = Date.now();
  for (;;) {
    if (srv.exited !== null) throw new Error(`${kind} server exited (${srv.exited}): ${srv.err.trim().slice(0, 500)}`);
    try { const r = await request(port, { path: '/api/state' }); if (r.status === 200 || r.status === 401) break; } catch { /* not yet */ }
    if (Date.now() - t0 > 15000) throw new Error(`${kind} server did not come up on ${port}: ${srv.err.trim().slice(0, 500)}`);
    await sleep(50);
  }
  return srv;
}

function advance(srv, ms) {
  return new Promise((resolve) => {
    srv.waiters.push(resolve);
    srv.child.stdin.write(`advance ${ms}\n`);
  });
}

async function stopServer(srv) {
  if (srv.exited !== null) return;
  const done = new Promise((r) => srv.child.once('exit', r));
  srv.child.kill('SIGTERM');
  const t = setTimeout(() => { try { srv.child.kill('SIGKILL'); } catch { /* gone */ } }, 3000);
  await done;
  clearTimeout(t);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// HTTP / SSE

/** One request with full control (Host, raw path, body). A closed socket is a result, not an error. */
function request(port, { method = 'GET', path: p = '/', headers = {}, body = null, addr = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: addr, port, method, path: p, headers: { Connection: 'close', ...headers }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', () => resolve({ closed: true }));
    });
    req.on('error', (e) => (e.code === 'ECONNREFUSED' ? reject(e) : resolve({ closed: true })));
    if (body !== null) req.write(body);
    req.end();
  });
}

/** What a step records about a response: status, the headers a browser relies on, body text or hash. */
function summarizeResponse(r) {
  if (r.closed) return { closed: true };
  const ct = r.headers['content-type'] || null;
  const text = /json|text|javascript/.test(ct || '') || !ct;
  return {
    status: r.status,
    contentType: ct,
    cacheControl: r.headers['cache-control'] || null,
    body: text && r.body.length < 2048 ? r.body.toString('utf8') : `sha1:${crypto.createHash('sha1').update(r.body).digest('hex')} (${r.body.length} B)`,
    // JSON bodies of any size also go in parsed, so a diff points at the field (the text / sha1 above keeps bytes and key order)
    ...(/json/.test(ct || '') && r.body.length >= 2048 ? { json: parseOr(r.body) } : {}),
    ...(r.headers['x-content-type-options'] ? { nosniff: r.headers['x-content-type-options'] } : {}),
  };
}

function parseOr(buf) {
  try { return JSON.parse(buf.toString('utf8')); } catch { return '<unparsable>'; }
}

function openStream(port, frames, tag) {
  const req = http.request({ host: '127.0.0.1', port, path: '/stream', headers: { Host: `localhost:${port}`, Connection: 'keep-alive', Accept: 'text/event-stream' }, agent: false });
  let buf = '';
  const st = { req, headers: null, ended: false };
  req.on('response', (res) => {
    st.headers = { status: res.statusCode, contentType: res.headers['content-type'], cacheControl: res.headers['cache-control'], connection: res.statusCode === 200 ? res.headers.connection : '(not a stream)', accel: res.headers['x-accel-buffering'] };
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = 'message', data = null;
        const lines = block.split('\n');
        if (lines.every((l) => l.startsWith(':'))) continue; // `: hb`
        if (lines.every((l) => l.startsWith('retry:'))) { frames.push({ step: tag.step, event: 'retry', data: lines[0].slice(6).trim() }); continue; }
        for (const l of lines) {
          if (l.startsWith('event: ')) event = l.slice(7);
          else if (l.startsWith('data: ')) data = l.slice(6);
        }
        let parsed;
        try { parsed = JSON.parse(data); } catch { parsed = { unparsable: data }; }
        frames.push({ step: tag.step, event, data: parsed });
      }
    });
    res.on('end', () => { st.ended = true; });
  });
  req.on('error', () => { st.ended = true; });
  req.end();
  return st;
}

// ---------------------------------------------------------------------------------------------
// normalising and diffing

function normBoot(x) {
  if (x && typeof x === 'object' && typeof x.boot === 'string') {
    if (!/^[0-9a-f]{12}$/.test(x.boot)) return { ...x, boot: `<bad boot ${x.boot}>` };
    return { ...x, boot: '<boot>' };
  }
  return x;
}

function sortKeys(x) {
  if (Array.isArray(x)) return x.map(sortKeys);
  if (x && typeof x === 'object') {
    const o = {};
    for (const k of Object.keys(x).sort()) o[k] = sortKeys(x[k]);
    return o;
  }
  return x;
}

/** Exact Object.keys order of the user-keyed records (sessions, agents, spawns, tools) and of each record. */
function keyOrders(hello) {
  const st = hello && hello.state;
  if (!st || !st.sessions) return null;
  const out = { sessions: Object.keys(st.sessions) };
  for (const [sid, s] of Object.entries(st.sessions)) {
    out[`session ${sid} fields`] = Object.keys(s);
    out[`session ${sid} agents`] = Object.keys(s.agents || {});
    out[`session ${sid} spawns`] = Object.keys(s.spawns || {});
    for (const [aid, a] of Object.entries(s.agents || {})) {
      out[`agent ${sid}/${aid} fields`] = Object.keys(a);
      out[`agent ${sid}/${aid} tools`] = Object.keys(a.tools || {});
    }
  }
  out.feedFields = (st.feed || []).map((f) => Object.keys(f).join(','));
  out.hello = Object.keys(hello);
  return out;
}

/** First difference between two JSON-able values: a path and both sides, or null. */
function firstDiff(a, b, p = '$') {
  if (a === b) return null;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object' || Array.isArray(a) !== Array.isArray(b)) {
    if (Number.isNaN(a) && Number.isNaN(b)) return null;
    return { path: p, node: a, rust: b };
  }
  if (Array.isArray(a)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length || i >= b.length) return { path: `${p}[${i}]`, node: i < a.length ? a[i] : '<missing>', rust: i < b.length ? b[i] : '<missing>' };
      const d = firstDiff(a[i], b[i], `${p}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  for (const k of [...new Set([...ka, ...kb])]) {
    if (!(k in a) || !(k in b)) return { path: `${p}.${k}`, node: k in a ? a[k] : '<missing>', rust: k in b ? b[k] : '<missing>' };
    const d = firstDiff(a[k], b[k], `${p}.${k}`);
    if (d) return d;
  }
  return null;
}

function compare(A, B) {
  // steps: HTTP results + /api/state (sorted keys) + key orders
  for (let i = 0; i < Math.max(A.steps.length, B.steps.length); i++) {
    const sa = A.steps[i], sb = B.steps[i];
    if (!sa || !sb) return { where: `step ${i}`, path: '$', node: sa ? sa.name : '<missing>', rust: sb ? sb.name : '<missing>' };
    let d = firstDiff(sa.results, sb.results);
    if (d) return { where: `step ${i} (${sa.name}) HTTP`, ...d };
    d = firstDiff(sortKeys(sa.state), sortKeys(sb.state));
    if (d) return { where: `step ${i} (${sa.name}) /api/state`, ...d };
    d = firstDiff(keyOrders(sa.state), keyOrders(sb.state));
    if (d) return { where: `step ${i} (${sa.name}) /api/state key order`, ...d };
  }
  const fa = A.frames.map((f) => [f.event, sortKeys(f.data)]), fb = B.frames.map((f) => [f.event, sortKeys(f.data)]);
  const d = firstDiff(fa, fb);
  if (d) {
    const m = /^\$\[(\d+)\]/.exec(d.path);
    const fr = m ? (A.frames[Number(m[1])] || B.frames[Number(m[1])]) : null;
    return { where: `SSE frames${fr ? ` (frame ${m[1]}, step ${fr.step}, ${fr.event})` : ''}`, ...d };
  }
  for (let i = 0; i < Math.min(A.frames.length, B.frames.length); i++) {
    if (A.frames[i].event === 'snapshot') {
      const k = firstDiff(keyOrders(A.frames[i].data), keyOrders(B.frames[i].data));
      if (k) return { where: `SSE snapshot frame ${i} key order`, ...k };
    }
  }
  const h = firstDiff(A.streamHeaders, B.streamHeaders);
  if (h) return { where: 'GET /stream headers', ...h };
  return null;
}

// ---------------------------------------------------------------------------------------------
// scenarios (one fresh pair of servers each)

const json = (o) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
const hook = (events, extra = {}) => ({ path: '/hook', ...json({ events, ...extra }) });
const ev = (epoch, o) => ({ ts: epoch + (o.dt || 0), sid: 'S1', aid: 'main', ...o, dt: undefined });

const SCENARIOS = [
  {
    id: 1, name: 'boot: snapshot, /api/state, heartbeat and sys frames over time',
    steps: (E) => [
      { name: 'idle 1 s', advance: 1000 },
      { name: 'GPU: chromium\'s gfx time grows 1 s (fdinfo, nvtop list)', fs: (c) => { for (const n of ['5', '6']) fs.writeFileSync(path.join(c.proc, '500', 'fdinfo', n), fs.readFileSync(path.join(c.proc, '500', 'fdinfo', n), 'utf8').replace('67098079526 ns', '68098079526 ns')); }, advance: 3000 },
      { name: 'disks: 3 MB read from nvme1n1, first writes to sda (per-disk rates, IOPS)', fs: (c) => fs.writeFileSync(path.join(c.proc, 'diskstats'), DISKSTATS(3)), advance: 2000 },
      { name: 'net: 4 KB in on eth0, 4 KB out on wlan0 (per-interface rates)', fs: (c) => fs.writeFileSync(path.join(c.proc, 'net', 'dev'), NETDEV(4)), advance: 2000 },
      { name: 'idle 15 s (heartbeat + sweep + sync)', advance: 15000 },
      { name: 'GET /api/state again', http: [{ path: '/api/state' }] },
    ],
  },
  {
    id: 2, name: 'hook posts: one head through a turn (+ ppid → Claude Code pid)',
    steps: (E) => [
      { name: 'session + prompt', http: [hook([ev(E, { type: 'session', cwd: 'demo-app' }), ev(E, { type: 'prompt', source: 'telegram', dt: 100 })], { ppid: 150 })] },
      { name: 'tool_start Read', http: [hook([ev(E, { type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'README.md', dt: 200 })], { ppid: 150 })], advance: 1000 },
      { name: 'tool_end + Bash push with a secret', http: [hook([ev(E, { type: 'tool_end', tool: 'Read', station: 'microscope', ok: true, dt: 1200 }), ev(E, { type: 'tool_start', tool: 'Bash', station: 'rocket', summary: 'git push --token=abcdef123456', dt: 1300, lines: { add: 3.6, del: -1 } })])], advance: 1000 },
      { name: 'wait + failed end + stop', http: [hook([ev(E, { type: 'wait', tool: 'Bash', summary: 'Permission: Bash', dt: 2000 }), ev(E, { type: 'tool_end', tool: 'Bash', station: 'rocket', ok: false, dt: 2100 }), ev(E, { type: 'stop', dt: 2200 })])], advance: 2000 },
      { name: 'usage tokens + compact + session_end', http: [hook([ev(E, { type: 'usage', tokens: { ctx: 1234.6, out: 7, outDelta: 3 }, model: 'claude-opus-5-5', branch: 'main', dt: 3000 }), ev(E, { type: 'compact', summary: 'auto', dt: 3100 }), ev(E, { type: 'session_end', dt: 3200 })])] },
    ],
  },
  {
    id: 3, name: 'sub-agents: spawn labels, talk, handback, stop',
    steps: (E) => [
      { name: 'Agent calls', http: [hook([ev(E, { type: 'tool_start', tool: 'Agent', station: 'summon', summary: 'Map the API', spawnLabel: 'Map the API', spawnType: 'Explore', toolUseId: 'tu1' }), ev(E, { type: 'tool_start', tool: 'Agent', station: 'summon', summary: 'Write tests', spawnLabel: 'Write tests', toolUseId: 'tu2', dt: 10 })])] },
      { name: 'agents start (by parentToolUseId and by queue)', http: [hook([ev(E, { aid: 'a2', type: 'agent_start', parentToolUseId: 'tu2', dt: 20 }), ev(E, { aid: 'a1', type: 'agent_start', agentType: 'Explore', dt: 30 }), ev(E, { aid: '7', type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'x.ts', dt: 40 })])], advance: 500 },
      { name: 'talk', http: [hook([ev(E, { type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'Write tests', talkKind: 'task', dt: 600 }), ev(E, { aid: 'a2', type: 'tool_start', tool: 'SubagentHandback', station: 'talk', talkTo: 'main', talkKind: 'report', dt: 700 })])] },
      { name: 'agent stop + late event', http: [hook([ev(E, { aid: 'a1', type: 'agent_stop', dt: 800 }), ev(E, { aid: 'a1', type: 'tool_start', tool: 'Read', dt: 900 })])], advance: 10000 },
    ],
  },
  {
    id: 4, name: 'status line posts',
    steps: () => [
      { name: 'full statusline JSON', http: [{ path: '/statusline', ...json({ session_id: 'sess-1', cwd: '/home/u/work/secret-client/app', model: { display_name: 'Opus 5.5' }, effort: { level: 'high' }, context_window: { used_percentage: 37.4, total_input_tokens: 70000, total_output_tokens: 4800, context_window_size: 200000 }, rate_limits: { five_hour: { used_percentage: 42, resets_at: 2000000000 } }, cost: { total_cost_usd: 1.234, total_duration_ms: 3900000, total_lines_added: 120, total_lines_removed: 30 } }) }] },
      { name: 'statusline JSON with agent_lab (statusline-tee): ultracode, permission mode, workflow size', http: [{ path: '/statusline', ...json({ session_id: 'sess-1', model: { display_name: 'Opus 5.5' }, effort: { level: 'medium' }, agent_lab: { ultracode: true, permission_mode: 'auto', workflow_size: 'unrestricted' } }) }, { path: '/statusline', ...json({ session_id: 'sess-2', agent_lab: { ultracode: 'yes', permission_mode: 'a b' } }) }] },
      { name: 'no session id / not an object / bad JSON', http: [{ path: '/statusline', ...json({ session_id: 5 }) }, { path: '/statusline', ...json([1, 2]) }, { path: '/statusline', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' }], advance: 1000 },
    ],
  },
  {
    id: 5, name: 'hook rejections and limits',
    steps: (E) => [
      { name: 'bad Host', http: [{ path: '/api/state', headers: { Host: 'evil.example:6767' } }, { path: '/hook', ...json({ events: [] }), headers: { 'Content-Type': 'application/json', Host: 'LOCALHOST:1' } }, { path: '/', headers: { Host: '[::1]:80' } }] },
      { name: 'Origin / content-type / method', http: [
        { path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' },
        { path: '/hook', method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' },
        { path: '/hook', method: 'POST', headers: { 'Content-Type': 'TEXT/X-APPLICATION/JSON; charset=utf-8' }, body: JSON.stringify({ events: [ev(E, { type: 'stop' })] }) },
        { path: '/hook', method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' },
        { path: '/api/state', method: 'HEAD' },
        { path: '/other', ...json({}) },
      ] },
      { name: 'bad JSON / no events / junk events / more than 20', http: [
        { path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"events": [' },
        { path: '/hook', ...json({ events: 'x' }) },
        hook([null, 5, { type: 'bogus' }, ev(E, { type: 'think' }), { type: 'session', sid: 'x'.repeat(100), ts: 'soon' }]),
        hook(Array.from({ length: 25 }, (_, i) => ev(E, { sid: 'many', type: 'tool_start', tool: 'Read', summary: `f${i}`, dt: i }))),
      ] },
      { name: 'body over 64 KiB (UTF-16 units) closes the socket', http: [
        hook([ev(E, { type: 'prompt', summary: 'x'.repeat(66000) })]),
        hook([ev(E, { sid: 'fits', type: 'prompt', summary: 'y'.repeat(65000) })]),
      ] },
    ],
  },
  {
    id: 6, name: 'static files and the SHARED lib whitelist',
    steps: () => [
      { name: 'pages', http: ['/', '/index.html', '/style.css', '/app.js?v=1', '/i18n.js', '/btop.js', '/lib/state.mjs', '/lib/sysparse.mjs', '/lib/sysmon.mjs', '/lib/demo.mjs', '/server.mjs', '/missing.png', '/%2e%2e/server.mjs', '/a/../index.html', '/../../etc/passwd', '//index.html', '/index.html/', '/lib/', '/lib'].map((p) => ({ path: p })) },
    ],
  },
  {
    id: 7, name: 'more than 12 sessions: the 12 most recent stay',
    steps: (E) => [
      { name: '14 sessions', http: [hook(Array.from({ length: 14 }, (_, i) => ev(E, { sid: `s${(i * 5) % 14}`, type: 'session', dt: 1000 - i * 10 })))] },
      { name: 'an old session comes back', http: [hook([ev(E, { sid: 's13', type: 'prompt', dt: 5000 })])], advance: 1000 },
    ],
  },
  {
    id: 8, name: 'sweep: idle researchers are stopped (agent idle 60 s)', serverArgs: ['--agent-idle-ms', '60000'],
    steps: (E) => [
      { name: 'researcher at work', http: [hook([ev(E, { aid: 'r1', type: 'tool_start', tool: 'Read', station: 'microscope' }), ev(E, { aid: 'r2', type: 'agent_start', dt: 30000 })])] },
      { name: '+55 s', advance: 55000 },
      { name: '+20 s (r1 idle > 60 s)', advance: 20000 },
      { name: '+40 s (r2 idle > 60 s)', advance: 40000 },
    ],
  },
  {
    id: 9, name: 'demo mode (default scenario) across the loop', serverArgs: ['--demo'],
    steps: () => [
      ...Array.from({ length: 14 }, (_, i) => ({ name: `+5 s (${(i + 1) * 5} s)`, advance: 5000 })),
    ],
  },
  {
    id: 10, name: 'transcripts: backfill, hookUsage throttle, sync of on-disk sub-agents', transcript: true,
    steps: (E, ctx) => [
      { name: 'after boot (backfill)', advance: 100 },
      { name: 'hook with transcriptPath', http: [hook([ev(E, { sid: SID_T, type: 'tool_start', tool: 'Read', summary: 'a', dt: 200 })], { transcriptPath: ctx.transcript })] },
      { name: 'again within 4 s (throttled)', http: [hook([ev(E, { sid: SID_T, type: 'tool_end', tool: 'Read', ok: true, dt: 300 })], { transcriptPath: ctx.transcript })], advance: 4000 },
      { name: 'after 4 s', http: [hook([ev(E, { sid: SID_T, type: 'stop', dt: 4500 })], { transcriptPath: ctx.transcript })], advance: 5000 },
      { name: 'outside projects root is ignored', http: [hook([ev(E, { sid: 'outside', type: 'stop', dt: 9000 })], { transcriptPath: '/etc/passwd.jsonl' })], advance: 10000 },
    ],
  },
  {
    id: 11, name: 'workflow agents by hook: phase / batch, spawn queue, talk, stop',
    steps: (E) => [
      { name: 'Workflow + agents start with phase / batch', http: [hook([
        ev(E, { type: 'tool_start', tool: 'Workflow', station: 'summon', summary: 'Review pipeline', toolUseId: 'twf' }),
        ...['wa', 'wb', 'wc'].map((a, i) => ev(E, { aid: a, type: 'agent_start', label: `Review ${a}`, agentType: 'workflow-subagent', phase: 'Review', batch: 'wf_run1', dt: 10 + i })),
        ev(E, { aid: 'wd', type: 'agent_start', label: 'Report', phase: 'Report', batch: 'wf_run1', dt: 20 }),
      ])] },
      { name: 'workflow agents work', http: [hook([
        ev(E, { aid: 'wa', type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'auth.ts', dt: 100 }),
        ev(E, { aid: 'wb', type: 'tool_start', tool: 'Bash', station: 'rocket', summary: 'npm test', dt: 110, phase: 'Other', batch: 'wf_other' }),
        ev(E, { aid: 'wc', type: 'tool_start', tool: 'Edit', station: 'bench', summary: 'q.ts', lines: { add: 4, del: 2 }, dt: 120 }),
        ev(E, { aid: 'we', type: 'tool_start', tool: 'Grep', station: 'microscope', summary: 'x', phase: 'Late', batch: 'wf_run1', dt: 130 }),
      ])], advance: 3000 },
      { name: 'handback + stops', http: [hook([
        ev(E, { aid: 'wa', type: 'tool_start', tool: 'StructuredOutput', station: 'talk', talkTo: 'main', talkKind: 'report', dt: 3100 }),
        ev(E, { aid: 'wa', type: 'agent_stop', dt: 3200 }),
        ev(E, { aid: 'wb', type: 'tool_end', tool: 'Bash', station: 'rocket', ok: false, dt: 3300 }),
        ev(E, { aid: 'wb', type: 'agent_stop', dt: 3400 }),
        ev(E, { type: 'tool_end', tool: 'Workflow', station: 'summon', ok: true, toolUseId: 'twf', dt: 3500 }),
      ])], advance: 12000 },
    ],
  },
  {
    id: 12, name: 'workflow journals in hook mode: backfill, sync starts / stops, run end', fixture: wfProjects,
    steps: (E, ctx) => [
      { name: 'after boot (backfill + sync)', advance: 100 },
      { name: 'sync tick', advance: 5000 },
      { name: 'journal: w2 result', fs: wfFs.w2Result, advance: 5000 },
      { name: 'p1 transcript ends (sweep)', fs: wfFs.p1Ends, advance: 10000 },
      { name: 'new run wf_r3 (sync starts w5, w6)', fs: wfFs.newRun, advance: 5000 },
      { name: 'hook from w5 with transcriptPath', http: [hook([ev(E, { sid: SID_W, aid: 'w5', type: 'tool_start', tool: 'Grep', summary: 'any', phase: 'Fix', batch: 'wf_r3', dt: 16000 })], { transcriptPath: ctx.transcript })], fs: wfFs.w5Works, advance: 5000 },
      { name: 'run wf_r3 ends', fs: wfFs.r3Done, advance: 10000 },
      { name: 'run wf_r3 resumed (sync starts w8)', fs: wfFs.r3Resumed, advance: 10000 },
    ],
  },
  {
    id: 13, name: 'tail mode: main + plain + workflow transcripts, journals, run end', fixture: wfProjects, serverArgs: ['--tail', '-home-u-wf'],
    steps: () => [
      { name: 'backlog', advance: 100 },
      { name: 'polls', advance: 2000 },
      { name: 'main transcript grows', fs: wfFs.mainWorks, advance: 2000 },
      { name: 'journal: w2 result', fs: wfFs.w2Result, advance: 2000 },
      { name: 'p1 ends', fs: wfFs.p1Ends, advance: 2000 },
      { name: 'new run wf_r3', fs: wfFs.newRun, advance: 2000 },
      { name: 'w5 works', fs: wfFs.w5Works, advance: 2000 },
      { name: 'run wf_r3 ends', fs: wfFs.r3Done, advance: 5000 },
      { name: 'run wf_r3 resumed', fs: wfFs.r3Resumed, advance: 5000 },
      { name: 'quiet', advance: 15000 },
    ],
  },
  {
    id: 14, name: 'demo mode (swarm scenario) across the loop', serverArgs: ['--demo=swarm'],
    steps: () => Array.from({ length: 26 }, (_, i) => ({ name: `+5 s (${(i + 1) * 5} s)`, advance: 5000 })),
  },
  {
    id: 15, name: '60 agents in 3 sessions (workflow batches), work and sweep', serverArgs: ['--agent-idle-ms', '30000'],
    steps: (E) => {
      const many = (k, f) => Array.from({ length: k }, (_, i) => f(i));
      const chunks = (evs) => { const out = []; for (let i = 0; i < evs.length; i += 20) out.push(hook(evs.slice(i, i + 20))); return out; };
      const sid = (i) => `big${i % 3}`;
      return [
        { name: 'spawns', http: chunks(many(60, (i) => ev(E, { sid: sid(i), type: 'tool_start', tool: 'Agent', station: 'summon', summary: `Task ${i}`, spawnLabel: `Task ${i}`, toolUseId: `tu${i}`, dt: i }))) },
        { name: '60 agent_start', http: chunks(many(60, (i) => ev(E, { sid: sid(i), aid: `x${i}`, type: 'agent_start', parentToolUseId: `tu${i}`, phase: i % 2 ? 'Odd' : '', batch: i % 2 ? `wf_${i % 4}` : '', dt: 100 + i }))), advance: 1000 },
        { name: 'all work', http: chunks(many(60, (i) => ev(E, { sid: sid(i), aid: `x${i}`, type: 'tool_start', tool: ['Read', 'Bash', 'Edit', 'Grep'][i % 4], station: ['microscope', 'rocket', 'bench', 'microscope'][i % 4], summary: `f${i}`, dt: 1200 + i }))), advance: 5000 },
        { name: 'half stop', http: chunks(many(30, (i) => ev(E, { sid: sid(i), aid: `x${i * 2}`, type: 'agent_stop', dt: 6500 + i }))), advance: 20000 },
        { name: 'sweep the rest', advance: 30000 },
      ];
    },
  },
  {
    id: 16, name: 'demo mode (world scenario: countries, repos, cross-session links) across the loop', serverArgs: ['--demo=world'],
    steps: () => Array.from({ length: 14 }, (_, i) => ({ name: `+5 s (${(i + 1) * 5} s)`, advance: 5000 })),
  },
  {
    id: 17, name: 'repo events from hook paths: repo, submodule, worktree, detached HEAD, throttle, branch switch', fixture: worldProjects,
    steps: (E, ctx) => {
      const P = ctx.git;
      const hp = (events, paths, extra = {}) => hook(events, { paths, ...extra });
      const e = (o) => ev(E, { sid: 'rs1', ...o });
      return [
        { name: 'head session in alpha-app (cwd only: home + repo)', http: [hp([e({ type: 'session', cwd: 'alpha-app' })], [P.repoA])], advance: 1000 },
        { name: 'head reads in the submodule', http: [hp([e({ type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'README.md', dt: 1000 })], [path.join(P.sub, 'README.md'), P.repoA])], advance: 1000 },
        { name: 'sub-agent edits a new file in the worktree; again within 500 ms (throttled)', http: [
          hp([e({ aid: 'ra1', type: 'agent_start', dt: 2000 }), e({ aid: 'ra1', type: 'tool_start', tool: 'Edit', station: 'bench', summary: 'new.ts', dt: 2001 })], [path.join(P.wtA, 'new.ts'), P.repoA]),
          hp([e({ aid: 'ra1', type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'README.md', dt: 2100 })], [path.join(P.repoC, 'README.md'), P.repoA]),
        ], advance: 1000 },
        { name: 'Bash with no path of its own: the agent stays', http: [hp([e({ aid: 'ra1', type: 'tool_start', tool: 'Bash', station: 'rocket', summary: 'npm test', dt: 3000 })], [P.repoA])], advance: 1000 },
        { name: 'new agent with the cwd only gets the cwd repo', http: [hp([e({ aid: 'ra2', type: 'tool_start', tool: 'Grep', station: 'microscope', summary: 'x', dt: 4000 })], [P.repoA])], advance: 1000 },
        { name: 'plain dir / relative / missing / detached HEAD / more than 3 paths', http: [
          hp([e({ type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'f.txt', dt: 5000 })], [path.join(P.nogit, 'f.txt'), 'rel/x.ts', '/nonexistent/parity/x', path.join(P.repoC, 'README.md'), P.repoA]),
          hp([e({ aid: 'ra2', type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'README.md', dt: 5001 })], [path.join(P.repoC, 'README.md'), P.nogit]),
          hp([e({ aid: 'ra3', type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'f.txt', dt: 5002 })], [path.join(P.nogit, 'f.txt'), '/nonexistent/parity/y', P.nogit]),
        ], advance: 1000 },
        { name: 'head back home (cwd = repoA, a file in repoA)', http: [hp([e({ type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'README.md', dt: 6000 })], [path.join(P.repoA, 'README.md'), P.repoA])], advance: 1000 },
        { name: 'HEAD rewritten: not seen before the 5 s re-stat', fs: worldFs.headSwitch, http: [hp([e({ type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'README.md', dt: 7000 })], [path.join(P.repoA, 'README.md'), P.repoA])], advance: 6000 },
        { name: 'after the re-stat: new branch', http: [hp([e({ type: 'tool_start', tool: 'Read', station: 'microscope', summary: 'README.md', dt: 13000 })], [path.join(P.repoA, 'README.md'), P.repoA]), hp([e({ aid: 'ra1', type: 'tool_start', tool: 'Read', summary: 'x', dt: 13001 })], [path.join(P.sub, 'README.md'), P.repoA])], advance: 1000 },
        { name: '_paths inside an event is ignored; paths not an array; non-string paths', http: [
          hook([{ ...ev(E, { sid: 'rs2', type: 'session', dt: 14000 }), _paths: [P.repoA] }]),
          hook([ev(E, { sid: 'rs2', type: 'tool_start', tool: 'Read', dt: 14001 })], { paths: P.repoA }),
          hook([ev(E, { sid: 'rs2', aid: 'rb1', type: 'tool_start', tool: 'Read', dt: 14002 })], { paths: [5, null, P.wtA] }),
        ], advance: 1000 },
        { name: 'another session homed in the worktree', http: [hp([ev(E, { sid: 'rs3', type: 'session', dt: 15000 })], [P.wtA])], advance: 1000 },
        { name: 'quiet (sync / sweep)', advance: 10000 },
      ];
    },
  },
  {
    id: 18, name: 'cross-session links in hook mode: countries, scanner (SendMessage / peer hand-back / tags), hook SendMessage', fixture: worldProjects,
    steps: (E, ctx) => {
      const e = (o) => ev(E, { sid: SID_A, ...o });
      return [
        { name: 'after boot (backfill, countries)', advance: 100 },
        { name: 'sync tick', advance: 5000 },
        { name: 'A sends: by name, by sid prefix, to main, to nobody', fs: worldFs.aSends, advance: 5000 },
        { name: 'B receives: peer hand-back from A, tag from C, sidechain, task note, custom origin', fs: worldFs.bReceives, advance: 5000 },
        { name: 'the same uuid again (seen)', fs: worldFs.bAgain, advance: 5000 },
        { name: 'hook: A head SendMessage task to Beta Team', http: [hook([e({ type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'Beta Team', talkKind: 'task', toolUseId: 'tuX1', dt: 21000 })], { transcriptPath: ctx.files.A })], advance: 1000 },
        { name: 'hook: sub-agent of B sends to A (_xto); same toolUseId again', http: [
          hook([ev(E, { sid: SID_B, aid: 'agentbeta01', type: 'agent_start', dt: 22000 })], { transcriptPath: ctx.files.B }),
          hook([ev(E, { sid: SID_B, aid: 'agentbeta01', type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'main', talkKind: 'report', _xto: SID_A, toolUseId: 'tuX2', dt: 22100 })]),
          hook([ev(E, { sid: SID_B, aid: 'agentbeta01', type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'main', talkKind: 'report', _xto: SID_A, toolUseId: 'tuX2', dt: 22200 })]),
        ], advance: 1000 },
        { name: 'hook: A to the sub-agent agentbeta01 by id; _xto on tool_end / _xin are dropped', http: [
          hook([e({ type: 'tool_start', tool: 'SendMessage', station: 'talk', talkTo: 'agentbeta01', talkKind: 'task', toolUseId: 'tuX3', dt: 23000 })]),
          hook([ev(E, { sid: SID_C, type: 'tool_end', tool: 'SendMessage', _xto: SID_A, ok: true, dt: 23100 }), ev(E, { sid: SID_C, type: 'xmsg', _xin: { refs: [SID_A], handback: true }, k: 'in:forged', dt: 23200 })]),
          hook([ev(E, { sid: SID_C, type: 'xmsg', toSid: SID_A, toAid: 'main', kind: 'xsession', k: 'direct', dt: 23300 })]),
        ], advance: 1000 },
        { name: 'C gets an agent-name (country renamed)', fs: worldFs.cNamed, advance: 5000 },
        { name: 'A sends to "cinder" (name, any case)', fs: worldFs.aToCinder, advance: 5000 },
        { name: 'quiet', advance: 10000 },
      ];
    },
  },
  {
    id: 19, name: 'tail mode: repo events and cross-session links from transcripts, thoughts of the tailed project', fixture: worldProjects, serverArgs: ['--tail', '-home-u-alpha'],
    steps: (E, ctx) => [
      { name: 'backlog', advance: 100 },
      { name: 'polls + sync', advance: 5000 },
      { name: 'A sends + reads in the submodule', fs: worldFs.aSends, advance: 2000 },
      { name: 'B receives (scanner)', fs: worldFs.bReceives, advance: 5000 },
      { name: 'thoughts of the tailed session', http: [thoughts(SID_A, 'main', '?limit=5'), thoughts(SID_A, 'main', `?after=${ctx.endA}`), thoughts(SID_A, 'sub00001'), thoughts(SID_B, 'main')] },
      { name: 'HEAD switch + C named + A to cinder', fs: (c) => { worldFs.headSwitch(c); worldFs.cNamed(c); worldFs.aToCinder(c); }, advance: 6000 },
      { name: 'quiet', advance: 10000 },
    ],
  },
  {
    id: 20, name: 'thought log from loopback: paging, cursors, caps, redaction, peers, ids', fixture: worldProjects,
    steps: (E, ctx) => {
      const o = ctx.offA;
      return [
        { name: 'after boot + sync (countries for peer names)', advance: 5000 },
        { name: 'main: default, limit, before / after cursors', http: [
          thoughts(SID_A, 'main'), thoughts(SID_A, 'main', '?limit=3'), thoughts(SID_A, 'main', `?before=${o[16]}&limit=5`), thoughts(SID_A, 'main', `?before=${o[16] + 3}&limit=5`),
          thoughts(SID_A, 'main', '?after=0&limit=4'), thoughts(SID_A, 'main', `?after=${o[5]}&limit=12`), thoughts(SID_A, 'main', `?after=${o[9] + 7}&limit=3`), thoughts(SID_A, 'main', `?after=${ctx.endA}`),
          thoughts(SID_A, 'main', `?before=${o[3]}`), thoughts(SID_A, 'main', '?before=0'), thoughts(SID_A, 'main', '?after=999999999'), thoughts(SID_A, 'main', '?before=99999999999'),
          thoughts(SID_A, 'main', '?limit=0'), thoughts(SID_A, 'main', '?limit=999'), thoughts(SID_A, 'main', '?limit=1'), thoughts(SID_A, 'main', '?before=&after=&limit='),
          thoughts(SID_A, 'main', `?after=${o[15]}&limit=2`), thoughts(SID_A, 'main', `?after=${o[16]}&limit=200`),
        ] },
        { name: 'bad cursors and ids', http: [
          thoughts(SID_A, 'main', '?before=-1'), thoughts(SID_A, 'main', '?after=abc'), thoughts(SID_A, 'main', '?limit=1234567890123456'), thoughts(SID_A, 'main', '?limit=1.5'), thoughts(SID_A, 'main', '?after=%201'),
          thoughts(SID_A, 'nobody'), thoughts(SID_A, 'a.b'), thoughts('not-a-session', 'main'), thoughts('x'.repeat(65), 'main'), thoughts(SID_A, '..'),
          { path: '/api/agent/%2e%2e/main/thoughts' }, { path: `/api/agent/${SID_A}/main/thoughts/` }, { path: `/api/agent/${SID_A}/thoughts` }, { path: `/api/agent/${SID_A}/main/thoughts?limit=2&limit=3` },
          thoughts(SID_A, 'main', '', { ...json({}) }), thoughts(SID_A, 'main', '', { method: 'HEAD' }),
        ] },
        { name: 'sub-agent, workflow agent, other sessions', http: [thoughts(SID_A, 'sub00001'), thoughts(SID_A, 'wfa0001'), thoughts(SID_A, 'wfa0001', '?after=0'), thoughts(SID_B, 'main'), thoughts(SID_C, 'main'), thoughts(SID_B, 'sub00001')] },
        { name: 'loopback Host variants', http: [
          thoughts(SID_A, 'main', '?limit=1', { headers: { Host: '127.0.0.1:1' } }), thoughts(SID_A, 'main', '?limit=1', { headers: { Host: '127.9.9.9' } }), thoughts(SID_A, 'main', '?limit=1', { headers: { Host: '[::1]:80' } }),
          thoughts(SID_A, 'main', '?limit=1', { headers: { Host: 'LocalHost' } }), thoughts(SID_A, 'main', '?limit=1', { headers: { Host: 'example.com' } }), thoughts(SID_A, 'main', '?limit=1', { headers: { Host: '192.168.0.5' } }),
        ] },
        { name: 'a partial last line is not served yet', fs: worldFs.aPartial, http: [thoughts(SID_A, 'main', `?after=${ctx.endA}`), thoughts(SID_A, 'main', '?limit=2')] },
        { name: 'the line completes + a new thought', fs: worldFs.aComplete, http: [thoughts(SID_A, 'main', `?after=${ctx.endA}`), thoughts(SID_A, 'main', '?limit=3')], advance: 5000 },
        { name: 'B hand-back appended (scanner) and thoughts of B', fs: worldFs.bReceives, advance: 5000, http: [thoughts(SID_B, 'main')] },
      ];
    },
  },
  {
    id: 25, name: 'one call in full: fields, answer, masks, cuts, still running, and what is refused', fixture: worldCalls,
    steps: (E, ctx) => {
      const call = (q, sid = SID_C, aid = 'main', extra = {}) => ({ path: `/api/agent/${sid}/${aid}/call${q}`, ...extra }), k = ctx.calls;
      return [
        { name: 'after boot', advance: 5000 },
        { name: 'the log names them', http: [thoughts(SID_C, 'main')] },
        { name: 'calls', http: Object.values(k).map((q) => call(q)) },
        { name: 'no such call', http: [call('?line=0&id=k-bash'), call('?line=3&id=k-bash'), call('?line=99999999&id=k-bash'), call(k['k-bash'], SID_B), call(k['k-bash'], SID_C, 'nobody'), call(k['k-bash'].replace('k-bash', 'k-edit'))] },
        { name: 'refused', http: [call(''), call('?line=1'), call('?id=k-bash'), call('?line=-1&id=k-bash'), call('?line=1&id=..%2f'), call(k['k-bash'], SID_C, 'main', { method: 'POST' }), call(k['k-bash'], SID_C, 'main', { headers: { Host: '192.168.0.5' } }), { path: `/api/agent/${SID_C}/main/calls` }] },
      ];
    },
  },
  {
    id: 26, name: 'a session that an agent of another one opened: its name and who did', fixture: worldProjects,
    steps: (E) => [
      { name: 'after boot', advance: 5000 },
      { name: 'A opens C, and asks B, which the user opened', fs: worldFs.aStarts, advance: 5000 },
      { name: 'the names follow', advance: 10000 },
      { name: 'B is what C became after a /clear: the same process', http: [SID_C, SID_B].map((sid) => hook([ev(E, { sid, type: 'prompt', dt: 100 })], { ppid: 150 })), advance: 10000 },
      { name: 'the state', http: [{ path: '/api/state' }] },
    ],
  },
  {
    id: 21, name: '--lan: thought log and hook posts from a non-loopback address are refused (403)', fixture: worldProjects, serverArgs: ['--lan'], needsLan: true,
    steps: (E) => [
      { name: 'after boot', advance: 100 },
      { name: 'from the LAN address', http: [
        thoughts(SID_A, 'main', '', { from: 'lan', headers: { Host: 'localhost:1' } }),
        thoughts(SID_A, 'main', '', { from: 'lan', headers: { Host: '$lan' } }),
        thoughts(SID_A, 'main', '', { from: 'lan', headers: { Host: '127.0.0.1' } }),
        thoughts('not-a-session', 'main', '?before=-1', { from: 'lan', headers: { Host: '$lan' } }),
        { from: 'lan', path: '/api/state', headers: { Host: '$lan' } },
        { from: 'lan', path: '/hook', ...json({ events: [ev(E, { sid: 'lan', type: 'session' })] }), headers: { 'Content-Type': 'application/json', Host: '$lan' } },
        { from: 'lan', path: '/statusline', ...json({ session_id: 'lan' }), headers: { 'Content-Type': 'application/json', Host: 'localhost' } },
        { from: 'lan', path: '/lib/world.mjs', headers: { Host: '$lan' } },
        { from: 'lan', path: '/api/sounds', headers: { Host: '$lan' } }, // this machine by its own LAN address
        { from: 'lan', path: '/api/sounds', headers: { Host: 'localhost' } },
      ] },
      { name: 'from loopback with a LAN Host (--lan lets it in, the thought log does not)', http: [
        thoughts(SID_A, 'main', '?limit=2', { headers: { Host: '$lan' } }),
        thoughts(SID_A, 'main', '?limit=2'),
        { path: '/api/state', headers: { Host: '$lan' } },
        hook([ev(E, { sid: 'loop', type: 'session' })]),
      ] },
    ],
  },
  {
    id: 22, name: 'the sounds of the user: kept, listed, served, deleted, and what is refused', serverArgs: ['--lan'],
    steps: () => {
      const put = (at, body = 'RIFF', headers = {}) => ({ method: 'PUT', path: at, body, headers });
      const drop = (at, headers = {}) => ({ method: 'DELETE', path: at, headers });
      const get = (at) => ({ path: at }), list = get('/api/sounds'), set = `/sounds/${encodeURIComponent('ชุด 1')}`;
      const preset = { name: 'One', sounds: { main: ['ding.wav', { phrase: 'ก "b"', files: ['x.ogg'] }] }, 2: 0.1, 1: 1e21 };
      return [
        { name: 'nothing yet, then a preset', http: [list, put(`${set}/ding.wav`), put(`${set}/a%20%25b.MP3`, 'mp3'), list, put(`${set}/preset.json`, JSON.stringify(preset)), list] },
        { name: 'more of them, in order', http: [put('/sounds/b/preset.json', '[]'), put('/sounds/B/preset.json', '3'), put('/sounds/%EF%BD%81/preset.json', '{}'), put('/sounds/%F0%9F%8E%B5/preset.json', 'null'), list] },
        { name: 'served', http: [`${set}/ding.wav`, `${set}/a%20%25b.MP3`, `${set}/preset.json`, `${set}/none.wav`, set, `${set}/`, '/sounds', '/sounds/', '/sounds/b/../B/preset.json', '/api/sounds?x=1'].map(get) },
        { name: 'refused', http: [
          ...['/sounds/b/a.exe', '/sounds/b/x.json', '/sounds/..%2Fb/a.wav', '/sounds/b/..%5Ca.wav', '/sounds/.b/a.wav', '/sounds/b%20/a.wav', '/sounds/con/a.wav', '/sounds/b/%ff.wav', '/sounds/b/%2.wav', '/sounds/b/c/a.wav', `/sounds/b/${'n'.repeat(197)}.wav`].flatMap((at) => [put(at), get(at), drop(at)]),
          put('/sounds/b/preset.json', '{'), put('/sounds/b/preset.json', '\uFEFF{}'), put('/sounds/b/preset.json', ' '.repeat(128 * 1024) + '1'), put('/sounds/b/large.wav', Buffer.alloc(10 * 1024 * 1024 + 1)),
          put('/sounds/b'), put('/api/sounds'), drop('/api/sounds'), { method: 'POST', path: '/sounds/b/a.wav', body: 'x' }, { method: 'HEAD', path: `${set}/ding.wav` }, { method: 'OPTIONS', path: '/sounds/b/a.wav' }, list,
        ] },
        { name: 'who may change them', http: [
          put('/sounds/b/a.wav', 'x', { Origin: '$self' }), put('/sounds/b/b.wav', 'x', { Origin: 'http://evil.example' }), put('/sounds/b/b.wav', 'x', { Origin: 'null' }), drop('/sounds/b', { Origin: 'http://localhost' }),
          { ...list, headers: { Host: '$lan' } }, put('/sounds/b/b.wav', 'x', { Host: '$lan' }), drop('/sounds/b/a.wav', { Host: '$lan' }), { ...get('/sounds/b/a.wav'), headers: { Host: '$lan' } }, get('/sounds/b/b.wav'),
        ] },
        { name: 'deleted', http: [drop('/sounds/b/a.wav'), drop('/sounds/b/a.wav'), drop('/sounds/b'), drop('/sounds/b'), drop(set), get(`${set}/ding.wav`), list] },
      ];
    },
  },
  {
    id: 24, name: 'the map that all devices share: kept, told on the stream, and what is refused', serverArgs: ['--lan'],
    steps: () => {
      const list = { path: '/api/map' }, put = (body, headers = {}) => ({ method: 'PUT', path: '/api/map', body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body), headers });
      return [
        { name: 'nothing yet, then choices and a world', http: [list, put({ by: 'a', choices: { weather: 'snow', places: [['ก', [1.5, -2]]] } }), put({ by: 'b', world: '{"v":2,"x":0.1}\n' }), list] },
        { name: 'passed on, not kept', http: [put({ act: { tool: 'rain', x: 1e21 } }), put({ by: 3, act: false, more: 1 }), put({ by: 'a', choices: [], act: 1 }), list] },
        { name: 'refused', http: [put('{'), put('3'), put('null'), put('[]'), put({ by: 'a' }), put({ choices: null, world: null }), put(''), put(Buffer.alloc(512 * 1024 + 1, 32)), { method: 'DELETE', path: '/api/map' }, { method: 'POST', path: '/api/map', body: '{}' }, { path: '/sounds/map.json' }, list] },
        { name: 'who may change it', http: [
          put({ choices: 1 }, { Origin: '$self' }), put({ choices: 2 }, { Origin: 'http://evil.example' }), put({ choices: 3 }, { Origin: 'null' }), put({ choices: 4 }, { Host: '$lan' }), { ...list, headers: { Host: '$lan' } }, list,
        ] },
      ];
    },
  },
  {
    id: 23, name: '--pwd: the login page and nothing else, wrong passwords, then the wait', serverArgs: ['--lan', '--lan-all', '--pwd', 'open'],
    steps: (E) => {
      const login = (body) => ({ method: 'POST', path: '/login', body });
      return [
        { name: 'locked', http: ['/', '/?x=1', '/index.html', '/login', '/stream', '/api/state', '/app.js', '/none', { method: 'HEAD', path: '/' }, { method: 'PUT', path: '/sounds/b/a.wav', body: 'x' }, { path: '/', headers: { Cookie: 'agentlab_0=0; x' } }] },
        { name: 'hooks still come in', http: [hook([ev(E, { type: 'stop' })])] },
        { name: 'wrong ones', http: [login('pwd=x\r\n'), login('open'), login(''), login('pwd=open \r\n'), login('pwd=open\r\n\r\n'), login('pwd=open\r\n')] },
      ];
    },
  },
];

/** Run a scenario on all servers in lockstep: a step's fixture change (`fs`) happens once, before any server runs it. */
async function runAll(servers, scenario, ctx) {
  const recs = servers.map((srv) => {
    const tag = { step: -1 };
    const frames = [];
    return { srv, tag, frames, stream: openStream(srv.port, frames, tag), steps: [], streamHeaders: null };
  });
  await sleep(SETTLE_MS);
  for (const [i, step] of scenario.steps(ctx.epoch, ctx).entries()) {
    if (step.fs) step.fs(ctx);
    await Promise.all(recs.map(async (rec) => {
      const { srv } = rec;
      const host = { Host: `localhost:${srv.port}` };
      rec.tag.step = i;
      const results = [];
      for (const h of step.http || []) {
        const hd = { ...host, ...(h.headers || {}) };
        if (hd.Host === '$lan') hd.Host = `${ctx.lanIp}:${srv.port}`;
        if (hd.Origin === '$self') hd.Origin = `http://${hd.Host}`;
        const r = await request(srv.port, { ...h, addr: h.from === 'lan' ? ctx.lanIp : '127.0.0.1', headers: hd });
        results.push({ req: `${h.method || 'GET'} ${h.path}${h.from ? ` from ${h.from}` : ''}`, ...summarizeResponse(r) });
        if (h.path === '/api/state' && !r.closed && r.status === 200) { results[results.length - 1].body = '<state>'; delete results[results.length - 1].json; }
      }
      if (step.advance) {
        const t = await advance(srv, step.advance);
        if (!Number.isFinite(t)) throw new Error(`${srv.kind} server died during the step "${step.name}": ${srv.err.trim().slice(0, 300)}`);
      }
      await sleep(SETTLE_MS);
      const st = await request(srv.port, { path: '/api/state', headers: host });
      let state = null;
      try { state = normBoot(JSON.parse(st.body.toString('utf8'))); } catch { state = { unparsable: String(st.body || '') }; }
      rec.steps.push({ name: step.name, results, state });
    }));
  }
  await sleep(SETTLE_MS);
  return recs.map((rec) => {
    rec.streamHeaders = rec.stream.headers;
    rec.stream.req.destroy();
    for (const f of rec.frames) if (f.event === 'snapshot') f.data = normBoot(f.data);
    return { frames: rec.frames, steps: rec.steps, streamHeaders: rec.streamHeaders };
  });
}

async function runScenario(scenario, kinds) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `agentlab-parity-${scenario.id}-`));
  try {
    const { proc, sys } = fakeProc(dir);
    // virtual start: whole seconds, after the fixture files are written (backfill window is relative)
    const epoch = Math.ceil(Date.now() / 1000) * 1000 + 2000;
    const { projects, transcript, ...more } = scenario.fixture ? scenario.fixture(dir, epoch) : fakeProjects(dir, !!scenario.transcript);
    const ctx = { epoch, transcript, projects, lanIp: lanIp(), proc, ...more };
    const servers = [];
    try {
      for (const [i, k] of kinds.entries()) {
        const sounds = path.join(dir, `sounds-${i}`); // each server changes its own
        servers.push(await startServer(k, { port: await freePort(), projects, proc, sys, sounds, epoch, extra: scenario.serverArgs || [] }));
      }
      ctx.ports = servers.map((s) => s.port);
      const [A, B] = await runAll(servers, scenario, ctx);
      if (process.env.PARITY_DUMP) {
        fs.mkdirSync(process.env.PARITY_DUMP, { recursive: true });
        for (const [i, rec] of [A, B].entries()) fs.writeFileSync(path.join(process.env.PARITY_DUMP, `${scenario.id}-${i}-${kinds[i]}.json`), JSON.stringify(rec, null, 1));
      }
      return { diff: compare(A, B), frames: [A.frames.length, B.frames.length], steps: A.steps.length };
    } finally {
      await Promise.all(servers.map(stopServer));
      for (const s of servers) usedPorts.delete(s.port);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const show = (x) => {
  const s = JSON.stringify(x);
  return s === undefined ? 'undefined' : s.length > 400 ? s.slice(0, 400) + '…' : s;
};

// ---------------------------------------------------------------------------------------------
// hook checks of test/server.test.mjs against a running server (AGENT_LAB_PARITY_PORT)

async function hookChecks(port) {
  const fails = [];
  const check = (ok, msg) => { if (!ok) fails.push(msg); else console.log(`  ok  ${msg}`); };
  const res = await new Promise((resolve) => {
    const p = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_LAB_PORT: String(port) } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('exit', (c) => resolve({ c, out }));
    p.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'sx', cwd: '/w/demo', tool_name: 'Bash', tool_input: { command: 'git push origin main --token=abc' } }));
  });
  check(res.c === 0 && res.out === '', 'hook prints nothing and exits 0');
  await sleep(100);
  const st = JSON.parse((await request(port, { path: '/api/state', headers: { Host: `localhost:${port}` } })).body.toString('utf8'));
  const head = st.state.sessions.sx && st.state.sessions.sx.agents.main;
  check(head && head.station === 'rocket', 'head station = rocket');
  check(head && head.summary === 'git push', 'head summary = git push (no token)');
  const r = await request(port, { method: 'POST', path: '/hook', headers: { Host: `localhost:${port}`, 'Content-Type': 'text/plain', Origin: 'http://evil.example' }, body: '{}' });
  check(r.status === 403, 'browser-style post refused (403)');
  check(!JSON.stringify(st).includes('abc'), 'no secret in the state');
  return fails;
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--hook-checks') || (process.env.AGENT_LAB_PARITY_PORT && !args.includes('--self') && !args.includes('--rust'))) {
    const port = Number(process.env.AGENT_LAB_PARITY_PORT);
    if (!port) { console.error('set AGENT_LAB_PARITY_PORT to the port of a running server'); process.exit(2); }
    console.log(`hook checks against 127.0.0.1:${port}`);
    const fails = await hookChecks(port);
    for (const f of fails) console.log(`  FAIL ${f}`);
    process.exit(fails.length ? 1 : 0);
  }
  const self = args.includes('--self');
  const oi = args.indexOf('--only');
  const only = oi >= 0 ? new Set(String(args[oi + 1] || '').split(',').map(Number)) : null;
  if (!self && !fs.existsSync(RUST_BIN)) {
    console.error(`no Rust binary at ${RUST_BIN} (npm run rs:build), or run --self for Node vs Node`);
    process.exit(2);
  }
  const kinds = ['node', self ? 'node' : 'rust'];
  console.log(`parity: ${kinds.join(' vs ')}`);
  let bad = 0;
  for (const sc of SCENARIOS) {
    if (only && !only.has(sc.id)) continue;
    if (sc.needsLan && !lanIp()) { console.log(`skip ${sc.id}. ${sc.name}  (no non-internal IPv4 address)`); continue; }
    const t0 = Date.now();
    let r;
    try {
      r = await runScenario(sc, kinds);
    } catch (e) {
      bad++;
      console.log(`FAIL ${sc.id}. ${sc.name}\n     ${e.message}`);
      continue;
    }
    const ms = Date.now() - t0;
    if (!r.diff) {
      console.log(`ok   ${sc.id}. ${sc.name}  (${r.steps} steps, ${r.frames[0]} frames, ${ms} ms)`);
    } else {
      bad++;
      const d = r.diff;
      console.log(`DIFF ${sc.id}. ${sc.name}  (${r.frames.join(' / ')} frames)\n     at ${d.where}: ${d.path}\n     ${kinds[0]}: ${show(d.node)}\n     ${kinds[1]}: ${show(d.rust)}`);
    }
  }
  console.log(bad ? `${bad} scenario(s) differ` : 'all scenarios match');
  killAll();
  process.exit(bad ? 1 : 0);
}

main().catch((e) => { console.error(e); killAll(); process.exit(1); });
